import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Leagues} from '../server/leagues.js';
import {Store} from '../server/store.js';
import {LeagueDatabase} from '../server/database.js';
import {bindSync, receiveSync, TEAM_IDS} from '../server/mc-sync.js';
import {validateRoundBreakdown, saveRoundBreakdown} from '../server/round-breakdown.js';
import {publishRosterTeams, rosterPublication, publicRosterEvent} from '../server/roster-publication.js';
import {saveManualResult, resultState} from '../server/manual-result.js';
import {publicEvent} from '../public/score-privacy.js';
import {newTournament} from '../public/tournament.js';
import {FORMAT, TEAMS} from '../public/catalog.js';

const [red, blue] = [TEAMS[0].name, TEAMS[5].name];
const round = () => ({number: 1, gameId: 'bunny-party', multiplier: 1.5, complete: true, startedAt: 100, completedAt: 200,
  scores: {}, teamScores: {[red]: {rawScore: 30, score: 45}, [blue]: {rawScore: 50, score: 75}}});
const detail = () => [{number: 1, teamScores: {[red]: 10, [blue]: 50}}, {number: 2, teamScores: {[red]: 35, [blue]: 25}}];
function temporary(t, prefix) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const cleanup=()=>{const target = path.resolve(directory); assert.equal(path.dirname(target), path.resolve(os.tmpdir())); assert.ok(path.basename(target).startsWith(prefix)); fs.rmSync(target, {recursive: true, force: true});};
  return {file:path.join(directory, 'leaderboard.json'),cleanup};
}
function fixture(t) {
  const {file,cleanup} = temporary(t, 'src-breakdown-'), leagues = new Leagues(file), store = leagues.get(leagues.create({name: 'Breakdown fixture', teamSize: 3}).id, true);
  const members = [red, blue].flatMap((team, index) => Array.from({length: 3}, (_, slot) => ({id: randomUUID(), name: `Member_${index}_${slot}`, team})));
  store.applyIngest({players: members, replace: true}); leagues.publish(store.event.id);
  bindSync(store, {serverId: 'breakdown-mc', runId: 'breakdown-run'});
  store.event.status = 'live'; store.event.tournament.phase = 'between'; store.event.tournament.rounds = [round()];
  store.applyIngest({players: []}); store.saveNow();
  t.after(() => {leagues.saveAll(); leagues.storage.close();cleanup();});
  return {file, leagues, store, members};
}
const request = (store, subRounds = detail()) => ({gameId: 'bunny-party', version: store.version, subRounds});

test('validated sub-rounds are independent already-multiplied increments with explicit zeroes and exact team totals', () => {
  const canonical = round(), input = detail(), before = structuredClone(input);
  assert.deepEqual(validateRoundBreakdown(canonical, input), input); assert.deepEqual(input, before);
  assert.deepEqual(validateRoundBreakdown(canonical, undefined), undefined); assert.deepEqual(validateRoundBreakdown(canonical, []), []);
  const zeros = [{number: 1, teamScores: {[red]: 0, [blue]: 75}}, {number: 2, teamScores: {[red]: 45, [blue]: 0}}];
  assert.deepEqual(validateRoundBreakdown(canonical, zeros), zeros);
  const maximum = Array.from({length: 32}, (_, index) => ({number: index + 1, teamScores: {[red]: index === 31 ? 45 : 0, [blue]: index === 31 ? 75 : 0}}));
  assert.equal(validateRoundBreakdown(canonical, maximum).length, 32);
  assert.deepEqual(validateRoundBreakdown(canonical, [{number: 1, teamScores: {red: 45, blue: 75}}], {teamKey: 'id'}), [{number: 1, teamScores: {[red]: 45, [blue]: 75}}]);
});

test('malformed, missing, extra or cumulative sub-round data cannot masquerade as a proven breakdown', () => {
  const bad = [null, {}, 'data', Array.from({length: 33}, (_, index) => ({number: index + 1, teamScores: {[red]: 0, [blue]: 0}})),
    [{number: 2, teamScores: {[red]: 45, [blue]: 75}}], [{number: 1, label: 'extra', teamScores: {[red]: 45, [blue]: 75}}],
    [{number: 1, teamScores: {[red]: 45}}], [{number: 1, teamScores: {[red]: 45, [blue]: 75, '白队': 0}}],
    [{number: 1, teamScores: {'红队': 45, [blue]: 75}}], [{number: 1, teamScores: []}],
    [{number: 1, teamScores: {[red]: 10, [blue]: 50}}, {number: 2, teamScores: {[red]: 45, [blue]: 75}}],
    [{number: 1, teamScores: {[red]: 10, [blue]: 50}}, {number: 1, teamScores: {[red]: 35, [blue]: 25}}]];
  for (const value of [-1, 0.5, Infinity, NaN, '45', 1e12 + 1]) bad.push([{number: 1, teamScores: {[red]: value, [blue]: 75}}]);
  for (const value of bad) assert.throws(() => validateRoundBreakdown(round(), value), error => error.statusCode === 400);
  assert.throws(() => validateRoundBreakdown(round(), detail(), {teamKey: 'id'}), error => error.statusCode === 400);
  assert.throws(() => validateRoundBreakdown({...round(), complete: false, completedAt: null}, detail()), error => error.statusCode === 409);
  assert.throws(() => validateRoundBreakdown({...round(), complete: false, completedAt: Date.now() + 100000}, detail()), error => error.statusCode === 409);
  assert.deepEqual(validateRoundBreakdown({...round(), complete: false, completedAt: 200}, detail()), detail());
});

