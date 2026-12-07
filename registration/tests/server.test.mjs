import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import { randomUUID, createHash, scryptSync } from 'node:crypto';
import { countdownParts, deadlineTimestamp, registrationState } from '../public/registration-time.js';
import { DatabaseSync } from 'node:sqlite';
import { initializeDatabase } from '../lib/database.mjs';
import { clientIp } from '../lib/submission-identity.mjs';
import { createRounds } from '../lib/rounds.mjs';
import { createAvatars } from '../lib/avatars.mjs';
import { settings as seedSettings, questions as seedQuestions } from '../lib/seed.mjs';

const dir = mkdtempSync(path.join(os.tmpdir(), 'src-registration-test-'));
let child, base, cookie, form, deviceToken;
const playerCookies = new Map(), devicePlayers = new Map();
const password = 'TestAdmin!123456';
const call = async (route, method = 'GET', body, auth = true, headers = {}) => {
  const device = headers['X-SRC-Device'] ?? deviceToken;
  if (route === '/api/submissions' && method === 'POST') {
    const name = body?.answers?.mc_username || 'Test_Player';
    if (!playerCookies.has(name.toLowerCase())) {
      const local=new DatabaseSync(path.join(dir,'registration.sqlite'));const key=name.toLowerCase(),id=createHash('md5').update(key).digest('hex');
      const uuid=[id.slice(0,8),id.slice(8,12),id.slice(12,16),id.slice(16,20),id.slice(20)].join('-'),email=key+'@example.com';
      const salt='test-fixture-salt';local.prepare("INSERT OR IGNORE INTO players(uuid,name,verification,created_at,updated_at,email,password_hash) VALUES(?,?,'email',?,?,?,?)").run(uuid,name,Date.now(),Date.now(),email,salt+':'+scryptSync('PlayerTest123!',salt,64).toString('hex'));local.close();
      const logged = await fetch(base + '/api/player/login', { method: 'POST', headers: { 'Content-Type':'application/json' }, body: JSON.stringify({mode:'password',email,password:'PlayerTest123!'}) });
      assert.equal(logged.status,200);
      playerCookies.set(name.toLowerCase(), logged.headers.get('set-cookie').split(';')[0]);
    }
    devicePlayers.set(device, playerCookies.get(name.toLowerCase()));
  }
  const combinedCookie = [auth && cookie, devicePlayers.get(device)].filter(Boolean).join('; ');
  const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.10', ...(deviceToken ? { 'X-SRC-Device': deviceToken } : {}), ...(combinedCookie ? { cookie: combinedCookie } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const content = response.headers.get('content-type') || '';
  const data = content.includes('json') ? await response.json() : await response.text();
  if (data.deviceToken) deviceToken = data.deviceToken;
  return { status: response.status, data, headers: response.headers };
};
const validAnswers = (name = 'Test_Player') => Object.fromEntries(form.questions.map(q => [q.id, q.id === 'mc_username' ? name : q.id === 'contact_email' ? '123456@qq.com' : ['text', 'textarea'].includes(q.type) ? '测试内容' : q.type === 'rating' ? 0 : q.type === 'radio' ? q.options[0] : q.options.slice(0, q.minSelections || 1)]));

before(async () => {
  child = spawn(process.execPath, ['--import', './tests/profile-fixture.mjs', 'server.mjs'], { env: { ...process.env, DATA_DIR: dir, PORT: '0', HOST: '127.0.0.1', ADMIN_PASSWORD: '', TRUSTED_PROXY_IPS: '127.0.0.1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server startup timeout')), 15000);
    child.once('error', reject); child.stdout.on('data', data => { const match = data.toString().match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
    child.once('exit', code => reject(new Error(`Server exited: ${code}`)));
  });
});
after(async () => { if (child && child.exitCode === null) { child.kill(); await once(child, 'exit'); } rmSync(dir, { recursive: true, force: true }); });

