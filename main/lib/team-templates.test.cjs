'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {createTeamTemplates, playerOf, groupedRoster, templates} = require('./team-templates.cjs');

async function fixture(t, overrides = {}) {
  const calls = [];
  const config = {content: {members: [{id: 'OfficialPlayer', skin: '/api/player-skins/' + 'a'.repeat(64) + '.png'}]}, champions: {fun: [{players: [{id: 'Champion', avatar: 'https://untrusted.example/face.png', email: 'private@example.test', password: 'never-return'}]}]}};
  const options = {
    accountSession: async req => req.headers.cookie === 'fixture=admin' ? {name: 'AdminPlayer', uuid: '12345678-1234-1234-1234-123456789abc', admin: true, password: 'private'} : req.headers.cookie === 'fixture=player' ? {name: 'Player', admin: false} : null,
    loadConfig: async () => config,
    readRegistrations: async () => [{mcId: 'Registered', qq: 'private', note: 'private'}],
    bridgeRequest: async (base, route) => {
      calls.push(route);
      if (route === '/api/internal/site-rounds') return {rounds: [{id: 'one', title: '本届赛事', ready: true, players: 1}, {id: 'draft', title: '未确认', ready: false, players: 1}]};
      return {ready: true, players: [{id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', name: 'RosterPlayer', team: '蓝队', password: 'private'}]};
    },
    lookup: async value => ({name: value, skin: '/api/player-skins/' + 'b'.repeat(64) + '.png'}),
    readJsonBody: async req => {const chunks = []; for await (const chunk of req) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks));},
    sendJson: (res, status, value) => {res.writeHead(status, {'Content-Type': 'application/json'}); res.end(JSON.stringify(value));},
    serveStatic: async (req, res, pathname, options) => {calls.push({pathname, options}); res.writeHead(200, {'Content-Type': 'text/plain'}); res.end(req.method === 'HEAD' ? undefined : 'protected static');},
    sameOrigin: req => !req.headers.origin || req.headers.origin === 'https://main.test',
    env: {SRC_REGISTRATION_INTERNAL_URL: 'http://127.0.0.1:5175', SRC_SITE_BRIDGE_KEY: 'fixture-only', SRC_REGISTRATION_PUBLIC_URL: 'https://signup.test'},
    ...overrides,
  };
  const handle = createTeamTemplates(options);
  const server = http.createServer(async (req, res) => {
    try { if (!await handle(req, res, new URL(req.url, 'http://localhost').pathname)) {res.writeHead(404); res.end();} }
    catch (error) {res.writeHead(error.statusCode || 500); res.end('fixture error');}
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {server.closeAllConnections(); server.close(resolve);}));
  const request = (route, cookie = '', init = {}) => {
    const address = 'http://127.0.0.1:' + server.address().port + route, headers = {...init.headers, ...(cookie ? {Cookie: cookie} : {})};
    if (!headers.Host) return fetch(address, {...init, redirect: 'manual', headers});
    return new Promise((resolve, reject) => {
      const outgoing = http.request(address, {method: init.method || 'GET', headers}, incoming => {
        const chunks = []; incoming.on('data', chunk => chunks.push(chunk)); incoming.on('end', () => resolve(new Response(Buffer.concat(chunks), {status: incoming.statusCode, headers: incoming.headers})));
      });
      outgoing.on('error', reject); outgoing.end(init.body);
    });
  };
  return {request, calls};
}

test('every feature resource requires a current privileged player account', async t => {
  const {request} = await fixture(t);
  for (const route of ['/team-templates/', '/team-templates/editor.js', '/team-templates/templates/blue.png', '/TEAM-TEMPLATES/editor.js', '/%74eam-templates/editor.js', '/team-templates%5ceditor.js']) {
    const anonymous = await request(route);
    assert.equal(anonymous.status, 302, route);
    const login = new URL(anonymous.headers.get('location'));
    assert.equal(login.origin, 'https://signup.test'); assert.equal(login.searchParams.get('next'), '/team-templates/');
    assert.equal((await request(route, 'fixture=player')).status, 403, route);
    assert.equal((await request(route, 'src_main_access=old-password-cookie')).status, 302, route);
    assert.equal((await request(route, 'fixture=admin')).status, 200, route);
  }
  for (const route of ['/api/admin/team-templates', '/api/admin/team-templates/avatar/RosterPlayer.png', '/api/admin/team-templates/lookup']) {
    assert.equal((await request(route)).status, 401, route);
    assert.equal((await request(route, 'fixture=player')).status, 403, route);
    assert.equal((await request(route, 'src_admin=old-password-cookie')).status, 401, route);
  }
});

test('dedicated template host maps its root, isolates public site routes, and protects shared assets', async t => {
  const {request, calls} = await fixture(t, {env: {SRC_TMLST_PUBLIC_ORIGIN: 'https://tmlst.example.test', SRC_REGISTRATION_PUBLIC_URL: 'https://signup.example.test'}});
  const init = {headers: {Host: 'tmlst.example.test'}};
  const anonymous = await request('/', '', init), login = new URL(anonymous.headers.get('location'));
  assert.equal(anonymous.status, 302); assert.equal(login.searchParams.get('returnSite'), 'tmlst'); assert.equal(login.searchParams.get('next'), '/');
  assert.equal((await request('/', 'fixture=player', init)).status, 403);
  assert.equal((await request('/', 'fixture=admin', init)).status, 200);
  assert.deepEqual(calls[0], {pathname: '/team-templates/index.html', options: {private: true}});
  for (const route of ['/api/site', '/games/', '/admin/', '/site-links.json']) assert.equal((await request(route, 'fixture=admin', init)).status, 404, route);
  for (const route of ['/assets/fonts/oxanium-400.ttf', '/assets/src-main-logo.png', '/assets/stadium/blue.png']) {
    assert.equal((await request(route, '', init)).status, 302); assert.equal((await request(route, 'fixture=player', init)).status, 403); assert.equal((await request(route, 'fixture=admin', init)).status, 200);
  }
  assert.equal((await request('/api/account/session', '', init)).status, 401);
  assert.equal((await request('/', '', {headers: {Host: 'tmlst.example.test.attacker.test'}})).status, 404);
});

test('catalog combines separate Live and signup sources and discards unrelated Live fields', async t => {
  const calls = [];
  const {request} = await fixture(t, {env: {SRC_REGISTRATION_INTERNAL_URL: 'http://127.0.0.1:5175', SRC_LIVE_INTERNAL_URL: 'http://127.0.0.1:8787', SRC_SITE_BRIDGE_KEY: 'fixture'}, bridgeRequest: async (base, route) => {
    calls.push({base, route});
    if (route === '/api/internal/site-team-template-rosters' && base.endsWith(':5175')) return {rounds: [{id: 'signup', name: '同届比赛', status: 'draft', players: [{name: 'SignupPlayer', team: '蓝队', role: 'member'}]}]};
    if (route === '/api/internal/site-team-template-rosters') throw Object.assign(Error('Earlier Live'), {status: 404});
    if (route === '/api/v1/events') return {events: [{id: 'live-id', name: '同届比赛'}]};
    return {players: [{id: 'b'.repeat(32), name: 'LivePlayer', team: '红队', streamUrl: 'private-stream', stats: {hidden: 'never-return'}, avatar: 'https://attacker.example/face.png'}]};
  }});
  const data = await (await request('/api/admin/team-templates', 'fixture=admin')).json();
  assert.equal(data.rosters.length, 2); assert.match(data.rosters[0].name, /^报名 · /); assert.equal(data.rosters[0].source, 'registration');
  assert.match(data.rosters[1].name, /^Live · /); assert.equal(data.rosters[1].source, 'live'); assert.equal(data.rosters[1].teams[0].players[0].name, 'LivePlayer');
  for (const secret of ['private-stream', 'never-return', 'attacker.example']) assert.ok(!JSON.stringify(data).includes(secret));
  assert.equal(calls[3].route, '/api/v1/leaderboard?eventId=live-id&limit=500&history=0');
});

test('Live unpublished roster feed takes priority and returns trusted main origin for header links', async t => {
  const calls = [];
  const {request} = await fixture(t, {env: {SRC_LIVE_INTERNAL_URL: 'http://127.0.0.1:8787', SRC_SITE_BRIDGE_KEY: 'fixture', SRC_MAIN_PUBLIC_ORIGIN: 'https://mcsrc.cn'}, bridgeRequest: async (base, route) => {
    calls.push(route); return {rounds: [{id: 'unpublished', name: '新赛季', status: 'draft', players: [{name: 'DraftLive', uuid: 'c'.repeat(32), team: '蓝队', secret: 'do-not-export'}]}]};
  }});
  const data = await (await request('/api/admin/team-templates', 'fixture=admin')).json();
  assert.equal(data.rosters[0].source, 'live'); assert.equal(data.rosters[0].status, 'draft'); assert.match(data.rosters[0].name, /未发布草稿/);
  assert.equal(data.mainOrigin, 'https://mcsrc.cn'); assert.ok(!JSON.stringify(data).includes('do-not-export'));
  assert.deepEqual(calls, ['/api/internal/site-team-template-rosters']);
});

test('catalog imports confirmed rosters and exposes only editor identity fields', async t => {
  const {request, calls} = await fixture(t);
  const response = await request('/api/admin/team-templates', 'fixture=admin');
  assert.equal(response.status, 200); assert.match(response.headers.get('cache-control'), /private, no-store/); assert.equal(response.headers.get('vary'), 'Cookie');
  const data = await response.json();
  assert.equal(data.templates.length, 9); assert.equal(data.templates.find(item => item.id === 'blue').name, '蓝色雪地兔');
  assert.deepEqual(data.rosters[0].teams.map(team => [team.id, team.name]), [['blue', '蓝色雪地兔']]);
  assert.equal(data.rosters[0].teams[0].players[0].uuid, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  assert.deepEqual(data.players.map(player => player.name), ['Champion', 'OfficialPlayer', 'Registered', 'RosterPlayer']);
  assert.equal(data.players.find(player => player.name === 'OfficialPlayer').skin, '/api/player-skins/' + 'a'.repeat(64) + '.png');
  assert.ok(!JSON.stringify(data).includes('password')); assert.ok(!JSON.stringify(data).includes('private@example.test')); assert.ok(!JSON.stringify(data).includes('untrusted.example'));
  assert.deepEqual(calls, ['/api/internal/site-team-template-rosters', '/api/internal/site-rounds', '/api/internal/site-finalized-roster?roundId=one']);
});

test('catalog prefers saved draft assignments before roster or invitation confirmation', async t => {
  const calls = [];
  const {request} = await fixture(t, {bridgeRequest: async (base, route) => {
    calls.push(route);
    return {rounds: [{id: 'draft', name: '本届报名', status: 'draft', players: [{name: 'DraftPlayer', uuid: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', team: '蓝队', role: 'member'}, {name: 'Substitute', team: '蓝队', role: 'substitute'}]}, {id: 'confirmed', name: '上届名单', status: 'confirmed', players: [{name: 'PastPlayer', team: '红队', role: 'member'}]}]};
  }});
  const response = await request('/api/admin/team-templates', 'fixture=admin'), data = await response.json();
  assert.equal(response.status, 200); assert.equal(data.rosters.length, 2);
  assert.equal(data.rosters[0].status, 'draft'); assert.match(data.rosters[0].name, /分队草稿/);
  assert.equal(data.rosters[0].teams[0].players[0].name, 'DraftPlayer'); assert.equal(data.rosters[0].teams[0].players.length, 1);
  assert.equal(data.rosters[0].teams.find(team => team.id === 'white').name, '替补');assert.equal(data.rosters[0].teams.find(team => team.id === 'white').players[0].name, 'Substitute');
  assert.equal(data.rosters[1].status, 'confirmed'); assert.match(data.rosters[1].name, /已确认分队/);
  assert.equal(data.rosterWarning, undefined); assert.deepEqual(calls, ['/api/internal/site-team-template-rosters']);
});

test('unavailable roster service preserves manual editing and local players', async t => {
  const {request} = await fixture(t, {bridgeRequest: async () => {throw Error('internal secret');}});
  const response = await request('/api/admin/team-templates', 'fixture=admin');
  const data = await response.json();
  assert.equal(response.status, 200); assert.deepEqual(data.rosters, []); assert.equal(data.players.length, 3); assert.ok(data.rosterWarning); assert.ok(!JSON.stringify(data).includes('internal secret'));
});

test('lookup rejects cross-origin writes, simple forms and unsupported methods', async t => {
  const {request} = await fixture(t);
  const post = {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({player: 'NewPlayer'})};
  assert.equal((await request('/api/admin/team-templates/lookup', 'fixture=admin', {...post, headers: {...post.headers, Origin: 'https://attacker.test'}})).status, 403);
  assert.equal((await request('/api/admin/team-templates/lookup', 'fixture=admin', {...post, headers: {'Content-Type': 'text/plain'}})).status, 415);
  assert.equal((await request('/api/admin/team-templates', 'fixture=admin', post)).status, 405);
  const response = await request('/api/admin/team-templates/lookup', 'fixture=admin', post);
  assert.equal(response.status, 200); assert.equal((await response.json()).name, 'NewPlayer');
});

test('avatar proxy is same-origin, bounded and checks PNG metadata', async t => {
  const png = Buffer.alloc(33); Buffer.from('89504e470d0a1a0a', 'hex').copy(png); png.write('IHDR', 12); png.writeUInt32BE(64, 16); png.writeUInt32BE(64, 20);
  const fetched = [];
  const {request} = await fixture(t, {fetchImpl: async (url, init) => {fetched.push({url: String(url), init}); return new Response(png, {headers: {'Content-Type': 'image/png', 'X-Avatar-Format': 'skin'}});}});
  const response = await request('/api/admin/team-templates/avatar/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png', 'fixture=admin');
  assert.equal(response.status, 200); assert.equal(response.headers.get('x-avatar-format'), 'skin'); assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  assert.equal(fetched[0].url, 'http://127.0.0.1:5175/api/player/avatar/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png');
  assert.equal(fetched[0].init.redirect, 'error'); assert.equal(fetched[0].init.headers, undefined);
  assert.equal((await request('/api/admin/team-templates/avatar/invalid%20id.png', 'fixture=admin')).status, 400);
});

test('avatar fallback and default metadata survive the proxy without weakening account access checks', async t => {
  const png = Buffer.alloc(33); Buffer.from('89504e470d0a1a0a', 'hex').copy(png); png.write('IHDR', 12); png.writeUInt32BE(64, 16); png.writeUInt32BE(64, 20);
  let upstream = {}, fetched = 0;
  const {request} = await fixture(t, {fetchImpl: async () => {fetched++; return new Response(png, {headers: {'Content-Type': 'image/png', ...upstream}});}});
  const route = '/api/admin/team-templates/avatar/TestPlayer.png';
  assert.equal((await request(route)).status, 401); assert.equal((await request(route, 'fixture=player')).status, 403); assert.equal(fetched, 0);
  const variants = [
    [{'X-Avatar-Source': 'fallback'}, 'fallback', 'unavailable'],
    [{'X-Avatar-State': 'default'}, 'fallback', 'default'],
    [{'X-Avatar-Source': 'player', 'X-Avatar-State': 'unavailable'}, 'fallback', 'unavailable'],
    [{'X-Avatar-Source': 'fallback', 'X-Avatar-State': 'default'}, 'fallback', 'default'],
    [{'X-Avatar-Format': 'skin', 'X-Avatar-State': 'stale'}, 'player', 'stale'],
    [{'X-Avatar-Format': 'skin', 'X-Avatar-State': 'ready'}, 'player', 'ready'],
    [{'X-Avatar-State': 'untrusted-state'}, 'player', 'ready'],
  ];
  for (const [headers, source, state] of variants) {
    upstream = headers;
    const response = await request(route, 'fixture=admin');
    assert.equal(response.status, 200); assert.equal(response.headers.get('x-avatar-source'), source); assert.equal(response.headers.get('x-avatar-state'), state); assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  }
});

function avatarPng(width = 64, height = 64, value = 0) {
  const bytes = Buffer.alloc(34); Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes); bytes.write('IHDR', 12); bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20); bytes[33] = value;
  return bytes;
}
const avatarEnv = {SRC_LIVE_INTERNAL_URL: 'http://127.0.0.1:8787', SRC_REGISTRATION_INTERNAL_URL: 'http://127.0.0.1:5175'};

test('avatar prefers the exact Live skin over a fast signup fallback and infers the missing skin header', async t => {
  const live = avatarPng(64, 32, 7), signup = avatarPng(128, 128, 9), fetched = [];
  const {request} = await fixture(t, {env: avatarEnv, fetchImpl: async (url, init) => {
    fetched.push({url: String(url), init});
    if (url.port === '8787') { await new Promise(resolve => setTimeout(resolve, 10)); return new Response(live, {headers: {'Content-Type': 'image/png'}}); }
    return new Response(signup, {headers: {'Content-Type': 'image/png', 'X-Avatar-Source': 'fallback'}});
  }});
  const route = '/api/admin/team-templates/avatar/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.png';
  assert.equal((await request(route)).status, 401); assert.equal((await request(route, 'fixture=player')).status, 403); assert.equal(fetched.length, 0);
  const response = await request(route, 'fixture=admin');
  assert.equal(response.status, 200); assert.equal(response.headers.get('x-avatar-format'), 'skin'); assert.equal(response.headers.get('x-avatar-source'), 'player'); assert.equal(response.headers.get('x-avatar-state'), 'ready');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), live); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.ok(fetched.some(call => call.url === 'http://127.0.0.1:8787/api/v1/avatar/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'));
  assert.ok(fetched.every(call => call.init.headers === undefined && call.init.redirect === 'error'));
});

test('Live black, malformed, oversized and failed responses fall back to the signup image', async t => {
  const signup = avatarPng(64, 64, 11);
  const variants = [
    () => new Response('<svg/>', {headers: {'Content-Type': 'image/svg+xml'}}),
    () => new Response('not a PNG', {headers: {'Content-Type': 'image/png'}}),
    () => new Response(avatarPng(128, 128), {headers: {'Content-Type': 'image/png'}}),
    () => new Response(avatarPng(), {headers: {'Content-Type': 'image/png', 'X-Avatar-State': 'default'}}),
    () => new Response(avatarPng(), {headers: {'Content-Type': 'image/png', 'Content-Length': '262145'}}),
    () => new Response(Buffer.alloc(262145), {headers: {'Content-Type': 'image/png'}}),
    () => new Response('unavailable', {status: 503}),
    () => { throw Error('upstream private diagnostic'); },
  ];
  let variant = variants[0];
  const {request} = await fixture(t, {env: avatarEnv, fetchImpl: async url => url.port === '8787' ? variant() : new Response(signup, {headers: {'Content-Type': 'image/png', 'X-Avatar-Format': 'skin', 'X-Avatar-State': 'stale'}})});
  for (variant of variants) {
    const response = await request('/api/admin/team-templates/avatar/LivePlayer.png', 'fixture=admin');
    assert.equal(response.status, 200); assert.equal(response.headers.get('x-avatar-format'), 'skin'); assert.equal(response.headers.get('x-avatar-state'), 'stale');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), signup);
  }
});

test('Live works without signup and avatar sources are restricted to fixed loopback image routes', async t => {
  const fetched = [], live = avatarPng();
  const {request} = await fixture(t, {env: {SRC_LIVE_INTERNAL_URL: 'http://127.0.0.1:8787', SRC_REGISTRATION_INTERNAL_URL: 'https://external.example/'}, fetchImpl: async url => {
    fetched.push(String(url)); return new Response(live, {headers: {'Content-Type': 'image/png'}});
  }});
  const response = await request('/api/admin/team-templates/avatar/LivePlayer.png', 'fixture=admin', {method: 'HEAD'});
  assert.equal(response.status, 200); assert.equal(response.headers.get('x-avatar-format'), 'skin'); assert.equal((await response.arrayBuffer()).byteLength, 0);
  assert.deepEqual(fetched, ['http://127.0.0.1:8787/api/v1/avatar/LivePlayer']);
});

test('both failed avatar services return a safe error for the black frontend fallback', async t => {
  const {request} = await fixture(t, {env: avatarEnv, fetchImpl: async () => {throw Error('upstream private diagnostic');}});
  const response = await request('/api/admin/team-templates/avatar/LivePlayer.png', 'fixture=admin');
  assert.equal(response.status, 502); assert.ok(!(await response.text()).includes('private diagnostic'));
});

test('identity conversion rejects unsafe assets and groups canonical aliases without duplicates', () => {
  assert.equal(playerOf({name: '<script>'}), null);
  const player = playerOf({id: 'TestPlayer', skin: '/assets/../private.png', avatar: '//attacker.test/a.png'});
  assert.equal(player.skin, undefined); assert.equal(player.avatar, '/api/admin/team-templates/avatar/TestPlayer.png');
  assert.equal(groupedRoster('id', 'name', [{name: 'One', team: 'blue'}, {name: 'one', team: '蓝色雪地兔'}, {name: 'Two', team: '蓝队'}]).teams[0].players.length, 2);
  assert.ok(templates().every(template => /^\/team-templates\/templates\/[a-z]+\.png$/.test(template.image)));
});
