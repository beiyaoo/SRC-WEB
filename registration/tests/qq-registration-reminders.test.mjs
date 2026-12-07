import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createQqRegistrationReminders} from '../lib/qq-registration-reminders.mjs';
import {HttpError} from '../lib/validation.mjs';

function fixture() {
  const db = new DatabaseSync(':memory:');
  const config = {appId: 'app-one', adminGroupId: 'managers', targetGroupId: 'competition', roundId: 'round-one'};
  const actor = {uuid: 'admin-one', name: 'Admin_One'}, messages = [], calls = [];
  const source = {id: 'round-one', title: 'SRC 第十届比赛', officialUrl: 'https://signup.example.invalid/apply?round=round-one', open: true, revision: 'revision-one'};
  let now = Date.UTC(2026, 10, 19, 2), readCount = 0, failSend, failRead, sendHook;
  const clock = () => now;
  const api = {async sendMarkdown(...args) {
    calls.push(args);
    const job = db.prepare('SELECT * FROM qq_registration_reminders ORDER BY rowid DESC LIMIT 1').get();
    assert.equal(job.phase, 'sending', 'the delivery claim must be durable before invoking QQ');
    if (args[1].includes('<qqbot-at-everyone />')) assert.equal(db.prepare('SELECT COUNT(*) n FROM qq_registration_reminder_quota WHERE reminder_id=?').get(job.id).n, 1);
    if (sendHook) await sendHook();
    if (failSend) throw failSend;
  }};
  const registration = async id => { readCount++; assert.equal(id, config.roundId); if (failRead) throw failRead; return structuredClone(source); };
  let module = createQqRegistrationReminders({db, config, api, registration, clock});
  const event = (content, extra = {}) => ({groupId: config.adminGroupId, openid: 'manager-one', messageId: 'message-' + messages.length, content, ...extra});
  const reply = async value => { messages.push(value); };
  async function send(content, {event: extra = {}, as = actor} = {}) { return module.handle(event(content, extra), reply, as); }
  const last = () => db.prepare('SELECT * FROM qq_registration_reminders ORDER BY rowid DESC LIMIT 1').get();
  return {db, config, source, actor, messages, calls, api, registration, clock, event, reply, send, last,
    restart() { module = createQqRegistrationReminders({db, config, api, registration, clock}); },
    advance(amount) { now += amount; }, setNow(value) { now = value; }, reads: () => readCount,
    setSendFailure(value) { failSend = value; }, setReadFailure(value) { failRead = value; }, setSendHook(value) { sendHook = value; }};
}

test('official drafts preview the current name and canonical URL and never send before an explicit yes/no confirmation', async t => {
  const f = fixture(); t.after(() => f.db.close());
  assert.equal(await f.send('/队伍状态'), false);
  assert.equal(await f.send('/报名提醒'), true);
  const job = f.last();
  assert.match(job.id, /^[A-F0-9]{10}$/); assert.equal(job.phase, 'awaiting'); assert.equal(job.at_all, null);
  assert.equal(job.title, f.source.title); assert.equal(job.url, f.source.officialUrl); assert.equal(job.expires_at, f.clock() + 600000);
  assert.equal(f.calls.length, 0); assert.equal(f.reads(), 1);
  assert.ok(f.messages.at(-1).includes('SRC 第十届比赛现已开启报名\n报名填写链接：' + f.source.officialUrl));
  assert.ok(f.messages.at(-1).includes('/确认报名提醒 ' + job.id + ' 是'));
  assert.ok(f.messages.at(-1).includes('/确认报名提醒 ' + job.id + ' 否'));
  assert.ok(f.messages.at(-1).includes('目标比赛群：competition'));
  assert.ok(!f.messages.at(-1).includes('<qqbot-at-'));
  await f.send('/确认报名提醒 ' + job.id + ' 随便');
  assert.equal(f.calls.length, 0); assert.equal(f.last().phase, 'awaiting');
});