test('administrator saves are versioned and durable before SSE while leaving official scores, players, MC binding and results unchanged', t => {
  const {store, leagues, file} = fixture(t);
  saveManualResult(store, {action: 'finish', confirmName: store.event.name, revision: resultState(store).revision, winner: red, reason: 'Fixture ended game'});
  const players = structuredClone([...store.players.values()]), event = structuredClone(store.event), version = store.version;
  let updates = 0;
  store.on('update', () => {updates++; assert.deepEqual(leagues.storage.read(store.dataFile).event.tournament.rounds[0].subRounds, detail());});
  assert.deepEqual(saveRoundBreakdown(store, request(store)), {version: version + 1}); assert.equal(updates, 1);
  assert.deepEqual([...store.players.values()], players); assert.deepEqual(store.event.mcSync, event.mcSync);
  assert.deepEqual(store.event.tournament.manualResult, event.tournament.manualResult); assert.deepEqual(store.event.tournament.final, event.tournament.final);
  assert.deepEqual(store.event.tournament.rounds[0].scores, event.tournament.rounds[0].scores); assert.deepEqual(store.event.tournament.rounds[0].teamScores, event.tournament.rounds[0].teamScores);
  assert.deepEqual(saveRoundBreakdown(store, request(store)), {version: version + 1}); assert.equal(updates, 1, 'identical metadata has no extra SSE or version');
  const reopened = new Leagues(file);
  try {assert.deepEqual(reopened.get(store.event.id, true).event.tournament.rounds[0].subRounds, detail());}
  finally {reopened.saveAll(); reopened.storage.close();}
});

test('unknown fields, stale versions, game aliases and unsettled games are rejected without writing or changing scores', t => {
  const {store} = fixture(t), before = structuredClone(store.event), version = store.version;
  for (const value of [{...request(store), extra: true}, {...request(store), version: String(version)}, {...request(store), version: version - 1}, {...request(store), gameId: 'bunny_party'}, {...request(store), subRounds: undefined}]) {
    assert.throws(() => saveRoundBreakdown(store, value), error => [400, 409].includes(error.statusCode));
    assert.deepEqual(store.event, before); assert.equal(store.version, version);
  }
  store.event.tournament.rounds[0].complete = false; store.event.tournament.rounds[0].completedAt = null;
  assert.throws(() => saveRoundBreakdown(store, request(store, [])), error => error.statusCode === 409);
});

test('clearing a breakdown persists an empty array without modifying the official aggregate', t => {
  const {store, leagues} = fixture(t); saveRoundBreakdown(store, request(store));
  const official = structuredClone(store.event.tournament.rounds[0].teamScores);
  saveRoundBreakdown(store, request(store, []));
  assert.deepEqual(store.event.tournament.rounds[0].subRounds, []); assert.deepEqual(store.event.tournament.rounds[0].teamScores, official);
  assert.deepEqual(leagues.storage.read(store.dataFile).event.tournament.rounds[0].subRounds, []);
});

test('a failed SQLite write rolls metadata and version back without broadcasting a transient breakdown', t => {
  const {store, leagues} = fixture(t), original = leagues.storage.write, before = structuredClone(store.event), version = store.version;
  let updates = 0; store.on('update', () => updates++);
  leagues.storage.write = () => {throw Error('RAW_PRIVATE_STORAGE_FAILURE');};
  try {assert.throws(() => saveRoundBreakdown(store, request(store)), error => error.statusCode === 503 && !error.message.includes('RAW_PRIVATE'));}
  finally {leagues.storage.write = original;}
  assert.deepEqual(store.event, before); assert.equal(store.version, version); assert.equal(updates, 0);
  assert.equal(Object.hasOwn(leagues.storage.read(store.dataFile).event.tournament.rounds[0], 'subRounds'), false);
});

