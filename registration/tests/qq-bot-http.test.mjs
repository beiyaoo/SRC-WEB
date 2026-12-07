import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash, createPrivateKey, randomBytes, randomInt, sign} from 'node:crypto';

const root = path.resolve(import.meta.dirname, '..');
const appId = '1234567890';
const secret = 'qq-http-fixture-secret';
const uuid = '70112233-4455-4677-8899-aabbccddeeff';
const bindingRoute = '/api/player/qq-binding';
const codeRoute = bindingRoute + '/code';
const webhookRoute = '/api/qq/webhook';
const digest = value => createHash('sha256').update(value).digest('hex');
const signingKey = createPrivateKey({
  key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(secret.repeat(32).slice(0, 32))]),
  format: 'der', type: 'pkcs8',
});

async function isolatedServer(t, enabled) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'src-qq-bot-http-'));
  const env = {...process.env};
  for (const name of Object.keys(env)) if (name.toUpperCase().startsWith('QQ_BOT_')) env[name] = '';
  Object.assign(env, {
    DATA_DIR: folder, HOST: '127.0.0.1', PORT: '0', COOKIE_SECURE: 'true', ADMIN_PASSWORD: '',
    TRUSTED_PROXY_IPS: '127.0.0.1', SRC_REGISTRATION_PUBLIC_URL: 'https://signup.example.invalid',
    SRC_ADMIN_CREDENTIALS_FILE: '', SRC_ACCOUNTS_BRIDGE_KEY: '', SRC_ACCOUNTS_INTERNAL_URL: '',
    SRC_MAIN_INTERNAL_URL: '', SRC_MAIN_ORIGIN: '', SRC_LIVE_INTERNAL_URL: '', SRC_SITE_BRIDGE_KEY: '',
    SRC_PLAYER_COOKIE_DOMAIN: '', QQ_BOT_ENABLED: enabled ? 'true' : 'false',
    QQ_BOT_APP_ID: '', QQ_BOT_SECRET: '', QQ_BOT_ADMIN_GROUP_ID: '', QQ_BOT_TARGET_GROUP_ID: '',
    QQ_BOT_ROUND_ID: '', QQ_BOT_ADMIN_OPENIDS: '',
  });
  if (enabled) Object.assign(env, {
    QQ_BOT_APP_ID: appId, QQ_BOT_SECRET: secret, QQ_BOT_ADMIN_GROUP_ID: 'manager-group',
    QQ_BOT_TARGET_GROUP_ID: 'competition-group', QQ_BOT_ROUND_ID: 'fixture-round', QQ_BOT_ADMIN_OPENIDS: 'manager-member',
  });
  // The real server runs unchanged; its outbound fetch is blocked before any module loads.
  const networkGuard = "globalThis.fetch=async()=>{process.stderr.write('QQ_HTTP_TEST_UNEXPECTED_OUTBOUND\\n');throw Error('Isolated test forbids outbound network');};";
  const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(networkGuard), 'server.mjs'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env,
  });
  let db, stdout = '', stderr = '';
  const sensitive = [secret], codes = [];
  child.stdout.on('data', chunk => { stdout += String(chunk); });
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  t.after(async () => {
    db?.close();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit'); child.kill(); await exited;
    }
    // Verify the absolute target before recursively deleting this test-owned temp directory.
    const target = path.resolve(folder), tempRoot = path.resolve(os.tmpdir());
    assert.equal(path.dirname(target), tempRoot);
    assert.ok(path.basename(target).startsWith('src-qq-bot-http-'));
    try {
      const logs = stdout + stderr;
      assert.ok(!logs.includes('QQ_HTTP_TEST_UNEXPECTED_OUTBOUND'), 'the HTTP integration attempted outbound networking');
      for (const value of [...sensitive, ...codes]) assert.ok(!logs.includes(value), 'sensitive authentication data appeared in server logs');
    } finally { rmSync(target, {recursive: true, force: true}); }
  });
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Isolated QQ HTTP server startup timed out')), 10000);
    const finish = value => { clearTimeout(timer); resolve(value); };
    child.once('error', () => { clearTimeout(timer); reject(Error('Could not start isolated QQ HTTP server')); });
    child.once('exit', () => { clearTimeout(timer); reject(Error('Isolated QQ HTTP server exited during startup')); });
    child.stdout.on('data', () => {
      const match = stdout.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) finish(match[0]);
    });
  });
  db = new DatabaseSync(path.join(folder, 'registration.sqlite'));
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
  const now = Date.now();
  db.prepare(`INSERT INTO players(uuid,name,verification,created_at,updated_at,email,sync_minecraft,minecraft_synced_at,minecraft_skin_checked_at)
    VALUES(?,'QQ_HTTP_Player','email',?,?,?,0,?,?)`).run(uuid, now, now, 'qq-http@example.invalid', now, now);
  const token = randomBytes(32).toString('hex'); sensitive.push(token);
  db.prepare('INSERT INTO player_sessions(token,uuid,expires) VALUES(?,?,?)').run(digest(token), uuid, now + 3600000);
  const cookie = 'src_player=' + token;
  const headers = {Cookie: cookie, Origin: origin.replace('http:', 'https:'), 'X-Forwarded-Proto': 'https'};
  async function call(route, {method = 'GET', body, requestHeaders = {}, expected = 200, raw} = {}) {
    const response = await fetch(origin + route, {
      method, headers: {...(body !== undefined || raw !== undefined ? {'Content-Type': 'application/json'} : {}), ...requestHeaders},
      ...(raw !== undefined ? {body: raw} : body !== undefined ? {body: JSON.stringify(body)} : {}),
    });
    const text = await response.text();
    assert.equal(response.status, expected, 'unexpected HTTP status for ' + method + ' ' + route);
    for (const value of sensitive) assert.ok(!text.includes(value), 'API response leaked authentication material');
    for (const value of codes) assert.ok(!text.includes(value), 'API response echoed a binding verification code');
    return {response, data: JSON.parse(text)};
  }
  function signed(raw, timestamp = String(Math.floor(Date.now() / 1000))) {
    return {'X-Bot-Appid': appId, 'X-Signature-Timestamp': timestamp,
      'X-Signature-Ed25519': sign(null, Buffer.concat([Buffer.from(timestamp), Buffer.from(raw)]), signingKey).toString('hex')};
  }
  return {db, headers, cookie, call, signed, codes};
}

