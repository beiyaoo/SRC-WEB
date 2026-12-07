import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

test('game stream rules require admin and same origin, stay event-specific and survive restart without changing competition data', { timeout: 20000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'src-stream-game-api-'));
  const adminKey = 'stream-game-rules-test-admin-key', ingestKey = 'stream-game-rules-test-ingest-key';
  let child, origin;
  async function start() {
    child = spawn(process.execPath, ['server/server.js'], { cwd: path.resolve(import.meta.dirname, '..'), windowsHide: true,
      env: { ...process.env, SRC_HOST: '127.0.0.1', SRC_PORT: '0', SRC_SEED: 'empty', SRC_ADMIN_KEY: adminKey,
        SRC_API_KEY: ingestKey, SRC_ADMIN_CREDENTIALS_FILE: '', SRC_MAIN_INTERNAL_URL: '', SRC_REGISTRATION_INTERNAL_URL: '',
        SRC_ACCOUNTS_INTERNAL_URL: '', SRC_DATA_FILE: path.join(dir, 'leaderboard.json') }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  t.after(async () => { await stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  async function request(route, { method = 'GET', body, key = adminKey, headers = {}, expected = 200 } = {}) {
    const response = await fetch(origin + '/api/v1' + route, { method, headers: {
      ...(key ? { Authorization: 'Bearer ' + key } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers,
    }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(6000) });
    const value = await response.json(); assert.equal(response.status, expected, route + ': ' + JSON.stringify(value));
    return { value, response };
  }
  await start();
  const create = async name => (await request('/admin/events', { method: 'POST', body: { name, status: 'upcoming' }, expected: 201 })).value.event.id;
  const id = await create('Game privacy one'), otherId = await create('Game privacy two');
  await request(`/admin/events/${id}/import`, { method: 'POST', body: { players: [{ id: 'abcdef01-2345-6789-abcd-ef0123456789', name: 'PlayerOne', team: '红色杀手兔', avatar: 'black' }] } });
  const route = `/admin/events/${id}/stream-games`;
  for (const key of [null, ingestKey]) {
    await request(route, { key, expected: 401 });
    await request(route, { key, method: 'PATCH', body: { blockedGameIds: [] }, expected: 401 });
  }
  await request(route, { method: 'PATCH', body: { blockedGameIds: [] }, headers: { Origin: 'https://other.example' }, expected: 403 });
  const initial = await request(route);
  assert.deepEqual(initial.value.blockedGameIds, ['cave-quest']);
  assert.ok(initial.value.games.some(game => game.id === 'cave-quest' && game.name === '探窟灵兔'));
  assert.equal(initial.value.games.some(game => game.id === 'rabbit-finale'), true);
  assert.equal(initial.response.headers.get('cache-control'), 'private, no-store');
  const before = (await request(`/admin/events/${id}`)).value;
  for (const body of [{}, { blockedGameIds: 'cave-quest' }, { blockedGameIds: ['unknown'] }, { blockedGameIds: ['cave-quest', 'cave-quest'] }, { blockedGameIds: [], eventId: otherId }]) {
    await request(route, { method: 'PATCH', body, expected: 400 });
  }
  const saved = (await request(route, { method: 'PATCH', body: { blockedGameIds: ['bunny-party', 'food-rush'] } })).value;
  assert.deepEqual(saved.blockedGameIds, ['bunny-party', 'food-rush']);
  assert.deepEqual((await request(route, { method: 'PATCH', body: { blockedGameIds: ['rabbit-finale'] } })).value.blockedGameIds, ['rabbit-finale']);
  await request(route, { method: 'PATCH', body: { blockedGameIds: ['bunny-party', 'food-rush'] } });
  assert.deepEqual((await request(`/admin/events/${otherId}/stream-games`)).value.blockedGameIds, ['cave-quest']);
  assert.deepEqual((await request(`/admin/events/${id}`)).value, before, 'rule changes preserve the complete event, roster, score and metadata snapshot');
  await request(route, { method: 'POST', body: { blockedGameIds: [] }, expected: 405 });
  await stop(); await start();
  assert.deepEqual((await request(route)).value.blockedGameIds, ['bunny-party', 'food-rush']);
  assert.deepEqual((await request(`/admin/events/${otherId}/stream-games`)).value.blockedGameIds, ['cave-quest']);
  assert.deepEqual((await request(route, { method: 'PATCH', body: { blockedGameIds: [] } })).value.blockedGameIds, []);
  assert.deepEqual((await request(`/admin/events/${id}`)).value, before);
});
