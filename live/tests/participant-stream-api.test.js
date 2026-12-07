import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

test('self-service stream preferences require a real player, reject impersonation and CSRF, and persist independently of admin controls', { timeout: 30000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'src-self-stream-api-'));
  const uuid = 'abcdef01-2345-6789-abcd-ef0123456789', otherUuid = '00000000-0000-4000-8000-000000000002';
  const accounts = new Map([
    ['a'.repeat(64), { uuid, name: 'PlayerOne', admin: false }],
    ['b'.repeat(64), { uuid: otherUuid, name: 'PlayerTwo', admin: false }],
    ['c'.repeat(64), { uuid: '00000000-0000-4000-8000-000000000003', name: 'Outsider', admin: false }],
  ]);
  const bridgeKey = 'self-test-account-bridge', adminKey = 'self-test-independent-admin-key';
  const accountServer = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url !== '/api/internal/player-session' || req.headers['x-src-bridge'] !== bridgeKey) { res.writeHead(403); res.end('{}'); return; }
    const token = (req.headers.cookie || '').split('=')[1];
    res.end(JSON.stringify({ player: accounts.get(token) || null }));
  });
  await new Promise(resolve => accountServer.listen(0, '127.0.0.1', resolve));
  let child, origin;
  async function start() {
    child = spawn(process.execPath, ['server/server.js'], { cwd: path.resolve(import.meta.dirname, '..'), windowsHide: true,
      env: { ...process.env, SRC_HOST: '127.0.0.1', SRC_PORT: '0', SRC_SEED: 'empty', SRC_ADMIN_KEY: adminKey,
        SRC_ADMIN_CREDENTIALS_FILE: '', SRC_MAIN_INTERNAL_URL: '', SRC_REGISTRATION_INTERNAL_URL: '',
        SRC_ACCOUNTS_INTERNAL_URL: `http://127.0.0.1:${accountServer.address().port}`, SRC_ACCOUNTS_BRIDGE_KEY: bridgeKey,
        SRC_DATA_FILE: path.join(dir, 'leaderboard.json') }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Server did not start: ' + output)), 8000);
      child.stdout.on('data', value => { output += value; const match = output.match(/SRC Live (http:\/\/127\.0\.0\.1:\d+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
      child.stderr.on('data', value => output += value);
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('exit', code => { clearTimeout(timer); reject(Error('Server exited ' + code + ': ' + output)); });
    });
  }
  async function stop() { if (child?.exitCode === null) { const done = once(child, 'exit'); child.kill(); await done; } }
  t.after(async () => { await stop(); await new Promise(resolve => accountServer.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  await start();
  async function request(route, { method = 'GET', player, admin = false, body, headers = {}, expected = 200 } = {}) {
    const response = await fetch(origin + '/api/v1' + route, { method, headers: {
      ...(player ? { Cookie: 'src_player=' + player.repeat(64) } : {}), ...(admin ? { Authorization: 'Bearer ' + adminKey } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}), ...(method === 'PATCH' ? { Origin: origin } : {}), ...headers,
    }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(6000) });
    const value = await response.json(); assert.equal(response.status, expected, route + ': ' + JSON.stringify(value));
    return { value, response };
  }
  const self = '/player/stream-visibility';
  for (const method of ['GET', 'PATCH']) {
    await request(self, { method, body: method === 'PATCH' ? { futureVisible: false } : undefined, expected: 401 });
    await request(self, { method, admin: true, body: method === 'PATCH' ? { futureVisible: false } : undefined, expected: 401 });
  }
  const create = async (name, status, publish = true) => {
    const { value } = await request('/admin/events', { method: 'POST', admin: true, body: { name, status }, expected: 201 });
    const id = value.event.id;
    await request(`/admin/events/${id}/import`, { method: 'POST', admin: true, body: { players: [
      { id: uuid, name: 'PlayerOne', team: '红色杀手兔', avatar: 'black' },
      { id: otherUuid, name: 'PlayerTwo', team: '蓝色雪地兔', avatar: 'black' },
    ] } });
    if (publish) await request(`/admin/events/${id}/publish`, { method: 'POST', admin: true, body: {} });
    return id;
  };
  const id = await create('Self-service current', 'live'), future = await create('Self-service upcoming', 'upcoming');
  const ended = await create('Self-service ended', 'ended'), privateId = await create('Private self-service fixture', 'upcoming', false);
  await request(`/admin/events/${id}/activate`, { method: 'POST', admin: true, body: {} });
  const before = (await request(`/leaderboard?eventId=${id}`)).value;
  const initial = await request(self, { player: 'a' });
  assert.equal(initial.value.player.uuid, uuid); assert.equal(initial.value.event.inRoster, true); assert.equal(initial.value.event.editable, true);
  assert.equal(initial.response.headers.get('cache-control'), 'private, no-store'); assert.equal(initial.response.headers.get('vary'), 'Cookie');
  for (const headers of [{ Origin: '' }, { Origin: 'https://attacker.example' }, { Origin: origin, 'Sec-Fetch-Site': 'cross-site' }]) {
    await request(self, { player: 'a', method: 'PATCH', body: { eventVisible: false }, headers, expected: 403 });
  }
  for (const body of [{ uuid: otherUuid, eventVisible: false }, { playerId: otherUuid, futureVisible: false }, { name: 'PlayerTwo', futureVisible: false }, { eventVisible: 'false' }, {}]) {
    await request(self, { player: 'a', method: 'PATCH', body, expected: 400 });
  }
  await request(self + '?uuid=' + otherUuid, { player: 'a', expected: 400 });
  await request(self + '?eventId=' + id + '&eventId=' + future, { player: 'a', expected: 400 });
  for (const eventId of [privateId, 'unknown']) await request(self + '?eventId=' + eventId, { player: 'a', expected: 404 });
  await request(self, { player: 'a', method: 'PATCH', body: { eventId: ended, eventVisible: false }, expected: 409 });
  await request(self, { player: 'c', method: 'PATCH', body: { eventVisible: false }, expected: 409 });
  assert.equal((await request(self, { player: 'c', method: 'PATCH', body: { futureVisible: false } })).value.futureVisible, false);

  let state = (await request(self, { player: 'a', method: 'PATCH', body: { eventVisible: false, futureVisible: false } })).value;
  assert.equal(state.eventVisible, false); assert.equal(state.futureVisible, false);
  assert.equal((await request(self, { player: 'b' })).value.eventVisible, true);
  assert.equal((await request(self + '?eventId=' + future, { player: 'a' })).value.eventVisible, false);
  const adminRoute = `/admin/events/${id}/streams`;
  const adminRows = (await request(adminRoute, { admin: true })).value.players;
  assert.equal(adminRows.find(player => player.id === uuid).eventVisible, true);
  assert.equal(adminRows.find(player => player.id === uuid).participantEventVisible, false);
  await request(adminRoute, { admin: true, method: 'PATCH', body: { playerId: uuid, eventVisible: false } });
  state = (await request(self, { player: 'a', method: 'PATCH', body: { eventVisible: true } })).value;
  assert.equal(state.eventVisible, true); assert.equal(state.adminEventVisible, false); assert.equal(state.effectiveEventVisible, false);
  await request(adminRoute, { admin: true, method: 'PATCH', body: { playerId: uuid, eventVisible: true } });
  assert.equal((await request(self, { player: 'a' })).value.effectiveEventVisible, true);
  await request(self, { player: 'b', method: 'PATCH', body: { eventVisible: false } });
  assert.equal((await request(self, { player: 'a' })).value.eventVisible, true, 'another real account can change only its own policy');
  assert.deepEqual((await request(`/leaderboard?eventId=${id}`)).value, before);

  await stop(); await start();
  accounts.set('a'.repeat(64), { uuid: uuid.replaceAll('-', '').toUpperCase(), name: 'RenamedPlayer', admin: false });
  state = (await request(self, { player: 'a' })).value;
  assert.equal(state.player.uuid, uuid); assert.equal(state.player.name, 'RenamedPlayer');
  assert.equal(state.event.inRoster, true); assert.equal(state.eventVisible, true); assert.equal(state.futureVisible, false);
  assert.equal((await request(self, { player: 'b' })).value.eventVisible, false);
  let limited = false;
  for (let index = 0; index < 80; index++) {
    const response = await fetch(origin + '/api/v1' + self, { method: 'PATCH', headers: { Cookie: 'src_player=' + 'c'.repeat(64), Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ futureVisible: !!(index % 2) }) });
    if (response.status === 429) { limited = true; break; }
    assert.equal(response.status, 200);
  }
  assert.equal(limited, true, 'self-service writes are rate limited');
  for (const event of (await request('/admin/events', { admin: true })).value.events) {
    await request(`/admin/events/${event.id}`, { admin: true, method: 'DELETE', body: { confirmName: event.name, confirmInProgress: true } });
  }
  state = (await request(self, { player: 'a', method: 'PATCH', body: { futureVisible: true } })).value;
  assert.equal(state.event, null); assert.equal(state.futureVisible, true);
});
