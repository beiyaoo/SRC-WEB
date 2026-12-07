import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Leagues } from '../server/leagues.js';
import { Store } from '../server/store.js';
import { bindSync } from '../server/mc-sync.js';
import { createPlayerStreams } from '../server/player-streams.js';
import {rosterPublication, publishRosterTeams} from '../server/roster-publication.js';

const first = '00000000-0000-4000-8000-000000000001';
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'src-profile-names-'));
  const leagues = new Leagues(path.join(dir, 'leaderboard.json'));
  t.after(() => {
    for (const store of leagues.stores.values()) clearTimeout(store._saveTimer);
    leagues.storage.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const add = (name, players = [{ id: first, name: 'OldPlayer', team: '红色杀手兔' }]) => {
    const event = leagues.create({ name }), store = leagues.get(event.id, true);
    store.applyIngest({ players, replace: true });
    return store;
  };
  return { leagues, add };
}
const withoutName = player => { const { name, ...value } = structuredClone(player); return value; };

test('account name sync keeps an already released playing team public without exposing an unreleased team or changing scores', async t => {
  const {leagues, add} = fixture(t);
  const members = Array.from({length: 6}, (_, index) => ({id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`, name: index ? 'Current_' + index : 'OldPlayer', team: index < 3 ? '红色杀手兔' : '蓝色雪地兔'}));
  const store = add('Released account rename', members); store.event.tournament.teamSize = 3;
  leagues.publish(store.event.id); leagues.activate(store.event.id); bindSync(store, {serverId: 'rename-mc', runId: 'rename-run'});
  publishRosterTeams(store, {revision: rosterPublication(store).revision, batchSize: 1, teamIds: ['red']});
  const receipt = structuredClone(store.event.rosterPublication);
  store.event.status = 'live'; store.event.tournament.phase = 'playing';
  store.event.tournament.rounds = [{number: 1, gameId: 'bunny-party', multiplier: 1, complete: true, startedAt: 100, completedAt: 200,
    scores: Object.fromEntries(members.map((member, index) => [member.id, 10 + index])), teamScores: {'红色杀手兔': {rawScore: 33, score: 33}}}];
  store.applyIngest({players: []}); store.saveNow();
  const original = withoutName(store.players.get(first)), tournament = structuredClone(store.event.tournament);
  const service = createPlayerStreams(leagues, {fetchProfiles: async ids => ({players: ids.filter(id => members.some(member => member.id === id)).map(id => ({id, name: id === first ? 'NewPlayer' : members.find(member => member.id === id).name, streamUrl: 'https://live.bilibili.com/24106904'}))})});
  t.after(() => service.stop()); await service.sync();
  assert.deepEqual(store.snapshot({limit: 100}).players.map(player => player.id).sort(), members.slice(0, 3).map(member => member.id).sort());
  assert.equal(store.getPlayer(first).name, 'NewPlayer'); assert.equal(store.getPlayer(members[3].id), null);
  assert.equal(service.list(store).players.find(player => player.id === first).name, 'NewPlayer'); assert.equal(service.list(store).players.length, 3);
  assert.deepEqual(withoutName(store.players.get(first)), original); assert.deepEqual(store.event.tournament, tournament); assert.deepEqual(store.event.rosterPublication, receipt);
});

test('UUID profile names refresh an MC-bound playing roster without changing scores, ranks or presence', async t => {
  const { leagues, add } = fixture(t), store = add('Running');
  bindSync(store, { serverId: 'test', runId: 'bound' });
  store.event.tournament.phase = 'playing'; store.event.status = 'live';
  store.event.tournament.rounds = [{ number: 1, gameId: 'bunny-party', multiplier: 2, complete: false, scores: { [first]: 55 }, teamScores: { '红色杀手兔': { rawScore: 100, score: 200 } } }];
  Object.assign(store.players.get(first), { score: 55, hist: [12, 55], lastSeen: 123, joinedAt: 100, lastDelta: 43, lastChangeAt: 110, revision: 3, stats: { kills: 2 } });
  store._dirty = true; store.saveNow();
  const player = store.players.get(first), before = withoutName(player), tournament = structuredClone(store.event.tournament), binding = structuredClone(store.event.mcSync);
  const updates = [];
  store.on('update', patch => {
    assert.equal(leagues.storage.read(store.dataFile).players[0].name, 'NewPlayer', 'persist before SSE');
    updates.push(patch);
  });
  const service = createPlayerStreams(leagues, { fetchProfiles: async ids => ({ players: ids.map(id => ({ id, name: 'NewPlayer', streamUrl: '' })) }) });
  t.after(() => service.stop());
  service.setVisibility(store, { playerId: first, eventVisible: false, futureVisible: false });
  await service.sync();
  assert.equal(store.players.get(first), player, 'the same UUID retains its player object');
  assert.equal(player.name, 'NewPlayer');
  assert.deepEqual(withoutName(player), before);
  assert.deepEqual(store.event.tournament, tournament);
  assert.deepEqual(store.event.mcSync, binding);
  assert.equal(store.players.size, 1);
  assert.deepEqual(service.list(store).players, []);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].players[0].name, 'NewPlayer');
  assert.deepEqual(updates[0].removed, []);
  assert.equal(updates[0].created, 0);
  await service.sync();
  assert.equal(updates.length, 1, 'unchanged names do not write or emit repeatedly');
  const loaded = new Store({ dataFile: store.dataFile, storage: leagues.storage, seed: 'empty' });
  loaded.load();
  assert.equal(loaded.players.get(first).name, 'NewPlayer');
  assert.equal(loaded.players.get(first).score, 55);
});

test('ended, finished, archived and manual results retain historical names while upcoming UUID names refresh', async t => {
  const { leagues, add } = fixture(t), current = add('Upcoming');
  const historical = [add('Ended'), add('Finished'), add('Archived'), add('Manual')];
  historical[0].event.status = 'ended';
  historical[1].event.tournament.phase = 'finished';
  historical[2].event.tournament.phase = 'archived';
  historical[3].event.tournament.manualResult = { revision: 'fixed' };
  for (const store of historical) { store._dirty = true; store.saveNow(); }
  const originals = historical.map(store => ({ event: structuredClone(store.event), players: structuredClone(store.players), stored: leagues.storage.read(store.dataFile) }));
  const service = createPlayerStreams(leagues, { fetchProfiles: async ids => ({ players: ids.map(id => ({ id, name: 'NewPlayer', streamUrl: '' })) }) });
  t.after(() => service.stop()); await service.sync();
  assert.equal(current.players.get(first).name, 'NewPlayer');
  historical.forEach((store, index) => {
    assert.deepEqual(store.event, originals[index].event);
    assert.deepEqual(store.players, originals[index].players);
    assert.deepEqual(leagues.storage.read(store.dataFile), originals[index].stored);
  });
});

test('legacy names are never reassigned and compact UUIDs keep their original identity', async t => {
  const { leagues, add } = fixture(t), compact = first.replaceAll('-', '');
  const store = add('Mixed', [{ id: 'oldlegacy', name: 'OldLegacy', team: '红色杀手兔' }, { id: compact, name: 'OldPlayer', team: '蓝色雪地兔' }]);
  const service = createPlayerStreams(leagues, { fetchProfiles: async ids => ({ players: ids.map(id => ({ id, name: id === 'oldlegacy' ? 'OtherName' : 'NewPlayer', streamUrl: '' })) }) });
  t.after(() => service.stop()); await service.sync();
  assert.equal(store.players.get('oldlegacy').name, 'OldLegacy');
  assert.equal(store.players.get(compact).name, 'NewPlayer');
  assert.equal(store.players.has(first), false);
});

test('all batches validate before any rename; malformed, duplicate and colliding names leave state intact', async t => {
  const { leagues, add } = fixture(t);
  const players = Array.from({ length: 65 }, (_, index) => ({ id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`, name: `Old${index}`, team: '红色杀手兔' }));
  const store = add('Batched', players);
  const original = structuredClone(store.players), persisted = leagues.storage.read(store.dataFile);
  let mode = 'late-invalid', calls = 0, updates = 0;
  store.on('update', () => updates++);
  const service = createPlayerStreams(leagues, { fetchProfiles: async ids => {
    calls++;
    if (mode === 'late-invalid' && calls === 2) return { players: [{ id: 'wrong', name: 'BadName', streamUrl: '' }] };
    return { players: ids.map(id => ({ id, name: mode === 'malformed' ? '<bad>' : mode === 'duplicate' ? 'SameName' : `New${players.findIndex(player => player.id === id)}`, streamUrl: '' })) };
  } });
  t.after(() => service.stop());
  for (const value of ['late-invalid', 'malformed', 'duplicate']) {
    mode = value; calls = 0;
    await assert.rejects(service.sync(), /身份|名称/);
    assert.deepEqual(store.players, original);
    assert.deepEqual(leagues.storage.read(store.dataFile), persisted);
    assert.equal(updates, 0);
  }
  const collision = createPlayerStreams(leagues, { fetchProfiles: async ids => ({ players: ids.filter(id => id === first).map(id => ({ id, name: 'Old1', streamUrl: '' })) }) });
  t.after(() => collision.stop());
  await assert.rejects(collision.sync(), /冲突/);
  assert.deepEqual(store.players, original);
  assert.equal(updates, 0);
});

test('a failed multi-event write rolls all names back without publishing or replacing the last profiles', async t => {
  const { leagues, add } = fixture(t), a = add('First'), b = add('Second');
  let name = 'OldPlayer', streamUrl = 'https://live.bilibili.com/24106904';
  const service = createPlayerStreams(leagues, { fetchProfiles: async ids => ({ players: ids.map(id => ({ id, name, streamUrl })) }) });
  t.after(() => service.stop()); await service.sync();
  const originals = [a, b].map(store => ({ players: structuredClone(store.players), event: structuredClone(store.event), version: store.version, dirty: store._dirty, data: leagues.storage.read(store.dataFile) }));
  let updates = 0; a.on('update', () => updates++); b.on('update', () => updates++);
  const write = leagues.storage.write.bind(leagues.storage);
  leagues.storage.write = (file, value) => { if (file === b.dataFile) throw Error('write failure'); return write(file, value); };
  name = 'NewPlayer'; streamUrl = 'https://live.bilibili.com/24106905'; await assert.rejects(service.sync(), /write failure/);
  leagues.storage.write = write;
  [a, b].forEach((store, index) => {
    assert.deepEqual(store.players, originals[index].players);
    assert.deepEqual(store.event, originals[index].event);
    assert.equal(store.version, originals[index].version);
    assert.equal(store._dirty, originals[index].dirty);
    assert.deepEqual(leagues.storage.read(store.dataFile), originals[index].data);
  });
  assert.equal(updates, 0);
  assert.equal(service.adminList(a).players[0].streamUrl, 'https://live.bilibili.com/24106904', 'a failed rename retains the last validated profile batch');
  await service.sync();
  assert.equal(updates, 2);
  assert.equal(a.players.get(first).name, 'NewPlayer');
  assert.equal(b.players.get(first).name, 'NewPlayer');
  assert.equal(service.adminList(a).players[0].streamUrl, 'https://live.bilibili.com/24106905');
});
