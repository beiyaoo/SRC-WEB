import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {Leagues} from '../server/leagues.js';
import {createSiteEvents} from '../server/site-events.js';
import {TEAMS} from '../public/teams.js';
import {hasRosterPublication, initializeRosterPublication, rosterPublication, publishRosterTeams, publicRosterPlayers, publicRosterEvent, rosterPlayerVisible} from '../server/roster-publication.js';
import {bindSync, receiveSync, TEAM_IDS} from '../server/mc-sync.js';
import {resultState, saveManualResult} from '../server/manual-result.js';

function fixture(t, size = 4) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'src-roster-publication-'));
  const file = path.join(directory, 'leaderboard.json');
  const leagues = new Leagues(file);
  const event = leagues.create({name: 'Publish Test', teamSize: size});
  const store = leagues.get(event.id, true);
  const players = TEAMS.flatMap((team, teamIndex) => Array.from({length: size}, (_, index) => ({id: randomUUID(), name: `Player${teamIndex}_${index}`, team: team.name})));
  store.applyIngest({players, mode: 'set', replace: true});
  leagues.publish(event.id);
  t.after(() => {leagues.saveAll(); leagues.storage.close(); assert.equal(path.dirname(path.resolve(directory)),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('src-roster-publication-'));fs.rmSync(directory, {recursive: true, force: true});});
  return {directory, file, leagues, store, players};
}
const publish = (store, batchSize, teamIds) => publishRosterTeams(store, {revision: rosterPublication(store).revision, batchSize, ...(teamIds ? {teamIds} : {})});

test('new rosters remain private in snapshots, exports, details and league summaries until explicitly released', t => {
  const {store, players, leagues} = fixture(t);
  assert.equal(hasRosterPublication(store), true);
  assert.equal(rosterPublication(store).teams.length, 8); assert.equal(rosterPublication(store).publishedCount, 0);
  assert.ok(rosterPublication(store).teams.every(team => team.ready && team.size === 4 && !team.published));
  const snapshot = store.snapshot({limit: 1000});
  assert.equal(snapshot.players.length, 0); assert.equal(snapshot.summary.players, 0); assert.equal(snapshot.total, 0); assert.deepEqual(snapshot.teams, []); assert.deepEqual(snapshot.teamScores, []);
  assert.equal(store.getPlayer(players[0].id), null); assert.equal(store.getPlayer(players[0].name), null);
  assert.equal(store.snapshot({admin: true}).players.length, 32); assert.equal(store.getPlayer(players[0].id, {admin: true}).name, players[0].name);
  assert.equal(leagues.list().find(row => row.id === store.event.id).players, 0); assert.equal(leagues.list(true).find(row => row.id === store.event.id).players, 32);
  for (const player of players) assert.ok(!JSON.stringify(snapshot).includes(player.id) && !JSON.stringify(snapshot).includes(player.name));
});

test('one and four team batches expose only selected full teams, with deterministic next-batch order', t => {
  const {store, players} = fixture(t);
  const first = publish(store, 1, ['blue']);
  assert.equal(first.publishedCount, 1); assert.equal(store.snapshot().players.length, 4);
  assert.deepEqual(new Set(publicRosterPlayers(store).map(player => player.team)), new Set([TEAMS.find(team => team.id === 'blue').name]));
  const four = publish(store, 4);
  assert.equal(four.publishedCount, 5);
  assert.deepEqual(four.teams.filter(team => team.published).map(team => team.id), ['red', 'orange', 'yellow', 'green', 'blue']);
  const publishedAt = first.teams.find(team => team.id === 'blue').publishedAt, version = store.version;
  const repeated = publish(store, 1, ['blue']);
  assert.equal(repeated.teams.find(team => team.id === 'blue').publishedAt, publishedAt); assert.equal(store.version, version);
  assert.equal(store.getPlayer(players[0].id).name, players[0].name);
  const hidden = players.find(player => player.team === TEAMS.find(team => team.id === 'pink').name);
  assert.equal(store.getPlayer(hidden.id), null); assert.equal(rosterPlayerVisible(store, hidden), false);
  assert.equal(rosterPlayerVisible(store, {id: randomUUID(), name: 'UnannouncedSub', team: TEAMS[0].name}), false, 'a substitute cannot reveal membership merely by sharing a released team color');
});