test('public questionnaire preserves all reference questions plus QQ contact and protects admin endpoints', async () => {
  const result = await call('/api/form'); assert.equal(result.status, 200); form = result.data;
  assert.equal(form.questions.length, 15); assert.equal(form.questions.find(q => q.id === 'agreement').minSelections, 5);
  assert.equal((await call('/api/admin/submissions', 'GET', undefined, false)).status, 401);
  assert.equal((await call('/api/admin/export', 'GET', undefined, false)).status, 401);
  assert.equal((await call('/data/registration.sqlite', 'GET', undefined, false)).status, 404);
  assert.equal((await call('/')).status, 200);
});
test('first-run administrator setup, secure cookies and origin enforcement', async () => {
  assert.equal((await call('/api/auth/setup', 'POST', { password: 'short' })).status, 400);
  assert.equal((await call('/api/auth/setup', 'POST', { password }, false, { Origin: 'https://evil.example' })).status, 403);
  const result = await call('/api/auth/setup', 'POST', { password }); assert.equal(result.status, 200);
  cookie = result.headers.get('set-cookie').split(';')[0]; assert.match(result.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal((await call('/api/auth/setup', 'POST', { password })).status, 409);
  assert.equal((await call('/api/auth/session')).data.authenticated, true);
  assert.equal((await call('/api/auth/login', 'POST', { password: 'incorrect' }, false)).status, 401);
});
let firstId;
test('server validates required fields, choice membership, ratings and agreements', async () => {
  const invalid = validAnswers(); invalid.pvp = 11; invalid.events = ['不存在的活动']; invalid.agreement = [form.questions.at(-1).options[0]];
  const result = await call('/api/submissions', 'POST', { answers: invalid, revision: form.revision, requestKey: randomUUID() }, false);
  assert.equal(result.status, 400); assert.ok(result.data.fields.pvp); assert.ok(result.data.fields.events); assert.ok(result.data.fields.agreement);
  assert.equal((await call('/api/submissions', 'POST', { answers: {}, revision: form.revision, requestKey: randomUUID() }, false)).status, 400);
});
test('submission is persistent and idempotent; duplicate MC account names are case insensitive', async () => {
  const payload = { answers: validAnswers(), revision: form.revision, requestKey: randomUUID() };
  const first = await call('/api/submissions', 'POST', payload, false); assert.equal(first.status, 201); firstId = first.data.id;
  const repeat = await call('/api/submissions', 'POST', payload, false); assert.equal(repeat.status, 200); assert.equal(repeat.data.id, firstId);
  payload.requestKey = randomUUID(); payload.answers.mc_username = 'test_player';
  assert.equal((await call('/api/submissions', 'POST', payload, false)).status, 409);
  const rows = (await call('/api/admin/submissions')).data; assert.equal(rows.total, 1); assert.equal(rows.items[0].answers.pvp, 0);
});
test('admin search, review, status filters and CSV export preserve answers safely', async () => {
  const detail = (await call(`/api/admin/submissions/${firstId}`)).data;
  assert.equal(detail.questions.length, 15);
  assert.equal((await call(`/api/admin/submissions/${firstId}`, 'PATCH', { status: 'approved', notes: '=HYPERLINK("evil")', updatedAt: detail.updatedAt })).status, 200);
  assert.equal((await call(`/api/admin/submissions/${firstId}`, 'PATCH', { status: 'rejected', notes: '', updatedAt: detail.updatedAt })).status, 409);
  assert.equal((await call('/api/admin/submissions?status=approved&search=TEST')).data.total, 1);
  assert.equal((await call('/api/admin/submissions?search=%25')).data.total, 0);
  assert.equal((await call('/api/admin/submissions?status=pending')).data.total, 0);
  assert.equal((await call('/api/admin/submissions?event=' + encodeURIComponent('SRC B7（10.4）'))).data.total, 1);
  const csv = await call('/api/admin/export'); assert.equal(csv.status, 200); assert.match(csv.data, /'＝|"'=HYPERLINK/); assert.match(csv.data, /Test_Player/);
  assert.equal((await call('/api/admin/stats')).data.approved, 1);
});
test('different player accounts can register on the same device and IP; duplicate names still fail', async () => {
  const payload = name => ({ answers: validAnswers(name), revision: form.revision, requestKey: randomUUID() });
  const one = await call('/api/submissions', 'POST', payload('Another_Player'), false);
  assert.equal(one.status, 201);
  assert.equal((await call('/api/submissions', 'POST', payload('ANOTHER_PLAYER'), false)).status, 409);
  await call(`/api/admin/submissions/${one.data.id}`, 'DELETE');
  const response = await call('/api/submissions', 'POST', { ...payload('Test_Player'), debugMode: true }, false);
  assert.equal(response.status,409,'a public request cannot enable Debug');
});

test('admin comparison table and selected-column export share filters and require administrator access',async()=>{
  assert.equal((await call('/api/admin/comparison','GET',undefined,false)).status,401);
  assert.equal((await call('/api/admin/export?view=comparison','GET',undefined,false)).status,401);
  const table=await call('/api/admin/comparison?search=TEST&sort=q:pvp&direction=asc&pageSize=15');
  assert.equal(table.status,200);assert.equal(table.data.total,1);assert.equal(table.data.items[0].answers.pvp,0);
  assert.ok(table.data.columns.some(c=>c.id==='q:contact_email'));assert.equal(table.data.sort,'q:pvp');
  const csv=await call('/api/admin/export?view=comparison&search=TEST&column=player&column=q:pvp&column=notes&page=99');
  assert.equal(csv.status,200);assert.match(csv.data,/Test_Player/);assert.match(csv.data,/"0"/);assert.match(csv.data,/"'=HYPERLINK/);
  assert.doesNotMatch(csv.data,/@qq\.com/);assert.equal(csv.data.trim().split('\r\n').length,2);
  assert.equal((await call('/api/admin/export?view=comparison&column=not_a_column')).status,400);
  assert.equal((await call('/api/admin/comparison?search=does_not_exist')).data.total,0);
});

test('question changes are versioned, historical snapshots survive, stale forms are rejected', async () => {
  const modified = structuredClone(form); modified.questions.find(q => q.id === 'message').title = '新的留言题';
  const saved = await call('/api/admin/form', 'PUT', modified); assert.equal(saved.status, 200); assert.equal(saved.data.revision, form.revision + 1);
  assert.equal((await call('/api/admin/form', 'PUT', modified)).status, 409);
  assert.equal((await call(`/api/admin/submissions/${firstId}`)).data.questions.find(q => q.id === 'message').title, '我想对管理组说的');
  assert.equal((await call('/api/submissions', 'POST', { answers: validAnswers('Second_Player'), revision: form.revision, requestKey: randomUUID() }, false)).status, 409);
  form = saved.data;
  const broken = structuredClone(form); broken.questions = broken.questions.filter(q => q.id !== 'mc_username'); assert.equal((await call('/api/admin/form', 'PUT', broken)).status, 400);
  const badUrl = structuredClone(form); badUrl.settings.homeUrl = 'javascript:alert(1)'; assert.equal((await call('/api/admin/form', 'PUT', badUrl)).status, 400);
});
test('closing registration blocks new submissions and deleting allows reapplication', async () => {
  const detail = (await call(`/api/admin/submissions/${firstId}`)).data;
  await call(`/api/admin/submissions/${firstId}`, 'PATCH', { status: 'pending', notes: detail.notes, updatedAt: detail.updatedAt });
  form.settings.open = false; form = (await call('/api/admin/form', 'PUT', form)).data;
  assert.equal((await call('/api/submissions', 'POST', { answers: validAnswers('Second_Player'), revision: form.revision, requestKey: randomUUID() }, false)).status, 403);
  form.settings.open = true; form = (await call('/api/admin/form', 'PUT', form)).data;
  assert.equal((await call(`/api/admin/submissions/${firstId}`, 'DELETE')).status, 200);
  assert.equal((await call('/api/admin/stats')).data.total, 0);
  assert.equal((await call('/api/submissions', 'POST', { answers: validAnswers(), revision: form.revision, requestKey: randomUUID() }, false)).status, 201);
});
test('deadline parsing uses Beijing time, rejects impossible dates and handles the exact boundary', () => {
  assert.equal(deadlineTimestamp('2026-10-03T19:30'), Date.parse('2026-10-03T11:30:00Z'));
  assert.ok(Number.isNaN(deadlineTimestamp('2026-02-30T19:30')));
  assert.ok(Number.isNaN(deadlineTimestamp('2026-10-03T25:30')));
  assert.equal(deadlineTimestamp(''), null);
  const deadline = deadlineTimestamp('2026-10-03T19:30');
  assert.deepEqual(countdownParts(deadline, deadline - 93784000), [1, 2, 3, 4]);
  assert.deepEqual(countdownParts(deadline, deadline + 1000), [0, 0, 0, 0]);
  assert.equal(registrationState({ open: true, registrationDeadline: '2026-10-03T19:30' }, deadline - 1).open, true);
  assert.equal(registrationState({ open: true, registrationDeadline: '2026-10-03T19:30' }, deadline).open, false);
});
test('deadline settings persist and the server rejects submissions after expiry', async () => {
  const invalid = structuredClone(form); invalid.settings.registrationDeadline = '2026-02-30T19:30';
  assert.equal((await call('/api/admin/form', 'PUT', invalid)).status, 400);
  form.settings.registrationDeadline = new Date(Date.now() + 86400000 + 8 * 3600000).toISOString().slice(0, 16);
  form = (await call('/api/admin/form', 'PUT', form)).data;
  const publicForm = (await call('/api/form')).data;
  assert.equal(publicForm.settings.registrationDeadline, form.settings.registrationDeadline);
  assert.ok(Math.abs(publicForm.serverNow - Date.now()) < 5000);
  const freshBefore = (await call('/api/form', 'GET', undefined, false, { 'X-SRC-Device': '' })).data.deviceToken;
  assert.equal((await call('/api/submissions', 'POST', { answers: validAnswers('Before_Deadline'), revision: form.revision, requestKey: randomUUID() }, false, { 'X-SRC-Device': freshBefore, 'X-Forwarded-For': '203.0.113.21' })).status, 201);
  form.settings.registrationDeadline = '2020-01-01T00:00';
  form = (await call('/api/admin/form', 'PUT', form)).data;
  const rejected = await call('/api/submissions', 'POST', { answers: validAnswers('After_Deadline'), revision: form.revision, requestKey: randomUUID() }, false);
  assert.equal(rejected.status, 403); assert.match(rejected.data.error, /截止/);
  form.settings.registrationDeadline = '';
  form = (await call('/api/admin/form', 'PUT', form)).data;
  const freshAfter = (await call('/api/form', 'GET', undefined, false, { 'X-SRC-Device': '' })).data.deviceToken;
  assert.equal((await call('/api/submissions', 'POST', { answers: validAnswers('After_Deadline'), revision: form.revision, requestKey: randomUUID() }, false, { 'X-SRC-Device': freshAfter, 'X-Forwarded-For': '203.0.113.22' })).status, 201);
});
test('Debug bypasses account duplicate limits, keeps retries idempotent, and restores limits when disabled', async () => {
  assert.equal((await call('/api/admin/form', 'PUT', { ...form, settings: { ...form.settings, debugMode: true } }, false)).status, 401);
  form.settings.debugMode = true; form = (await call('/api/admin/form', 'PUT', form)).data;
  const payload = { answers: validAnswers('Test_Player'), revision: form.revision, requestKey: randomUUID() };
  const first = await call('/api/submissions', 'POST', payload, false); assert.equal(first.status, 201);
  const retry = await call('/api/submissions', 'POST', payload, false); assert.equal(retry.status, 200); assert.equal(retry.data.id, first.data.id);
  const second = await call('/api/submissions', 'POST', { ...payload, requestKey: randomUUID() }, false); assert.equal(second.status, 201);
  assert.equal((await call(`/api/admin/submissions/${second.data.id}`)).data.isDebug, true);
  form.settings.open = false; form = (await call('/api/admin/form', 'PUT', form)).data;
  assert.equal((await call('/api/submissions', 'POST', { ...payload, revision: form.revision, requestKey: randomUUID() }, false)).status, 403);
  form.settings.open = true; form.settings.debugMode = false; form = (await call('/api/admin/form', 'PUT', form)).data;
  assert.equal((await call('/api/submissions', 'POST', { ...payload, revision: form.revision, requestKey: randomUUID() }, false)).status, 409);
});
test('IP identity ignores untrusted forwarded headers and handles trusted proxy chains', () => {
  const request = { socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: { 'x-forwarded-for': '203.0.113.77' } };
  assert.equal(clientIp(request), '127.0.0.1');
  assert.equal(clientIp(request, new Set(['127.0.0.1'])), '203.0.113.77');
  request.headers['x-forwarded-for'] = '198.51.100.1, 203.0.113.77';
  assert.equal(clientIp(request, new Set(['127.0.0.1'])), '203.0.113.77');
  request.headers['x-forwarded-for'] = 'invalid';
  assert.equal(clientIp(request, new Set(['127.0.0.1'])), '127.0.0.1');
});
test('migration preserves legacy submissions and creates a backup before lifting the global player constraint', () => {
  const migrationDir = mkdtempSync(path.join(os.tmpdir(), 'src-migration-'));
  const legacy = new DatabaseSync(path.join(migrationDir, 'old.sqlite'));
  try {
    legacy.exec(`CREATE TABLE submissions (id TEXT PRIMARY KEY, player TEXT NOT NULL COLLATE NOCASE UNIQUE, status TEXT NOT NULL DEFAULT 'pending', notes TEXT NOT NULL DEFAULT '', answers TEXT NOT NULL, snapshot TEXT NOT NULL, revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, request_key TEXT NOT NULL UNIQUE)`);
    legacy.prepare('INSERT INTO submissions VALUES(?,?,?,?,?,?,?,?,?,?)').run('SRC-OLD', 'Old_Player', 'approved', '保留管理备注', '{"mc_username":"Old_Player"}', '[]', 7, '2026-09-01', '2026-09-02', 'old-request');
    initializeDatabase(legacy, migrationDir);
    const record = legacy.prepare('SELECT * FROM submissions').get();
    assert.equal(record.id, 'SRC-OLD'); assert.equal(record.notes, '保留管理备注'); assert.equal(record.revision, 7); assert.equal(record.status, 'approved');
    assert.equal(record.device_hash, null); assert.equal(record.ip_hash, null); assert.equal(record.is_debug, 0);
    assert.equal(readdirSync(migrationDir).filter(name => name.startsWith('backup-before')).length, 1);
    legacy.prepare('INSERT INTO submissions(id,player,answers,snapshot,revision,created_at,updated_at,request_key,is_debug) VALUES(?,?,?,?,?,?,?,?,?)').run('SRC-DEBUG', 'Old_Player', '{}', '[]', 8, '2026-09-03', '2026-09-03', 'debug-request', 1);
    initializeDatabase(legacy, migrationDir);
    assert.equal(legacy.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 2);
    assert.equal(readdirSync(migrationDir).filter(name => name.startsWith('backup-before')).length, 1);
  } finally { legacy.close(); rmSync(migrationDir, { recursive: true, force: true }); }
});
test('schedule edits preserve historical choice labels and validate dates', async () => {
  const original = structuredClone(form.settings.events);
  const add = { name: 'SRC Test', subtitle: '测试赛', date: '2027-03-10T19:30' };
  form.settings.events.push(add);
  let saved = await call('/api/admin/form', 'PUT', form); assert.equal(saved.status, 200); form = saved.data;
  for (const id of ['events', 'priority']) assert.ok(!form.questions.find(q => q.id === id).options.includes('SRC Test（3.10）'));
  form.settings.events = original;
  saved = await call('/api/admin/form', 'PUT', form); assert.equal(saved.status, 200); form = saved.data;
  for (const id of ['events', 'priority']) assert.ok(!form.questions.find(q => q.id === id).options.includes('SRC Test（3.10）'));
  const invalid = structuredClone(form); invalid.settings.events[0].date = '2027-02-30T12:30';
  assert.equal((await call('/api/admin/form', 'PUT', invalid)).status, 400);
  invalid.settings.events = []; assert.equal((await call('/api/admin/form', 'PUT', invalid)).status, 400);
  invalid.settings.events = Array.from({ length: 21 }, (_, i) => ({ ...add, name: `Test ${i}` }));
  assert.equal((await call('/api/admin/form', 'PUT', invalid)).status, 400);
});

test('ID lookup protects private answers and editing updates the same row with re-review and retry safety', async () => {
  devicePlayers.set(deviceToken, playerCookies.get('after_deadline')); 
  const ownerDevice = deviceToken;
  const lookup = await call('/api/submissions/lookup?player=after_deadline', 'GET', undefined, false);
  assert.equal(lookup.status, 200); assert.equal(lookup.data.canEdit, true); assert.equal(lookup.data.answers, undefined);
  const id = lookup.data.submissionId;
  const detail = (await call(`/api/admin/submissions/${id}`)).data;
  await call(`/api/admin/submissions/${id}`, 'PATCH', { status: 'approved', notes: '保留的内部备注', updatedAt: detail.updatedAt });
  const old = (await call(`/api/submissions/${id}`, 'GET', undefined, false)).data;
  assert.equal(old.notes, undefined); assert.equal(old.player, 'After_Deadline');
  await call('/api/form', 'GET', undefined, false, { 'X-SRC-Device': '' });
  const stranger = await call('/api/submissions/lookup?player=AFTER_DEADLINE', 'GET', undefined, false);
  assert.equal(stranger.data.exists, true); assert.equal(stranger.data.canEdit, false); assert.equal(stranger.data.submissionId, undefined);
  assert.equal((await call(`/api/submissions/${id}`, 'GET', undefined, false)).status, 403);
  const payload = { answers: { ...old.answers, message: '修改后的留言', pvp: 0 }, revision: form.revision, roundId: form.round.id, updatedAt: old.updatedAt, requestKey: randomUUID() };
  assert.equal((await call(`/api/submissions/${id}`, 'PATCH', payload, false)).status, 403);
  assert.equal((await call(`/api/submissions/${id}`)).status, 200, 'a logged-in administrator can access the edit flow');
  deviceToken = ownerDevice;
  const renamed = { ...payload, answers: { ...payload.answers, mc_username: 'Someone_Else' } };
  assert.equal((await call(`/api/submissions/${id}`, 'PATCH', renamed, false)).status, 400);
  const beforeCount = (await call('/api/admin/stats')).data.total;
  const saved = await call(`/api/submissions/${id}`, 'PATCH', payload, false); assert.equal(saved.status, 200); assert.equal(saved.data.id, id);
  assert.equal((await call(`/api/submissions/${id}`, 'PATCH', payload, false)).status, 200, 'a network retry does not add another edit');
  assert.equal((await call(`/api/submissions/${id}`, 'PATCH', { ...payload, requestKey: randomUUID() }, false)).status, 409, 'stale edits cannot overwrite newer answers');
  const updated = (await call(`/api/admin/submissions/${id}`)).data;
  assert.equal(updated.status, 'pending'); assert.equal(updated.notes, '保留的内部备注'); assert.equal(updated.answers.message, '修改后的留言'); assert.equal(updated.answers.pvp, 0);
  assert.equal((await call('/api/admin/stats')).data.total, beforeCount);
  const stored = new DatabaseSync(path.join(dir, 'registration.sqlite'), { readOnly: true });
  try { assert.equal(stored.prepare('SELECT COUNT(*) AS count FROM submission_edits WHERE submission_id=?').get(id).count, 1); } finally { stored.close(); }
});

test('closed editions keep records visible and allow independent new editions', async () => {
  const before=structuredClone(form), rows=(await call('/api/admin/submissions')).data.items;
  form.settings.open=false;form=(await call('/api/admin/form','PUT',form)).data;
  assert.equal(form.round.archived,false);
  assert.equal((await call('/api/admin/rounds')).data.items.length,1);
  assert.equal((await call('/api/admin/stats')).data.total,rows.length);
  assert.equal((await call('/api/submissions/'+rows[0].id)).status,200);
  const created=await call('/api/admin/rounds','POST',{title:'SRC B8',sourceRoundId:form.round.id});
  assert.equal(created.status,201);assert.notEqual(created.data.round.id,form.round.id);
  assert.equal(created.data.settings.open,false);assert.deepEqual(created.data.settings.events,[]);
  assert.equal((await call('/api/admin/form')).data.round.id,before.round.id);
  assert.equal((await call('/api/admin/submissions?round='+created.data.round.id)).data.total,0);
  form.settings.open=true;form=(await call('/api/admin/form','PUT',form)).data;
});

test('round migration keeps original rows, runs once, and automatically archives after deadline and review', () => {
  const migrationDir = mkdtempSync(path.join(os.tmpdir(), 'src-round-migration-')), legacy = new DatabaseSync(path.join(migrationDir, 'old.sqlite'));
  try {
    initializeDatabase(legacy, migrationDir);
    legacy.prepare('INSERT INTO schema_config VALUES(1,7,?)').run(JSON.stringify({ settings: { ...seedSettings, registrationDeadline: '2020-01-01T00:00' }, questions: seedQuestions }));
    legacy.prepare('INSERT INTO submissions(id,player,status,notes,answers,snapshot,revision,created_at,updated_at,request_key) VALUES(?,?,?,?,?,?,?,?,?,?)').run('SRC-OLD', 'Old_Player', 'waitlist', '保留备注', '{"mc_username":"Old_Player"}', '[]', 7, '2026-09-01', '2026-09-02', 'request');
    const service = createRounds(legacy, migrationDir), round = service.current();
    const row = legacy.prepare('SELECT * FROM submissions').get(); assert.equal(row.round_id, round.id); assert.equal(row.notes, '保留备注'); assert.equal(row.revision, 7);
    assert.equal(service.archiveIfReady(), false);
    assert.equal(createRounds(legacy, migrationDir).current().id, round.id);
    assert.equal(readdirSync(migrationDir).filter(name => name.startsWith('backup-before-rounds')).length, 1);
    legacy.exec("UPDATE submissions SET status='approved'");
    assert.equal(service.archiveIfReady(), true); assert.equal(service.archiveIfReady(), false);
    assert.equal(JSON.parse(service.current().form_snapshot).revision, 7);
    assert.equal(legacy.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 1);
  } finally { legacy.close(); rmSync(migrationDir, { recursive: true, force: true }); }
});

test('avatars use a fixed provider, cache and coalesce requests, and fall back on malformed images', async () => {
  const fallback = Buffer.from('fallback'), png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), Buffer.alloc(16)]);
  let calls = 0;
  const service = createAvatars(fallback, async url => { calls++; assert.equal(url, 'https://minotar.net/helm/Notch/64.png'); return new Response(png, { headers: { 'Content-Type': 'image/png' } }); });
  const results = await Promise.all([service.load('Notch'), service.load('notch')]);
  assert.equal(calls, 1); assert.equal(results[0].fallback, false); assert.deepEqual(results[1].bytes, png);
  await service.load('NOTCH'); assert.equal(calls, 1);
  let active = 0, maximum = 0;
  const queued = createAvatars(fallback, async () => { active++; maximum = Math.max(maximum, active); await new Promise(resolve => setTimeout(resolve, 5)); active--; return new Response(png, { headers: { 'Content-Type': 'image/png' } }); });
  const images = await Promise.all(Array.from({ length: 15 }, (_, i) => queued.load(`Player_${i}`)));
  assert.equal(maximum, 4); assert.ok(images.every(result => !result.fallback), 'a full page of avatars is queued rather than discarded');
  for (const bad of [new Response('<html>no image</html>', { headers: { 'Content-Type': 'image/png' } }), new Response(Buffer.alloc(131073), { headers: { 'Content-Type': 'image/png' } })]) {
    const result = await createAvatars(fallback, async () => bad).load('Notch'); assert.equal(result.fallback, true); assert.equal(result.bytes, fallback);
  }
  assert.equal((await call('/api/admin/avatars/Notch.png', 'GET', undefined, false)).status, 401);
});

