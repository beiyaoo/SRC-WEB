import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {createQqTemplateImages} from '../lib/qq-template-images.mjs';
import {createQqBot} from '../lib/qq-bot.mjs';
import {renderRosterPoster} from '../lib/qq-poster.mjs';

const require = createRequire(import.meta.url);
const {createTeamTemplateImages} = require('../../main/lib/team-template-images.cjs');
const {createTeamTemplateImageRoutes} = require('../../main/lib/team-template-image-routes.cjs');
const teamIds = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const bridgeKey = 'fixture-workshop-integration-key';

function officialTeams() {
  return teamIds.map((id, index) => ({id, name: id, ready: true, published: false, size: 3, expectedSize: 3,
    players: Array.from({length: 3}, (_, slot) => ({id: (index * 4 + slot + 1).toString(16).padStart(32, '0'), name: `Player_${index}_${slot}`})),
  }));
}
const metadataPlayers = teams => teams.flatMap(team => team.players.map(player => ({...player, team: team.id})));

async function fixture(t) {
  const store = createTeamTemplateImages(), sourceTeams = officialTeams(), saved = new Map(), requests = [], routeErrors = [], bots = [];
  for (const team of sourceTeams) {
    const bytes = renderRosterPoster({teams: [team], eventId: 'WORKSHOP_SAVED_' + team.id});
    const receipt = store.save({sourceId: 'live:eventone', kind: 'team', teamId: team.id, players: metadataPlayers([team]), imageData: bytes.toString('base64')});
    saved.set(team.id, {bytes, sha256: receipt.sha256});
  }
  const overview = renderRosterPoster({teams: sourceTeams, eventId: 'WORKSHOP_SAVED_OVERVIEW'});
  const receipt = store.save({sourceId: 'live:eventone', kind: 'overview', players: metadataPlayers(sourceTeams), imageData: overview.toString('base64')});
  saved.set('overview', {bytes: overview, sha256: receipt.sha256});
  assert.equal(new Set([...saved.values()].map(item => item.sha256)).size, 9, 'fixture artwork must distinguish each team and overview');
  const sendJson = (res, status, value) => { res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'}); res.end(JSON.stringify(value)); };
  const routes = createTeamTemplateImageRoutes({store, sendJson, authorized: req =>
    req.socket.remoteAddress === '127.0.0.1' && req.headers['x-src-site-bridge'] === bridgeKey && !req.headers.cookie,
  });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push({pathname: url.pathname, sourceId: url.searchParams.get('sourceId'), kind: url.searchParams.get('kind'), teamId: url.searchParams.get('teamId'),
      sha256: url.searchParams.get('sha256'), bridge: req.headers['x-src-site-bridge'], cookie: req.headers.cookie, authorization: req.headers.authorization});
    try { if (!await routes(req, res, url)) sendJson(res, 404, {ok: false}); }
    catch (error) { routeErrors.push(error); sendJson(res, 500, {ok: false, message: 'Fixture route failed'}); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (value, options) => {
    const url = new URL(value);
    assert.equal(url.origin, origin, 'integration fixtures may access only their own loopback HTTP server');
    assert.ok(['/api/internal/site-team-template-images', '/api/internal/site-team-template-images/file'].includes(url.pathname));
    return originalFetch(value, options);
  });
  const provider = createQqTemplateImages({env: {SRC_MAIN_INTERNAL_URL: origin, SRC_SITE_BRIDGE_KEY: bridgeKey}});
  t.after(async () => {
    for (const item of bots) { await item.bot.stop(); item.db.close(); }
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); store.close();
    assert.equal(routeErrors.length, 0, 'the real private image route threw an unexpected error');
  });
  function botFixture() {
    const db = new DatabaseSync(':memory:'), calls = [], view = {eventId: 'eventone', revision: 'initial-revision', teams: structuredClone(sourceTeams)};
    let message = 0, renderCalls = 0;
    const config = {appId: 'fixture-app', adminGroupId: 'management', targetGroupId: 'competition', roundId: 'roundone', adminOpenids: new Set(['manager'])};
    const api = {
      async uploadImage(group, bytes) {
        const copy = Buffer.from(bytes), sha256 = digest(copy); calls.push({type: 'upload', group, bytes: copy, sha256}); return 'fixture-file-' + sha256;
      },
      async sendImage(group, fileInfo, options) { calls.push({type: 'image', group, sha256: fileInfo.slice('fixture-file-'.length), options}); },
      async sendMarkdown(group, content, options) { calls.push({type: 'markdown', group, content, options}); },
      async sendText(group, content, options) { calls.push({type: 'text', group, content, options}); },
    };
    const publication = {
      async read(roundId) { assert.equal(roundId, config.roundId); return structuredClone(view); },
      async publish(roundId, input) {
        assert.equal(roundId, config.roundId); assert.equal(input.revision, view.revision);
        calls.push({type: 'publish', roundId, input: structuredClone(input)});
        for (const team of view.teams) if (input.teamIds.includes(team.id)) team.published = true;
        view.revision = 'published-' + calls.filter(call => call.type === 'publish').length;
        return structuredClone(view);
      },
    };
    const bot = createQqBot({db, config, api, publication, images: provider,
      bindings: {lookup: () => null, playerForOpenid: (openid, group) => openid === 'manager' && group === 'management' ? {uuid: 'admin-account', name: 'Admin_Player'} : null},
      isAdmin: uuid => uuid === 'admin-account',
      render: () => { renderCalls++; throw Error('The bot must use saved workshop artwork'); },
    });
    async function send(content) {
      bot.enqueue({op: 0, t: 'GROUP_AT_MESSAGE_CREATE', d: {id: 'fixture-message-' + (++message), group_openid: 'management', author: {member_openid: 'manager'}, content}});
      await bot.drain();
    }
    const result = {db, bot, send, view, calls, renderCalls: () => renderCalls}; bots.push(result); return result;
  }
  return {store, saved, requests, origin, sourceTeams, botFixture};
}