test('public roster projections strip every unreleased team from sub-round scores, and an unsettled cave round strips the entire breakdown', t => {
  const {store} = fixture(t); publishRosterTeams(store, {revision: rosterPublication(store).revision, batchSize: 1, teamIds: ['red']});
  saveRoundBreakdown(store, request(store));
  const visible = publicRosterEvent(store), snapshot = store.snapshot({limit: 100});
  for (const value of [visible, snapshot.event]) for (const subRound of value.tournament.rounds[0].subRounds) assert.deepEqual(Object.keys(subRound.teamScores), [red]);
  assert.deepEqual(store.event.tournament.rounds[0].subRounds, detail(), 'the canonical private record retains all teams');
  const hidden = structuredClone(store.event); hidden.tournament.rounds[0].gameId = 'cave-quest'; hidden.tournament.rounds[0].complete = false; hidden.tournament.rounds[0].completedAt = null;
  const publicHidden = publicEvent(hidden);
  assert.equal(Object.hasOwn(publicHidden.tournament.rounds[0], 'subRounds'), false); assert.deepEqual(publicHidden.tournament.rounds[0].teamScores, {});
  assert.deepEqual(hidden.tournament.rounds[0].subRounds, detail());
});

test('MC snapshots accept optional color-ID breakdowns, preserve admin metadata on old snapshots, and clear only on explicit data or reset', t => {
  const {file,cleanup} = temporary(t, 'src-breakdown-mc-'), storage = new LeagueDatabase(file), store = new Store({dataFile: file, storage, seed: 'empty'});
  t.after(() => {clearTimeout(store._saveTimer); storage.close();cleanup();}); store.load();
  store.event = {...store.event, format: FORMAT, status: 'upcoming', tournament: newTournament(3)};
  const members = TEAMS.flatMap(team => Array.from({length: 3}, (_, index) => ({id: randomUUID(), name: `${team.id}_${index}`, team: team.name})));
  store.applyIngest({players: members, replace: true}); bindSync(store, {serverId: 'mc', runId: 'run'});
  const subRounds = (a, b) => [a, b].map((score, index) => ({number: index + 1, teamScores: Object.fromEntries(TEAM_IDS.map(id => [id, score]))}));
  const packet = (sequence, score = 45, extra = {}) => ({schemaVersion: 1, eventId: store.event.id, serverId: 'mc', runId: 'run', sequence, phase: 'between',
    players: members.map(player => ({id: player.id, online: true})), rounds: [{number: 1, gameId: 'bunny-party', multiplier: 1.5, complete: true, startedAt: 100, completedAt: 200,
      players: members.map(player => ({id: player.id, rawScore: 10})), teams: TEAM_IDS.map(id => ({id, rawScore: 30, score})), ...extra}]});
  receiveSync(store, packet(1)); assert.equal(store.event.tournament.rounds[0].subRounds, undefined);
  const names = subRounds(20, 25).map(row => ({number: row.number, teamScores: Object.fromEntries(TEAMS.map(team => [team.name, row.teamScores[team.id]]))}));
  saveRoundBreakdown(store, request(store, names));
  receiveSync(store, packet(2)); assert.deepEqual(store.event.tournament.rounds[0].subRounds, names);
  receiveSync(store, packet(3, 60)); assert.deepEqual(store.event.tournament.rounds[0].subRounds, names, 'old metadata stays available for admin repair even after an aggregate correction');
  assert.throws(() => validateRoundBreakdown(store.event.tournament.rounds[0], names), error => error.statusCode === 400);
  receiveSync(store, packet(4, 60, {subRounds: subRounds(30, 30)}));
  assert.equal(store.event.tournament.rounds[0].subRounds[0].teamScores[red], 30);
  assert.equal(store.players.get(members[0].id).score, 10, 'sub-round team metadata cannot alter personal points');
  receiveSync(store, packet(5, 60, {subRounds: []})); assert.deepEqual(store.event.tournament.rounds[0].subRounds, []);
  for (const extra of [{subRounds: subRounds(40, 25)}, {subRounds: subRounds(30, 30), complete: false, completedAt: null}]) {
    assert.throws(() => receiveSync(store, packet(6, 60, extra)), error => [400, 409].includes(error.statusCode)); assert.equal(store.event.mcSync.sequence, 5);
  }
  const reset = {...packet(7), resetGeneration: 1, resetReason: 'hc-reset-total-all', phase: 'setup', rounds: [], remainingSeconds: 0, clockRunning: false, paused: false};
  receiveSync(store, reset); assert.deepEqual(store.event.tournament.rounds, []);
});
