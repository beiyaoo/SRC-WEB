import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {createObsAccess, obsPath} from '../server/obs-access.js';
import {createObsSessionMonitor} from '../public/obs-auth.js';
import {serveStatic} from '../server/utils.js';

const sourceRoutes = ['/obs', '/obs/', '/obs.html', '/obs/setup', '/obs-setup.html', '/obs/studio/', '/obs-studio.html',
  '/obs/scenes', '/obs-scenes.html', '/obs/transition', '/obs-transition.html', '/obs/scoreboard', '/obs-scoreboard.html',
  '/obs/scoreboard/setup', '/obs-scoreboard-setup.html'];
const assetRoutes = ['/obs.js', '/obs-auth.js', '/obs-model.js', '/obs-feed.js', '/obs.css', '/obs-studio.js', '/obs-scoreboard-model.js',
  '/assets/obs/src-starting.png', '/assets/obs/src-pixel-stinger.webm', '/assets/obs/pack-manifest.json', '/assets/obs/SRC-OBS-Clean-60FPS-Pack.zip'];
const aliasRoutes = ['/OBS-STUDIO.HTML', '/%6fbs/studio', '/obs%2fsetup', '/obs%5csetup', '/folder%5c..%5cobs-studio.js',
  '/assets/obs./pack-manifest.json', '/assets/obs%2fsrc-starting.png', '/ASSETS/OBS/SRC-OBS-Clean-60FPS-Pack.zip'];

async function fixture(t) {
  let calls = 0;
  const sendJson = (res, status, value) => {res.writeHead(status, {'Content-Type': 'application/json'}); res.end(JSON.stringify(value));};
  const gate = createObsAccess({accountSession: async req => {
    calls++;
    const kind = req.headers.cookie;
    if (kind === 'fixture=admin') return {uuid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', name: 'ObsAdmin', admin: true, email: 'never-expose@example.test', private: 'never-expose'};
    if (kind === 'fixture=player') return {name: 'ObsPlayer', admin: false};
    if (kind === 'fixture=truthy') return {name: 'WrongFlag', admin: 'true'};
    return null;
  }, sendJson, env: {SRC_REGISTRATION_PUBLIC_URL: 'https://signup.example.test'}});
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (await gate(req, res, url)) return;
      res.writeHead(200, {'Content-Type': 'text/plain'}); res.end(req.method === 'HEAD' ? undefined : 'downstream');
    } catch {sendJson(res, 400, {ok: false});}
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {server.closeAllConnections(); server.close(resolve);}));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = (route, cookie, init = {}) => fetch(origin + route, {...init, headers: {...init.headers, ...(cookie ? {Cookie: cookie} : {})}, redirect: 'manual'});
  return {request, calls: () => calls};
}

test('OBS document aliases, scripts, assets and downloads require the current administrator player account', async t => {
  const f = await fixture(t);
  for (const route of [...sourceRoutes, ...assetRoutes, ...aliasRoutes]) {
    for (const cookie of ['', 'src_live_access=legacy', 'fixture=player', 'fixture=truthy']) {
      const response = await f.request(route, cookie);
      assert.equal(response.status, ['fixture=player', 'fixture=truthy'].includes(cookie) ? 403 : 401, route + ' / ' + cookie);
      assert.equal(response.headers.get('cache-control'), 'private, no-store'); assert.equal(response.headers.get('vary'), 'Cookie');
      assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow'); assert.ok(!(await response.text()).includes('downstream'));
    }
    const allowed = await f.request(route, 'fixture=admin');
    assert.equal(allowed.status, 200, route); assert.equal(await allowed.text(), 'downstream');
    assert.equal(allowed.headers.get('cache-control'), 'private, no-store');
  }
});

test('the login notice preserves a safe Live return path and works for OBS interaction', async t => {
  const {request} = await fixture(t);
  const response = await request('/obs/scenes?scene=starting&event=event-1');
  assert.equal(response.status, 401); assert.match(response.headers.get('content-type'), /^text\/html/);
  const html = await response.text(); assert.match(html, /互动/); assert.match(html, /独立会话/);
  const login = new URL(html.match(/href="([^"]+)"/)[1].replaceAll('&amp;', '&'));
  assert.equal(login.origin, 'https://signup.example.test'); assert.equal(login.pathname, '/login');
  assert.equal(login.searchParams.get('returnSite'), 'live'); assert.equal(login.searchParams.get('next'), '/obs/scenes?scene=starting&event=event-1');
  assert.equal((await request('/obs/studio', '', {method: 'HEAD'})).status, 401);
  assert.equal((await (await request('/obs/studio', '', {method: 'HEAD'})).arrayBuffer()).byteLength, 0);
});

