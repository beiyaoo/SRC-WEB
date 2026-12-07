import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Leagues} from '../server/leagues.js';
import {resultState, saveManualResult} from '../server/manual-result.js';
import {publicEvent} from '../public/score-privacy.js';
import {TEAMS} from '../public/catalog.js';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'src-public-end-note-'));
  const leagues = new Leagues(path.join(directory, 'leaderboard.json'));
  t.after(() => {
    leagues.saveAll(); leagues.storage.close();
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('src-public-end-note-'));
    fs.rmSync(directory, {recursive: true, force: true});
  });
  const store = leagues.get(leagues.create({name: 'Public note fixture'}).id, true);
  store.applyIngest({players: TEAMS.slice(0, 2).map((team, i) => ({id: randomUUID(), name: 'NoteFixture' + i, team: team.name, score: 100 + i}))});
  store.saveNow();
  return {leagues, store};
}
const input = (store, extra = {}) => ({action: 'finish', confirmName: store.event.name, revision: resultState(store).revision,
  winner: TEAMS[0].name, reason: 'Private operation explanation', ...extra});

test('custom public note is independent from the private audit and persists without changing scores or finish time', t => {
  const {leagues, store} = fixture(t), before = store.snapshot({admin: true});
  assert.equal(resultState(store).publicEndNote, '');
  const patches = []; store.on('update', patch => patches.push(patch));
  saveManualResult(store, input(store, {endReasonType: 'custom', publicEndNote: '  场地临时维护，赛事提前结束  '}), {type: 'independent-admin'}, 1000);
  assert.equal(resultState(store).publicEndNote, '场地临时维护，赛事提前结束');
  assert.equal(store.event.tournament.manualResult.publicEndNote, resultState(store).publicEndNote);
  assert.equal(patches.length, 1);
  assert.equal(patches[0].event.tournament.manualResult.publicEndNote, resultState(store).publicEndNote);
  assert.equal(JSON.stringify(patches).includes('Private operation explanation'), false);
  assert.deepEqual(store.snapshot({admin: true}).players, before.players);
  const audit = leagues.storage.db.prepare("SELECT payload FROM documents WHERE key LIKE 'manual-results/%'").all().map(row => JSON.parse(row.payload));
  assert.equal(audit.length, 1); assert.equal(audit[0].reason, 'Private operation explanation');
  assert.equal(audit[0].publicEndNote, resultState(store).publicEndNote);
  assert.match(store.event.tournament.log[0].message, /自定义结束/);
  assert.equal(store.event.tournament.log[0].message.includes('Private operation explanation'), false);
  const reopened = new Leagues(leagues.dataFile);
  try {
    const saved = reopened.get(store.event.id, true);
    assert.equal(resultState(saved).publicEndNote, resultState(store).publicEndNote);
    saveManualResult(saved, input(saved, {action: 'champion', winner: TEAMS[1].name}), undefined, 2000);
    assert.equal(resultState(saved).publicEndNote, resultState(store).publicEndNote);
    assert.equal(saved.event.tournament.final.finishedAt, 1000);
    assert.deepEqual(saved.snapshot({admin: true}).players.map(({id, name, team, score}) => ({id, name, team, score})), before.players.map(({id, name, team, score}) => ({id, name, team, score})));
  } finally {reopened.saveAll(); reopened.storage.close();}
});

test('note corrections preserve omitted custom text, clear explicitly, and remove it on every other ending type', t => {
  const {store} = fixture(t);
  saveManualResult(store, input(store, {endReasonType: 'custom', publicEndNote: '赛程调整'}), undefined, 1000);
  for (const extra of [{action: 'champion'}, {action: 'champion', endReasonType: 'custom'}]) {
    saveManualResult(store, input(store, extra), undefined, 2000);
    assert.equal(resultState(store).publicEndNote, '赛程调整');
  }
  saveManualResult(store, input(store, {action: 'champion', publicEndNote: '  '}), undefined, 3000);
  assert.equal(resultState(store).publicEndNote, ''); assert.equal(Object.hasOwn(store.event.tournament.manualResult, 'publicEndNote'), false);
  for (const endReasonType of ['normal', 'system-fault']) {
    saveManualResult(store, input(store, {action: 'champion', endReasonType: 'custom', publicEndNote: '新的结束说明'}));
    saveManualResult(store, input(store, {action: 'champion', endReasonType}));
    assert.equal(resultState(store).publicEndNote, ''); assert.equal(Object.hasOwn(store.event.tournament.manualResult, 'publicEndNote'), false);
    assert.equal(Object.hasOwn(store.snapshot().event.tournament.manualResult, 'publicEndNote'), false);
  }
  saveManualResult(store, input(store, {action: 'champion', endReasonType: 'system-fault', winner: null}));
  assert.match(store.event.tournament.log[0].message, /技术性故障$/);
  assert.equal(store.event.tournament.log[0].message.includes('冠军待确认'), false);
  saveManualResult(store, input(store, {action: 'champion', endReasonType: 'custom', winner: null}));
  assert.match(store.event.tournament.log[0].message, /自定义结束$/);
});