test('real workshop BLOBs reach the bot through authenticated private HTTP, with exactly four saved team images for a four-team publication', {timeout: 30000}, async t => {
  const f = await fixture(t);
  const metadataUrl = f.origin + '/api/internal/site-team-template-images?sourceId=live%3Aeventone&kind=team&teamId=red';
  assert.equal((await fetch(metadataUrl)).status, 403);
  assert.equal((await fetch(metadataUrl, {headers: {'x-src-site-bridge': bridgeKey, Cookie: 'must-not-forward=fixture'}})).status, 403);
  f.requests.length = 0;
  const b = f.botFixture(); await b.send('/公布分队 4');
  const uploads = b.calls.filter(call => call.type === 'upload'), images = b.calls.filter(call => call.type === 'image'), publications = b.calls.filter(call => call.type === 'publish');
  assert.equal(uploads.length, 4); assert.equal(images.length, 4); assert.equal(publications.length, 1);
  assert.deepEqual(publications[0].input.teamIds, teamIds.slice(0, 4)); assert.equal(publications[0].input.batchSize, 4);
  assert.deepEqual(b.view.teams.filter(team => team.published).map(team => team.id), teamIds.slice(0, 4));
  for (let index = 0; index < 4; index++) {
    const artwork = f.saved.get(teamIds[index]);
    assert.deepEqual(uploads[index].bytes, artwork.bytes); assert.equal(uploads[index].sha256, artwork.sha256); assert.equal(images[index].sha256, artwork.sha256);
    assert.equal(images[index].group, 'competition'); assert.equal(images[index].options, undefined);
    assert.notEqual(images[index].sha256, f.saved.get('overview').sha256);
  }
  assert.equal(b.renderCalls(), 0); assert.equal(b.db.prepare('SELECT phase FROM qq_bot_jobs').get().phase, 'complete');
  assert.equal(f.requests.length, 8);
  assert.ok(f.requests.every(request => request.sourceId === 'live:eventone' && request.kind === 'team' && teamIds.slice(0, 4).includes(request.teamId)));
  assert.ok(f.requests.every(request => request.bridge === bridgeKey && request.cookie === undefined && request.authorization === undefined));
  for (const request of f.requests.filter(request => request.pathname.endsWith('/file'))) assert.equal(request.sha256, f.saved.get(request.teamId).sha256);
});

test('a fresh bot publishing all eight teams sends only the exact saved overview through the real image provider', {timeout: 30000}, async t => {
  const f = await fixture(t), b = f.botFixture(); await b.send('/公布分队 8');
  const uploads = b.calls.filter(call => call.type === 'upload'), images = b.calls.filter(call => call.type === 'image'), publications = b.calls.filter(call => call.type === 'publish');
  assert.equal(uploads.length, 1); assert.equal(images.length, 1); assert.equal(publications.length, 1);
  assert.equal(publications[0].input.batchSize, 8); assert.deepEqual(publications[0].input.teamIds, teamIds);
  assert.equal(b.view.teams.filter(team => team.published).length, 8);
  assert.deepEqual(uploads[0].bytes, f.saved.get('overview').bytes); assert.equal(images[0].sha256, f.saved.get('overview').sha256);
  assert.equal(images[0].group, 'competition'); assert.equal(images[0].options, undefined);
  assert.equal(b.renderCalls(), 0); assert.equal(f.requests.length, 2);
  assert.ok(f.requests.every(request => request.kind === 'overview' && request.teamId === null && request.sourceId === 'live:eventone'));
  assert.equal(b.db.prepare('SELECT phase FROM qq_bot_jobs').get().phase, 'complete');
});

test('stale UUIDs or renamed members in the stored artwork stop publication before any QQ image API is invoked', {timeout: 30000}, async t => {
  const f = await fixture(t);
  for (const mutate of [view => { view.teams[0].players[0].id = 'f'.repeat(32); }, view => { view.teams[0].players[0].name = 'Renamed_Player'; }]) {
    const b = f.botFixture(); mutate(b.view); await b.send('/公布分队 4');
    assert.equal(b.calls.filter(call => ['publish', 'upload', 'image', 'markdown'].includes(call.type)).length, 0);
    assert.equal(b.view.teams.some(team => team.published), false); assert.equal(b.renderCalls(), 0);
    assert.equal(b.db.prepare('SELECT COUNT(*) n FROM qq_bot_jobs').get().n, 0);
    assert.ok(b.calls.some(call => call.type === 'text' && call.content.includes('工坊图片与当前正式名单不一致')));
  }
  assert.ok(f.requests.every(request => request.sourceId === 'live:eventone' && request.kind === 'team'));
});
