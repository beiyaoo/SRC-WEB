import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { LeagueDatabase } from '../server/database.js';
import { accountKey, createStreamVisibility } from '../server/stream-visibility.js';
import { createPlayerStreams } from '../server/player-streams.js';

const uuid = 'abcdef01-2345-6789-abcd-ef0123456789';
const otherUuid = '00000000-0000-4000-8000-000000000002';
const at = Date.parse('2026-11-09T12:00:00Z');
const player = { id: uuid, name: 'PlayerOne', team: '红色杀手兔', score: 123 };
function store(id, status = 'upcoming') {
  return { event: { id, status, updatedAt: at, scheduledAt: new Date(at + 10 * 60000).toISOString(),
    tournament: { phase: status === 'live' ? 'playing' : status === 'ended' ? 'finished' : 'setup', rounds: [] } },
  players: new Map([[uuid, structuredClone(player)]]) };
}
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'src-stream-visibility-'));
  const dataFile = path.join(directory, 'leaderboard.json'), storage = new LeagueDatabase(dataFile);
  t.after(() => { storage.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const leagues = new EventEmitter();
  Object.assign(leagues, { dataFile, storage, activeId: 'current', isPublic: id => leagues.stores.has(id) });
  const current = store('current', 'live'), ongoing = store('ongoing', 'live'), ended = store('ended', 'ended'), upcoming = store('upcoming');
  leagues.stores = new Map([current, ongoing, ended, upcoming].map(value => [value.event.id, value]));
  return { leagues, storage, dataFile, current, ongoing, ended, upcoming, policy: createStreamVisibility(leagues) };
}

test('future defaults affect other upcoming and new editions while preserving selected and already-started editions', t => {
  const { leagues, current, ongoing, ended, upcoming, policy } = fixture(t);
  assert.equal(policy.visible(current.event, player), true);
  policy.save(current, { playerId: uuid, futureVisible: false });
  for (const item of [current, ongoing, ended]) assert.equal(policy.visible(item.event, player), true, item.event.id);
  assert.equal(policy.visible(upcoming.event, player), false);
  const added = store('new-edition'); leagues.stores.set(added.event.id, added);
  assert.equal(policy.visible(added.event, player), false);
  assert.equal(policy.futureVisible(player), false);
  upcoming.event.status = 'live'; upcoming.event.tournament.phase = 'playing';
  policy.save(current, { playerId: uuid, futureVisible: true });
  assert.equal(policy.visible(upcoming.event, player), false, 'started editions freeze their previous inherited value');
  assert.equal(policy.visible(added.event, player), true, 'an upcoming edition inherits the new future default');
});

test('per-edition overrides win; changing future settings from an upcoming edition preserves that edition', t => {
  const { current, ongoing, upcoming, policy } = fixture(t);
  policy.save(upcoming, { playerId: uuid, futureVisible: false });
  assert.equal(policy.visible(upcoming.event, player), true);
  assert.equal(policy.visible(current.event, player), true);
  policy.save(current, { playerId: uuid, eventVisible: false });
  policy.save(upcoming, { playerId: uuid, futureVisible: true });
  assert.equal(policy.visible(current.event, player), false, 'future changes cannot erase explicit edition settings');
  assert.equal(policy.visible(ongoing.event, player), true);
  policy.save(current, { playerId: uuid, eventVisible: true, futureVisible: false });
  assert.equal(policy.visible(current.event, player), true);
  assert.equal(policy.futureVisible(player), false);
  policy.save(current, { playerId: uuid, eventVisible: false, futureVisible: true });
  assert.equal(policy.visible(current.event, player), false);
  assert.equal(policy.futureVisible(player), true);
});

test('UUID spelling and legacy account names resolve to stable identities; saved policies remain editable outside rosters', t => {
  const { leagues, current, policy } = fixture(t);
  policy.save(current, { playerId: uuid.replaceAll('-', '').toUpperCase(), eventVisible: false, futureVisible: false });
  assert.equal(policy.visible(current.event, { ...player, id: uuid.toUpperCase() }), false);
  assert.equal(policy.futureVisible({ ...player, id: uuid.replaceAll('-', '') }), false);
  for (const item of leagues.stores.values()) item.players.clear();
  assert.deepEqual(policy.known(), [{ id: uuid, name: player.name, team: player.team }]);
  policy.save(current, { playerId: uuid.toUpperCase(), eventVisible: true, futureVisible: true });
  assert.equal(policy.visible(current.event, player), true);
  current.players.set('playerone', { id: 'playerone', name: 'PlayerOne', team: '红队' });
  policy.save(current, { playerId: 'PlayerOne', eventVisible: false });
  assert.equal(policy.visible(current.event, { id: 'PLAYERONE', name: 'PlayerOne' }), false);
  assert.equal(accountKey({ id: 'unrelated', name: 'OtherPlayer' }), null);
});

test('moderation persists in a separate private document and survives reload without changing events', t => {
  const { leagues, storage, dataFile, current, policy } = fixture(t);
  const before = structuredClone([...leagues.stores]);
  policy.save(current, { playerId: uuid, eventVisible: false, futureVisible: false });
  const reloaded = createStreamVisibility(leagues);
  assert.equal(reloaded.visible(current.event, player), false);
  assert.equal(reloaded.futureVisible(player), false);
  assert.deepEqual([...leagues.stores], before);
  const keys = storage.db.prepare('SELECT key FROM documents').all().map(row => row.key);
  assert.deepEqual(keys, ['leaderboard.json.stream-visibility.json']);
  assert.equal(fs.existsSync(dataFile + '.stream-visibility.json'), false, 'policy is held in SQLite rather than a web-readable JSON file');
  assert.equal(JSON.stringify(storage.read(dataFile + '.stream-visibility.json')).includes('streamUrl'), false);
});

test('moderation rejects unknown fields, unknown identities and non-boolean values atomically', t => {
  const { current, policy, storage } = fixture(t);
  for (const input of [
    {}, { playerId: uuid }, { playerId: uuid, eventVisible: 'false' }, { playerId: uuid, futureVisible: 0 },
    { playerId: uuid, eventVisible: false, streamUrl: 'https://live.bilibili.com/12345' },
    { playerId: uuid, eventVisible: false, futureVisible: null },
  ]) assert.throws(() => policy.save(current, input), { statusCode: 400 });
  for (const playerId of ['unknown', 'official', '00000000-0000-4000-8000-000000000099']) {
    assert.throws(() => policy.save(current, { playerId, eventVisible: false }), { statusCode: 404 });
  }
  assert.equal(policy.visible(current.event, player), true);
  assert.equal(storage.db.prepare('SELECT count(*) AS n FROM documents').get().n, 0);
});

test('hidden streams are excluded from public lists; admins retain all roster rows and saved absent identities', async t => {
  const { leagues, current } = fixture(t);
  current.event.streamUrl = 'https://live.bilibili.com/54321';
  current.players.set(otherUuid, { id: otherUuid, name: 'NoRoom', team: '蓝队', score: 0 });
  const service = createPlayerStreams(leagues, { now: () => at, fetchProfiles: async ids => ({ players: ids.map(id => ({ id, streamUrl: id === uuid ? 'https://live.bilibili.com/12345' : '' })) }) });
  t.after(() => service.stop());
  await service.sync();
  const before = structuredClone([...leagues.stores]);
  const notifications = []; leagues.on('streams', value => notifications.push(value));
  let updates = 0; leagues.on('update', () => updates++); leagues.on('events', () => updates++);
  const state = service.setVisibility(current, { playerId: uuid, eventVisible: false, futureVisible: false });
  assert.equal(state.officialStreamUrl, current.event.streamUrl);
  assert.equal(state.players.length, 2);
  assert.equal(state.players.find(row => row.id === uuid).streamUrl, 'https://live.bilibili.com/12345');
  assert.equal(state.players.find(row => row.id === otherUuid).streamUrl, '');
  assert.deepEqual(service.list(current).players.map(row => row.id), ['official']);
  assert.equal(notifications.find(value => value.eventId === 'current').players.length, 1);
  assert.equal(JSON.stringify(service.list(current)).includes('eventVisible'), false);
  assert.equal(updates, 0);
  assert.deepEqual([...leagues.stores], before);
  for (const item of leagues.stores.values()) item.players.delete(uuid);
  const absent = service.adminList(current).players.find(row => row.id === uuid);
  assert.equal(absent.inRoster, false);
  assert.equal(absent.futureVisible, false);
  service.setVisibility(current, { playerId: uuid, futureVisible: true });
  assert.equal(service.adminList(current).players.find(row => row.id === uuid).futureVisible, true);
});

test('persistence failure restores both policy scopes and emits no public update', async t => {
  const { leagues, storage, current } = fixture(t);
  const service = createPlayerStreams(leagues, { now: () => at, fetchProfiles: async ids => ({ players: ids.map(id => ({ id, streamUrl: 'https://live.bilibili.com/12345' })) }) });
  t.after(() => service.stop()); await service.sync();
  const before = service.adminList(current), publicBefore = service.list(current), events = [];
  leagues.on('streams', value => events.push(value));
  const write = storage.write.bind(storage);
  storage.write = (...args) => { write(...args); throw Error('disk full'); };
  assert.throws(() => service.setVisibility(current, { playerId: uuid, eventVisible: false, futureVisible: false }), /disk full/);
  storage.write = write;
  assert.deepEqual(service.adminList(current), before);
  assert.deepEqual(service.list(current), publicBefore);
  assert.equal(events.length, 0);
  assert.equal(createStreamVisibility(leagues).visible(current.event, player), true);
  assert.equal(storage.db.prepare('SELECT count(*) AS n FROM documents').get().n, 0);
});
