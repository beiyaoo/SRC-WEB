import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { bilibiliRoom, bilibiliPlayer, streamsAvailable } from '../public/bilibili.js';
import { createPlayerStreams } from '../server/player-streams.js';

const uuid = '00000000-0000-0000-0000-000000000001';
function fixture(t, initial = 'https://live.bilibili.com/12345', options = {}) {
  const leagues = new EventEmitter();
  const store = { event: { id: 'test-event', status: 'upcoming', tournament: { phase: 'setup', rounds: [] } }, players: new Map([[uuid, { id: uuid, name: 'PlayerOne', team: '红色杀手兔' }]]) };
  leagues.stores = new Map([[store.event.id, store]]);
  leagues.activeId = store.event.id;
  leagues.isPublic = id => leagues.stores.has(id);
  let url = initial, bad = false, calls = 0;
  const service = createPlayerStreams(leagues, { fetchProfiles: async ids => { calls++; return { players: bad ? [{ id: 'unknown', streamUrl: url }] : ids.map(id => ({ id, streamUrl: url })) }; }, ...options });
  t.after(() => service.stop());
  return { leagues, store, service, setUrl(value) { url = value; }, setBad() { bad = true; }, calls: () => calls };
}

test('official Bilibili room parsing strips tracking and creates only the documented official iframe', () => {
  assert.deepEqual(bilibiliRoom('https://live.bilibili.com/12345?from=share#abc'), { roomId: '12345', streamUrl: 'https://live.bilibili.com/12345' });
  assert.deepEqual(bilibiliRoom('https://live.bilibili.com/blanc/12345'), { roomId: '12345', streamUrl: 'https://live.bilibili.com/12345' });
  assert.equal(bilibiliRoom('https://live.bilibili.com/12345678901234567890').roomId, '12345678901234567890');
  for (const value of ['http://live.bilibili.com/12345', 'https://evil.example/12345', 'https://live.bilibili.com.evil.example/12345', 'https://live.bilibili.com:8443/12345', 'https://user:pass@live.bilibili.com/12345', 'https://live.bilibili.com/0', 'https://live.bilibili.com/12345/a', 'javascript:alert(1)', 'https://live.bilibili.com/12345\\x']) assert.equal(bilibiliRoom(value), null, value);
  const player = new URL(bilibiliPlayer('12345'));
  assert.equal(player.origin, 'https://www.bilibili.com');
  assert.equal(player.pathname, '/blackboard/live/live-activity-player.html');
  assert.equal(player.searchParams.get('cid'), '12345');
  assert.equal(player.searchParams.get('recommend'), '0');
  assert.equal(bilibiliPlayer('12345&x=evil'), null);
});

test('viewing uses the current event window and never revives archived matches', () => {
  const now = Date.now();
  assert.equal(streamsAvailable({ id: 'test', status: 'upcoming', scheduledAt: new Date(now + 21 * 60000).toISOString(), tournament: { rounds: [] } }), false);
  assert.equal(streamsAvailable({ id: 'test', status: 'live', tournament: { phase: 'voting', rounds: [] } }), true);
  assert.equal(streamsAvailable({ id: 'test', status: 'ended', tournament: { phase: 'finished', final: { finishedAt: now }, rounds: [{ gameId: 'bunny-party' }] } }), true);
  assert.equal(streamsAvailable({ id: 'test', status: 'ended', tournament: { phase: 'archived', final: { finishedAt: now }, rounds: [] } }), false);
});

test('only matching roster accounts appear after start; profile edits use SSE without changing scores or roster', async t => {
  const { leagues, store, service, setUrl } = fixture(t);
  const before = structuredClone(store);
  const updates = [];
  leagues.on('streams', value => updates.push(value));
  await service.sync();
  assert.deepEqual(service.list(store).players, []);
  store.event.status = 'live'; store.event.tournament.phase = 'voting';
  leagues.emit('update', { eventId: store.event.id });
  assert.equal(updates.at(-1).players[0].roomId, '12345');
  assert.equal(updates.at(-1).players[0].id, uuid);
  const count = updates.length;
  await service.sync();
  assert.equal(updates.length, count, 'unchanged profiles do not spam SSE');
  setUrl('https://live.bilibili.com/67890'); await service.sync();
  assert.equal(updates.at(-1).players[0].roomId, '67890');
  setUrl(''); await service.sync();
  assert.deepEqual(updates.at(-1).players, []);
  assert.deepEqual(store.players, before.players);
  assert.deepEqual(store.event.tournament.rounds, before.event.tournament.rounds);
});

test('removing a player immediately removes the stream, and rejected profiles retain previous data', async t => {
  const { leagues, store, service, setBad } = fixture(t);
  store.event.status = 'live';
  await service.sync();
  setBad(); await assert.rejects(service.sync(), /身份/);
  assert.equal(service.list(store).players[0].roomId, '12345');
  const updates = []; leagues.on('streams', value => updates.push(value));
  store.players.clear(); leagues.emit('update', { eventId: store.event.id });
  assert.deepEqual(updates.at(-1).players, []);
});

test('legacy name IDs and compact UUIDs resolve only by their proper identity', async t => {
  const { store, service } = fixture(t);
  store.players = new Map([
    ['playerone', { id: 'playerone', name: 'PlayerOne', team: 'red' }],
    ['unrelated', { id: 'unrelated', name: 'OtherPlayer', team: 'yellow' }],
    [uuid.replaceAll('-', ''), { id: uuid.replaceAll('-', ''), name: 'ThirdPlayer', team: 'blue' }],
  ]);
  store.event.status = 'live';
  await service.sync();
  assert.deepEqual(service.list(store).players.map(player => player.id), ['playerone', uuid.replaceAll('-', '')]);
});

