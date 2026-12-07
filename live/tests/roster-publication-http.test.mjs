import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {TEAMS} from '../public/teams.js';

const adminCookie = 'src_player=' + 'a'.repeat(64), playerCookie = 'src_player=' + 'b'.repeat(64);
const legacyKey = 'isolated-publication-admin-key', accountKey = 'isolated-publication-account-bridge', siteKey = 'isolated-publication-site-bridge';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const players = TEAMS.flatMap((team, index) => Array.from({length: 4}, (_, offset) => ({
  id: `00000000-0000-4000-8000-${String(index * 4 + offset + 1).padStart(12, '0')}`,
  name: `Secret${index}_${offset}`, team: team.name, score: 0, online: true,
})));

async function until(work, label, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {const value = await work(); if (value) return value; await delay(20);}
  throw Error('Timed out: ' + label);
}

async function fixture(t, {runtime = false} = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'src-roster-http-')), root = path.resolve(import.meta.dirname, '../..');
  const bridge = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, body) => {res.writeHead(status, {'Content-Type': 'application/json'}); res.end(JSON.stringify(body));};
    if (url.pathname === '/api/internal/player-session') {
      if (req.headers['x-src-bridge'] !== accountKey) return send(403, {});
      const admin = req.headers.cookie === adminCookie, player = req.headers.cookie === playerCookie;
      return send(200, {player: admin || player ? {uuid: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: admin ? 'FixtureAdmin' : 'FixturePlayer', admin, owner: false} : null});
    }
    if (req.headers['x-src-site-bridge'] !== siteKey) return send(403, {});
    if (url.pathname === '/api/internal/player-streams') {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const data = JSON.parse(Buffer.concat(chunks));
      return send(200, {players: data.ids.map(id => ({id, streamUrl: 'https://live.bilibili.com/24106904'}))});
    }
    if (url.pathname === '/api/internal/site-stream-roster') return send(200, {ready: true, roundId: 'fixture-round', sourceId: url.searchParams.get('sourceId'), players: []});
    if (url.pathname === '/api/internal/site-finalized-roster') return send(200, {ready: true, roundId: 'import-round', title: 'Confirmed private import', revision: 'confirmed-invites', players});
    return send(404, {});
  });
  await new Promise(resolve => bridge.listen(0, '127.0.0.1', resolve));
  const bridgeOrigin = 'http://127.0.0.1:' + bridge.address().port;
  const script = `
    import {once} from 'node:events';
    import {createSiteEvents} from './server/site-events.js';
    import {bindSync} from './server/mc-sync.js';
    import {rosterPublication,publishRosterTeams} from './server/roster-publication.js';
    const {server,leagues}=await import('./server/server.js');
    let rows=JSON.parse(process.env.FIXTURE_ROSTER);
    const site=createSiteEvents(leagues,{fetchRoster:async()=>({ready:true,roundId:'fixture-round',reason:'所有邀请已确认',players:rows})});
    const auto=leagues.create({name:'Auto Confirmed',scheduledAt:new Date(Date.now()+300000).toISOString()},{sourceId:'fixture-source',rosterMode:'registration',scheduleHash:'',missing:false});
    const store=leagues.get(auto.id,true);
    await site.updateRoster(store);leagues.publish(auto.id);leagues.activate(auto.id);
    const imported=leagues.create({name:'Private Import'});
    const eight=leagues.create({name:'Eight Teams'});
    const eightStore=leagues.get(eight.id,true);eightStore.applyIngest({mode:'set',replace:true,players:rows});leagues.publish(eight.id);
    let runtime;
    if(process.env.FIXTURE_RUNTIME==='true'){
      runtime=leagues.create({name:'Runtime roster',scheduledAt:new Date(Date.now()+300000).toISOString()});
      const live=leagues.get(runtime.id,true);live.applyIngest({mode:'set',replace:true,players:rows});leagues.publish(runtime.id);
      bindSync(live,{serverId:'runtime-mc',runId:'runtime-run'});
      for(const team of ['red','blue'])publishRosterTeams(live,{revision:rosterPublication(live).revision,batchSize:1,teamIds:[team]});
    }
    if(!server.listening)await once(server,'listening');
    process.send({ready:true,origin:'http://127.0.0.1:'+server.address().port,events:{auto:auto.id,imported:imported.id,eight:eight.id,...(runtime?{runtime:runtime.id}:{})}});
    process.on('message',async input=>{try{
      if(input.action==='sync')await site.updateRoster(store);
      if(input.action==='activate-runtime')leagues.activate(runtime.id);
      if(input.action==='score'){store.applyIngest({mode:'set',players:[{...rows[24],score:111}]});store.saveNow();}
      if(input.action==='rename'){rows=rows.map((p,i)=>i? p:{...p,name:'ChangedFirst'});await site.updateRoster(store);}
      process.send({serial:input.serial,ok:true});
    }catch{process.send({serial:input.serial,ok:false});}});
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    cwd: path.join(root, 'live'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {...process.env, SRC_HOST: '127.0.0.1', SRC_PORT: '0', SRC_DATA_FILE: path.join(temp, 'leaderboard.json'), SRC_SEED: 'empty',
      SRC_DISABLE_AUTH: 'false', SRC_ADMIN_KEY: legacyKey, SRC_API_KEY: 'isolated-publication-ingest-key', SRC_ADMIN_CREDENTIALS_FILE: '',
      SRC_ACCOUNTS_INTERNAL_URL: bridgeOrigin, SRC_ACCOUNTS_BRIDGE_KEY: accountKey, SRC_REGISTRATION_INTERNAL_URL: bridgeOrigin,
      SRC_REGISTRATION_PUBLIC_URL: 'https://signup.example.test', SRC_MAIN_INTERNAL_URL: '', SRC_MAIN_ORIGIN: '', SRC_SITE_BRIDGE_KEY: siteKey,
      SRC_PLAYER_COOKIE_DOMAIN: '', COOKIE_SECURE: 'false', FIXTURE_ROSTER: JSON.stringify(players), FIXTURE_RUNTIME: String(runtime)},
  });
  let output = ''; child.stdout.on('data', chunk => {output += chunk;}); child.stderr.on('data', chunk => {output += chunk;});
  t.after(async () => {
    if (child.exitCode === null) {child.kill(); await once(child, 'exit');}
    await new Promise(resolve => {bridge.closeAllConnections(); bridge.close(resolve);});
    assert.equal(path.dirname(path.resolve(temp)), path.resolve(os.tmpdir())); assert.ok(path.basename(temp).startsWith('src-roster-http-'));
    fs.rmSync(temp, {recursive: true, force: true});
  });
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Isolated Live startup timed out')), 12000);
    child.once('error', error => {clearTimeout(timer); reject(error);});
    child.once('exit', () => {clearTimeout(timer); reject(Error('Isolated Live exited: ' + output));});
    child.on('message', value => {if (value.ready) {clearTimeout(timer); resolve(value);}});
  });
  let serial = 0;
  const command = action => new Promise((resolve, reject) => {
    const id = ++serial, timer = setTimeout(() => {child.off('message', handler); reject(Error('Fixture command timed out'));}, 5000);
    const handler = value => {if (value.serial !== id) return; clearTimeout(timer); child.off('message', handler); value.ok ? resolve() : reject(Error('Fixture command failed'));};
    child.on('message', handler); child.send({serial: id, action});
  });
  const request = (route, {cookie, method = 'GET', body, headers = {}} = {}) => fetch(ready.origin + route, {method, redirect: 'manual', signal: AbortSignal.timeout(10000),
    headers: {...(cookie ? {Cookie: cookie} : {}), ...(body === undefined ? {} : {'Content-Type': 'application/json'}), ...headers}, ...(body === undefined ? {} : {body: JSON.stringify(body)})});
  const json = async (route, init = {}, expected = 200) => {
    const response = await request(route, init), data = await response.json();
    assert.equal(response.status, expected, route + ': ' + JSON.stringify(data)); return data;
  };
  return {...ready, command, request, json};
}

async function openFeed(origin, eventId) {
  const controller = new AbortController(), response = await fetch(origin + '/api/v1/stream?eventId=' + eventId, {signal: controller.signal});
  assert.equal(response.status, 200);
  let failure;
  const frames = [], work = (async () => {
    let buffer = ''; const decoder = new TextDecoder();
    try {
      for await (const bytes of response.body) {
        buffer += decoder.decode(bytes, {stream: true});
        let index;
        while ((index = buffer.indexOf('\n\n')) !== -1) {
          const raw = buffer.slice(0, index); buffer = buffer.slice(index + 2);
          const event = raw.match(/^event: (.+)$/m)?.[1], value = raw.match(/^data: (.+)$/m)?.[1];
          if (event && value) frames.push({event, data: JSON.parse(value)});
        }
      }
    } catch (error) {if (error.name !== 'AbortError') failure = error;}
  })();
  return {frames, wait: predicate => until(() => {if (failure) throw failure; return frames.find(predicate);}, 'SSE publication state'), async close() {controller.abort(); await work;}};
}

function noHidden(value, visibleIds) {
  const raw = JSON.stringify(value);
  for (const player of players) if (!visibleIds.has(player.id)) {assert.ok(!raw.includes(player.id), 'hidden UUID must not be serialized'); assert.ok(!raw.includes(player.name), 'hidden player name must not be serialized');}
  for (const privateField of ['rosterHash', 'registrationImport', 'signature', 'registrationRoundId']) assert.ok(!raw.includes(privateField), 'private publication metadata must not be serialized');
}

test('real HTTP, SSE and bridges keep accepted rosters private until explicit 1/4/8-team publication; OBS requires account admin', {timeout: 50000}, async t => {
  const f = await fixture(t), id = f.events.auto, pub = '/api/v1/admin/events/' + id + '/roster-publication';
  const admin = {cookie: adminCookie}, mutation = body => ({...admin, method: 'POST', body, headers: {Origin: f.origin}});
  const view = () => f.json(pub, admin);
  const publish = async (batchSize, teamIds, route = pub, options) => {
    const current = route === pub ? await view() : await f.json(route, options);
    return f.json(route.split('?')[0], route === pub ? mutation({revision: current.revision, batchSize, ...(teamIds ? {teamIds} : {})})
      : {method: 'POST', headers: {'x-src-site-bridge': siteKey}, body: {...Object.fromEntries(new URL(route, f.origin).searchParams), revision: current.revision, batchSize, teamIds}});
  };
  const publicState = async visible => {
    for (const route of ['/api/v1/leaderboard', '/api/v1/teams', '/api/v1/export', '/api/v1/streams']) {
      const data = await f.json(route + '?eventId=' + id); noHidden(data, visible);
      if (Array.isArray(data.players) && route !== '/api/v1/streams') assert.equal(data.players.length, visible.size);
    }
    const events = await f.json('/api/v1/events'); noHidden(events, visible);
    const event = events.events.find(event => event.id === id); assert.equal(event.players, visible.size);
  };

  // Genuine production updateRoster() has already imported every accepted invitation.
  assert.equal((await view()).teams.reduce((sum, team) => sum + team.size, 0), 32);
  assert.equal((await view()).publishedCount, 0); await publicState(new Set());
  await f.json('/api/v1/players/' + players[0].id + '?eventId=' + id, {}, 404);
  await f.json('/api/v1/players/' + players[0].name + '?eventId=' + id, {}, 404);
  const feed = await openFeed(f.origin, id); t.after(() => feed.close());
  noHidden((await feed.wait(frame => frame.event === 'snapshot')).data, new Set());
  await f.command('sync'); assert.equal((await view()).publishedCount, 0);
  let before = feed.frames.length; await f.command('score');
  noHidden((await feed.wait(frame => feed.frames.indexOf(frame) >= before && frame.event === 'snapshot')).data, new Set());

  for (const auth of [{}, {headers: {Authorization: 'Bearer ' + legacyKey}}]) {await f.json(pub, auth, 401); await f.json(pub, {...auth, method: 'POST', body: {batchSize: 8}}, 401);}
  await f.json(pub, {cookie: playerCookie}, 403);
  const initial = await view();
  await f.json(pub, {...admin, method: 'POST', body: {revision: initial.revision, batchSize: 1}}, 403);
  await f.json(pub, {...mutation({revision: initial.revision, batchSize: 1}), headers: {Origin: 'https://foreign.example'}}, 403);
  await f.json(pub, mutation({revision: initial.revision, batchSize: 2}), 400);

  before = feed.frames.length; const first = await publish(1);
  assert.equal(first.publishedCount, 1);
  const red = new Set(players.slice(0, 4).map(player => player.id)); await publicState(red);
  const firstFrame = await feed.wait(frame => feed.frames.indexOf(frame) >= before && frame.event === 'snapshot' && frame.data.players.length === 4); noHidden(firstFrame.data, red);
  const streams = await until(async () => {
    const data = await f.json('/api/v1/streams?eventId=' + id);
    noHidden(data, red); return data.players.length === 4 ? data : null;
  }, 'the real stream profile poll exposes only the one released team');
  assert.deepEqual(new Set(streams.players.map(player => player.id)), red);
  await f.json(pub, mutation({revision: initial.revision, batchSize: 1}), 409);
  await f.json('/api/v1/players/' + players[5].id + '?eventId=' + id, {}, 404);
  assert.equal((await f.json('/api/v1/players/' + players[0].id + '?eventId=' + id)).player.name, players[0].name);

  before = feed.frames.length; const four = await publish(4, TEAMS.slice(1, 5).map(team => team.id));
  assert.equal(four.publishedCount, 5);
  const fiveTeams = new Set(players.slice(0, 20).map(player => player.id)); await publicState(fiveTeams);
  noHidden((await feed.wait(frame => feed.frames.indexOf(frame) >= before && frame.event === 'snapshot' && frame.data.players.length === 20)).data, fiveTeams);

  // A roster revision revokes only the changed team's signature and sends a full replacement snapshot.
  before = feed.frames.length; await f.command('rename'); assert.equal((await view()).publishedCount, 4);
  const unchanged = new Set(players.slice(4, 20).map(player => player.id)); await publicState(unchanged);
  const revoked = await feed.wait(frame => feed.frames.indexOf(frame) >= before && frame.event === 'snapshot' && frame.data.players.length === 16);
  noHidden(revoked.data, unchanged); assert.ok(!JSON.stringify(revoked.data).includes('ChangedFirst'));
  await f.json('/api/v1/players/' + players[0].id + '?eventId=' + id, {}, 404);

  const internal = '/api/internal/site-roster-publication?sourceId=fixture-source', internalHeaders = {headers: {'x-src-site-bridge': siteKey}};
  await f.json(internal, {}, 403); assert.equal((await f.json(internal, internalHeaders)).publishedCount, 4);
  await publish(1, ['blue'], internal, internalHeaders); assert.equal((await view()).publishedCount, 5);
  const byRound = '/api/internal/site-roster-publication?roundId=fixture-round';
  await publish(1, ['purple'], byRound, internalHeaders); assert.equal((await view()).publishedCount, 6);
  await f.json(internal + '&roundId=fixture-round', internalHeaders, 400);

  // Private finalized-roster import and the old event publish action still do not reveal membership.
  const preview = await f.json('/api/v1/admin/registration-roster?roundId=import-round&eventId=' + f.events.imported, admin);
  await f.json('/api/v1/admin/events/' + f.events.imported + '/registration-import', mutation({roundId: 'import-round', revision: preview.revision, confirm: true}));
  await f.json('/api/v1/admin/events/' + f.events.imported + '/publish', mutation({}));
  const imported = await f.json('/api/v1/leaderboard?eventId=' + f.events.imported); assert.equal(imported.players.length, 0); noHidden(imported, new Set());
  const eightRoute = '/api/v1/admin/events/' + f.events.eight + '/roster-publication', eightView = await f.json(eightRoute, admin);
  const eight = await f.json(eightRoute, mutation({revision: eightView.revision, batchSize: 8})); assert.equal(eight.publishedCount, 8);
  assert.equal((await f.json('/api/v1/leaderboard?eventId=' + f.events.eight)).players.length, 32);

  for (const route of ['/obs/studio', '/obs/setup', '/obs/scenes', '/obs/scoreboard/setup', '/assets/obs/pack-manifest.json', '/api/v1/obs/session', '/%6fbs/studio', '/OBS-STUDIO.HTML']) {
    for (const init of [{}, {cookie: playerCookie}, {headers: {Authorization: 'Bearer ' + legacyKey}}]) {
      const response = await f.request(route, init); assert.equal(response.status, init.cookie ? 403 : 401, route);
      assert.equal(response.headers.get('cache-control'), 'private, no-store', route); assert.equal(response.headers.get('vary'), 'Cookie');
    }
  }
  for (const route of ['/obs/studio', '/obs/scenes', '/assets/obs/pack-manifest.json', '/api/v1/obs/session']) {
    const response = await f.request(route, admin); assert.equal(response.status, 200, route); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  }
});

test('authenticated MC replacements, renames, swaps and temporary vacancies update all public views of released teams during a match', {timeout: 30000}, async t => {
  const f = await fixture(t, {runtime: true}), id = f.events.runtime;
  await f.command('activate-runtime');
  let current = players.map(player => ({id: player.id, name: player.name, teamId: TEAMS.find(team => team.name === player.team).id})), sequence = 0;
  const scores = Object.fromEntries(players.map((player, index) => [player.id, index + 100]));
  const packet = (phase = 'between') => ({schemaVersion: 1, eventId: id, serverId: 'runtime-mc', runId: 'runtime-run', sequence: ++sequence, resetGeneration: 0, phase,
    rounds: [{number: 1, gameId: 'bunny-party', multiplier: 1, complete: true, startedAt: 100, completedAt: 200,
      players: Object.entries(scores).map(([id, rawScore]) => ({id, rawScore})), teams: TEAMS.map((team, index) => ({id: team.id, rawScore: 1000 + index, score: 1000 + index}))}],
    roster: current, players: current.map(player => ({id: player.id, online: true})), rosterSync: {authority: 'minecraft', applied: true, players: current.length},
    remainingSeconds: 0, clockRunning: false, paused: false,
    ...(phase === 'finished' ? {final: {teams: ['red', 'blue'], goals: {red: 1, blue: 0}, winner: 'red', durationSeconds: 300, finishedAt: Date.now()}} : {})});
  const sync = body => f.json('/api/v2/sync', {method: 'POST', body, headers: {Authorization: 'Bearer isolated-publication-ingest-key'}});
  const first = packet(); await f.json('/api/v2/sync', {method: 'POST', body: first}, 401); await sync(first);
  const feed = await openFeed(f.origin, id); t.after(() => feed.close());
  await feed.wait(frame => frame.event === 'snapshot' && frame.data.players.length === 8);
  const old = current[0], entrant = {...old, id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', name: 'NewRunner'};
  current = current.map(player => player.id === old.id ? entrant : player); scores[entrant.id] = 0;
  const redSwap = current[1], blueSwap = current[20];
  current = current.map(player => player.id === redSwap.id ? {...player, teamId: 'blue'} : player.id === blueSwap.id ? {...player, teamId: 'red', name: 'CurrentBlue'} : player);
  current = current.filter(player => player.id !== players[2].id);
  const frameStart = feed.frames.length; await sync(packet());
  const expected = new Set(current.filter(player => ['red', 'blue'].includes(player.teamId)).map(player => player.id)); assert.equal(expected.size, 7);
  const nextFrame = await feed.wait(frame => feed.frames.indexOf(frame) >= frameStart && frame.event === 'snapshot' && frame.data.players.some(player => player.id === entrant.id));
  assert.deepEqual(new Set(nextFrame.data.players.map(player => player.id)), expected); noHidden(nextFrame.data, expected);
  for (const route of ['/api/v1/leaderboard', '/api/v1/export']) {
    const data = await f.json(route + '?eventId=' + id); assert.deepEqual(new Set(data.players.map(player => player.id)), expected); noHidden(data, expected);
    assert.equal(data.players.find(player => player.id === entrant.id).score, 0);
    assert.equal(data.players.find(player => player.id === blueSwap.id).name, 'CurrentBlue');
  }
  const teams = (await f.json('/api/v1/teams?eventId=' + id)).teams;
  assert.deepEqual(new Set(teams.map(team => team.name)), new Set([TEAMS[0].name, TEAMS[5].name]));
  await f.json('/api/v1/players/' + old.id + '?eventId=' + id, {}, 404);
  await f.json('/api/v1/players/' + players[4].id + '?eventId=' + id, {}, 404);
  assert.equal((await f.json('/api/v1/players/' + entrant.id + '?eventId=' + id)).player.name, 'NewRunner');
  const streams = await until(async () => {const value = await f.json('/api/v1/streams?eventId=' + id); return value.players.some(player => player.id === entrant.id) ? value : null;}, 'replacement stream profile appears without republishing');
  assert.deepEqual(new Set(streams.players.map(player => player.id)), expected); noHidden(streams, expected);
  const streamFrame = await feed.wait(frame => feed.frames.indexOf(frame) >= frameStart && frame.event === 'streams' && frame.data.players.some(player => player.id === entrant.id));
  assert.deepEqual(new Set(streamFrame.data.players.map(player => player.id)), expected);
  const adminView = await f.json('/api/v1/admin/events/' + id, {headers: {Authorization: 'Bearer ' + legacyKey}});
  assert.equal(adminView.event.tournament.rounds[0].scores[old.id], 100, 'leaving the current roster cannot delete historical scores');
  assert.equal(adminView.event.tournament.rounds[0].teamScores[TEAMS[0].name].score, 1000);
  await sync(packet('finished'));
  assert.deepEqual(new Set((await f.json('/api/v1/leaderboard?eventId=' + id)).players.map(player => player.id)), expected);
});
