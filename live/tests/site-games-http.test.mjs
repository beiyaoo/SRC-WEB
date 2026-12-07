import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { defaults } = require('../../main/lib/content.js');
const root = path.resolve(import.meta.dirname, '../..');
const adminPassword = 'isolated-main-catalog-http-password';
const liveKey = 'isolated-live-catalog-http-admin-key';
const ingestKey = 'isolated-catalog-http-ingest-key';
const bridgeKey = 'isolated-catalog-http-bridge-key';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

async function until(work, description, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await work();
    if (result) return result;
    await delay(30);
  }
  throw Error('Timed out: ' + description);
}

function start(script, env) {
  const child = spawn(process.execPath, [script], {
    cwd: root, env: { ...process.env, SRC_ADMIN_CREDENTIALS_FILE: '', SRC_ACCOUNTS_INTERNAL_URL: '',
      SRC_ACCOUNTS_BRIDGE_KEY: '', SRC_REGISTRATION_INTERNAL_URL: '', SRC_PLAYER_COOKIE_DOMAIN: '',
      COOKIE_SECURE: 'false', SRC_DISABLE_AUTH: 'false', SRC_SEED: 'empty', ...env },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '', spawnError;
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  child.on('error', error => { spawnError = error; });
  return {
    child,
    async ready(origin, route) {
      await until(async () => {
        if (spawnError) throw spawnError;
        if (child.exitCode !== null) throw Error('Isolated server exited: ' + output);
        try { return (await fetch(origin + route, { signal: AbortSignal.timeout(1000) })).ok; }
        catch { return false; }
      }, 'isolated server readiness');
    },
    async stop() {
      if (child.exitCode !== null) return;
      const done = once(child, 'exit');
      child.kill();
      await done;
    },
  };
}

async function json(origin, route, { method = 'GET', body, headers = {}, expected = 200 } = {}) {
  const response = await fetch(origin + route, {
    method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000),
  });
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return { data, response };
}

async function openFeed(origin, eventId) {
  const controller = new AbortController();
  const response = await fetch(origin + '/api/v1/stream?eventId=' + eventId, { signal: controller.signal });
  assert.equal(response.status, 200);
  const frames = [];
  const work = (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let at;
        while ((at = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          const event = frame.match(/^event: (.+)$/m)?.[1];
          const data = frame.match(/^data: (.+)$/m)?.[1];
          if (event && data) frames.push({ event, data: JSON.parse(data) });
        }
      }
    } catch (error) { if (error.name !== 'AbortError') throw error; }
  })();
  return {
    waitFor: predicate => until(() => frames.find(predicate), 'Live SSE catalog update'),
    async close() { controller.abort(); await work; },
  };
}