test('batched lookups obey the 64-identity limit and late results never reinsert removed players', async t => {
  const { leagues, store } = fixture(t);
  store.players = new Map(Array.from({ length: 70 }, (_, index) => { const id = 'player' + index; return [id, { id, name: id, team: 'red' }]; }));
  store.event.status = 'live';
  let calls = 0, release;
  const service = createPlayerStreams(leagues, { fetchProfiles: async ids => {
    assert.ok(ids.length <= 64); calls++;
    if (calls === 1) await new Promise(resolve => release = resolve);
    return { players: ids.map(id => ({ id, streamUrl: 'https://live.bilibili.com/12345' })) };
  } });
  t.after(() => service.stop());
  const pending = service.sync();
  await new Promise(resolve => setImmediate(resolve));
  store.players.clear(); release(); await pending;
  assert.equal(calls, 2);
  assert.deepEqual(service.list(store).players, []);
});

test('configured official view stays first and updates independently from account profiles', async t => {
  const { leagues, store, service, setUrl } = fixture(t);
  store.event.status = 'live';
  store.event.streamUrl = 'https://live.bilibili.com/blanc/76543?from=share';
  await service.sync();
  assert.deepEqual(service.list(store).players.map(player => [player.id, player.name, player.roomId]), [
    ['official', '官方视角', '76543'], [uuid, 'PlayerOne', '12345'],
  ]);
  const official = service.list(store).players[0];
  assert.equal(official.kind, 'official');
  assert.equal(official.team, '');
  assert.equal(official.streamUrl, 'https://live.bilibili.com/76543');
  assert.equal(Object.hasOwn(official, 'avatar'), false);
  const updates = []; leagues.on('streams', value => updates.push(value));
  store.event.streamUrl = 'https://live.bilibili.com/76544';
  leagues.emit('update', { eventId: store.event.id });
  assert.equal(updates.at(-1).players[0].roomId, '76544');
  setUrl(''); await service.sync();
  assert.deepEqual(service.list(store).players.map(player => player.id), ['official']);
  store.event.streamUrl = ''; leagues.emit('update', { eventId: store.event.id });
  assert.deepEqual(updates.at(-1).players, []);
});

test('official view needs no roster or bridge and shares the current-event viewing window', t => {
  const start = Date.parse('2026-11-08T12:00:00Z'), minute = 60000;
  let now = start - 21 * minute;
  const { leagues, store, service, setBad } = fixture(t, '', { now: () => now });
  store.players.clear(); setBad();
  store.event.streamUrl = 'https://live.bilibili.com/76543';
  store.event.scheduledAt = new Date(start).toISOString();
  assert.deepEqual(service.list(store).players, []);
  now = start - 20 * minute;
  assert.equal(service.list(store).players[0].id, 'official');
  store.event.status = 'live'; store.event.tournament.phase = 'playing';
  now = start;
  assert.equal(service.list(store).players[0].id, 'official');
  leagues.activeId = 'other';
  assert.deepEqual(service.list(store).players, []);
  leagues.activeId = store.event.id;
  store.event.status = 'ended'; store.event.tournament.phase = 'finished';
  store.event.tournament.final = { finishedAt: start };
  now = start + 30 * minute - 1;
  assert.equal(service.list(store).players[0].id, 'official');
  now++;
  assert.deepEqual(service.list(store).players, []);
  now = start; store.event.tournament.phase = 'archived';
  assert.deepEqual(service.list(store).players, []);
  store.event.tournament.phase = 'playing'; store.event.status = 'live';
  for (const url of ['https://b23.tv/room', 'https://example.com/76543']) {
    store.event.streamUrl = url;
    assert.deepEqual(service.list(store).players, [], 'legacy non-room metadata cannot become a stream');
  }
});

for (const cause of ['pause', 'sync']) test(`the timer removes official and player streams after ${cause} timeout, and authoritative recovery restores both`, async t => {
  const start = Date.parse('2026-11-08T12:00:00Z'), minute = 60000;
  let now = start;
  const { leagues, store, service, calls } = fixture(t, 'https://live.bilibili.com/12345', { now: () => now });
  store.event.status = 'live'; store.event.tournament.phase = 'playing';
  store.event.streamUrl = 'https://live.bilibili.com/76543';
  store.event.mcSync = { serverId: 'mc-main', runId: 'run1', receivedAt: start };
  if (cause === 'pause') store.event.tournament.pause = { id: 'mc-pause', startedAt: start };
  await service.sync();
  assert.deepEqual(service.list(store).players.map(player => player.id), ['official', uuid]);
  const updates = []; leagues.on('streams', value => updates.push(value));
  now = start + 30 * minute - 1;
  if (cause === 'pause') store.event.mcSync.receivedAt = now;
  const unchanged = structuredClone(store), lookupCount = calls();
  service.tick();
  assert.equal(service.list(store).players.length, 2);
  now++;
  service.tick();
  assert.equal(updates.at(-1).window.reason, cause + '-timeout');
  assert.deepEqual(updates.at(-1).players, [], 'timer closure cannot require another MC or profile packet');
  assert.deepEqual(store, unchanged, 'closing a viewing window cannot change scores, roster or persisted event state');
  assert.equal(calls(), lookupCount, 'timer closure does not refetch account profiles');
  now += minute;
  store.event.mcSync.receivedAt = now;
  store.event.tournament.pause = null;
  leagues.emit('update', { eventId: store.event.id });
  assert.deepEqual(updates.at(-1).players.map(player => player.id), ['official', uuid]);
  assert.equal(calls(), lookupCount, 'recovery reuses the same room identities');
});