test('eight team release is atomic and stale revisions or unsupported batches cannot publish anything', t => {
  const {store} = fixture(t), initial = rosterPublication(store);
  assert.throws(() => publishRosterTeams(store, {...initial, batchSize: 8}), /未知/);
  assert.throws(() => publishRosterTeams(store, {revision: initial.revision, batchSize: 2}), /1、4 或 8/);
  assert.throws(() => publishRosterTeams(store, {revision: initial.revision, batchSize: 4, teamIds: ['red', 'red', 'orange', 'yellow']}), /数量/);
  assert.throws(() => publishRosterTeams(store, {revision: initial.revision, batchSize: 1, teamIds: ['unknown']}), /数量/);
  const result = publish(store, 8); assert.equal(result.publishedCount, 8); assert.equal(store.snapshot().players.length, 32);
  assert.throws(() => publishRosterTeams(store, {revision: initial.revision, batchSize: 1, teamIds: ['red']}), /已更新/);
});

test('invitation confirmations import privately and partial teams cannot be released', async t => {
  const {leagues} = fixture(t);
  const roster = {ready: true, roundId: 'round-confirmed', players: []};
  const service = createSiteEvents(leagues, {fetchSchedule: async () => ({events: [{id: 'source-confirmed', name: 'Upcoming Signup', startsAt: '2030-01-01T00:00:00Z'}]}), fetchRoster: async () => roster});
  await service.sync();
  const store = [...leagues.stores.values()].find(item => item.event.siteLink?.sourceId === 'source-confirmed');
  for (let index = 0; index < 4; index++) {
    roster.players.push({id: randomUUID(), name: 'Confirmed' + index, team: '红队'});
    await service.updateRoster(store);
    assert.equal(store.snapshot().players.length, 0, 'automatic acceptance never publishes a team');
    assert.equal(store.players.size, index + 1);
    if (index < 3) assert.throws(() => publish(store, 1, ['red']), /已确认成员/);
  }
  assert.throws(() => publish(store, 4), /不足/); assert.equal(rosterPublication(store).publishedCount, 0);
  publish(store, 1, ['red']); assert.equal(store.snapshot().players.length, 4);
});

test('changing a released team hides that complete team again, preserves other releases and invalidates stale controls', t => {
  const {store, players} = fixture(t);
  publish(store, 4); const before = rosterPublication(store);
  const red = players[0]; store.applyIngest({players: [{id: red.id, name: 'NewConfirmedId', team: red.team}]});
  const after = rosterPublication(store);
  assert.equal(after.publishedCount, 3); assert.equal(store.snapshot().players.length, 12);
  assert.equal(after.teams.find(team => team.id === 'red').published, false);
  assert.ok(!JSON.stringify(store.snapshot()).includes('NewConfirmedId'));
  assert.throws(() => publishRosterTeams(store, {revision: before.revision, batchSize: 1, teamIds: ['red']}), /已更新/);
  publish(store, 1, ['red']); assert.equal(store.getPlayer(red.id).name, 'NewConfirmedId');
});

test('publication remains closed as matches advance and redacts score IDs, logs and private bridge metadata', t => {
  const {store, players} = fixture(t);
  store.event.siteLink = {sourceId: 'private-bridge-source', rosterHash: 'private-roster-hash'};
  store.event.registrationImport = {roundId: 'private-registration-round'};
  store.event.tournament.phase = 'playing'; store.event.status = 'live';
  store.event.tournament.rounds = [{gameId: 'bunny-party', scores: Object.fromEntries(players.map(player => [player.id, 100])), teamScores: Object.fromEntries(TEAMS.map(team => [team.name, 400]))}];
  store.event.tournament.log = [{message: players[8].name}];
  store.event.tournament.final.teams = TEAMS.slice(0, 2).map(team => team.name);
  store.event.tournament.final.goals = {[TEAMS[0].name]: 1, [TEAMS[1].name]: 2};
  store.event.tournament.final.winner = TEAMS[1].name;
  publish(store, 1, ['red']);
  const event = publicRosterEvent(store), serialized = JSON.stringify(event);
  assert.equal(event.rosterPublication.publishedCount, 1);
  for (const player of players.slice(4)) assert.ok(!serialized.includes(player.id) && !serialized.includes(player.name));
  for (const value of ['private-bridge-source', 'private-roster-hash', 'private-registration-round', 'signature']) assert.ok(!serialized.includes(value));
  assert.deepEqual(Object.keys(event.tournament.rounds[0].scores), players.slice(0, 4).map(player => player.id));
  assert.deepEqual(event.tournament.log, []); assert.equal(event.tournament.final.winner, null);
  assert.equal(store.snapshot().players.length, 4); assert.equal(store.snapshot({admin: true}).players.length, 32);
});

