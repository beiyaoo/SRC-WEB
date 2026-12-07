import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newTournament, transition, scoreboard } from '../public/tournament.js';
import { TEAMS, GAMES, FORMAT } from '../public/catalog.js';
import Store from '../server/store.js';
import { migrateScores } from '../server/score-migration.js';

const players = Array.from({ length: 24 }, (_, i) => ({ id: `p${i}`, name: `Player${i}`, team: TEAMS[Math.floor(i / 3)].name, online: false }));
function playing(multiplier = 1.5) {
  let t = transition(newTournament(), players, { type: 'open-vote', durationSeconds: 1 }, 1);
  return transition(t, players, { type: 'close-vote', round: 1, gameId: GAMES[0].id, multiplier }, 1001);
}
const personal = players.map(p => ({ id: p.id, score: 101 }));
const teamData = TEAMS.map(t => ({ name: t.name, rawScore: 303 }));

test('Personal points stay raw for every multiplier; team rounding happens once per team', () => {
  for (const multiplier of [1, 1.5, 2, 2.5, 3]) {
    const t = transition(playing(multiplier), players, { type: 'score', gameId: GAMES[0].id, players: personal, teams: teamData });
    const board = scoreboard(t, players);
    assert.equal(board.players[0].score, 101);
    assert.equal(board.teams[0].score, Math.round(303 * multiplier));
    assert.equal(scoreboard(t, players, GAMES[0].id).teams[0].score, Math.round(303 * multiplier));
  }
});

test('Independent team bonuses and authoritative settlements are not reconstructed from players', () => {
  const t = transition(playing(), players, { type: 'score', gameId: GAMES[0].id, players: personal, teams: [{ name: TEAMS[0].name, rawScore: 400, score: 777 }, { name: TEAMS[1].name, rawScore: 500 }] });
  const board = scoreboard(t, players);
  assert.equal(board.teams[0].score, 777);
  assert.equal(board.teams[1].score, 750);
  assert.equal(board.teams[2].score, null);
  assert.equal(board.players[0].score, 101);
  assert.throws(() => transition(t, players, { type: 'complete-round', gameId: GAMES[0].id, restSeconds: 0 }), /所有参赛队伍/);
  assert.throws(() => transition(t, players, { type: 'score', gameId: GAMES[0].id, teams: [{ name: 'unknown', rawScore: 1 }] }), /不存在/);
  assert.throws(() => transition(t, players, { type: 'score', gameId: GAMES[0].id, teams: [{ name: TEAMS[0].name, rawScore: -1 }] }), /原始分/);
});

test('Zero scores, retries and corrections preserve personal/team separation', () => {
  let t = playing();
  const action = { type: 'score', gameId: GAMES[0].id, players: personal, teams: teamData };
  t = transition(transition(t, players, action), players, action);
  assert.equal(scoreboard(t, players).teams[0].score, 455);
  t = transition(t, players, { type: 'score', gameId: GAMES[0].id, teams: [{ name: TEAMS[0].name, rawScore: 0 }] });
  assert.equal(scoreboard(t, players).teams.find(t => t.name === TEAMS[0].name).score, 0);
  t = transition(t, players, { type: 'complete-round', gameId: GAMES[0].id, restSeconds: 0 });
  assert.equal(t.phase, 'between');
});

test('Legacy migration backs up input and does not invent missing team totals or change winners', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'src-score-migration-'));
  const dataFile = path.join(dir, 'league.json');
  const t = playing(); delete t.scoreSchema; delete t.rounds[0].teamScores;
  t.rounds[0].scores = Object.fromEntries(personal.map(p => [p.id, p.score]));
  t.phase = 'finished'; t.final.winner = TEAMS[0].name;
  fs.writeFileSync(dataFile, JSON.stringify({ schemaVersion: 1, event: { format: FORMAT, tournament: t }, players: players.map(p => ({ ...p, score: 152, hist: [152] })) }));
  const before = fs.readFileSync(dataFile, 'utf8'), store = new Store({ dataFile });
  assert.equal(store.load().loaded, true);
  assert.equal(migrateScores(store), true);
  assert.equal(migrateScores(store), false);
  const backup = fs.readdirSync(dir).find(name => name.endsWith('.bak'));
  assert.equal(fs.readFileSync(path.join(dir, backup), 'utf8'), before);
  assert.equal(store.getPlayer('p0').score, 101);
  assert.equal(store.snapshot().teamScores[0].score, null);
  assert.equal(store.event.tournament.final.winner, TEAMS[0].name);
});

test('Archived personal scores and weighted team scores are imported independently', () => {
  const t = newTournament(); t.phase = 'archived';
  const roster = players.map(p => ({ ...p, score: 101 }));
  assert.equal(scoreboard(t, roster).teams[0].score, null);
  const next = transition(t, roster, { type: 'archive-scores', teams: [{ name: TEAMS[0].name, score: 455 }] });
  assert.equal(scoreboard(next, roster).players[0].score, 101);
  assert.equal(scoreboard(next, roster).teams[0].score, 455);
});
