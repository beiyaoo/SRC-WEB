import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FINAL, TEAMS } from '../public/catalog.js';
import { isEndedEvent, scoreHistory, scoreHistoryChart, gamePlayerScores, scoreHistoryVisible } from '../public/score-history.js';
import { newTournament } from '../public/tournament.js';
import { teamTotal } from '../public/scoring.js';

const [red, orange, yellow] = TEAMS.map(team => team.name);
const players = [
  { id: 'a', name: 'Alpha', team: red, score: 9999 },
  { id: 'b', name: 'Bravo', team: orange, score: 8888 },
  { id: 'c', name: 'Charlie', team: yellow, score: 7777 },
];
function fixture() {
  const tournament = newTournament();
  tournament.phase = 'finished';
  tournament.rounds = [
    { number: 2, gameId: 'bunny-run', multiplier: 2, complete: true, scores: { a: 50, b: 0 }, teamScores: {
      [red]: { rawScore: 50, score: 125 }, [orange]: { rawScore: 0, score: 0 },
    } },
    { number: 1, gameId: 'bunny-party', multiplier: 1.5, complete: true, scores: { a: 10, b: 20, c: 20 }, teamScores: {
      [red]: { rawScore: 20, score: 30 }, [orange]: { rawScore: 40, score: 60 }, [yellow]: { rawScore: 0, score: 0 },
    } },
  ];
  return { status: 'ended', tournament };
}

test('ended detection supports manual results and old archived events without gating on a winner', () => {
  for (const event of [{ status: 'ended' }, { tournament: { phase: 'finished' } }, { tournament: { phase: 'archived' } }, { tournament: { manualResult: { revision: 'manual' } } }]) assert.equal(isEndedEvent(event), true);
  for (const event of [undefined, {}, { status: 'live', tournament: { phase: 'final' } }, { status: 'upcoming' }]) assert.equal(isEndedEvent(event), false);
});

test('history follows actual game order and authoritative team scores, preserving zero and missing entries', () => {
  const event = fixture(), before = structuredClone(event);
  const history = scoreHistory(event, players);
  assert.equal(history.ended, true);
  assert.deepEqual(history.games.map(game => [game.id, game.number, game.multiplier]), [['bunny-party', 1, 1.5], ['bunny-run', 2, 2]]);
  assert.deepEqual(history.teams.map(team => [team.name, team.values]), [[red, [30, 125]], [orange, [60, 0]], [yellow, [0, null]]]);
  assert.equal(history.teams[0].color, TEAMS[0].color);
  assert.deepEqual(event, before);
  assert.equal(players[0].score, 9999);
});

test('the match chart adds weighted game totals and stops at the first missing score', () => {
  const event = fixture();
  event.tournament.rounds.push({ number: 3, gameId: 'retired-game', teamScores: { [red]: { score: 4 }, [orange]: { score: 45 }, [yellow]: { score: 10 } } });
  const history = scoreHistory(event, players), chart = scoreHistoryChart(history);
  assert.deepEqual(chart.points.map(point => point.gameId), ['bunny-party', 'bunny-run', 'retired-game']);
  assert.deepEqual(chart.teams.map(team => team.values), [[30, 155, 159], [60, 60, 105], [0, null, null]]);
  assert.deepEqual(chart.teams[2].increments, [0, null, 10], 'known later scores remain accessible independently');
  assert.deepEqual(history.teams[0].values, [30, 125, 4], 'game scoreboards still use independent game totals');
});

test('the selected game adds each stored sub-round once and falls back to the whole match when details are unavailable', () => {
  const event = fixture(), round = event.tournament.rounds[1];
  round.subRounds = [
    { number: 1, teamScores: { [red]: 20, [orange]: 25, [yellow]: 0 } },
    { number: 2, teamScores: { [red]: 0, [orange]: 35, [yellow]: 0 } },
    { number: 3, teamScores: { [red]: 10, [orange]: 0, [yellow]: 0 } },
  ];
  const detail = scoreHistoryChart(scoreHistory(event, players), 'bunny-party');
  assert.equal(detail.hasSubRounds, true);
  assert.deepEqual(detail.points.map(point => point.number), [1, 2, 3]);
  assert.deepEqual(detail.teams.map(team => team.values), [[20, 20, 30], [25, 60, 60], [0, 0, 0]]);
  assert.deepEqual(detail.teams[0].increments, [20, 0, 10]);
  round.teamScores[red].score = 31;
  const corrected = scoreHistoryChart(scoreHistory(event, players), 'bunny-party');
  assert.equal(corrected.hasSubRounds, false);
  assert.equal(corrected.game.id, 'bunny-party');
  assert.deepEqual(corrected.points.map(point => point.gameId), ['bunny-party', 'bunny-run']);
  assert.deepEqual(corrected.teams.map(team => team.values), [[31, 156], [60, 60], [0, null]]);
  const legacyGame = scoreHistoryChart(scoreHistory(event, players), 'bunny-run');
  assert.equal(legacyGame.hasSubRounds, false);
  assert.deepEqual(legacyGame.points, corrected.points);
  round.teamScores[red].score = 30;
  round.scoresHidden = true;
  assert.deepEqual(scoreHistory(event, players).games[0].subRounds, []);
});

test('history preserves teams whose players left, catalog names and recorded-name fallbacks', () => {
  const event = fixture();
  event.tournament.games.find(game => game.id === 'bunny-run').name = '自定义竞速';
  event.tournament.rounds.push({ number: 3, gameId: 'retired-game', name: '历史游戏', multiplier: 1, scores: {}, teamScores: { [yellow]: { score: 42 } } });
  const history = scoreHistory(event, players.slice(0, 1));
  assert.deepEqual(history.teams.map(team => team.name), [red, orange, yellow]);
  assert.deepEqual(history.games.map(game => game.name), ['兔叽轰趴', '自定义竞速', '历史游戏']);
  assert.equal(history.teams.find(team => team.name === yellow).values[2], 42);
  delete event.tournament.rounds[2].name;
  assert.equal(scoreHistory(event, []).games[2].name, 'retired-game');
});

