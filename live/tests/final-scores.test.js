import test from 'node:test';
import assert from 'node:assert/strict';
import { FINAL, TEAMS } from '../public/catalog.js';
import { hasFinalScores, newTournament, scoreboard } from '../public/tournament.js';

const [red, orange, yellow] = TEAMS.map(team => team.name);
function fixture() {
  const tournament = newTournament();
  tournament.phase = 'final';
  tournament.final.teams = [red, yellow];
  tournament.final.goals = { [red]: 2, [yellow]: 5 };
  tournament.rounds = [{ gameId: 'bunny-party', multiplier: 2, scores: { a: 10, b: 20, c: 30 }, teamScores: {
    [red]: { rawScore: 10, score: 20 }, [orange]: { rawScore: 20, score: 40 }, [yellow]: { rawScore: 30, score: 60 },
  } }];
  const players = [{ id: 'a', name: 'Alpha', team: red }, { id: 'b', name: 'Bravo', team: orange }, { id: 'c', name: 'Charlie', team: yellow }];
  return { tournament, players };
}

test('final score board shows only finalists and uses goals without changing total or individual points', () => {
  const { tournament, players } = fixture(), before = structuredClone(tournament);
  const total = scoreboard(tournament, players), final = scoreboard(tournament, players, FINAL.id);
  assert.equal(hasFinalScores(tournament), true);
  assert.deepEqual(final.teams.map(team => [team.name, team.score, team.rank]), [[yellow, 5, 1], [red, 2, 2]]);
  assert.deepEqual(final.teams.map(team => team.members.map(player => player.id)), [['c'], ['a']]);
  assert.deepEqual(final.players, total.players);
  assert.deepEqual(scoreboard(tournament, players), total);
  assert.deepEqual(tournament, before);
});

test('ready, overtime and finished finals retain zero and tied goal counts, including manual results', () => {
  const { tournament, players } = fixture();
  tournament.final.goals = { [red]: 0, [yellow]: 0 };
  for (const phase of ['final-ready', 'overtime', 'finished', 'archived']) {
    tournament.phase = phase;
    tournament.manualResult = phase === 'finished' ? { revision: 'manual' } : null;
    const final = scoreboard(tournament, players, FINAL.id);
    assert.equal(hasFinalScores(tournament), true);
    assert.deepEqual(final.teams.map(team => [team.name, team.score, team.rank]), [[red, 0, 1], [yellow, 0, 1]]);
  }
});

test('manual results without recorded finalists do not invent a final score', () => {
  const tournament = newTournament();
  tournament.phase = 'finished'; tournament.manualResult = { revision: 'manual' }; tournament.final.winner = red;
  assert.equal(hasFinalScores(tournament), false);
  assert.deepEqual(scoreboard(tournament, [], FINAL.id).teams, []);
  for (const final of [{ teams: [red, red], goals: { [red]: 1 } }, { teams: [red, yellow], goals: { [red]: 2 } }, { teams: [red, yellow], goals: { [red]: 2, [yellow]: -1 } }]) {
    tournament.final = final;
    assert.equal(hasFinalScores(tournament), false);
    assert.deepEqual(scoreboard(tournament, [], FINAL.id).teams, []);
  }
});

test('recorded final scores remain visible when a finalist has no remaining roster entry', () => {
  const { tournament } = fixture();
  const final = scoreboard(tournament, [], FINAL.id);
  assert.deepEqual(final.teams.map(team => [team.name, team.score, team.members]), [[yellow, 5, []], [red, 2, []]]);
});