test('disabled QQ HTTP integration preserves player authentication and exposes no binding code', {timeout: 20000}, async t => {
  const f = await isolatedServer(t, false);
  await f.call(bindingRoute, {expected: 401});
  await f.call(codeRoute, {method: 'POST', body: {}, requestHeaders: {...f.headers, Cookie: ''}, expected: 401});
  await f.call(bindingRoute, {method: 'DELETE', body: {}, requestHeaders: {...f.headers, Cookie: ''}, expected: 401});
  const state = await f.call(bindingRoute, {requestHeaders: f.headers});
  assert.deepEqual(state.data, {enabled: false, bound: false, groupCount: 0});
  assert.equal(state.response.headers.get('cache-control'), 'private, no-store');
  assert.equal(state.response.headers.get('vary'), 'Cookie');
  await f.call(codeRoute, {method: 'POST', body: {}, requestHeaders: f.headers, expected: 503});
  await f.call(bindingRoute, {method: 'DELETE', body: {}, requestHeaders: f.headers, expected: 503});
  await f.call(webhookRoute, {method: 'POST', body: {op: 0}, expected: 503});
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM qq_binding_codes').get().n, 0);
});

test('enabled QQ binding HTTP requires a secure same-origin player session and stores only the one-time code hash', {timeout: 20000}, async t => {
  const f = await isolatedServer(t, true);
  const noSession = {...f.headers, Cookie: ''};
  await f.call(bindingRoute, {expected: 401});
  await f.call(codeRoute, {method: 'POST', body: {}, requestHeaders: noSession, expected: 401});
  await f.call(bindingRoute, {method: 'DELETE', body: {}, requestHeaders: noSession, expected: 401});
  const initial = await f.call(bindingRoute, {requestHeaders: f.headers});
  assert.deepEqual(initial.data, {enabled: true, bound: false, groupCount: 0});
  assert.equal(initial.response.headers.get('cache-control'), 'private, no-store');
  assert.equal(initial.response.headers.get('vary'), 'Cookie');
  assert.ok(initial.response.headers.get('strict-transport-security')?.includes('max-age='));
  for (const route of [bindingRoute, codeRoute]) {
    const method = route === codeRoute ? 'POST' : 'DELETE';
    for (const requestHeaders of [
      {...f.headers, Origin: ''},
      {...f.headers, Origin: 'https://attacker.example.invalid'},
      {...f.headers, 'Sec-Fetch-Site': 'cross-site'},
      {...f.headers, 'X-Forwarded-Proto': 'http'},
      {...f.headers, Origin: f.headers.Origin.replace('https:', 'http:')},
    ]) await f.call(route, {method, body: {}, requestHeaders, expected: 403});
  }
  await f.call(codeRoute, {method: 'POST', body: {uuid: 'different-player'}, requestHeaders: f.headers, expected: 400});
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const code = Array.from({length: 10}, () => alphabet[randomInt(alphabet.length)]).join('');
  const codeHash = digest(code); f.codes.push(code);
  const issued = await f.call(codeRoute, {method: 'POST', body: {codeHash}, requestHeaders: f.headers});
  assert.equal(issued.response.headers.get('cache-control'), 'private, no-store');
  assert.equal(issued.response.headers.get('vary'), 'Cookie');
  assert.deepEqual(Object.keys(issued.data), ['expiresAt']);
  assert.ok(issued.data.expiresAt > Date.now() && issued.data.expiresAt <= Date.now() + 600000);
  const stored = f.db.prepare('SELECT * FROM qq_binding_codes WHERE app_id=? AND player_uuid=?').get(appId, uuid);
  assert.equal(stored.code_hash, digest(code));
  assert.ok(!JSON.stringify(stored).includes(code), 'binding code was stored in plaintext');
  await f.call(codeRoute, {method: 'POST', body: {codeHash}, requestHeaders: f.headers, expected: 429});
  await f.call(bindingRoute, {requestHeaders: f.headers});
  f.db.prepare('INSERT INTO qq_bindings(app_id,player_uuid,group_id,openid,bound_at) VALUES(?,?,?,?,?)')
    .run(appId, uuid, 'competition-group', 'fixture-member', Date.now());
  const bound = await f.call(bindingRoute, {requestHeaders: f.headers});
  assert.equal(bound.data.bound, true); assert.equal(bound.data.groupCount, 1);
  assert.ok(!JSON.stringify(bound.data).includes('fixture-member'), 'binding status exposed a raw QQ identity');
  await f.call(bindingRoute, {method: 'DELETE', body: {}, requestHeaders: f.headers});
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM qq_bindings').get().n, 0);
  assert.equal(f.db.prepare('SELECT expires_at FROM qq_binding_codes').get().expires_at, 0);
  const removed = await f.call(bindingRoute, {requestHeaders: f.headers});
  assert.equal(removed.data.bound, false);
});

