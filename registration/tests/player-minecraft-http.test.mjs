import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { passwordHash } from '../lib/passwords.mjs';

const root = path.resolve(import.meta.dirname, '..');
const uuid = 'abcdef01-2345-6789-abcd-ef0123456789';

test('account MC sync uses the stored UUID, honors opt-out and keeps auth, session and account fields intact', { timeout: 20000 }, async t => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'src-minecraft-http-'));
  const profileFile = path.join(folder, 'official-profile-fixture.json');
  const profile = name => writeFileSync(profileFile, JSON.stringify({ profile: { id: uuid.replaceAll('-', ''), name } }));
  profile('Renamed_Player');
  const child = spawn(process.execPath, ['--import', './tests/minecraft-http-fixture.mjs', 'server.mjs'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
      DATA_DIR: folder, HOST: '127.0.0.1', PORT: '0', COOKIE_SECURE: 'false', ADMIN_PASSWORD: '',
      SRC_ADMIN_CREDENTIALS_FILE: '', SRC_ACCOUNTS_BRIDGE_KEY: '', SRC_ACCOUNTS_INTERNAL_URL: '',
      SRC_MAIN_INTERNAL_URL: '', SRC_SITE_BRIDGE_KEY: '', SRC_PLAYER_COOKIE_DOMAIN: '', SRC_TEST_MINECRAFT_FILE: profileFile },
  });
  let db;
  t.after(async () => { db?.close(); if (child.exitCode === null) { child.kill(); await once(child, 'exit'); }
    assert.equal(path.dirname(path.resolve(folder)), path.resolve(os.tmpdir())); rmSync(folder, { recursive: true, force: true }); });
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Isolated MC account server startup timeout')), 10000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', () => { clearTimeout(timer); reject(Error('Isolated MC account server exited')); });
    child.stdout.on('data', chunk => { const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
  });
  db = new DatabaseSync(path.join(folder, 'registration.sqlite'));
  const hashed = await passwordHash('MinecraftRenamePassword123');
  db.prepare("INSERT INTO players(uuid,name,verification,created_at,updated_at,email,password_hash,stream_url) VALUES(?,'Old_Player','email',1,2,'old@example.com',?,'https://live.bilibili.com/12345')").run(uuid, hashed);
  db.prepare('INSERT INTO account_admins VALUES(?,1)').run(uuid);
  const call = async (route, method = 'GET', input, headers = {}, expected = 200) => {
    const response = await fetch(origin + route, { method, headers: { ...(input ? { 'Content-Type': 'application/json' } : {}), ...headers }, ...(input ? { body: JSON.stringify(input) } : {}) });
    const data = await response.json(); assert.equal(response.status, expected, JSON.stringify(data)); return { response, data };
  };
  await call('/api/player/minecraft', 'PATCH', { syncMinecraft: false }, {}, 401);
  await call('/api/player/minecraft/sync', 'POST', {}, {}, 401);
  const logged = await call('/api/player/login', 'POST', { mode: 'password', email: 'old@example.com', password: 'MinecraftRenamePassword123' });
  assert.equal(logged.data.player.name, 'Renamed_Player', 'login awaits a due official rename check');
  assert.equal(logged.data.player.uuid, uuid); assert.equal(logged.data.player.admin, true);
  assert.match(logged.response.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  const cookie = logged.response.headers.get('set-cookie').split(';')[0], headers = { Cookie: cookie, Origin: origin };
  const sessions = db.prepare('SELECT * FROM player_sessions').all();
  await call('/api/player/minecraft', 'PATCH', { syncMinecraft: false }, { ...headers, Origin: 'https://attacker.example' }, 403);
  await call('/api/player/minecraft/sync', 'POST', {}, { ...headers, 'Sec-Fetch-Site': 'cross-site' }, 403);
  for (const input of [{ syncMinecraft: 'false' }, { syncMinecraft: true, uuid: 'forged-uuid' }]) await call('/api/player/minecraft', 'PATCH', input, headers, 400);
  for (const input of [{ uuid }, { email: 'new@example.com' }]) await call('/api/player/minecraft/sync', 'POST', input, headers, 400);
  await call('/api/player/minecraft/sync', 'POST', { name: 'Other_Player' }, headers, 409);
  const disabled = await call('/api/player/minecraft', 'PATCH', { syncMinecraft: false }, headers);
  assert.equal(disabled.data.player.syncMinecraft, false);
  profile('Forced_Player');
  assert.equal((await call('/api/player/session', 'GET', undefined, headers)).data.player.name, 'Renamed_Player');
  const synced = await call('/api/player/minecraft/sync', 'POST', {}, headers);
  assert.equal(synced.data.player.name, 'Forced_Player'); assert.equal(synced.data.player.syncMinecraft, false);
  const typed=await call('/api/player/minecraft/sync','POST',{name:'forced_player'},headers);
  assert.equal(typed.data.player.name,'Forced_Player');assert.equal(typed.data.player.uuid,uuid);
  assert.equal(synced.data.player.streamUrl, 'https://live.bilibili.com/12345');
  assert.equal(synced.data.player.uuid, uuid); assert.equal(synced.data.player.admin, true);
  assert.ok(synced.data.player.minecraftSyncedAt > 0);
  assert.equal(Object.hasOwn(synced.data.player, 'password_hash'), false);
  assert.deepEqual(db.prepare('SELECT * FROM player_sessions').all(), sessions);
  assert.equal(db.prepare('SELECT password_hash FROM players WHERE uuid=?').get(uuid).password_hash, hashed);
  assert.equal(db.prepare('SELECT email FROM players WHERE uuid=?').get(uuid).email, 'old@example.com');
  const latest = await call('/api/account/session', 'GET', undefined, headers);
  assert.equal(latest.data.player.name, 'Forced_Player'); assert.equal(latest.data.admin, true);
});