test('public note validation, result revision conflicts and wrong ending types are atomic', t => {
  const {leagues, store} = fixture(t), before = structuredClone(store.event), version = store.version;
  let updates = 0; store.on('update', () => updates++);
  for (const publicEndNote of [null, 5, false, {}, [], 'x'.repeat(121), 'a\nb', 'a\rb', 'a\tb', '\u0000', '\u007f', '\u0085', '\u2028', '\u2029', '<b>说明</b>']) {
    assert.throws(() => saveManualResult(store, input(store, {endReasonType: 'custom', publicEndNote})), error => error.statusCode === 400);
  }
  for (const endReasonType of [undefined, 'normal', 'system-fault']) {
    assert.throws(() => saveManualResult(store, input(store, {...(endReasonType ? {endReasonType} : {}), publicEndNote: ''})), /仅自定义/);
  }
  assert.deepEqual(store.event, before); assert.equal(store.version, version); assert.equal(updates, 0);
  assert.equal(leagues.storage.db.prepare("SELECT COUNT(*) n FROM documents WHERE key LIKE 'manual-results/%'").get().n, 0);
  const staleRevision = resultState(store).revision;
  saveManualResult(store, input(store, {endReasonType: 'custom', publicEndNote: '字'.repeat(120)}));
  assert.equal(resultState(store).publicEndNote.length, 120);
  assert.throws(() => saveManualResult(store, input(store, {action: 'champion', revision: staleRevision, publicEndNote: '不应覆盖'})), error => error.statusCode === 409);
  assert.equal(resultState(store).publicEndNote, '字'.repeat(120));
});

test('failed public note persistence rolls back the private audit and emits no update', t => {
  const {leagues, store} = fixture(t), before = structuredClone(store.event), version = store.version;
  let updates = 0; store.on('update', () => updates++);
  const write = leagues.storage.write.bind(leagues.storage);
  leagues.storage.write = (file, value) => {if (file === store.dataFile) throw Error('Synthetic public note write failure'); return write(file, value);};
  try {assert.throws(() => saveManualResult(store, input(store, {endReasonType: 'custom', publicEndNote: '不会提交'})), /Synthetic public note write failure/);}
  finally {leagues.storage.write = write;}
  assert.deepEqual(store.event, before); assert.equal(store.version, version); assert.equal(updates, 0);
  assert.equal(leagues.storage.db.prepare("SELECT COUNT(*) n FROM documents WHERE key LIKE 'manual-results/%'").get().n, 0);
});

test('public projection whitelists legacy result metadata and never falls back to private operator reasons', t => {
  const {store} = fixture(t);
  store.event.tournament.manualResult = {revision: 'legacy-revision', updatedAt: 1000, reasonType: 'custom', hideScoreHistory: true,
    reason: 'LEGACY_PRIVATE_REASON', actor: {name: 'LEGACY_PRIVATE_ACTOR'}, previous: {secret: 'LEGACY_PRIVATE_SNAPSHOT'}, rosterStarted: true};
  const canonical = structuredClone(store.event);
  assert.equal(resultState(store).publicEndNote, '');
  assert.deepEqual(publicEvent(store.event).tournament.manualResult, {revision: 'legacy-revision', updatedAt: 1000, reasonType: 'custom', hideScoreHistory: true});
  assert.deepEqual(store.event, canonical);
  for (const view of [store.snapshot(), store.snapshot({admin: true}), publicEvent(store.event)]) assert.equal(JSON.stringify(view).includes('LEGACY_PRIVATE_'), false);
  store.event.tournament.manualResult.publicEndNote = '可公开的说明';
  store.event.tournament.rounds = [{gameId: 'cave-quest', scores: {secret: 100}, teamScores: {secret: {score: 100}}, subRounds: [{number: 1, teamScores: {secret: 100}}]}];
  const view = publicEvent(store.event);
  assert.equal(view.tournament.manualResult.publicEndNote, '可公开的说明');
  assert.deepEqual(view.tournament.rounds[0].scores, {}); assert.equal(Object.hasOwn(view.tournament.rounds[0], 'subRounds'), false);
  assert.equal(store.event.tournament.rounds[0].scores.secret, 100);
  for (const publicEndNote of ['<script>bad</script>', 'x\ny', 'x'.repeat(121)]) {
    store.event.tournament.manualResult.publicEndNote = publicEndNote;
    assert.equal(resultState(store).publicEndNote, ''); assert.equal(Object.hasOwn(publicEvent(store.event).tournament.manualResult, 'publicEndNote'), false);
  }
  store.event.tournament.manualResult.publicEndNote = '只能是自定义';
  store.event.tournament.manualResult.reasonType = 'system-fault';
  assert.equal(Object.hasOwn(publicEvent(store.event).tournament.manualResult, 'publicEndNote'), false);
});