test('publication and hidden rosters survive database reopen, including future phase changes', t => {
  const {store, leagues, file} = fixture(t);
  publish(store, 1, ['purple']); store.event.tournament.phase = 'voting'; store.markDirty(); leagues.saveAll();
  const reopened = new Leagues(file);
  try {const loaded = reopened.get(store.event.id, true); assert.equal(rosterPublication(loaded).publishedCount, 1); assert.equal(loaded.snapshot().players.length, 4); assert.equal(loaded.snapshot({admin: true}).players.length, 32);}
  finally {reopened.saveAll(); reopened.storage.close();}
});

test('existing linked setup events acquire a persistent gate while ongoing and past legacy events stay public', t => {
  const {store} = fixture(t);
  delete store.event.rosterPublication; store.event.siteLink = {sourceId: 'existing-source'};
  assert.equal(initializeRosterPublication(store), true); assert.equal(store.snapshot().players.length, 0);
  for (const phase of ['playing', 'finished', 'archived']) {
    delete store.event.rosterPublication; store.event.tournament.phase = phase;
    assert.equal(initializeRosterPublication(store), false); assert.equal(store.snapshot().players.length, 32);
  }
});

test('three-member editions use their configured size and corrupt future publication states fail closed', t => {
  const {store} = fixture(t, 3);
  assert.ok(rosterPublication(store).teams.every(team => team.ready && team.expectedSize === 3));
  publish(store, 8); assert.equal(store.snapshot().players.length, 24);
  store.event.rosterPublication = {version: 99, released: {red: {signature: 'unknown'}}};
  assert.equal(store.snapshot().players.length, 0); assert.throws(() => publish(store, 1, ['red']), /版本/);
});

for (const size of [3, 4]) test(`MC roster edits keep released ${size}-member teams visible through replacements, swaps, temporary vacancies and the final result`, t => {
  const {store, players, leagues, file} = fixture(t, size);
  bindSync(store, {serverId: 'fixture-mc', runId: 'fixture-run'});
  publish(store, 1, ['red']); publish(store, 1, ['blue']);
  const receipt = structuredClone(store.event.rosterPublication);
  const originalScores = Object.fromEntries(players.map((player, index) => [player.id, index + 100]));
  const teamScores = TEAM_IDS.map((id, index) => ({id, rawScore: (index + 1) * 100, score: (index + 1) * 100}));
  let current = players.map(player => ({id: player.id, name: player.name, teamId: TEAMS.find(team => team.name === player.team).id})), sequence = 0;
  const allScores = {...originalScores};
  function sync(phase = 'between') {
    const packet = {schemaVersion: 1, eventId: store.event.id, serverId: 'fixture-mc', runId: 'fixture-run', sequence: ++sequence,
      resetGeneration: 0, phase, rounds: [{number: 1, gameId: 'bunny-party', multiplier: 1, complete: true, startedAt: 100, completedAt: 200,
        players: Object.entries(allScores).map(([id, rawScore]) => ({id, rawScore})), teams: teamScores}],
      roster: current, players: current.map(player => ({id: player.id, online: true})), rosterSync: {authority: 'minecraft', applied: true, players: current.length},
      remainingSeconds: 0, clockRunning: false, paused: false,
      ...(phase === 'finished' ? {final: {teams: ['red', 'blue'], goals: {red: 1, blue: 0}, winner: 'red', durationSeconds: 300, finishedAt: Date.now()}} : {})};
    receiveSync(store, packet);
    const expected = new Set(current.filter(player => ['red', 'blue'].includes(player.teamId)).map(player => player.id));
    assert.equal(rosterPublication(store).publishedCount, 2);
    assert.deepEqual(new Set(publicRosterPlayers(store).map(player => player.id)), expected);
    assert.deepEqual(new Set(store.snapshot({limit: 1000}).players.map(player => player.id)), expected);
    assert.deepEqual(store.event.rosterPublication, receipt, 'reading current rosters does not invent or rewrite release receipts');
    for (const [id, score] of Object.entries(originalScores)) assert.equal(store.event.tournament.rounds[0].scores[id], score, 'original individual scores stay intact');
    for (const [index, team] of TEAMS.entries()) assert.equal(store.event.tournament.rounds[0].teamScores[team.name].score, teamScores[index].score);
    const raw = JSON.stringify(publicRosterEvent(store));
    for (const player of current.filter(player => !['red', 'blue'].includes(player.teamId))) assert.ok(!raw.includes(player.id) && !raw.includes(player.name));
    return expected;
  }
  sync();
  const removed = current.find(player => player.teamId === 'red'), entrant = {...removed, id: randomUUID(), name: 'FreshContestant'};
  current = current.map(player => player.id === removed.id ? entrant : player); allScores[entrant.id] = 0;
  sync(); assert.equal(store.players.get(entrant.id).score, 0); assert.equal(store.players.has(removed.id), false);
  current = current.map(player => player.teamId === 'blue' && player.id === players[5 * size].id ? {...player, name: 'CurrentBlue'} : player);
  sync(); assert.equal(store.getPlayer(players[5 * size].id).name, 'CurrentBlue');
  const redSwap = current.find(player => player.teamId === 'red'), blueSwap = current.find(player => player.teamId === 'blue');
  current = current.map(player => player.id === redSwap.id ? {...player, teamId: 'blue'} : player.id === blueSwap.id ? {...player, teamId: 'red'} : player);
  sync();
  const temporary = current.find(player => player.teamId === 'red'); current = current.filter(player => player.id !== temporary.id);
  sync(); const red = rosterPublication(store).teams.find(team => team.id === 'red');
  assert.equal(red.published, true); assert.equal(red.ready, false); assert.equal(red.size, size - 1);
  const previouslyHidden = current.find(player => player.teamId === 'pink');
  current = current.map(player => player.id === previouslyHidden.id ? {...player, teamId: 'red'} : player); sync();
  assert.ok(store.getPlayer(previouslyHidden.id), 'an authorized move into a released team follows that current team');
  const movedPrivate = current.find(player => player.teamId === 'blue');
  current = current.map(player => player.id === movedPrivate.id ? {...player, teamId: 'pink'} : player); sync();
  assert.equal(store.getPlayer(movedPrivate.id), null, 'moving into an unreleased team cannot disclose its roster');
  const finalIds = sync('finished'); leagues.saveAll();
  const reopened = new Leagues(file);
  try { const loaded = reopened.get(store.event.id, true); assert.deepEqual(new Set(publicRosterPlayers(loaded).map(player => player.id)), finalIds); assert.equal(rosterPublication(loaded).publishedCount, 2); }
  finally {reopened.saveAll(); reopened.storage.close();}
});

