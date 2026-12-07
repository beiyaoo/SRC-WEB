import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { LeagueDatabase } from '../server/database.js';
import { createStreamVisibility } from '../server/stream-visibility.js';
import { createPlayerStreams } from '../server/player-streams.js';

const uuid = 'abcdef01-2345-6789-abcd-ef0123456789';
const otherUuid = '00000000-0000-4000-8000-000000000002';
const account = { uuid, name: 'PlayerOne' }, other = { uuid: otherUuid, name: 'OtherPlayer' };
const at = Date.parse('2026-11-09T12:00:00Z');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'src-participant-streams-'));
  const dataFile = path.join(dir, 'leaderboard.json'), storage = new LeagueDatabase(dataFile), leagues = new EventEmitter();
  t.after(() => { storage.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const add = (id, phase = 'setup', inRoster = true) => {
    const store = { event: { id, name: id, status: ['finished', 'archived'].includes(phase) ? 'ended' : phase === 'setup' ? 'upcoming' : 'live',
      scheduledAt: new Date(at + 10 * 60000).toISOString(), tournament: { phase, rounds: [] } },
      players: new Map(inRoster ? [[uuid, { id: uuid, name: account.name, team: '红队', score: 24, stats: { kills: 3 }, online: true }]] : []) };
    leagues.stores.set(id, store); return store;
  };
  Object.assign(leagues, { dataFile, storage, activeId: 'current', stores: new Map(), isPublic: id => leagues.stores.has(id) && id !== 'private' });
  const current = add('current', 'playing'), upcoming = add('upcoming'), ongoing = add('ongoing', 'playing'), ended = add('ended', 'finished');
  const policy = createStreamVisibility(leagues);
  const service = createPlayerStreams(leagues, { visibility: policy, now: () => at, fetchProfiles: async ids => ({ players: ids.map(id => ({ id, streamUrl: 'https://live.bilibili.com/24106904' })) }) });
  t.after(() => service.stop());
  return { leagues, storage, dataFile, add, current, upcoming, ongoing, ended, policy, service };
}

test('participant preferences default on, are independent from administration and publish only after persistence', async t => {
  const { leagues, storage, dataFile, current, service } = fixture(t);
  current.event.streamUrl = 'https://live.bilibili.com/76543';
  await service.sync();
  const original = structuredClone([...leagues.stores]);
  const initial = service.playerVisibility(account);
  assert.equal(initial.event.editable, true);
  assert.equal(initial.eventVisible, true); assert.equal(initial.adminEventVisible, true);
  assert.equal(initial.futureVisible, true); assert.equal(initial.effectiveEventVisible, true);
  const streams = [];
  leagues.on('streams', value => {
    if (value.eventId === current.event.id) {
      assert.equal(storage.read(dataFile + '.stream-visibility.json').participants[0].events.current, false);
      streams.push(value);
    }
  });
  service.setPlayerVisibility(account, { eventVisible: false });
  assert.deepEqual(service.list(current).players.map(player => player.id), ['official']);
  assert.equal(streams.length, 1);
  assert.equal(service.adminList(current).players[0].eventVisible, true, 'admin checkbox remains an admin-only policy');
  assert.equal(service.adminList(current).players[0].participantEventVisible, false);
  leagues.removeAllListeners('streams');
  service.setVisibility(current, { playerId: uuid, eventVisible: false });
  const enabled = service.setPlayerVisibility(account, { eventVisible: true });
  assert.equal(enabled.eventVisible, true); assert.equal(enabled.adminEventVisible, false);
  assert.equal(enabled.effectiveEventVisible, false, 'participants cannot override an admin restriction');
  service.setVisibility(current, { playerId: uuid, eventVisible: true });
  assert.deepEqual(service.list(current).players.map(player => player.id), ['official', uuid]);
  assert.deepEqual([...leagues.stores], original);
});

test('participant future defaults preserve selected, active and already-started editions and follow UUID renames', t => {
  const { add, current, upcoming, ongoing, ended, service } = fixture(t);
  service.setPlayerVisibility(account, { eventId: upcoming.event.id, futureVisible: false });
  for (const store of [current, upcoming, ongoing, ended]) assert.equal(service.playerVisibility(account, store.event.id).eventVisible, true);
  const fresh = add('fresh'); assert.equal(service.playerVisibility(account, fresh.event.id).eventVisible, false);
  service.setPlayerVisibility(account, { eventId: fresh.event.id, eventVisible: true });
  service.setPlayerVisibility(account, { eventVisible: false, futureVisible: true });
  assert.equal(service.playerVisibility(account, fresh.event.id).eventVisible, true, 'explicit future-edition overrides persist');
  const renamed = { uuid: uuid.replaceAll('-', '').toUpperCase(), name: 'RenamedPlayer' };
  const state = service.playerVisibility(renamed);
  assert.equal(state.player.uuid, uuid); assert.equal(state.player.name, 'RenamedPlayer');
  assert.equal(state.event.inRoster, true); assert.equal(state.eventVisible, false);
  assert.equal(service.playerVisibility(other).eventVisible, true, 'preferences never cross UUIDs');
});

test('non-roster accounts and empty event sets can save future defaults while ended and private editions cannot be edited', t => {
  const { leagues, add, ended, service } = fixture(t);
  const outsider = service.playerVisibility(other);
  assert.equal(outsider.event.inRoster, false); assert.equal(outsider.event.editable, false);
  assert.throws(() => service.setPlayerVisibility(other, { eventVisible: false }), { statusCode: 409 });
  assert.equal(service.setPlayerVisibility(other, { futureVisible: false }).futureVisible, false);
  assert.equal(service.playerVisibility(account, ended.event.id).event.editable, false);
  assert.throws(() => service.setPlayerVisibility(account, { eventId: ended.event.id, eventVisible: false }), { statusCode: 409 });
  const manual = add('manual', 'playing'); manual.event.tournament.manualResult = { revision: 'fixed' };
  assert.throws(() => service.setPlayerVisibility(account, { eventId: manual.event.id, eventVisible: false }), { statusCode: 409 });
  add('private');
  for (const eventId of ['private', 'unknown']) assert.throws(() => service.playerVisibility(account, eventId), { statusCode: 404 });
  for (const input of [{ uuid: otherUuid, futureVisible: false }, { playerId: otherUuid, futureVisible: false }, { name: other.name, futureVisible: false }, {}, { futureVisible: 0 }, { eventId: null, futureVisible: false }]) {
    assert.throws(() => service.setPlayerVisibility(account, input), { statusCode: 400 });
  }
  leagues.activeId = null; leagues.stores.clear();
  const empty = service.setPlayerVisibility(account, { futureVisible: false });
  assert.equal(empty.event, null); assert.equal(empty.futureVisible, false);
  assert.throws(() => service.setPlayerVisibility(account, { eventVisible: false }), { statusCode: 409 });
});

test('old admin policy documents remain compatible and both namespaces survive reload with rollback on failed writes', t => {
  const { leagues, storage, dataFile, current, policy, service } = fixture(t);
  policy.save(current, { playerId: uuid, eventVisible: false });
  const file = dataFile + '.stream-visibility.json', old = storage.read(file); delete old.participants; storage.write(file, old);
  const reloaded = createStreamVisibility(leagues);
  assert.equal(reloaded.visible(current.event, { id: uuid }), false);
  assert.equal(reloaded.participantVisible(current.event, { id: uuid }), true);
  service.setPlayerVisibility(account, { eventVisible: false, futureVisible: false });
  const saved = storage.read(file), before = service.playerVisibility(account), events = [];
  leagues.on('streams', value => events.push(value));
  const write = storage.write.bind(storage);
  storage.write = (...args) => { write(...args); throw Error('disk full'); };
  assert.throws(() => service.setPlayerVisibility(account, { eventVisible: true, futureVisible: true }), /disk full/);
  storage.write = write;
  assert.deepEqual(service.playerVisibility(account), before);
  assert.deepEqual(storage.read(file), saved); assert.equal(events.length, 0);
  const restored = createStreamVisibility(leagues);
  assert.equal(restored.visible(current.event, { id: uuid }), false);
  assert.equal(restored.participantVisible(current.event, { id: uuid }), false);
  assert.equal(restored.participantFutureVisible({ id: uuid }), false);
  assert.equal(saved.players.length, 1); assert.equal(saved.participants.length, 1);
});
