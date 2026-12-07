import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPrivateKey, sign} from 'node:crypto';
import {HttpError} from '../lib/validation.mjs';
import {readQqBotConfig, createQqApi, createQqWebhookSecurity} from '../lib/qq-api.mjs';

const config = {
  appId: '12345678', secret: 'private-test-secret', adminGroupId: 'management_group', targetGroupId: 'players_group',
  roundId: 'round-1', adminOpenids: new Set(['admin_member']),
};
const env = {
  QQ_BOT_ENABLED: 'true', QQ_BOT_APP_ID: config.appId, QQ_BOT_SECRET: config.secret,
  QQ_BOT_ADMIN_GROUP_ID: config.adminGroupId, QQ_BOT_TARGET_GROUP_ID: config.targetGroupId,
  QQ_BOT_ROUND_ID: config.roundId, QQ_BOT_ADMIN_OPENIDS: 'admin_member, second_admin',
};
const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), {status, headers: {'Content-Type': 'application/json', ...headers}});
function fixture(options = {}) {
  const calls = [];
  let now = 1800000000000, tokenCount = 0;
  const api = createQqApi(config, {clock: () => now, fetchImpl: async (url, init) => {
    calls.push({url, ...init, body: JSON.parse(init.body)});
    if (url.endsWith('/app/getAppAccessToken')) return json({access_token: `secret-access-token-${++tokenCount}`, expires_in: '7200'});
    return options.respond ? options.respond(url, init) : json({id: 'sent-id'});
  }});
  return {api, calls, advance: ms => { now += ms; }};
}

test('QQ config is opt-in and validates the complete group and administrator allowlist without echoing inputs', () => {
  assert.equal(readQqBotConfig({}), null);
  assert.equal(readQqBotConfig({...env, QQ_BOT_ENABLED: 'false'}), null);
  const result = readQqBotConfig(env);
  assert.equal(result.appId, config.appId);
  assert.equal(result.adminGroupId, 'management_group');
  assert.equal(result.targetGroupId, 'players_group');
  assert.deepEqual(result.adminOpenids, new Set(['admin_member', 'second_admin']));
  for (const key of Object.keys(env).filter(key => key !== 'QQ_BOT_ENABLED')) {
    assert.throws(() => readQqBotConfig({...env, [key]: ''}), error => error instanceof HttpError && error.status === 500 && !error.message.includes(config.secret));
  }
  for (const bad of ['../other', 'group?secret', 'x'.repeat(129), 'gr\noup']) {
    assert.throws(() => readQqBotConfig({...env, QQ_BOT_TARGET_GROUP_ID: bad}), {status: 500});
  }
  assert.throws(() => readQqBotConfig({...env, QQ_BOT_ADMIN_OPENIDS: 'admin_member,,second_admin'}), {status: 500});
  assert.throws(() => readQqBotConfig({...env, QQ_BOT_ENABLED: 'yes'}), {status: 500});
});

test('token requests are single-flight, cached and refreshed sixty seconds before expiry', async () => {
  const f = fixture();
  await Promise.all([
    f.api.sendText('players_group', 'one'), f.api.sendText('players_group', 'two'), f.api.sendText('management_group', 'three'),
  ]);
  assert.equal(f.calls.filter(call => call.url.endsWith('/app/getAppAccessToken')).length, 1);
  const tokenCall = f.calls[0];
  assert.equal(tokenCall.url, 'https://api.bot.qq.com/app/getAppAccessToken');
  assert.deepEqual(tokenCall.body, {appId: config.appId, clientSecret: config.secret});
  assert.equal(tokenCall.headers.Authorization, undefined);
  for (const call of f.calls) {
    assert.equal(new URL(call.url).origin, 'https://api.bot.qq.com');
    assert.equal(call.redirect, 'error');
    assert.ok(call.signal instanceof AbortSignal);
  }
  f.advance(7139000);
  await f.api.sendText('players_group', 'still cached');
  assert.equal(f.calls.filter(call => call.url.endsWith('/app/getAppAccessToken')).length, 1);
  f.advance(1000);
  await Promise.all([f.api.sendText('players_group', 'refresh'), f.api.sendText('players_group', 'same refresh')]);
  assert.equal(f.calls.filter(call => call.url.endsWith('/app/getAppAccessToken')).length, 2);
  assert.equal(f.calls.at(-1).headers.Authorization, 'QQBot secret-access-token-2');
});

