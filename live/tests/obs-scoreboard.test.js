import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newTournament } from '../public/tournament.js';
import { TEAMS, FINAL } from '../public/catalog.js';
import { scoreboardView } from '../public/obs-scoreboard-model.js';

const [red, orange, yellow, green] = TEAMS.map(team => team.name);
const players = [
  { id: 'a', name: 'Alpha', team: red, score: 99999 },
  { id: 'b', name: 'Bravo', team: orange, score: 99999 },
  { id: 'c', name: 'Charlie', team: yellow, score: 99999 },
  { id: 'd', name: 'Delta', team: green, score: 99999 },
];
function fixture() {
  const tournament = newTournament(); tournament.phase = 'playing';
  tournament.rounds = [
    { number: 1, gameId: 'bunny-party', multiplier: 1.5, complete: true, scores: { a: 10, b: 20, c: 20, d: 0 }, teamScores: {
      [red]: { rawScore: 100, score: 777 }, [orange]: { rawScore: 200, score: 300 }, [yellow]: { rawScore: 200, score: 300 }, [green]: { rawScore: 0, score: 0 },
    } },
    { number: 2, gameId: 'bunny-run', multiplier: 2, scores: { a: 50, b: 0, c: 10, d: 0 }, teamScores: {
      [red]: { rawScore: 50, score: 125 }, [orange]: { rawScore: 100, score: 200 }, [yellow]: { rawScore: 100, score: 200 }, [green]: { rawScore: 0, score: 0 },
    } },
  ];
  return { event: { id: 'event-a', name: '测试联赛', status: 'live', tournament }, players: structuredClone(players) };
}
const points = model => Object.fromEntries(model.rows.map(row => [row.name, row.score]));

test('round and team views use independent authoritative team points, including zero and ties', () => {
  const snapshot = fixture(), before = structuredClone(snapshot);
  const current = scoreboardView(snapshot);
  assert.equal(current.gameName, '小兔快跑'); assert.equal(current.roundLabel, '第 2 局'); assert.equal(current.status, 'ready');
  assert.deepEqual(current.rows.map(row => [row.name, row.score, row.rank]), [[orange, 200, 1], [yellow, 200, 1], [red, 125, 3], [green, 0, 4]]);
  const total = scoreboardView(snapshot, { view: 'teams' });
  assert.deepEqual(total.rows.map(row => [row.name, row.score, row.rank]), [[red, 902, 1], [orange, 500, 2], [yellow, 500, 2], [green, 0, 4]]);
  assert.deepEqual(snapshot, before, 'presentation does not mutate original scores or players');
});

test('missing round/team and archived totals stay null while an actual zero remains zero', () => {
  const snapshot = fixture(); delete snapshot.event.tournament.rounds[1].teamScores[orange];
  const current = scoreboardView(snapshot);
  assert.equal(points(current)[orange], null); assert.equal(current.rows.at(-1).rank, null); assert.equal(points(current)[green], 0);
  assert.equal(points(scoreboardView(snapshot, { view: 'teams' }))[orange], null);
  snapshot.event.tournament.phase = 'archived'; snapshot.event.tournament.archivedTeamScores = { [red]: 0, [orange]: 600 };
  const archive = scoreboardView(snapshot, { view: 'teams' });
  assert.equal(points(archive)[red], 0); assert.equal(points(archive)[orange], 600); assert.equal(points(archive)[yellow], null);
});

test('personal top ten uses raw cumulative points and competition ranks, never team multipliers', () => {
  const snapshot = fixture();
  const top = scoreboardView(snapshot, { view: 'top10' });
  assert.deepEqual(top.rows.map(row => [row.name, row.score, row.rank]), [['Alpha', 60, 1], ['Charlie', 30, 2], ['Bravo', 20, 3], ['Delta', 0, 4]]);
  const individual = scoreboardView(snapshot, { roundType: 'players' });
  assert.deepEqual(individual.rows.map(row => [row.name, row.score, row.rank]), [['Alpha', 50, 1], ['Charlie', 10, 2], ['Bravo', 0, 3], ['Delta', 0, 3]]);
  const many = Array.from({ length: 12 }, (_, index) => ({ id: `p${index}`, name: `P${String(index).padStart(2, '0')}`, team: TEAMS[index % 8].name, score: 99999 }));
  snapshot.players = many;
  snapshot.event.tournament.rounds = [{ number: 1, gameId: 'bunny-run', scores: Object.fromEntries(many.map((player, index) => [player.id, index < 2 ? 100 : 90 - index])), teamScores: {} }];
  const ten = scoreboardView(snapshot, { view: 'top10' });
  assert.equal(ten.rows.length, 10); assert.deepEqual(ten.rows.slice(0, 3).map(row => row.rank), [1, 1, 3]);
  assert.equal(ten.rows.at(-1).score, 81); assert.ok(ten.rows.every(row => row.kind === 'player'));
});

test('unreported personal round and archive values are pending rather than a fabricated zero', () => {
  const snapshot = fixture(); delete snapshot.event.tournament.rounds[1].scores.b;
  assert.equal(points(scoreboardView(snapshot, { roundType: 'players' })).Bravo, null);
  assert.equal(points(scoreboardView(snapshot, { view: 'top10' })).Bravo, null);
  snapshot.event.tournament.phase = 'archived'; snapshot.players = [{ id: 'a', name: 'Alpha', team: red, score: 0 }, { id: 'b', name: 'Bravo', team: orange }];
  assert.equal(points(scoreboardView(snapshot, { view: 'top10' })).Alpha, 0);
  assert.equal(points(scoreboardView(snapshot, { view: 'top10' })).Bravo, null);
});