test('password change revokes all existing sessions and login accepts new password', async () => {
  const nextPassword = 'AnotherSecret!123';
  assert.equal((await call('/api/admin/password', 'PUT', { currentPassword: password, password: nextPassword })).status, 200);
  assert.equal((await call('/api/admin/submissions')).status, 401);
  const login = await call('/api/auth/login', 'POST', { password: nextPassword }, false); assert.equal(login.status, 200); cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('/api/auth/logout', 'POST', {})).status, 200);
  assert.equal((await call('/api/auth/session')).data.authenticated, false);
});


test('player HTTP login supports cross-device edits, logout, fixed identity and separate admin roles', async () => {
  const request = async (route, method = 'GET', data, token = '') => {
    const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { cookie: token } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}) });
    return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  assert.equal((await request('/api/player/session')).data.player, null);
  assert.equal((await request('/api/submissions', 'POST', { requestKey: randomUUID(), answers: validAnswers(), revision: form.revision })).status,401);
  assert.equal((await request('/api/player/lookup','POST',{name:'Missing_Player'})).status,404);
  assert.equal((await request('/api/player/lookup','POST',{name:'Fail_Player'})).status,503);
  assert.equal((await request('/api/player/login','POST',{uuid:'fake',name:'After_Deadline'})).status,400);
  const preview = await request('/api/player/lookup','POST',{name:'After_Deadline'});
  assert.equal(preview.data.player.name,'After_Deadline');
  const logged = await request('/api/player/login','POST',{mode:'password',email:'after_deadline@example.com',password:'PlayerTest123!'});
  assert.equal(logged.status,200);
  assert.equal((await request('/api/player/session','GET',null,logged.cookie)).data.player.name,'After_Deadline');
  assert.equal((await request('/api/auth/session','GET',null,logged.cookie)).data.authenticated,false);
  assert.equal((await request('/api/admin/submissions','GET',null,logged.cookie)).status,401);
  assert.equal((await request('/api/player/login','POST',{confirmation:preview.data.confirmation})).status,400);
  const row = await request('/api/submissions/lookup?player=After_Deadline','GET',null,logged.cookie);
  assert.equal(row.data.canEdit,true,'new browser with the same player login can edit');
  const record = await request('/api/submissions/'+row.data.submissionId,'GET',null,logged.cookie);
  assert.equal(record.status,200); assert.equal(record.data.notes,undefined);
  const patch = { answers: {...record.data.answers, message:'跨设备修改'}, revision:form.revision, roundId:form.round.id, updatedAt:record.data.updatedAt, requestKey:randomUUID() };
  assert.equal((await request('/api/submissions/'+row.data.submissionId,'PATCH',patch,logged.cookie)).status,200);
  assert.equal((await request('/api/submissions','POST',{answers:validAnswers('Other_Player'),revision:form.revision,roundId:form.round.id,requestKey:randomUUID()},logged.cookie)).status,400);
  await request('/api/player/logout','POST',{},logged.cookie);
  assert.equal((await request('/api/player/session','GET',null,logged.cookie)).data.player,null);
  assert.equal((await request('/api/submissions/'+row.data.submissionId,'GET',null,logged.cookie)).status,403);
});