test('cross-group publication sends no foreign msg_id or event_id; same-group replies use their own sequence', async () => {
  const f = fixture({respond: url => json(url.endsWith('/files') ? {file_info: 'uploaded-file-info'} : {id: 'sent-id'})});
  await f.api.sendText('management_group', '已发布', {msgId: 'management-message', msgSeq: 2});
  const fileInfo = await f.api.uploadImage('players_group', Buffer.from([1, 2, 3, 4]));
  await f.api.sendImage('players_group', fileInfo);
  await f.api.sendMarkdown('players_group', '<qqbot-at-user id="member_openid" /> @Unbound_Player');
  const reply = f.calls.find(call => call.body.content === '已发布');
  assert.deepEqual(reply.body, {msg_type: 0, content: '已发布', msg_id: 'management-message', msg_seq: 2});
  const upload = f.calls.find(call => call.url.endsWith('/files'));
  assert.deepEqual(upload.body, {file_type: 1, file_name: 'src-teams.png', file_data: 'AQIDBA==', srv_send_msg: false});
  const outbound = f.calls.filter(call => call.url.includes('/players_group/messages'));
  assert.deepEqual(outbound[0].body, {msg_type: 7, media: {file_info: fileInfo}});
  assert.deepEqual(outbound[1].body, {msg_type: 2, markdown: {content: '<qqbot-at-user id="member_openid" /> @Unbound_Player'}});
  for (const call of outbound) {
    assert.equal(Object.hasOwn(call.body, 'msg_id'), false);
    assert.equal(Object.hasOwn(call.body, 'event_id'), false);
    assert.equal(Object.hasOwn(call.body, 'msg_seq'), false);
  }
});

test('HTTP 200 platform errors and token errors are rejected without exposing platform messages or secrets', async () => {
  const raw = `platform raw ${config.secret} secret-access-token-1 /绑定+PRIVATECODE`;
  for (const key of ['code', 'err_code']) {
    const f = fixture({respond: () => json({[key]: 40034105, message: raw})});
    await assert.rejects(f.api.sendText('players_group', 'test'), error => {
      assert.equal(error instanceof HttpError, true);
      assert.equal(error.code, 40034105);
      assert.match(error.message, /40034105/);
      assert.doesNotMatch(error.message, /private-test-secret|access-token|PRIVATECODE|platform raw/);
      return true;
    });
  }
  let attempts = 0;
  const api = createQqApi(config, {fetchImpl: async url => {
    if (url.endsWith('/app/getAppAccessToken')) {
      attempts++;
      return attempts === 1 ? json({code: 100016, message: raw}) : json({access_token: 'fresh-token', expires_in: 7200});
    }
    return json({id: 'sent-id'});
  }});
  await assert.rejects(api.sendText('players_group', 'test'), error => error.code === 100016 && !error.message.includes(raw));
  await api.sendText('players_group', 'retry after token configuration repaired');
  assert.equal(attempts, 2);
});

test('registration reminder permission failures explain URL, everyone quota and bot group-admin requirements without echoing raw responses', async () => {
  const cases = [
    [304003, 'QQ 平台限制发送该链接，请检查机器人链接权限或更换报名链接'],
    [40054010, 'QQ 平台限制发送该链接，请检查机器人链接权限或更换报名链接'],
    [304019, 'QQ 比赛群今日 @全体次数已用尽，请改为不 @全体或次日再发布'],
    [11282, 'QQ 机器人需要设为比赛群管理员，请由群主设置后再发布'],
    [40034105, 'QQ 机器人没有发布权限，请检查平台权限与群主动消息设置'],
    [999999, 'QQ 官方接口调用失败'],
  ];
  for (const key of ['code', 'err_code']) {
    for (const [code, expected] of cases) {
      const raw = `platform message ${config.secret} secret-access-token-1 /绑定+PRIVATECODE https://private.example/SECRET`;
      const f = fixture({respond: () => json({[key]: key === 'code' ? String(code) : code, message: raw})});
      await assert.rejects(f.api.sendMarkdown('players_group', '<qqbot-at-everyone />\n报名提醒'), error => {
        assert.ok(error instanceof HttpError);
        assert.equal(error.status, 502);
        assert.equal(error.code, code);
        assert.equal(error.message, `${expected}（错误码 ${code}）`);
        assert.doesNotMatch(error.message, /platform message|private-test-secret|access-token|PRIVATECODE|private\.example|SECRET/);
        return true;
      });
      assert.equal(f.calls.filter(call => call.url.endsWith('/messages')).length, 1, 'A platform rejection must not retry publication');
    }
  }
});

