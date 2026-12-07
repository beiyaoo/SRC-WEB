import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { passwordHash } from '../lib/passwords.mjs';

const root = path.resolve(import.meta.dirname, '..');
const id = '12345678-1234-1234-1234-123456789abc';
const secondId = '87654321-4321-4321-4321-cba987654321';
const bridgeKey = 'isolated-player-streams-bridge-key';
const password = 'IsolatedProfileStream123';

test('player profile API and protected internal roster stream lookup preserve identity and origin protection', { timeout: 30000 }, async t => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'src-player-streams-http-'));
  const child = spawn(process.execPath, ['--import', './tests/profile-fixture.mjs', 'server.mjs'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DATA_DIR: folder, HOST: '127.0.0.1', PORT: '0', COOKIE_SECURE: 'false',
      ADMIN_PASSWORD: '', SRC_ADMIN_CREDENTIALS_FILE: '', SRC_ACCOUNTS_BRIDGE_KEY: '', SRC_ACCOUNTS_INTERNAL_URL: '',
      SRC_MAIN_INTERNAL_URL: '', SRC_SITE_BRIDGE_KEY: bridgeKey, SRC_PLAYER_COOKIE_DOMAIN: '' },
  });
  let db;
  t.after(async () => {
    db?.close();
    if (child.exitCode === null) { child.kill(); await once(child, 'exit'); }
    assert.equal(path.dirname(path.resolve(folder)), path.resolve(os.tmpdir()));
    rmSync(folder, { recursive: true, force: true });
  });
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Isolated server startup timeout')), 10000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', () => { clearTimeout(timer); reject(Error('Isolated server exited')); });
    child.stdout.on('data', chunk => { const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
  });
  db = new DatabaseSync(path.join(folder, 'registration.sqlite'));
  const insert = db.prepare("INSERT INTO players(uuid,name,verification,created_at,updated_at,email,password_hash) VALUES(?,?,'email',1,1,?,?)");
  const hashed = await passwordHash(password);
  insert.run(id, 'Stream_Player', 'stream@example.com', hashed);
  insert.run(secondId, 'Other_Player', 'other@example.com', hashed);
  async function request(route, { method = 'GET', body, headers = {}, expected = 200 } = {}) {
    const response = await fetch(origin + route, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.equal(response.status, expected, route);
    return { response, data: await response.json() };
  }
  await request('/api/player/profile', { method: 'PATCH', body: { streamUrl: 'https://live.bilibili.com/1' }, expected: 401 });
  const logged = await request('/api/player/login', { method: 'POST', body: { mode: 'password', email: 'stream@example.com', password } });
  const cookie = logged.response.headers.get('set-cookie').split(';')[0];
  assert.ok(logged.response.headers.get('set-cookie').includes('; HttpOnly; SameSite=Lax;'), 'player cookie protections remain enabled');
  const authenticated = { Cookie: cookie, Origin: origin };
  assert.equal(logged.data.player.streamUrl, '');
  await request('/api/player/profile', { method: 'PATCH', body: { streamUrl: 'https://live.bilibili.com/1' }, headers: { ...authenticated, Origin: 'https://attacker.example' }, expected: 403 });
  await request('/api/player/profile', { method: 'PATCH', body: { streamUrl: 'https://live.bilibili.com/1' }, headers: { ...authenticated, 'Sec-Fetch-Site': 'cross-site' }, expected: 403 });
  await request('/api/player/profile', { method: 'PATCH', body: { streamUrl: 'https://evil.example/1' }, headers: authenticated, expected: 400 });
  await request('/api/player/profile', { method: 'PATCH', body: { uuid: secondId, streamUrl: 'https://live.bilibili.com/1' }, headers: authenticated, expected: 400 });
  const saved = await request('/api/player/profile', { method: 'PATCH', body: { streamUrl: 'https://live.bilibili.com/123456?from=copy' }, headers: authenticated });
  assert.equal(saved.data.player.uuid, id);
  assert.equal(saved.data.player.streamUrl, 'https://live.bilibili.com/123456');
  const session = await request('/api/player/session', { headers: { Cookie: cookie } });
  assert.equal(session.data.player.streamUrl, saved.data.player.streamUrl);
  assert.equal(Object.hasOwn(saved.data.player, 'password_hash'), false);
  assert.equal(Object.hasOwn(saved.data, 'token'), false);
  assert.equal(db.prepare('SELECT password_hash FROM players WHERE uuid=?').get(id).password_hash, hashed);
  assert.equal(db.prepare('SELECT stream_url FROM players WHERE uuid=?').get(secondId).stream_url, '');
  const lookup = { method: 'POST', body: { ids: [id, 'STREAM_PLAYER', secondId] } };
  await request('/api/internal/player-streams', { ...lookup, expected: 403 });
  await request('/api/internal/player-streams', { ...lookup, headers: { 'x-src-site-bridge': 'wrong-isolated-key' }, expected: 403 });
  const streams = await request('/api/internal/player-streams', { ...lookup, headers: { 'x-src-site-bridge': bridgeKey } });
  assert.deepEqual(streams.data, { players: [{ id, name: 'Stream_Player', streamUrl: saved.data.player.streamUrl }, { id: 'stream_player', name: 'Stream_Player', streamUrl: saved.data.player.streamUrl }, { id: secondId, name: 'Other_Player', streamUrl: '' }] });
  assert.equal(streams.response.headers.get('cache-control'), 'no-store');
  await request('/api/internal/player-streams', { method: 'POST', body: { ids: ['bad/id'] }, headers: { 'x-src-site-bridge': bridgeKey }, expected: 400 });
  const cleared = await request('/api/player/profile', { method: 'PATCH', body: { streamUrl: '' }, headers: authenticated });
  assert.equal(cleared.data.player.streamUrl, '');
  const allRows = db.prepare('SELECT uuid FROM players ORDER BY uuid').all();
  assert.deepEqual(allRows.map(row => row.uuid), [id, secondId]);
  const roundId=db.prepare('SELECT id FROM rounds LIMIT 1').get().id;
  db.prepare('INSERT OR REPLACE INTO round_rosters(round_id,version,confirmed_version) VALUES(?,1,1)').run(roundId);
  db.prepare("INSERT INTO submissions(id,player,player_uuid,answers,snapshot,revision,created_at,updated_at,request_key,round_id,is_debug) VALUES('stream-sub','Other_Player',?,'{}','[]',1,'now','now','stream-sub-request',?,0)").run(secondId,roundId);
  db.prepare("INSERT INTO roster VALUES('stream-sub','substitute','')").run();
  const streamRoute='/api/internal/site-stream-roster?roundId='+encodeURIComponent(roundId);
  await request(streamRoute,{expected:403});
  await request(streamRoute,{headers:{'x-src-site-bridge':'wrong-isolated-key'},expected:403});
  const reserves=await request(streamRoute,{headers:{'x-src-site-bridge':bridgeKey}});
  assert.deepEqual(reserves.data.players,[{id:secondId,name:'Other_Player',team:'',role:'substitute'}]);
  assert.equal(reserves.data.ready,true);
  await request(streamRoute+'&sourceId=other',{headers:{'x-src-site-bridge':bridgeKey},expected:400});
});