test('hidden exploration scores and explicit hidden flags never leak into any board', () => {
  for (const round of [
    { number: 3, gameId: 'cave-quest', scores: { a: 99999 }, teamScores: { [red]: { score: 99999 } } },
    { number: 3, gameId: 'frost-hunt', complete: true, scoresHidden: true, scores: { a: 99999 }, teamScores: { [red]: { score: 99999 } } },
  ]) {
    const snapshot = fixture(); snapshot.event.tournament.rounds.push(round);
    const current = scoreboardView(snapshot); assert.equal(current.status, 'hidden');
    assert.ok(current.rows.every(row => row.score === null && row.rank === null));
    for (const options of [{}, { roundType: 'players' }, { view: 'teams' }, { view: 'top10' }]) {
      assert.doesNotMatch(JSON.stringify(scoreboardView(snapshot, options)), /99999/);
    }
    assert.equal(points(scoreboardView(snapshot, { view: 'teams' }))[red], 902);
    assert.equal(points(scoreboardView(snapshot, { view: 'top10' })).Alpha, 60);
  }
});

test('an archive cannot disclose withheld round scores through imported final totals', () => {
  const snapshot = fixture(), t = snapshot.event.tournament;
  t.phase = 'archived';
  t.rounds.push({ number: 3, gameId: 'cave-quest', scores: { a: 99999 }, teamScores: { [red]: { score: 99999 } } });
  t.archivedTeamScores = { [red]: 99999 };
  snapshot.players[0].score = 99999;
  for (const view of ['round', 'teams', 'top10']) {
    const model = scoreboardView(snapshot, { view });
    assert.equal(model.status, 'hidden'); assert.ok(model.rows.every(row => row.score === null && row.rank === null));
    assert.doesNotMatch(JSON.stringify(model), /99999/);
  }
});

test('upcoming game preview never reuses the previous round points and empty state clears old data', () => {
  const snapshot = fixture(); snapshot.event.tournament.upcomingGame = { number: 3, gameId: 'carrot-clash' };
  const upcoming = scoreboardView(snapshot);
  assert.equal(upcoming.status, 'waiting'); assert.equal(upcoming.gameName, '萝卜冲突'); assert.equal(upcoming.roundLabel, '第 3 局');
  assert.ok(upcoming.rows.every(row => row.score === null && row.rank === null));
  assert.equal(points(scoreboardView(snapshot, { view: 'teams' }))[red], 902);
  assert.deepEqual(scoreboardView(null).rows, []); assert.equal(scoreboardView(null).status, 'waiting');
  assert.equal(scoreboardView({ event: { id: 'other', tournament: newTournament() }, players: [] }).rows.length, 0);
});

test('final views use goal counts and do not replace regular-season total or individual points', () => {
  const snapshot = fixture(), t = snapshot.event.tournament;
  t.phase = 'final'; t.final.teams = [red, orange]; t.final.goals = { [red]: 2, [orange]: 2 };
  const final = scoreboardView(snapshot);
  assert.equal(final.unit, '进球'); assert.equal(final.gameName, FINAL.name);
  assert.deepEqual(final.rows.map(row => [row.name, row.score, row.rank]), [[red, 2, 1], [orange, 2, 1]]);
  assert.equal(points(scoreboardView(snapshot, { view: 'teams' }))[red], 902);
  assert.equal(points(scoreboardView(snapshot, { view: 'top10' })).Alpha, 60);
  t.final.goals = { [red]: 0, [orange]: 3 }; t.phase = 'finished';
  assert.equal(scoreboardView(snapshot).rows[0].score, 3); assert.equal(points(scoreboardView(snapshot))[red], 0);
  delete t.final.goals[red]; t.phase = 'final';
  assert.equal(scoreboardView(snapshot).status, 'waiting'); assert.deepEqual(scoreboardView(snapshot).rows, []);
});

test('no rounds, archive totals only, and legacy snapshots cannot invent a current round', () => {
  const setup = { event: { tournament: newTournament() }, players: structuredClone(players) };
  assert.equal(scoreboardView(setup).status, 'waiting'); assert.deepEqual(scoreboardView(setup).rows, []);
  assert.equal(points(scoreboardView(setup, { view: 'teams' }))[red], 0, 'new tournament totals begin at zero');
  setup.event.tournament.phase = 'archived'; setup.event.tournament.archivedTeamScores = { [red]: 321 };
  assert.equal(scoreboardView(setup).status, 'waiting'); assert.match(scoreboardView(setup).note, /没有逐局/);
  assert.equal(points(scoreboardView(setup, { view: 'teams' }))[red], 321);
  const legacy = { event: { name: '旧版赛事' }, players: [{ id: 'old', name: 'Old', team: red, score: 51 }] };
  assert.equal(scoreboardView(legacy).status, 'waiting'); assert.equal(scoreboardView(legacy, { view: 'teams' }).status, 'waiting');
  assert.equal(scoreboardView(legacy, { view: 'top10' }).rows[0].score, 51);
});

test('latest real round and recorded departed teams survive unsorted history without phantom data', () => {
  const snapshot = fixture(); snapshot.event.tournament.rounds.reverse(); snapshot.players = snapshot.players.filter(player => player.team !== orange);
  const current = scoreboardView(snapshot); assert.equal(current.roundLabel, '第 2 局'); assert.equal(points(current)[orange], 200);
  const total = scoreboardView(snapshot, { view: 'teams' }); assert.equal(points(total)[orange], 500);
  snapshot.event.tournament.games.find(game => game.id === 'bunny-run').name = '自定义竞速';
  assert.equal(scoreboardView(snapshot).gameName, '自定义竞速');
  assert.equal(scoreboardView(snapshot, { view: 'invalid' }).view, 'round');
});