test('network failures, redirects, malformed responses and oversized responses remain bounded and sanitized', async () => {
  const badResponses = [
    () => { throw new Error(`network ${config.secret}`); },
    () => new Response('redirect', {status: 302, headers: {Location: 'https://other.example/credentials'}}),
    () => new Response(`bad ${config.secret}`, {status: 500}),
    () => json({message: config.secret}, 200, {'Content-Length': String(300000)}),
    () => new Response('x'.repeat(300000), {status: 200}),
  ];
  for (const respond of badResponses) {
    const f = fixture({respond});
    await assert.rejects(f.api.sendText('players_group', 'test'), error => {
      assert.equal(error instanceof HttpError, true);
      assert.equal(error.status, 502);
      assert.equal(error.message.includes(config.secret), false);
      assert.equal(error.message.includes('other.example'), false);
      return true;
    });
  }
});

test('QQ calls time out after eight seconds even if a transport does not settle', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const api = createQqApi(config, {fetchImpl: () => new Promise(() => {})});
  const pending = api.sendText('players_group', 'test');
  const rejected = assert.rejects(pending, {status: 504});
  t.mock.timers.tick(8000);
  await rejected;
});

test('invalid targets and oversized images are rejected before sending credentials or uploading', async () => {
  const f = fixture();
  await assert.rejects(f.api.sendText('https://other.example', 'test'), {status: 400});
  await assert.rejects(f.api.uploadImage('players_group', Buffer.alloc(5 * 1024 * 1024 + 1)), {status: 400});
  await assert.rejects(f.api.uploadImage('players_group', Buffer.alloc(0)), {status: 400});
  assert.throws(() => f.api.sendText('players_group', '', {msgId: 'msg'}), {status: 400});
  assert.throws(() => f.api.sendText('players_group', 'text', {msgId: 'msg', msgSeq: 0}), {status: 400});
  assert.equal(f.calls.length, 0);
});

test('QQ webhook challenge matches the official Ed25519 vector and accepts unsigned first-time validation', () => {
  const security = createQqWebhookSecurity({...config, appId: '11111111', secret: 'DG5g3B4j9X2KOErG'});
  const payload = {op: 13, d: {plain_token: 'Arq0D5A61EgUu4OxUvOp', event_ts: '1725442341'}};
  assert.deepEqual(security.challenge(payload, {'X-Bot-Appid': '11111111'}), {
    plain_token: 'Arq0D5A61EgUu4OxUvOp',
    signature: '87befc99c42c651b3aac0278e71ada338433ae26fcb24307bdc5ad38c1adc2d01bcfcadc0842edac85e85205028a1132afe09280305f13aa6909ffc2d652c706',
  });
  assert.throws(() => security.challenge(payload, {'x-bot-appid': 'other'}), {status: 403});
  assert.throws(() => security.challenge({...payload, op: 0}, {'x-bot-appid': '11111111'}), {status: 400});
  assert.throws(() => security.challenge({op: 13, d: {plain_token: 'x'.repeat(1025), event_ts: '1725442341'}}, {'x-bot-appid': '11111111'}), {status: 400});
});