test('setup, scheduled time and malformed/manual status alone cannot bypass a changed draft signature', t => {
  const {store, players} = fixture(t, 3); publish(store, 1, ['red']);
  store.applyIngest({players: [{id: players[0].id, name: 'DraftChanged', team: players[0].team}]});
  store.event.scheduledAt = '2000-01-01T00:00:00Z';
  for (const [phase, status, manualResult, finishedAt] of [['setup', 'upcoming'], ['setup', 'live'], ['unknown', 'live'], ['finished', 'ended'], ['archived', 'ended'], ['playing', 'live', {revision: 'manual'}], ['finished', 'ended', {revision: 'manual'}, Date.now()]]) {
    Object.assign(store.event.tournament, {phase, manualResult: manualResult || null}); store.event.status = status; store.event.tournament.final.finishedAt = finishedAt || null;
    assert.equal(publicRosterPlayers(store).length, 0, phase + '/' + status);
  }
  for (const phase of ['voting', 'preparing', 'playing', 'between', 'qualification', 'final-ready', 'final', 'overtime']) {
    store.event.tournament.phase = phase; store.event.tournament.manualResult = null; store.event.status = 'live';
    assert.equal(publicRosterPlayers(store).length, 3, phase);
  }
  Object.assign(store.event.tournament, {phase: 'finished', manualResult: null}); store.event.status = 'ended'; store.event.tournament.final.finishedAt = Date.now();
  assert.equal(publicRosterPlayers(store).length, 3, 'a recorded actual final keeps the current roster');
  store.event.tournament.rounds = [{gameId: 'bunny-party', startedAt: 100}];
  for (const phase of ['finished', 'archived']) {store.event.tournament.phase = phase; store.event.tournament.manualResult = {revision: 'manual'}; assert.equal(publicRosterPlayers(store).length, 3);}
});

test('live phases require an intact per-team release receipt and never expose unannounced teams', t => {
  const {store, players} = fixture(t, 3); publish(store, 1, ['red']);
  const valid = structuredClone(store.event.rosterPublication.released.red);
  store.event.status = 'live'; store.event.tournament.phase = 'playing';
  store.applyIngest({players: [{id: players[0].id, name: 'CurrentPlayer', team: players[0].team}]});
  for (const saved of [{}, {signature: '', publishedAt: 1}, {...valid, signature: 'z'.repeat(64)}, {...valid, signature: 'a'.repeat(63)}, {...valid, publishedAt: 0}, {...valid, publishedAt: '123'}, {...valid, publishedAt: Infinity}, [], null]) {
    store.event.rosterPublication.released.red = saved; assert.equal(publicRosterPlayers(store).length, 0);
  }
  store.event.rosterPublication.released = {red: valid}; assert.equal(publicRosterPlayers(store).length, 3);
  assert.equal(store.getPlayer(players[3].id), null);
  store.event.rosterPublication = {version: 1, released: {}}; assert.equal(publicRosterPlayers(store).length, 0);
  delete store.event.rosterPublication; assert.equal(publicRosterPlayers(store).length, 24, 'legacy unmanaged events retain their existing public behavior');
});