test('no-all confirmation sends the fixed reminder template once to the target group without borrowing a reply ID', async t => {
  const f = fixture(); t.after(() => f.db.close());
  await f.send('/报名提醒 官方'); const id = f.last().id;
  await f.send('/确认报名提醒 ' + id.toLowerCase() + ' 否');
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].length, 2); assert.equal(f.calls[0][0], 'competition');
  assert.ok(f.calls[0][1].includes('SRC 第十届比赛现已开启报名\n报名填写链接：'));
  assert.ok(!f.calls[0][1].includes('<qqbot-at-')); assert.equal(f.last().phase, 'sent'); assert.equal(f.last().at_all, 0);
  assert.equal(f.reads(), 2);
  await f.send('/确认报名提醒 ' + id + ' 是');
  assert.equal(f.calls.length, 1); assert.ok(f.messages.at(-1).includes('不会重复发送'));
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM qq_registration_reminder_quota').get().n, 0);
});

test('yes adds exactly the official all-member tag and reserves one daily quota before sending', async t => {
  const f = fixture(); t.after(() => f.db.close());
  await f.send('/报名提醒 春季报名'); const id = f.last().id;
  assert.equal(f.last().source_kind, 'official-title'); assert.equal(f.last().url, f.source.officialUrl);
  await f.send('/确认报名提醒 ' + id + ' @全体');
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0][1].split('<qqbot-at-everyone />').length - 1, 1);
  assert.equal(f.last().at_all, 1); assert.equal(f.last().phase, 'sent');
  const quota = f.db.prepare('SELECT * FROM qq_registration_reminder_quota').get();
  assert.equal(quota.day, '2026-11-19'); assert.equal(quota.reminder_id, id);
  await f.send('/报名提醒 另一个活动 https://events.example.invalid/form'); const next = f.last().id;
  await f.send('/确认报名提醒 ' + next + ' 是');
  assert.equal(f.calls.length, 1); assert.equal(f.last().phase, 'awaiting'); assert.ok(f.messages.at(-1).includes(next + ' 否'));
  await f.send('/确认报名提醒 ' + next + ' 不@全体');
  assert.equal(f.calls.length, 2); assert.ok(!f.calls.at(-1)[1].includes('<qqbot-at-everyone />'));
});

test('only the newest awaiting draft per requester and scope remains confirmable', async t => {
  const f = fixture(); t.after(() => f.db.close());
  await f.send('/报名提醒'); const first = f.last().id;
  await f.send('/报名提醒 新显示名称'); const second = f.last().id;
  assert.notEqual(first, second);
  assert.equal(f.db.prepare('SELECT phase FROM qq_registration_reminders WHERE id=?').get(first).phase, 'superseded');
  await f.send('/确认报名提醒 ' + first + ' 否'); assert.equal(f.calls.length, 0);
  await f.send('/确认报名提醒 ' + second + ' 否'); assert.equal(f.calls.length, 1);
});

test('a draft expires after ten minutes and cancellation is limited to awaiting drafts', async t => {
  const f = fixture(); t.after(() => f.db.close());
  await f.send('/报名提醒'); const expired = f.last().id;
  f.advance(600000);
  await f.send('/确认报名提醒 ' + expired + ' 是'); assert.equal(f.calls.length, 0); assert.equal(f.last().phase, 'expired');
  await f.send('/报名提醒'); const cancelled = f.last().id;
  await f.send('/取消报名提醒 ' + cancelled); assert.equal(f.last().phase, 'cancelled');
  await f.send('/确认报名提醒 ' + cancelled + ' 否'); assert.equal(f.calls.length, 0);
  await f.send('/报名提醒'); const sent = f.last().id;
  await f.send('/确认报名提醒 ' + sent + ' 否');
  await f.send('/取消报名提醒 ' + sent); assert.equal(f.last().phase, 'sent'); assert.equal(f.calls.length, 1);
});