test('strict OBS session response exposes only a safe identity and never accepts legacy admin authentication', async t => {
  const {request} = await fixture(t), route = '/api/v1/obs/session';
  assert.equal((await request(route)).status, 401); assert.equal((await request(route, 'src_live_access=legacy')).status, 401);
  assert.equal((await request(route, 'fixture=player')).status, 403);
  const response = await request(route, 'fixture=admin'), data = await response.json();
  assert.deepEqual(data, {ok: true, player: {uuid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', name: 'ObsAdmin', admin: true}});
  assert.equal((await request(route, 'fixture=admin', {method: 'POST'})).status, 405);
});

test('public scores and shared resources remain outside the OBS gate', async t => {
  const f = await fixture(t);
  for (const route of ['/', '/api/v1/events', '/api/v1/stream', '/api/v1/leaderboard', '/assets/src-main-logo.png', '/common.js', '/observer.html', '/assets/obsidian.png']) {
    assert.equal(obsPath(route), false, route);
    assert.equal(await (await f.request(route)).text(), 'downstream');
  }
  assert.equal(f.calls(), 0);
});

test('static OBS assets preserve the access gate private cache policy', async t => {
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('Vary', 'Cookie');
    if (!await serveStatic(req, res)) {res.writeHead(404); res.end();}
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {server.closeAllConnections(); server.close(resolve);}));
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/assets/obs/pack-manifest.json');
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store');
});

test('OBS client monitor rejects legacy booleans, clears on revocation and stops further checks', async () => {
  let mode = 'admin', denied = 0, scheduled, cancels = 0, calls = 0;
  const monitor = createObsSessionMonitor({fetcher: async (route, options) => {
    calls++; assert.equal(route, '/api/v1/obs/session'); assert.equal(options.credentials, 'same-origin'); assert.equal(options.cache, 'no-store');
    return {ok: mode !== 'error', json: async () => mode === 'admin' ? {player: {admin: true}} : mode === 'legacy' ? {admin: true} : {player: {admin: false}}};
  }, onDenied: () => denied++, schedule: callback => {scheduled = callback; return 7;}, cancel: id => {if (id === 7) cancels++;}});
  assert.equal(await monitor.start(), true); assert.equal(denied, 0);
  mode = 'legacy'; await scheduled(); assert.equal(denied, 1); assert.equal(cancels, 1);
  await monitor.check(); assert.equal(calls, 2); assert.equal(denied, 1);
});

test('OBS client monitor fails closed on revoked roles, 401/403 and account network failures', async () => {
  for (const mode of ['player', 401, 403, 'network']) {
    let denied = 0;
    const monitor = createObsSessionMonitor({fetcher: async () => {
      if (mode === 'network') throw Error('unavailable');
      return {ok: !Number.isInteger(mode), json: async () => ({player: {admin: mode === 'player' ? false : true}})};
    }, onDenied: () => denied++});
    assert.equal(await monitor.start(), false, mode); assert.equal(denied, 1, mode);
  }
});

test('a late session result cannot reauthorize a stopped OBS monitor', async () => {
  let finish, denied = 0;
  const monitor = createObsSessionMonitor({fetcher: () => new Promise(resolve => {finish = resolve;}), onDenied: () => denied++});
  const check = monitor.check(); monitor.stop(); finish({ok: true, json: async () => ({player: {admin: true}})});
  assert.equal(await check, false); assert.equal(denied, 0);
});

test('all OBS entry scripts begin with session authorization and the public home has no OBS entry', () => {
  const publicDir = path.resolve(import.meta.dirname, '../public');
  for (const filename of ['obs.js', 'obs-scenes.js', 'obs-scoreboard.js', 'obs-transition.js', 'obs-studio.js', 'obs-setup.js', 'obs-scoreboard-setup.js']) {
    const code = fs.readFileSync(path.join(publicDir, filename), 'utf8');
    assert.match(code, /await guardObsPage\(\)/, filename); assert.match(code, /src-obs-access-lost/, filename);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8'), /href=["']\/obs(?:\/|["'])/);
});
