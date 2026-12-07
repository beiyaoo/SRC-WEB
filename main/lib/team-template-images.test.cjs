'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {deflateSync} = require('node:zlib');
const {mkdtempSync, rmSync} = require('node:fs');
const {Readable} = require('node:stream');
const path = require('node:path');
const os = require('node:os');
const {createTeamTemplateImages, normalizeTeamTemplateImageMetadata} = require('./team-template-images.cjs');
const {createTeamTemplates} = require('./team-templates.cjs');

const teams = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'];
const hash = value => createHash('sha256').update(value).digest('hex');
function crc32(bytes) { let crc = 0xffffffff; for (const byte of bytes) { crc ^= byte; for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1; } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, bytes) {
  const result = Buffer.alloc(12 + bytes.length); result.writeUInt32BE(bytes.length); result.write(type, 4, 'latin1'); bytes.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, 8 + bytes.length)), 8 + bytes.length); return result;
}
function png({width = 1, height = 1, color = 6, bitDepth = 8, interlace = 0, pixels = Buffer.from([0, 7, 8, 9, 255]), before = [], compressedExtra = Buffer.alloc(0)} = {}) {
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = bitDepth; header[9] = color; header[12] = interlace;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), ...before, chunk('IDAT', Buffer.concat([deflateSync(pixels), compressedExtra])), chunk('IEND', Buffer.alloc(0))]);
}
function players(team = 'red', size = 3) {
  return Array.from({length: size}, (_, slot) => ({id: (1 + teams.indexOf(team) * 4 + slot).toString(16).padStart(32, '0'), name: 'Player_' + teams.indexOf(team) + '_' + slot, team}));
}
const overview = size => teams.flatMap(team => players(team, size));
const input = extra => ({sourceId: 'live:event-one', kind: 'team', teamId: 'red', players: players(), imageData: png().toString('base64'), ...extra});

test('PNG images and canonical roster metadata are stored as a private SQLite BLOB and returned as independent buffers', t => {
  const store = createTeamTemplateImages({clock: () => 1234}); t.after(() => store.close());
  const supplied = input(), saved = store.save(supplied), image = store.read({sourceId: supplied.sourceId, kind: 'team', teamId: 'red'});
  assert.equal(saved.sha256, hash(png())); assert.equal(saved.savedAt, 1234); assert.equal(saved.rosterSha256, hash(JSON.stringify(saved.players)));
  assert.equal(saved.bytes, undefined); assert.equal(image.imageData, undefined); assert.ok(Buffer.isBuffer(image.bytes)); assert.deepEqual(image.bytes, png());
  assert.equal(image.players[0].id, '00000000-0000-0000-0000-000000000001');
  assert.deepEqual(Object.keys(image.players[0]).sort(), ['id', 'name', 'team']);
  supplied.players[0].name = 'Changed_After_Save'; image.players[0].name = 'Mutated_Read'; image.bytes.fill(0);
  const reread = store.read({sourceId: supplied.sourceId, kind: 'team', teamId: 'red'});
  assert.equal(reread.players[0].name, 'Player_0_0'); assert.deepEqual(reread.bytes, png());
});

test('roster signatures ignore input order and UUID formatting but detect player name or team changes', () => {
  const first = normalizeTeamTemplateImageMetadata(input());
  const reordered = normalizeTeamTemplateImageMetadata(input({players: first.players.slice().reverse().map(player => ({...player, id: player.id.replaceAll('-', '').toUpperCase()}))}));
  assert.equal(first.rosterSha256, reordered.rosterSha256);
  const renamed = input(); renamed.players[0].name = 'Renamed_Player';
  assert.notEqual(first.rosterSha256, normalizeTeamTemplateImageMetadata(renamed).rosterSha256);
});

test('saved images survive application restart and replacing one source leaves other events and overview images intact', t => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'src-template-images-')), file = path.join(folder, 'team-template-images.sqlite');
  let now = 100, store = createTeamTemplateImages({file, clock: () => now});
  t.after(() => { store.close(); const resolved = path.resolve(folder); assert.equal(path.dirname(resolved), path.resolve(os.tmpdir())); assert.ok(path.basename(resolved).startsWith('src-template-images-')); rmSync(resolved, {recursive: true, force: true}); });
  store.save(input()); store.save(input({sourceId: 'registration:round-two'}));
  store.save({sourceId: 'live:event-one', kind: 'overview', players: overview(3), imageData: png().toString('base64')});
  store.close(); store = createTeamTemplateImages({file, clock: () => now});
  assert.deepEqual(store.read({sourceId: 'live:event-one', kind: 'team', teamId: 'red'}).bytes, png());
  now = 200; const replacement = png({pixels: Buffer.from([0, 99, 10, 11, 255])});
  store.save(input({imageData: replacement.toString('base64')}));
  assert.equal(store.read({sourceId: 'live:event-one', kind: 'team', teamId: 'red'}).savedAt, 200);
  assert.deepEqual(store.read({sourceId: 'live:event-one', kind: 'team', teamId: 'red'}).bytes, replacement);
  assert.deepEqual(store.read({sourceId: 'registration:round-two', kind: 'team', teamId: 'red'}).bytes, png());
  const all = store.read({sourceId: 'live:event-one', kind: 'overview'}); assert.deepEqual(all.bytes, png()); assert.equal(all.players.length, 24); assert.equal(all.teamId, '');
});