test('draft ownership requires the same management group, QQ identity and bound website account', async t => {
  const f = fixture(); t.after(() => f.db.close());
  await f.send('/报名提醒'); const id = f.last().id;
  for (const action of ['/确认报名提醒 ' + id + ' 是', '/取消报名提醒 ' + id, '/报名提醒状态 ' + id]) {
    await f.send(action, {event: {openid: 'another-manager'}});
    await f.send(action, {as: {uuid: 'another-player', name: 'Other'}});
    await f.send(action, {event: {groupId: 'competition'}});
    assert.equal(f.last().phase, 'awaiting');
  }
  await f.send('/报名提醒', {as: null}); assert.equal(f.db.prepare('SELECT COUNT(*) n FROM qq_registration_reminders').get().n, 1);
  assert.equal(f.calls.length, 0);
  await f.send('/报名提醒', {event: {openid: 'another-manager'}, as: {uuid: 'another-player', name: 'Other'}});
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM qq_registration_reminders WHERE phase='awaiting'").get().n, 2);
});

test('pending and sent reminders survive restart without any automatic send', async t => {
  const f = fixture(); t.after(() => f.db.close());
  await f.send('/报名提醒'); const id = f.last().id;
  f.restart(); assert.equal(f.calls.length, 0);
  await f.send('/报名提醒状态'); assert.ok(f.messages.at(-1).includes(id)); assert.equal(f.calls.length, 0);
  await f.send('/确认报名提醒 ' + id + ' 否'); assert.equal(f.calls.length, 1);
  f.restart(); await f.send('/确认报名提醒 ' + id + ' 否'); assert.equal(f.calls.length, 1);
});

test('custom named activities do not rely on official open state; URL-only commands still require it', async t => {
  const f = fixture(); t.after(() => f.db.close()); f.source.open = false;
  await f.send('/报名提醒'); assert.equal(f.last(), undefined);
  await f.send('/报名提醒 https://events.example.invalid/form'); assert.equal(f.last(), undefined);
  const reads = f.reads();
  await f.send('/报名提醒 自定义 周末活动 | https://events.example.invalid/form?a=1');
  assert.equal(f.reads(), reads); assert.equal(f.last().source_kind, 'custom'); assert.equal(f.last().title, '周末活动');
  await f.send('/确认报名提醒 ' + f.last().id + ' 否'); assert.equal(f.calls.length, 1); assert.equal(f.reads(), reads);
  await f.send('/报名提醒 另一个活动 https://other.example.invalid/form');
  assert.equal(f.last().source_kind, 'custom'); assert.equal(f.reads(), reads);
  f.source.open = true;
  await f.send('/报名提醒 https://override.example.invalid/form');
  assert.equal(f.last().source_kind, 'official-url'); assert.equal(f.last().title, f.source.title); assert.equal(f.last().url, 'https://override.example.invalid/form');
});

test('official title, URL, revision or open-state changes invalidate confirmation before delivery', async t => {
  for (const mutate of [f => { f.source.title = 'Changed'; }, f => { f.source.officialUrl = 'https://signup.example.invalid/new'; }, f => { f.source.revision = 'revision-two'; }, f => { f.source.open = false; }]) {
    const f = fixture(); t.after(() => f.db.close());
    await f.send('/报名提醒'); const id = f.last().id; mutate(f);
    await f.send('/确认报名提醒 ' + id + ' 否');
    assert.equal(f.calls.length, 0); assert.equal(f.last().phase, 'stale');
  }
  const f = fixture(); t.after(() => f.db.close());
  await f.send('/报名提醒'); const id = f.last().id;
  f.setReadFailure(new HttpError(409, 'raw archive response'));
  await f.send('/确认报名提醒 ' + id + ' 否'); assert.equal(f.last().phase, 'stale'); assert.equal(f.calls.length, 0);
  assert.ok(!f.messages.at(-1).includes('raw archive'));
});