test('a recorded actual final start preserves released replacement rosters after manual result correction or archival', t => {
  const {store, players} = fixture(t, 3); publish(store, 1, ['red']);
  store.applyIngest({players: [{id: players[0].id, name: 'FinalReplacement', team: players[0].team}]});
  store.event.status = 'ended'; store.event.tournament.rounds = []; store.event.tournament.manualResult = {revision: 'result-correction'};
  Object.assign(store.event.tournament.final, {startedAt: 100, finishedAt: 200});
  for (const phase of ['finished', 'archived']) {store.event.tournament.phase = phase; assert.equal(publicRosterPlayers(store).length, 3, phase);}
  store.event.tournament.final.startedAt = null;
  assert.equal(publicRosterPlayers(store).length, 0, 'a finish timestamp alone cannot prove a manually ended draft ever started');
  store.event.tournament.final.startedAt = 100; store.event.tournament.final.finishedAt = null;
  assert.equal(publicRosterPlayers(store).length, 0, 'terminal retention requires a real recorded finish too');
});

test('a real MC finish without normal rounds keeps the released final replacements public after repeated manual champion corrections', t => {
  const {store, players} = fixture(t, 3); bindSync(store, {serverId: 'final-mc', runId: 'final-run'}); publish(store, 1, ['red']);
  const entrant = {id: randomUUID(), name: 'MCFinalRunner', teamId: 'red'};
  const current = players.map((player, index) => index ? {id: player.id, name: player.name, teamId: TEAMS.find(team => team.name === player.team).id} : entrant);
  receiveSync(store, {schemaVersion: 1, eventId: store.event.id, serverId: 'final-mc', runId: 'final-run', sequence: 1, resetGeneration: 0,
    phase: 'finished', rounds: [], roster: current, players: current.map(player => ({id: player.id, online: true})), rosterSync: {authority: 'minecraft', applied: true, players: current.length},
    remainingSeconds: 0, clockRunning: false, paused: false, final: {teams: ['red', 'blue'], goals: {red: 2, blue: 1}, winner: 'red', durationSeconds: 300, finishedAt: Date.now()}});
  assert.equal(store.event.tournament.rounds.length, 0); assert.equal(store.event.tournament.final.startedAt, null);
  const receipt = structuredClone(store.event.rosterPublication);
  assert.equal(store.getPlayer(entrant.id).name, entrant.name); assert.equal(publicRosterPlayers(store).length, 3);
  for (const winner of [TEAMS[5].name, TEAMS[0].name]) {
    saveManualResult(store, {action: 'champion', confirmName: store.event.name, revision: resultState(store).revision, winner, reason: 'Fixture champion correction'});
    assert.equal(store.event.tournament.manualResult.rosterStarted, true);
    assert.equal(publicRosterPlayers(store).length, 3); assert.equal(store.getPlayer(entrant.id).name, entrant.name); assert.equal(store.getPlayer(players[3].id), null);
    assert.deepEqual(store.event.rosterPublication, receipt);
  }
  store.event.tournament.manualResult.rosterStarted = 'true'; assert.equal(publicRosterPlayers(store).length, 0, 'only the server-recorded boolean is an additional start proof');
  delete store.event.tournament.manualResult.rosterStarted; assert.equal(publicRosterPlayers(store).length, 0, 'older manual results without recorded start proof keep the narrow fallback');
});

test('finishing and re-correcting a changed setup draft cannot manufacture a start proof or publish an unreleased replacement roster', t => {
  const {store, players} = fixture(t, 3); publish(store, 1, ['red']);
  store.event.status = 'live'; store.event.scheduledAt = '2000-01-01T00:00:00Z';
  store.applyIngest({players: [{id: players[0].id, name: 'SetupReplacement', team: players[0].team}]});
  assert.equal(publicRosterPlayers(store).length, 0);
  for (const action of ['finish', 'champion']) {
    saveManualResult(store, {action, confirmName: store.event.name, revision: resultState(store).revision, winner: TEAMS[0].name, reason: 'Fixture draft result correction'});
    assert.equal(store.event.tournament.manualResult.rosterStarted, false);
    assert.equal(publicRosterPlayers(store).length, 0, 'the manual finish timestamp itself cannot open a changed setup roster');
  }
});