test('only full three/four-player official teams or eight complete teams can be saved', t => {
  const store = createTeamTemplateImages(); t.after(() => store.close());
  store.save(input({players: players('red', 4)}));
  store.save({sourceId: 'registration:round-one', kind: 'overview', players: overview(4), imageData: png().toString('base64')});
  for (const bad of [
    input({teamId: 'white'}), input({teamId: 'custom'}), input({players: players().slice(0, 2)}),
    input({players: players('blue')}), input({players: [...players().slice(0, 2), {...players()[2], id: players()[0].id}]}),
    input({players: [...players().slice(0, 2), {...players()[2], name: players()[0].name.toUpperCase()}]}),
    input({players: players().map(player => ({...player, id: 'not-a-uuid'}))}),
    {sourceId: 'live:event-one', kind: 'overview', players: [...overview(3).slice(0, 23), {...overview(3)[23], team: 'red'}], imageData: png().toString('base64')},
    {sourceId: 'live:event-one', kind: 'overview', teamId: 'red', players: overview(3), imageData: png().toString('base64')},
    input({unknown: 'hidden'}), input({players: players().map(player => ({...player, email: 'private@example.invalid'}))}),
  ]) assert.throws(() => store.save(bad), {statusCode: 400});
});

test('source references reject traversal, control characters and unrelated namespaces, and missing images use 404', t => {
  const store = createTeamTemplateImages(); t.after(() => store.close());
  for (const sourceId of ['../event', 'live:../event', 'live:event/../../secret', 'live:event\\other', 'registration:\u0000round', 'other:round', 'live:', 'live:' + 'x'.repeat(124)]) {
    assert.throws(() => store.save(input({sourceId})), {statusCode: 400});
    assert.throws(() => store.read({sourceId, kind: 'team', teamId: 'red'}), {statusCode: 400});
  }
  assert.throws(() => store.read({sourceId: 'live:missing', kind: 'team', teamId: 'red'}), {statusCode: 404});
  store.close(); store.close(); assert.throws(() => store.save(input()), {statusCode: 503});
});

