import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LeagueDatabase } from '../server/database.js';
import { newTournament } from '../public/tournament.js';
import { FINAL, TEAMS } from '../public/catalog.js';
import { createStreamGameRules } from '../server/stream-game-rules.js';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'src-stream-game-rules-'));
  const dataFile = path.join(dir, 'leaderboard.json'), storage = new LeagueDatabase(dataFile);
  t.after(() => { storage.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const store = { event: { id: 'one', name: 'Current', status: 'live', tournament: newTournament() }, players: new Map([['player', { id: 'player', name: 'PlayerOne', score: 33, team: '红队', stats: { kills: 2 } }]]) };
  const other = structuredClone(store); other.event.id = 'two';
  const leagues = { storage, dataFile, stores: new Map([['one', store], ['two', other]]) };
  return { store, other, leagues, storage, dataFile, rules: createStreamGameRules(leagues) };
}
function round(gameId, overrides = {}) { return { number: 1, gameId, startedAt: 100, complete: false, completedAt: null, scores: { player: 33 }, teamScores: { '红队': { rawScore: 20, score: 40 } }, ...overrides }; }

test('the default hides only an actually started, unfinished cave game and uses its current administrator name', t => {
  const { rules, store } = fixture(t), tournament = store.event.tournament;
  assert.deepEqual(rules.adminList(store).blockedGameIds, ['cave-quest']);
  assert.equal(rules.adminList(store).games.some(game => game.id === FINAL.id), true);
  assert.equal(rules.suspension(store), null);
  tournament.phase = 'playing'; tournament.rounds = [round('cave-quest')];
  tournament.games.find(game => game.id === 'cave-quest').name = '探窟新名称';
  assert.deepEqual(rules.suspension(store), { gameId: 'cave-quest', gameName: '探窟新名称', message: '当前探窟新名称游戏正在进行中，暂时无法显示直播，请等待游戏结束后再观看。' });
  tournament.pause = { id: 'pause', startedAt: 200 };
  assert.equal(rules.suspension(store).gameId, 'cave-quest', 'pausing the same running game does not disclose its streams');
  tournament.rounds[0].complete = true;
  assert.equal(rules.suspension(store), null);
  tournament.rounds[0].complete = false; tournament.rounds[0].completedAt = 300;
  assert.equal(rules.suspension(store), null);
});

test('setup, voting, preparation, breaks, finals and ended results never use stale or UI-selected rounds', t => {
  const { rules, store } = fixture(t), tournament = store.event.tournament;
  tournament.rounds = [round('cave-quest')]; store.event.currentGame = '探窟灵兔';
  for (const phase of ['setup', 'voting', 'preparing', 'between', 'qualification', 'final-ready', 'final', 'overtime', 'finished', 'archived']) {
    tournament.phase = phase; tournament.upcomingGame = { gameId: 'cave-quest' };
    assert.equal(rules.suspension(store), null, phase);
  }
  tournament.phase = 'playing'; tournament.rounds.push(round('bunny-party', { number: 2 }));
  assert.equal(rules.suspension(store), null, 'an earlier cave round and a selected cave label do not block a different current game');
  tournament.rounds = [round('cave-quest')]; store.event.status = 'ended';
  assert.equal(rules.suspension(store), null);
  store.event.status = 'live'; tournament.manualResult = { revision: 'manual-end' };
  assert.equal(rules.suspension(store), null);
  delete tournament.manualResult;
  for (const startedAt of [undefined, null, 0, '100', NaN]) {
    tournament.rounds = [round('cave-quest', { startedAt })];
    assert.equal(rules.suspension(store)?.gameId, 'cave-quest', 'the authoritative playing phase cannot be bypassed by absent or zero timestamps');
  }
  tournament.rounds = [];
  assert.equal(rules.suspension(store), null);
  tournament.rounds = [round('unknown')];
  assert.equal(rules.suspension(store), null);
});

test('an explicitly selected final pauses only actual final or overtime phases with valid finalists and no recorded finish', t => {
  const { rules, store } = fixture(t), tournament = store.event.tournament;
  tournament.final.teams = [TEAMS[0].name, TEAMS[2].name];
  tournament.phase = 'final';
  assert.equal(rules.suspension(store), null, 'the final is not blocked by default');
  rules.save(store, { blockedGameIds: [FINAL.id] });
  tournament.games.find(game => game.id === FINAL.id).name = '决胜新名称';
  for (const phase of ['final', 'overtime']) {
    tournament.phase = phase;
    assert.deepEqual(rules.suspension(store), { gameId: FINAL.id, gameName: '决胜新名称', message: '当前决胜新名称游戏正在进行中，暂时无法显示直播，请等待游戏结束后再观看。' });
  }
  tournament.pause = { id: 'paused-final' };
  assert.equal(rules.suspension(store)?.gameId, FINAL.id, 'pausing an actual final retains the privacy rule');
  for (const startedAt of [undefined, null, 0, 123]) {
    tournament.final.startedAt = startedAt;
    assert.equal(rules.suspension(store)?.gameId, FINAL.id, 'MC finals have no startedAt, so the authoritative phase and valid teams provide start evidence');
  }
  for (const teams of [[], [TEAMS[0].name], [TEAMS[0].name, TEAMS[0].name], ['unknown', TEAMS[0].name]]) {
    tournament.final.teams = teams;
    assert.equal(rules.suspension(store), null);
  }
  tournament.final.teams = [TEAMS[0].name, TEAMS[2].name];
  tournament.final.finishedAt = 100;
  assert.equal(rules.suspension(store), null);
  tournament.final.finishedAt = null;
  for (const phase of ['final-ready', 'finished', 'archived', 'preparing']) {
    tournament.phase = phase;
    assert.equal(rules.suspension(store), null);
  }
  tournament.phase = 'final'; store.event.status = 'ended';
  assert.equal(rules.suspension(store), null);
});

test('default cave identities follow site source mappings and reporting aliases while choices use stable catalog IDs', t => {
  const { rules, store } = fixture(t), tournament = store.event.tournament;
  const cave = tournament.games.find(game => game.id === 'cave-quest');
  Object.assign(cave, { id: 'imported-exploration', gameId: 'RE', aliases: ['old-explore'], siteSource: { slug: 'cave-rabbits' }, name: '改名后的探窟' });
  assert.deepEqual(rules.adminList(store).blockedGameIds, ['imported-exploration']);
  tournament.phase = 'playing'; tournament.rounds = [round('old-explore')];
  assert.equal(rules.suspension(store).gameId, 'imported-exploration');
  assert.throws(() => rules.save(store, { blockedGameIds: ['RE'] }), { statusCode: 400 });
  rules.save(store, { blockedGameIds: [] });
  assert.equal(rules.suspension(store), null);
  delete cave.siteSource.slug; cave.siteSource.id = 'cave-quest';
  const fresh = structuredClone(store); fresh.event.id = 'new-event';
  assert.deepEqual(rules.adminList(fresh).blockedGameIds, ['imported-exploration']);
});

test('rules stay per event in a private document, survive reload and never change competition data', t => {
  const { rules, leagues, store, other, storage, dataFile } = fixture(t);
  const original = structuredClone([...leagues.stores]);
  rules.save(store, { blockedGameIds: ['bunny-party', 'rail-race'] });
  assert.deepEqual(rules.adminList(store).blockedGameIds, ['bunny-party', 'rail-race']);
  assert.deepEqual(rules.adminList(other).blockedGameIds, ['cave-quest']);
  const snapshot = rules.adminList(store); snapshot.blockedGameIds.length = 0; snapshot.games[0].name = 'bad';
  assert.equal(rules.adminList(store).games[0].name, '兔叽轰趴');
  assert.equal(rules.adminList(store).blockedGameIds.length, 2);
  const restored = createStreamGameRules(leagues);
  assert.deepEqual(restored.adminList(store), rules.adminList(store));
  restored.save(other, { blockedGameIds: [] });
  assert.deepEqual(createStreamGameRules(leagues).adminList(other).blockedGameIds, []);
  assert.deepEqual([...leagues.stores], original);
  assert.deepEqual(storage.db.prepare('SELECT key FROM documents').all().map(row => row.key), ['leaderboard.json.stream-game-rules.json']);
  assert.equal(fs.existsSync(dataFile + '.stream-game-rules.json'), false);
});

test('invalid inputs cannot write rules and failed persistence retains both event policies', t => {
  const { rules, leagues, store, other, storage, dataFile } = fixture(t);
  for (const input of [null, [], {}, { blockedGameIds: null }, { blockedGameIds: 'cave-quest' }, { blockedGameIds: [1] }, { blockedGameIds: ['cave-quest', 'cave-quest'] }, { blockedGameIds: ['unknown'] }, { blockedGameIds: ['../cave-quest'] }, { blockedGameIds: [], eventId: 'two' }]) {
    assert.throws(() => rules.save(store, input), { statusCode: 400 });
  }
  assert.equal(storage.db.prepare('SELECT COUNT(*) n FROM documents').get().n, 0);
  rules.save(store, { blockedGameIds: ['bunny-party'] });
  const before = storage.read(dataFile + '.stream-game-rules.json'), write = storage.write.bind(storage);
  storage.write = (...args) => { write(...args); throw Error('disk full'); };
  assert.throws(() => rules.save(other, { blockedGameIds: [] }), /disk full/);
  storage.write = write;
  assert.deepEqual(storage.read(dataFile + '.stream-game-rules.json'), before);
  assert.deepEqual(rules.adminList(other).blockedGameIds, ['cave-quest']);
  assert.deepEqual(createStreamGameRules(leagues).adminList(store).blockedGameIds, ['bunny-party']);
});