test('QQ webhook HTTP authenticates the platform challenge and rejects forged or expired signatures before enqueue', {timeout: 20000}, async t => {
  const f = await isolatedServer(t, true);
  const challenge = {op: 13, d: {event_ts: '1700000000', plain_token: 'qq-http-fixture-plain-token'}};
  await f.call(webhookRoute, {method: 'GET', expected: 405});
  await f.call(webhookRoute, {method: 'POST', body: challenge, expected: 403});
  await f.call(webhookRoute, {method: 'POST', body: challenge, requestHeaders: {'X-Bot-Appid': '999'}, expected: 403});
  const verified = await f.call(webhookRoute, {method: 'POST', body: challenge, requestHeaders: {'X-Bot-Appid': appId}});
  assert.equal(verified.response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(verified.data, {plain_token: 'qq-http-fixture-plain-token', signature: '7fa49fd171112e337cdff992569b4da836e2f614452eec56ba54b60a97bfe0e1d50338b905acf186ad22f5c994a64d1588b4659dcb9ac8148f12895c4bd04e09'});
  await f.call(webhookRoute, {method: 'POST', body: {op: 13, d: {plain_token: 'missing-time'}}, requestHeaders: {'X-Bot-Appid': appId}, expected: 400});
  const command = JSON.stringify({op: 0, t: 'GROUP_AT_MESSAGE_CREATE', d: {
    id: 'forged-command', group_openid: 'competition-group', author: {member_openid: 'fixture-member'}, content: '/绑定+2222222222',
  }});
  await f.call(webhookRoute, {method: 'POST', raw: command, expected: 403});
  await f.call(webhookRoute, {method: 'POST', raw: command, requestHeaders: {...f.signed(command), 'X-Signature-Ed25519': '0'.repeat(128)}, expected: 403});
  await f.call(webhookRoute, {method: 'POST', raw: command + ' ', requestHeaders: f.signed(command), expected: 403});
  await f.call(webhookRoute, {method: 'POST', raw: command, requestHeaders: {...f.signed(command), 'X-Bot-Appid': '999'}, expected: 403});
  await f.call(webhookRoute, {method: 'POST', raw: command, requestHeaders: f.signed(command, String(Math.floor(Date.now() / 1000) - 600)), expected: 403});
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM qq_bot_events').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM qq_bindings').get().n, 0);
  const ordinary = JSON.stringify({op: 0, t: 'GROUP_AT_MESSAGE_CREATE', d: {
    id: 'valid-non-command', group_openid: 'competition-group', author: {member_openid: 'fixture-member'}, content: '你好机器人',
  }});
  const accepted = await f.call(webhookRoute, {method: 'POST', raw: ordinary, requestHeaders: f.signed(ordinary)});
  assert.deepEqual(accepted.data, {op: 12});
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM qq_bot_events').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM qq_bot_jobs').get().n, 0);
});
