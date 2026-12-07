import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { passwordHash } from '../lib/passwords.mjs';

test('carryover HTTP requires an administrator, protects origins and owners, and imports drafts without sending invitations', { timeout: 30000 }, async t => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'src-carryover-http-'));
  const password = 'Carryover-Isolated-Test-123';
  const child = spawn(process.execPath, ['server.mjs'], { cwd: path.resolve(import.meta.dirname, '..'), windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DATA_DIR: folder, HOST: '127.0.0.1', PORT: '0', COOKIE_SECURE: 'false',
      ADMIN_PASSWORD: password, SRC_ADMIN_CREDENTIALS_FILE: '', SRC_ACCOUNTS_BRIDGE_KEY: '', SRC_ACCOUNTS_INTERNAL_URL: '',
      SRC_MAIN_INTERNAL_URL: '', SRC_PLAYER_COOKIE_DOMAIN: '' } });
  let db;
  t.after(async () => {
    db?.close();
    if (child.exitCode === null) { child.kill(); await once(child, 'exit'); }
    assert.equal(path.dirname(path.resolve(folder)), path.resolve(os.tmpdir()));
    rmSync(folder, { recursive: true, force: true });
  });
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Isolated server startup timed out')), 10000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', () => { clearTimeout(timer); reject(Error('Isolated server exited')); });
    child.stdout.on('data', data => { const match = String(data).match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
  });
  db = new DatabaseSync(path.join(folder, 'registration.sqlite')); db.exec('PRAGMA foreign_keys=ON');
  const source = db.prepare('SELECT * FROM rounds LIMIT 1').get(), target = 'carryover-target';
  const base = JSON.parse(source.form_data);
  const form = (title, offset) => ({ ...base, settings: { ...base.settings, title, open: false, registrationControl: 'closed', confirmHours: 12,
    events: [{ name: title, date: new Date(Date.now() + offset).toISOString().slice(0, 16) }] } });
  db.prepare('UPDATE rounds SET title=?,form_data=?,created_at=? WHERE id=?').run('Previous Edition', JSON.stringify(form('Previous Edition', -86400000)), '2026-01-01T00:00:00Z', source.id);
  db.prepare('INSERT INTO rounds(id,title,created_at,form_data) VALUES(?,?,?,?)').run(target, 'Next Edition', new Date().toISOString(), JSON.stringify(form('Next Edition', 86400000)));
  db.prepare('INSERT INTO round_rosters(round_id,version,confirmed_version,published_at) VALUES(?,0,0,1)').run(source.id);
  const insert = db.prepare('INSERT INTO submissions(id,player,answers,snapshot,revision,created_at,updated_at,request_key,round_id,player_uuid) VALUES(?,?,?,?,1,?,?,?,?,?)');
  const now = new Date().toISOString();
  insert.run('old-reserve', 'Reserve_Past', JSON.stringify({ mc_username: 'Reserve_Past', contact_email: 'reserve@example.com' }), '[]', now, now, 'old-reserve-key', source.id, '11111111-1111-4111-8111-111111111111');
  insert.run('old-unselected', 'NotChosen_Past', JSON.stringify({ mc_username: 'NotChosen_Past', contact_email: 'chosen@example.com' }), '[]', now, now, 'old-unselected-key', source.id, '22222222-2222-4222-8222-222222222222');
  db.prepare("INSERT INTO roster VALUES('old-reserve','substitute','')").run();
  const sourceBefore = db.prepare('SELECT * FROM submissions WHERE round_id=? ORDER BY id').all(source.id);
  async function request(route, { method = 'GET', data, cookie, status = 200, originHeader = origin, extra = {} } = {}) {
    const response = await fetch(origin + route, { method, headers: { ...(originHeader === null ? {} : { Origin: originHeader }),
      ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}), ...extra }, ...(data ? { body: JSON.stringify(data) } : {}) });
    const value = await response.json(); assert.equal(response.status, status, route + ' ' + JSON.stringify(value)); return { response, value };
  }
  const listRoute = '/api/admin/roster/carryover?round=' + target;
  await request(listRoute, { status: 401 });
  const hash = await passwordHash(password), admin = '33333333-3333-4333-8333-333333333333', user = '44444444-4444-4444-8444-444444444444';
  for (const [uuid, name, email] of [[admin, 'Carry_Admin', 'admin@example.com'], [user, 'Carry_User', 'user@example.com']]) {
    db.prepare("INSERT INTO players(uuid,name,verification,created_at,updated_at,email,password_hash) VALUES(?,?,'email',1,1,?,?)").run(uuid, name, email, hash);
  }
  db.prepare('INSERT INTO account_admins VALUES(?,1)').run(admin);
  const accounts = db.prepare('SELECT uuid,name,email,password_hash FROM players ORDER BY uuid').all();
  const login = async email => (await request('/api/player/login', { method: 'POST', data: { mode: 'password', email, password } })).response.headers.get('set-cookie').split(';')[0];
  await request(listRoute, { cookie: await login('user@example.com'), status: 401 });
  const cookie = await login('admin@example.com');
  const listed = (await request(listRoute, { cookie })).value;
  assert.equal(listed.defaultSourceRoundId, source.id);
  assert.deepEqual(new Set(listed.candidates.filter(p => p.eligible).map(p => p.id)), new Set(['old-reserve', 'old-unselected']));
  const previewRoute = '/api/admin/roster/carryover-preview?round=' + target;
  const input = { sourceRoundId: source.id, items: [{ id: 'old-reserve', role: 'member', team: '红色杀手兔' }, { id: 'old-unselected', role: 'substitute', team: '' }] };
  await request(previewRoute, { method: 'POST', data: input, cookie, originHeader: null, status: 403 });
  await request(previewRoute, { method: 'POST', data: input, cookie, originHeader: 'https://attacker.example', status: 403 });
  await request(previewRoute, { method: 'POST', data: input, cookie, extra: { 'Sec-Fetch-Site': 'cross-site' }, status: 403 });
  await request(previewRoute, { cookie, status: 405 });
  const preview = (await request(previewRoute, { method: 'POST', data: input, cookie })).value;
  assert.equal(preview.event.name, 'Next Edition'); assert.equal(preview.confirmHours, 12);
  const legacyCookie = (await request('/api/auth/login', { method: 'POST', data: { password } })).response.headers.get('set-cookie').split(';')[0];
  const importRoute = '/api/admin/roster/carryover-import?round=' + target, confirmation = { token: preview.token, phrase: preview.phrase };
  await request(importRoute, { method: 'POST', cookie: legacyCookie, data: confirmation, status: 410 });
  await request(importRoute, { method: 'POST', cookie, data: { ...confirmation, phrase: 'wrong' }, status: 400 });
  const result = (await request(importRoute, { method: 'POST', cookie, data: confirmation })).value;
  assert.equal(result.imported, 2); assert.equal(result.roster.confirmed_version, -1);
  assert.equal((await request(importRoute, { method: 'POST', cookie, data: confirmation })).value.alreadyImported, true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM offers').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n, 0);
  assert.deepEqual(db.prepare('SELECT * FROM submissions WHERE round_id=? ORDER BY id').all(source.id), sourceBefore);
  assert.deepEqual(db.prepare('SELECT uuid,name,email,password_hash FROM players ORDER BY uuid').all(), accounts);
  await request('/api/admin/roster/finalize?round=' + target, { method: 'POST', cookie, data: { version: result.roster.version } });
  const relisted = (await request(listRoute, { cookie })).value;
  assert.ok(relisted.candidates.every(p => !p.eligible));
  db.prepare('DELETE FROM account_admins WHERE uuid=?').run(admin);
  await request(listRoute, { cookie, status: 401 });
});