test('send failures are sanitized, cannot be retried by confirming again and retain the all-member quota', async t => {
  for (const [error, expected] of [[new Error('raw-secret-access-token'), 'unknown'], [new HttpError(504, 'raw timeout response'), 'unknown'], [new HttpError(403, 'raw platform permission data'), 'failed']]) {
    const f = fixture(); t.after(() => f.db.close()); f.setSendFailure(error);
    await f.send('/报名提醒'); const id = f.last().id;
    await f.send('/确认报名提醒 ' + id + ' 是');
    assert.equal(f.last().phase, expected); assert.equal(f.calls.length, 1);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM qq_registration_reminder_quota').get().n, 1);
    assert.ok(!f.messages.at(-1).includes('raw')); assert.ok(f.messages.at(-1).includes('核对比赛群'));
    f.restart(); f.setSendFailure(null);
    await f.send('/确认报名提醒 ' + id + ' 否'); assert.equal(f.calls.length, 1);
    await f.send('/报名提醒'); const next = f.last().id;
    assert.ok(f.messages.at(-1).includes('上一任务'));
    await f.send('/确认报名提醒 ' + next + ' 是'); assert.equal(f.calls.length, 1); assert.equal(f.last().phase, 'awaiting');
    await f.send('/确认报名提醒 ' + next + ' 否'); assert.equal(f.calls.length, 2);
  }
});

test('a persisted in-flight claim after restart cannot automatically send again', async t => {
  const f = fixture(); t.after(() => f.db.close());
  await f.send('/报名提醒'); const id = f.last().id;
  f.db.prepare("UPDATE qq_registration_reminders SET phase='sending' WHERE id=?").run(id);
  f.restart(); await f.send('/确认报名提醒 ' + id + ' 否');
  assert.equal(f.calls.length, 0); assert.equal(f.last().phase, 'sending');
});

test('concurrent confirmations claim a delivery once before an asynchronous send finishes', async t => {
  const f = fixture(); t.after(() => f.db.close());
  await f.send('/报名提醒 自定义 并发活动 | https://events.example.invalid'); const id = f.last().id;
  let release; const held = new Promise(resolve => { release = resolve; }); f.setSendHook(() => held);
  const first = f.send('/确认报名提醒 ' + id + ' 否');
  await f.send('/确认报名提醒 ' + id + ' 是');
  assert.equal(f.calls.length, 1); assert.equal(f.last().phase, 'sending');
  release(); await first; assert.equal(f.last().phase, 'sent'); assert.equal(f.calls.length, 1);
});

test('the all-member quota uses a Shanghai natural day and is shared across round and management scopes', async t => {
  const f = fixture(); t.after(() => f.db.close());
  f.setNow(Date.UTC(2026, 10, 19, 15, 59, 59));
  await f.send('/报名提醒'); await f.send('/确认报名提醒 ' + f.last().id + ' 是');
  assert.equal(f.db.prepare('SELECT day FROM qq_registration_reminder_quota').get().day, '2026-11-19');
  const otherConfig = {...f.config, adminGroupId: 'other-managers', roundId: 'other-round'};
  const other = createQqRegistrationReminders({db: f.db, config: otherConfig, api: f.api, registration: f.registration, clock: f.clock});
  const event = content => ({...f.event(content), groupId: otherConfig.adminGroupId});
  await other.handle(event('/报名提醒 自定义 另一届 | https://events.example.invalid'), f.reply, f.actor);
  const id = f.last().id;
  await other.handle(event('/确认报名提醒 ' + id + ' 是'), f.reply, f.actor);
  assert.equal(f.calls.length, 1); assert.equal(f.last().phase, 'awaiting');
  f.advance(2000);
  await other.handle(event('/确认报名提醒 ' + id + ' 是'), f.reply, f.actor);
  assert.equal(f.calls.length, 2); assert.equal(f.last().phase, 'sent');
  assert.deepEqual(f.db.prepare('SELECT day FROM qq_registration_reminder_quota ORDER BY day').all().map(row => row.day), ['2026-11-19', '2026-11-20']);
});