test('image limits and strict Base64 validation reject invalid payloads without overwriting a good image', t => {
  const store = createTeamTemplateImages(); t.after(() => store.close()); store.save(input());
  for (const imageData of ['data:image/png;base64,' + png().toString('base64'), 'invalid!', png().toString('base64') + '\n', '', 42]) assert.throws(() => store.save(input({imageData})), {statusCode: 400});
  assert.throws(() => store.save(input({imageData: Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64')})), {statusCode: 413});
  assert.deepEqual(store.read({sourceId: 'live:event-one', kind: 'team', teamId: 'red'}).bytes, png());
});

test('PNG signature, CRC, dimensions, chunk sequence, decompressed length and filters are checked', t => {
  const store = createTeamTemplateImages(); t.after(() => store.close());
  const corrupt = Buffer.from(png()); corrupt[corrupt.length - 1] ^= 1;
  const invalid = [Buffer.from('not a PNG'), png().subarray(0, -1), corrupt, Buffer.concat([png(), Buffer.from('extra')]),
    png({width: 8193}), png({width: 5000, height: 5000}), png({width: 2}), png({pixels: Buffer.from([5, 0, 0, 0, 0])}),
    png({compressedExtra: Buffer.from([1, 2, 3])}), png({pixels: Buffer.alloc(100000)}),
    png({before: [chunk('EVIL', Buffer.from('unrecognized critical chunk'))]}), png({color: 3, bitDepth: 1, pixels: Buffer.from([0, 0])}),
  ];
  for (const bytes of invalid) assert.throws(() => store.save(input({imageData: bytes.toString('base64')})), {statusCode: 400});
  store.save(input({imageData: png({interlace: 1}).toString('base64')}));
  store.save(input({imageData: png({color: 3, bitDepth: 1, pixels: Buffer.from([0, 0]), before: [chunk('PLTE', Buffer.from([0, 0, 0, 255, 255, 255]))]}).toString('base64')}));
});

function routeFixture(t) {
  const store = createTeamTemplateImages({clock: () => 1234}); t.after(() => store.close());
  const roster = overview(3), calls = [], limits = [];
  const handle = createTeamTemplates({imageStore: store,
    accountSession: async req => req.headers.cookie === 'fixture=admin' ? {uuid: 'admin', name: 'Admin', admin: true} : req.headers.cookie === 'fixture=player' ? {uuid: 'player', name: 'Player', admin: false} : null,
    loadConfig: async () => ({}), readRegistrations: async () => [], lookup: async () => ({}),
    bridgeRequest: async (base, route) => { calls.push(route); return {rounds: [{id: 'event-one', name: 'Current', status: 'draft', players: roster.map(player => ({uuid: player.id, name: player.name, team: player.team}))}]}; },
    readJsonBody: async (req, maximum) => { limits.push(maximum); const chunks = []; let size = 0; for await (const chunk of req) { size += chunk.length; if (size > maximum) throw Object.assign(Error('RAW_SECRET_DIAGNOSTIC'), {statusCode: 413}); chunks.push(chunk); } return JSON.parse(Buffer.concat(chunks)); },
    sendJson: (res, status, value) => { res.status = status; res.body = value; }, serveStatic: async () => {},
    sameOrigin: req => !req.headers.origin || req.headers.origin === 'https://tmlst.example.invalid',
    env: {SRC_LIVE_INTERNAL_URL: 'http://127.0.0.1:8787', SRC_SITE_BRIDGE_KEY: 'fixture'},
  });
  async function request(body, {method = 'POST', headers = {}, route = '/api/admin/team-templates/images'} = {}) {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]); req.method = method;
    req.headers = {host: 'tmlst.example.invalid', cookie: 'fixture=admin', origin: 'https://tmlst.example.invalid', 'content-type': 'application/json', ...headers};
    const response = {headers: {}, setHeader(name, value) { this.headers[name.toLowerCase()] = value; }};
    response.handled = await handle(req, response, route); return response;
  }
  return {store, roster, calls, limits, request};
}

test('saving an image route requires a current admin and an explicit same-origin JSON write', async t => {
  const f = routeFixture(t);
  for (const [headers, status] of [[{cookie: ''}, 401], [{cookie: 'fixture=player'}, 403], [{origin: ''}, 403], [{origin: 'https://attacker.invalid'}, 403], [{'sec-fetch-site': 'cross-site'}, 403], [{'content-type': 'text/plain'}, 415]]) {
    const response = await f.request(input(), {headers}); assert.equal(response.status, status);
  }
  assert.equal(f.calls.length, 0);
  assert.equal((await f.request(input(), {method: 'GET'})).status, 405);
  assert.throws(() => f.store.read({sourceId: 'live:event-one', kind: 'team', teamId: 'red'}), {statusCode: 404});
});

test('the save route checks the current source roster and stores authoritative metadata before returning only a receipt', async t => {
  const f = routeFixture(t), response = await f.request(input());
  assert.equal(response.status, 200); assert.deepEqual(Object.keys(response.body).sort(), ['ok', 'savedAt', 'sha256']);
  assert.equal(response.headers['cache-control'], 'private, no-store'); assert.equal(response.headers.vary, 'Cookie');
  assert.equal(response.body.sha256, hash(png())); assert.equal(response.body.savedAt, 1234);
  assert.deepEqual(f.limits, [8 * 1024 * 1024]);
  assert.equal(f.store.read({sourceId: 'live:event-one', kind: 'team', teamId: 'red'}).players.length, 3);
  const all = await f.request({sourceId: 'live:event-one', kind: 'overview', players: overview(3), imageData: png().toString('base64')});
  assert.equal(all.status, 200); assert.equal(f.store.read({sourceId: 'live:event-one', kind: 'overview'}).players.length, 24);
});

test('forged or stale roster metadata, unknown source, missing UUID and invalid image data cannot be saved', async t => {
  const f = routeFixture(t);
  const forged = players(); forged[0].id = 'f'.repeat(32);
  assert.equal((await f.request(input({players: forged}))).status, 409);
  const renamed = players(); renamed[0].name = 'Another_Player';
  assert.equal((await f.request(input({players: renamed}))).status, 409);
  assert.equal((await f.request(input({sourceId: 'registration:other-round'}))).status, 409);
  assert.equal((await f.request(input({imageData: 'badbase64'}))).status, 400);
  assert.equal((await f.request(input({extra: 'not allowed'}))).status, 400);
  f.roster[0].id = '';
  const missing = await f.request(input()); assert.equal(missing.status, 409); assert.ok(missing.body.message.includes('完整 UUID'));
  assert.throws(() => f.store.read({sourceId: 'live:event-one', kind: 'team', teamId: 'red'}), {statusCode: 404});
});

test('the route bounds the JSON reader and never reflects raw parser diagnostics or image contents', async t => {
  const f = routeFixture(t);
  const response = await f.request(input({imageData: 'A'.repeat(8 * 1024 * 1024)}));
  assert.equal(response.status, 413); assert.ok(!JSON.stringify(response.body).includes('RAW_SECRET_DIAGNOSTIC'));
  assert.ok(JSON.stringify(response.body).length < 200);
});