test('main admin publication automatically syncs the Live game catalog, SSE and new-game voting', { timeout: 40000 }, async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'src-site-games-http-'));
  const mainState = path.join(temp, 'main');
  fs.mkdirSync(path.join(mainState, 'config'), { recursive: true });
  fs.mkdirSync(path.join(mainState, 'data'));
  fs.writeFileSync(path.join(mainState, 'config/site.json'), JSON.stringify({
    site: { title: 'Isolated catalog test' }, links: {}, content: defaults(),
    leagues: [{ id: 'catalog-http', name: 'Catalog HTTP test', startsAt: '2030-10-01T12:00:00Z',
      registration: { opensAt: '', closesAt: '', control: 'paused' } }],
    champions: { main: [], fun: [] },
  }));
  fs.writeFileSync(path.join(mainState, 'config/admin.json'), JSON.stringify({
    password: adminPassword, secret: 'isolated-main-catalog-http-session-secret',
  }));
  const mainPort = await freePort();
  let livePort = await freePort();
  while (livePort === mainPort) livePort = await freePort();
  const mainOrigin = 'http://127.0.0.1:' + mainPort;
  const liveOrigin = 'http://127.0.0.1:' + livePort;
  const main = start('main/server.js', { HOST: '127.0.0.1', PORT: new URL(mainOrigin).port,
    SRC_STATE_DIR: mainState, SRC_SITE_BRIDGE_KEY: bridgeKey });
  let live, feed;
  t.after(async () => {
    await feed?.close();
    await live?.stop();
    await main.stop();
    assert.equal(path.dirname(path.resolve(temp)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(temp).startsWith('src-site-games-http-'));
    fs.rmSync(temp, { recursive: true, force: true });
  });
  await main.ready(mainOrigin, '/api/health');
  await json(mainOrigin, '/api/internal/site-games', { expected: 403 });
  await json(mainOrigin, '/api/internal/site-games', { headers: { 'x-src-site-bridge': 'wrong-test-key' }, expected: 403 });
  const login = await json(mainOrigin, '/api/admin/login', { method: 'POST', body: { password: adminPassword } });
  const cookie = login.response.headers.get('set-cookie').split(';')[0];
  const mainAdmin = (route, options = {}) => json(mainOrigin, route, { ...options, headers: { Cookie: cookie, ...options.headers } });
  const liveAdmin = (route, options = {}) => json(liveOrigin, '/api/v1/admin' + route, {
    ...options, headers: { Authorization: 'Bearer ' + liveKey, ...options.headers },
  });
  async function saveMain(edit) {
    const { data: { config, revision } } = await mainAdmin('/api/admin/overview');
    edit(config);
    return (await mainAdmin('/api/admin/config', { method: 'PUT', body: { config, revision } })).data;
  }
  live = start('live/server/server.js', {
    SRC_HOST: '127.0.0.1', SRC_PORT: new URL(liveOrigin).port,
    SRC_DATA_FILE: path.join(temp, 'live/leaderboard.json'), SRC_ADMIN_KEY: liveKey,
    SRC_API_KEY: ingestKey, SRC_SITE_BRIDGE_KEY: bridgeKey,
    SRC_MAIN_INTERNAL_URL: mainOrigin, SRC_MAIN_PUBLIC_ORIGIN: mainOrigin,
  });
  await live.ready(liveOrigin, '/api/v1/health');
  const event = await until(async () => (await json(liveOrigin, '/api/v1/events')).data.events
    .find(item => item.name === 'Catalog HTTP test'), 'main event on Live');
  await until(async () => (await liveAdmin('/site-sync')).data.gameCatalog.lastSuccess, 'initial game catalog poll');
  feed = await openFeed(liveOrigin, event.id);
  await feed.waitFor(frame => frame.event === 'snapshot');
  const before = (await json(liveOrigin, '/api/v1/games?eventId=' + event.id)).data.games;
  assert.ok(!before.some(game => game.id === 'http-new-game'));

  const newGame = { slug: 'http-new-game', name: 'HTTP 新游戏', category: '测试竞技',
    color: '#abcdef', logo: '/assets/games/carrot-clash.png', published: true, sections: [] };
  await saveMain(config => {
    config.content.games.push(newGame, { ...newGame, slug: 'http-draft-game', published: false });
    config.content.games.find(game => game.slug === 'bunny-party').miniGames.push({
      ...newGame, slug: 'http-party-mini', name: 'Only a party minigame',
    });
  });
  const source = (await json(mainOrigin, '/api/internal/site-games', { headers: { 'x-src-site-bridge': bridgeKey } })).data.games;
  assert.ok(source.some(game => game.slug === newGame.slug));
  assert.ok(!source.some(game => ['http-draft-game', 'http-party-mini'].includes(game.slug)));
  assert.deepEqual(Object.keys(source.find(game => game.slug === newGame.slug)).sort(), ['category', 'color', 'logo', 'name', 'slug']);
  const addition = await feed.waitFor(frame => frame.event === 'snapshot' && frame.data.event?.tournament?.games
    .some(game => game.id === newGame.slug));
  const addedGame = addition.data.event.tournament.games.find(game => game.id === newGame.slug);
  assert.equal(addedGame.name, newGame.name);
  assert.equal(addedGame.logo, mainOrigin + newGame.logo);
  assert.ok(!addition.data.event.tournament.games.some(game => ['http-draft-game', 'http-party-mini'].includes(game.id)));

  await saveMain(config => Object.assign(config.content.games.find(game => game.slug === newGame.slug), {
    name: 'HTTP 新游戏已更新', logo: '/assets/games/rail-race.png',
  }));
  await feed.waitFor(frame => frame.event === 'snapshot' && frame.data.event?.tournament?.games
    .some(game => game.id === newGame.slug && game.name === 'HTTP 新游戏已更新'));
  const updatedGame = (await json(liveOrigin, '/api/v1/games?eventId=' + event.id)).data.games.find(game => game.id === newGame.slug);
  assert.equal(updatedGame.logo, mainOrigin + '/assets/games/rail-race.png');
  assert.equal((await fetch(updatedGame.logo)).status, 200, 'synced logo resolves on the main site');

  await liveAdmin('/events/' + event.id + '/roster-source', { method: 'POST', body: { mode: 'manual' } });
  await liveAdmin('/events/' + event.id + '/import', { method: 'POST', body: {
    players: [{ name: 'CatalogTest', team: '红色杀手兔', avatar: 'black' }],
  } });
  await json(liveOrigin, '/api/v1/vote/start', { method: 'POST', headers: { Authorization: 'Bearer ' + ingestKey },
    body: { eventId: event.id, round: 1, durationSeconds: 1 } });
  await delay(1100);
  const voted = (await json(liveOrigin, '/api/v1/vote/result', { method: 'POST', headers: { Authorization: 'Bearer ' + ingestKey }, body: {
    eventId: event.id, round: 1, gameId: newGame.slug, logo: updatedGame.logo, multiplier: 1,
  } })).data.event;
  assert.equal(voted.tournament.rounds[0].gameId, newGame.slug);
  assert.equal(voted.tournament.rounds[0].logo, updatedGame.logo);
  assert.equal(voted.currentGame, 'HTTP 新游戏已更新');
});