test('Markdown injection in titles cannot create mentions, and URL punctuation is percent encoded', async t => {
  const f = fixture(); t.after(() => f.db.close());
  const title = '<qqbot-at-everyone /> **[伪链接](https://evil.invalid)**';
  const link = "https://events.example.invalid/form(a)[b]?x='value'&y=1";
  await f.send('/报名提醒 自定义 ' + title + ' | ' + link); const id = f.last().id;
  assert.ok(!f.messages.at(-1).includes('<qqbot-at-'));
  await f.send('/确认报名提醒 ' + id + ' 否'); const body = f.calls[0][1];
  assert.ok(!body.includes('<qqbot-at-')); assert.ok(body.includes('＜qqbot'));
  assert.ok(body.includes('\\*\\*\\['));
  assert.ok(body.includes('form%28a%29%5Bb%5D')); assert.ok(body.includes('%27value%27'));
});

test('invalid and credential-bearing links and control characters cannot create a draft', async t => {
  const f = fixture(); t.after(() => f.db.close());
  for (const link of ['http://events.example.invalid', 'ftp://events.example.invalid', 'https://user:password@events.example.invalid', 'https://', 'https://events.example.invalid/' + 'a'.repeat(2050), 'https://events.example.invalid/\u0000bad']) {
    await f.send('/报名提醒 自定义 活动名 | ' + link);
    assert.equal(f.last(), undefined); assert.equal(f.calls.length, 0);
  }
  await f.send('/报名提醒 自定义 坏\u0000名字 | https://events.example.invalid'); assert.equal(f.last(), undefined);
  await f.send('/报名提醒 自定义 ' + '名'.repeat(121) + ' | https://events.example.invalid'); assert.equal(f.last(), undefined);
  f.source.title = '名'.repeat(120);
  await f.send('/报名提醒'); assert.equal(f.last().title.length, 120);
});

test('platform numeric errors use fixed friendly messages without echoing raw platform content', async t => {
  for (const [code, expected] of [[304003, '报名链接被 QQ 平台拒绝'], [40054010, '报名链接被 QQ 平台拒绝'], [304019, '额度已耗尽'], [11282, '机器人设置为目标比赛群管理员'], [40034105, '缺少群主动消息权限'], [22009, '频率限制'], [40034100, '频率限制'], [999999, 'QQ 平台拒绝或未确认']]) {
    const f = fixture(); t.after(() => f.db.close());
    const error = new HttpError(502, 'RAW_PLATFORM_SECRET'); error.code = code; f.setSendFailure(error);
    await f.send('/报名提醒'); await f.send('/确认报名提醒 ' + f.last().id + ' 否');
    assert.equal(f.last().phase, 'failed');
    const reply = f.messages.at(-1);
    assert.ok(reply.includes(expected)); assert.ok(reply.includes('错误码 ' + code)); assert.ok(!reply.includes('RAW_PLATFORM_SECRET'));
  }
  const f = fixture(); t.after(() => f.db.close());
  const error = new HttpError(502, 'RAW_PLATFORM_SECRET'); error.code = 'RAW_ACCESS_TOKEN'; f.setSendFailure(error);
  await f.send('/报名提醒'); await f.send('/确认报名提醒 ' + f.last().id + ' 否');
  assert.ok(!f.messages.at(-1).includes('RAW_'));
});

test('legacy all-member mention strings in untrusted titles and URLs remain inert in preview, status and final output', async t => {
  const f = fixture(); t.after(() => f.db.close());
  await f.send('/报名提醒 自定义 @everyone @here @all 活动 | https://events.example.invalid/@everyone?who=@here#@all');
  const id = f.last().id;
  for (const value of ['@everyone', '@here', '@all', '<qqbot-at-']) assert.ok(!f.messages.at(-1).includes(value));
  assert.ok(f.messages.at(-1).includes('＠everyone'));
  assert.ok(f.messages.at(-1).includes('%40everyone'));
  await f.send('/报名提醒状态 ' + id);
  for (const value of ['@everyone', '@here', '@all', '<qqbot-at-']) assert.ok(!f.messages.at(-1).includes(value));
  await f.send('/确认报名提醒 ' + id + ' 否');
  for (const value of ['@everyone', '@here', '@all', '<qqbot-at-']) assert.ok(!f.calls[0][1].includes(value));
  assert.ok(f.calls[0][1].includes('＠everyone'));
  assert.ok(f.calls[0][1].includes('%40everyone'));
});