test('personal game scores are raw, rank ties correctly and distinguish missing scores from zero', () => {
  const event = fixture();
  const first = gamePlayerScores(event.tournament, players, 'bunny-party');
  assert.deepEqual(first.map(player => [player.id, player.score, player.rank]), [['b', 20, 1], ['c', 20, 1], ['a', 10, 3]]);
  assert.deepEqual(gamePlayerScores(event.tournament, players, 'bunny-run').map(player => [player.id, player.score, player.rank]), [['a', 50, 1], ['b', 0, 2], ['c', null, null]]);
  assert.equal(players[0].score, 9999, 'reading game scores does not replace stored totals');
  assert.deepEqual(gamePlayerScores(event.tournament, players, 'not-played'), []);
});

test('departed players retain recorded personal scores without invented profile names or teams', () => {
  const event = fixture();
  event.tournament.rounds[0].scores.departed = 80;
  const departed = gamePlayerScores(event.tournament, players, 'bunny-run').find(player => player.id === 'departed');
  assert.deepEqual(departed, { id: 'departed', name: 'departed', team: '', historical: true, score: 80, rank: 1 });
});

test('hidden exploration scores stay private even if the event is manually ended', () => {
  const event = fixture();
  event.tournament.manualResult = { revision: 'manual' };
  event.tournament.rounds.push({ number: 3, gameId: 'cave-quest', scores: { a: 1000 }, teamScores: { [red]: { score: 2000 } } });
  const history = scoreHistory(event, players);
  assert.equal(history.teams[0].values[2], null);
  assert.ok(gamePlayerScores(event.tournament, players, 'cave-quest').every(player => player.score === null && player.rank === null));
  event.tournament.rounds[2].complete = true;
  assert.equal(scoreHistory(event, players).teams[0].values[2], 2000);
  assert.equal(gamePlayerScores(event.tournament, players, 'cave-quest')[0].score, 1000);
});

test('archived totals do not fabricate per-game history and recorded archive rounds remain inspectable', () => {
  const event = fixture();
  event.tournament.phase = 'archived';
  event.tournament.archivedTeamScores = { [red]: 9000 };
  assert.equal(teamTotal(event.tournament, red), 9000);
  assert.equal(teamTotal(event.tournament, red, 'bunny-party'), 30);
  assert.equal(teamTotal(event.tournament, red, 'not-played'), null);
  assert.equal(gamePlayerScores(event.tournament, players, 'bunny-party').find(player => player.id === 'a').score, 10);
  event.tournament.rounds = [];
  assert.deepEqual(scoreHistory(event, players).games, []);
  assert.ok(scoreHistory(event, players).teams.every(team => team.values.length === 0));
  assert.deepEqual(gamePlayerScores(event.tournament, players, 'bunny-party'), []);
});

test('final goals use a separate unit and invalid stored values are gaps rather than zero', () => {
  const event = fixture();
  event.tournament.final = { teams: [red, orange], goals: { [red]: 5, [orange]: 3 } };
  event.tournament.rounds.push({ number: 3, gameId: FINAL.id, scores: { a: 99 }, teamScores: { [red]: { score: 5 } } });
  event.tournament.rounds[0].teamScores[red].score = null;
  event.tournament.rounds[0].scores.a = '50';
  assert.equal(scoreHistory(event, players).games.length, 2);
  assert.equal(scoreHistory(event, players).teams[0].values[1], null);
  assert.equal(gamePlayerScores(event.tournament, players, 'bunny-run').find(player => player.id === 'a').score, null);
  assert.deepEqual(gamePlayerScores(event.tournament, players, FINAL.id), []);
});

test('chart policy hides system-fault and custom endings while preserving raw history and ordinary legacy archives', () => {
  const event = fixture(), original = structuredClone(event);
  const before = scoreHistory(event, players);
  assert.equal(scoreHistoryVisible(event), true);
  assert.equal(before.visible, true);
  for (const reasonType of ['system-fault', 'custom']) {
    event.tournament.manualResult = { revision: 'abnormal', reasonType, hideScoreHistory: true };
    const history = scoreHistory(event, players);
    assert.equal(history.ended, true); assert.equal(history.visible, false); assert.equal(scoreHistoryVisible(event), false);
    assert.deepEqual(history.games, before.games); assert.deepEqual(history.teams, before.teams);
    assert.deepEqual(event.tournament.rounds, original.tournament.rounds);
    delete event.tournament.manualResult.hideScoreHistory;
    assert.equal(scoreHistoryVisible(event), false, 'the ending type itself prevents accidental reappearance');
    event.tournament.phase = 'archived';
    assert.equal(scoreHistoryVisible(event), false, 'reopening an archived edition retains the same policy');
  }
  for (const manualResult of [undefined, { revision: 'legacy' }, { revision: 'normal', reasonType: 'normal', hideScoreHistory: false }]) {
    event.tournament.manualResult = manualResult;
    assert.equal(scoreHistoryVisible(event), true, 'ordinary endings and historical records still show charts');
  }
  event.tournament.manualResult = { revision: 'policy', hideScoreHistory: true };
  assert.equal(scoreHistoryVisible(event), false, 'a persisted hide policy survives omitted reason metadata');
  assert.equal(scoreHistoryVisible({ status: 'live', tournament: { phase: 'playing' } }), false);
});