test('QQ challenge cannot act as a signing oracle for forged administrator callback JSON', () => {
  const now = 1800000000000, security = createQqWebhookSecurity(config, {clock: () => now});
  const timestamp = String(now / 1000), headers = {'x-bot-appid': config.appId};
  const command = JSON.stringify({op: 0, t: 'GROUP_AT_MESSAGE_CREATE', d: {
    id: 'forged-message', group_openid: config.adminGroupId, author: {member_openid: 'admin_member'}, content: '/发布分队',
  }});
  assert.throws(() => security.challenge({op: 13, d: {event_ts: timestamp, plain_token: command}}, headers), {status: 400});
  for (const token of ['{}', '"token"', 'token\\u007b', 'token\n', '<token>', 'x'.repeat(129), '', '中文']) {
    assert.throws(() => security.challenge({op: 13, d: {event_ts: timestamp, plain_token: token}}, headers), {status: 400});
  }
  for (const eventTs of ['abcdefghij', timestamp + '0', timestamp.slice(1), timestamp + '\n', 1800000000]) {
    assert.throws(() => security.challenge({op: 13, d: {event_ts: eventTs, plain_token: 'valid_token-123'}}, headers), {status: 400});
  }
  const challenge = security.challenge({op: 13, d: {event_ts: timestamp, plain_token: 'valid_token-123'}}, headers);
  assert.equal(typeof challenge.signature, 'string');
  assert.equal(security.verify(command, {...headers, 'x-signature-timestamp': timestamp, 'x-signature-ed25519': challenge.signature}), false);
});

test('QQ webhook verifies a fixed event signature with the official example seed and rejects tampering, old timestamps and app mismatches', () => {
  const timestamp = '1725442341', now = Number(timestamp) * 1000;
  const security = createQqWebhookSecurity({...config, secret: 'naOC0ocQE3shWLAfffVLB1rhYPG7'}, {clock: () => now});
  const body = '{ "op": 0,"d": {}, "t": "GATEWAY_EVENT_NAME"}';
  const headers = {'x-bot-appid': config.appId, 'x-signature-timestamp': timestamp,
    // Fixed signature for these exact body bytes. The official challenge vector above
    // independently verifies compatibility with the platform's seed/key derivation.
    'x-signature-ed25519': '2eb9983ebb8bb209e78fd095942f58e442656656e7975d01e64f9023a84b7c964290fdd40e5500c33867ccfe9563b7e0b6bac0e1d42c13e787b304fd51f71102'};
  assert.equal(security.verify(Buffer.from(body), headers), true);
  assert.equal(security.verify(body, new Headers(headers)), true);
  assert.equal(security.verify(JSON.stringify(JSON.parse(body)), headers), false);
  assert.equal(security.verify(body.replace('0', '1'), headers), false);
  assert.equal(security.verify(body, {...headers, 'x-bot-appid': 'another-app'}), false);
  assert.equal(security.verify(body, {...headers, 'x-signature-ed25519': 'garbage'}), false);
  assert.equal(security.verify(body, {...headers, 'x-signature-timestamp': timestamp + '0'}), false);
  assert.equal(security.verify(body, {}), false);
  const expired = createQqWebhookSecurity({...config, secret: 'naOC0ocQE3shWLAfffVLB1rhYPG7'}, {clock: () => now + 300001});
  const future = createQqWebhookSecurity({...config, secret: 'naOC0ocQE3shWLAfffVLB1rhYPG7'}, {clock: () => now - 300001});
  assert.equal(expired.verify(body, headers), false);
  assert.equal(future.verify(body, headers), false);
});

test('QQ webhook checks signatures over the entire unmodified body and rejects oversized bodies', () => {
  const now = 1800000000000, timestamp = String(now / 1000), body = Buffer.from('{"op":0,"d":{"content":"/绑定+CODE"}}');
  const bytes = Buffer.from(config.secret.repeat(32).slice(0, 32));
  const privateKey = createPrivateKey({key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), bytes]), format: 'der', type: 'pkcs8'});
  const headers = {'x-bot-appid': config.appId, 'x-signature-timestamp': timestamp,
    'x-signature-ed25519': sign(null, Buffer.concat([Buffer.from(timestamp), body]), privateKey).toString('hex')};
  const security = createQqWebhookSecurity(config, {clock: () => now});
  assert.equal(security.verify(body, headers), true);
  assert.equal(security.verify(Buffer.concat([body, Buffer.from(' ')]), headers), false);
  assert.equal(security.verify(Buffer.alloc(1024 * 1024 + 1), headers), false);
});