test('confirmation window is validated, locked once an invitation is sent, and released after it expires', async () => {
   
  const login=await call('/api/auth/login','POST',{password:'AnotherSecret!123'},false);
  assert.equal(login.status,200);cookie=login.headers.get('set-cookie').split(';')[0];
  const roundsInfo=await call('/api/admin/rounds');
  const round=(roundsInfo.data.current||roundsInfo.data.items[0]).id, q='?round='+encodeURIComponent(round);
  const readForm=async()=>(await call('/api/admin/form'+q)).data;
   
  const putSettings=async mutate=>{const current=await readForm();current.settings.open=false;current.settings.registrationControl='closed';mutate(current);return call('/api/admin/form'+q,'PUT',current);};
  const initial=await readForm();
  assert.equal(initial.settings.confirmHours,24);
  assert.equal(initial.confirmWindowLocked,false);
  assert.equal((await putSettings(()=>{})).status,200);
  for (const invalid of [0,169,2.5,'abc']) {
    assert.equal((await putSettings(current=>{current.settings.confirmHours=invalid;})).status,400,'confirmation window rejects '+invalid);
  }
  assert.equal((await putSettings(current=>{current.settings.confirmHours=5;})).status,200);
  assert.equal((await readForm()).settings.confirmHours,5);
   
  const player='Window_Player',key='WINDOW-'+randomUUID().replaceAll('-','').slice(0,12).toUpperCase(),now=new Date().toISOString();
  const answers=Object.fromEntries(initial.questions.filter(item=>item.enabled).map(item=>[item.id,item.id==='mc_username'?player:item.id==='contact_email'?'123456@qq.com':item.type==='checkbox'?item.options.slice(0,item.minSelections||1):item.type==='radio'?item.options[0]:item.type==='rating'?0:'测试内容']));
  const local=new DatabaseSync(path.join(dir,'registration.sqlite'));
  local.prepare('INSERT INTO submissions(id,player,answers,snapshot,revision,created_at,updated_at,request_key,round_id) VALUES(?,?,?,?,?,?,?,?,?)').run(key,player,JSON.stringify(answers),JSON.stringify(initial.questions),initial.revision,now,now,randomUUID(),round);
  local.prepare("INSERT INTO offers(id,submission_id,kind,role,team,email,token_hash,state,active,created_at,sent_at,deadline,event_title,event_date) VALUES(?,?,'invite','member','红队','123456@qq.com',?,'sent',1,?,?,?,?,?)").run('offer-window',key,'window-hash',Date.now(),Date.now(),Date.now()+5*3600000,'SRC B8','2026-10-04T19:30');
  local.close();
  const locked=await readForm();
  assert.equal(locked.confirmWindowLocked,true);
  const blocked=await putSettings(current=>{current.settings.confirmHours=9;});
  assert.equal(blocked.status,409);assert.match(blocked.data.error,/确认时限/);
  assert.equal((await putSettings(current=>{current.settings.confirmHours=5;})).status,200);
   
  const cleanup=new DatabaseSync(path.join(dir,'registration.sqlite'));
  cleanup.prepare("UPDATE offers SET state='expired',deadline=0 WHERE id='offer-window'").run();
  cleanup.close();
  assert.equal((await readForm()).confirmWindowLocked,false);
  assert.equal((await putSettings(current=>{current.settings.confirmHours=9;})).status,200);
  assert.equal((await readForm()).settings.confirmHours,9);
  const tidy=new DatabaseSync(path.join(dir,'registration.sqlite'));
  tidy.prepare("DELETE FROM offers WHERE id='offer-window'").run();
  tidy.prepare('DELETE FROM submissions WHERE id=?').run(key);
  tidy.close();
  const restored=await putSettings(current=>{current.settings.confirmHours=24;current.settings.open=initial.settings.open;current.settings.registrationControl=initial.settings.registrationControl;});
  assert.equal(restored.status,200);
  assert.equal((await readForm()).settings.confirmHours,24);
});
