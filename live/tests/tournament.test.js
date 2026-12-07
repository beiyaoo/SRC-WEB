import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newTournament, transition, rosterCheck, scoreboard, advanceClock, availableGames } from '../public/tournament.js';
import { TEAMS, GAMES } from '../public/catalog.js';
const players = Array.from({ length: 24 }, (_, i) => ({ id: `p${i}`, name: `Player${i}`, team: TEAMS[Math.floor(i / 3)].name }));
function game(t, index, sameScore = false, complete = true) {
  const now = Math.max(10000 + index * 10000, (t.rest?.endsAt || 0) + 1000);
  t = transition(t, players, { type: 'open-vote', durationSeconds: 1, round: index + 1 }, now);
  t = transition(t, players, { type: 'close-vote', round: index + 1, gameId: GAMES[index].id, multiplier: 1.5 }, now + 1000);
  t = transition(t, players, { type: 'score', gameId: GAMES[index].id, players: players.map((p, i) => ({ id: p.id, score: sameScore ? 100 : 1000 - i * 10 })), teams: TEAMS.map((team, i) => ({ name: team.name, rawScore: sameScore ? 300 : 2970 - i * 90 })) }, now + 2000);
  return complete ? transition(t, players, { type: 'complete-round', gameId: GAMES[index].id, restSeconds: index === 3 ? 300 : 0 }, now + 3000) : t;
}
function finalists() { let t = newTournament(); for (let i = 0; i < 8; i++) t = game(t, i); return transition(t, players, { type: 'qualify' }, 900000); }
test('Roster requires exactly 8 teams of 3, unique players and bounded imports', () => {
  assert.equal(rosterCheck(players).ready, true);
  assert.throws(() => rosterCheck(players.slice(1)), /24/);
  assert.throws(() => rosterCheck([...players, { id: 'x', name: 'x', team: players[0].team }], false), /3 人/);
  assert.throws(() => rosterCheck(players.map((p, i) => i === 1 ? { ...p, name: players[0].name } : p)), /重复参赛/);
});
test('Vote expiry waits for explicit game and logo; retries do not move deadline or duplicate rounds', () => {
  const t = transition(newTournament(), players, { type: 'open-vote', durationSeconds: 10, round: 1 }, 1000);
  t.games.push({ id: 'mirror-maze', gameId: 'mirror_live', name: '镜像像镜' });  
  assert.equal(availableGames(t).length, GAMES.length);
  for (const gameId of ['mirror-maze', 'mirror_live']) {
    assert.throws(() => transition(t, players, { type: 'close-vote', round: 1, gameId }, 11000), /游戏/);
  }
  assert.equal(transition(t, players, { type: 'open-vote', durationSeconds: 10, round: 1 }, 2000).voting.endsAt, 11000);
  assert.equal(advanceClock(t, 12000).phase, 'voting');
  const result = { type: 'close-vote', round: 1, gameId: GAMES[0].id, logo: 'https://example.com/game.png' };
  assert.throws(() => transition(t, players, result, 10000), /尚未结束/);
  const next = transition(t, players, result, 11000);
  assert.equal(next.rounds[0].logo, result.logo); assert.equal(next.phase, 'playing');
  assert.equal(transition(next, players, result, 12000).rounds.length, 1);
  assert.throws(() => transition(next, players, { ...result, gameId: GAMES[1].id }, 12000), /其他结果/);
  assert.throws(() => transition(t, players, { ...result, logo: 'javascript:alert(1)' }, 12000), /logo/);
});
test('Eight distinct games, absolute score retries and weighted team totals', () => {
  let t = newTournament(); for (let i = 0; i < 8; i++) t = game(t, i);
  assert.equal(t.phase, 'qualification'); assert.equal(scoreboard(t, players).teams[0].score, (1000 + 990 + 980) * 1.5 * 8);
  assert.throws(() => transition(t, players, { type: 'open-vote' }), /只能/);
  let first = transition(newTournament(), players, { type: 'open-vote', durationSeconds: 1 }, 1);
  first = transition(first, players, { type: 'close-vote', round: 1, gameId: GAMES[0].id }, 1001);
  assert.throws(() => transition(first, players, { type: 'complete-round', gameId: GAMES[0].id }), /所有选手/);
  const score = { type: 'score', gameId: GAMES[0].id, players: [{ id: 'p0', score: 10 }] };
  first = transition(first, players, score); first = transition(first, players, score);
  assert.equal(scoreboard(first, players).players[0].score, 10);
  assert.throws(() => transition(first, players, { ...score, gameId: 'wrong' }), /不一致/);
  first = game(newTournament(), 0); first = transition(first, players, { type: 'open-vote', durationSeconds: 1 }, 30000);
  assert.throws(() => transition(first, players, { type: 'close-vote', round: 2, gameId: GAMES[0].id }, 31000), /进行过/);
});
test('Qualification ties require explicit judge ordering', () => {
  let t = newTournament(); for (let i = 0; i < 8; i++) t = game(t, i, true);
  assert.throws(() => transition(t, players, { type: 'qualify' }), /同分/);
  const order = [...TEAMS].reverse().map(x => x.name); t = transition(t, players, { type: 'qualify', tieOrder: order });
  assert.deepEqual(t.final.teams, order.slice(0, 2));
});
test('Final lasts five minutes; regulation winner is final, late goal rejected', () => {
  let t = transition(finalists(), players, { type: 'start-final' }, 1000000);
  assert.equal(t.final.endsAt, 1300000);
  t = transition(t, players, { type: 'final-goal', team: t.final.teams[0], goalId: 'goal-1' }, 1299999);
  assert.equal(advanceClock(t, 1299999).phase, 'final');
  assert.equal(advanceClock(t, 1300000).final.winner, t.final.teams[0]);
  assert.equal(advanceClock(t, 1350000).final.finishedAt, 1300000, 'late clock tick preserves the actual victory time');
  assert.throws(() => transition(t, players, { type: 'final-goal', team: t.final.teams[1], goalId: 'late' }, 1300001), /已经结束/);
});
test('Tie enters overtime; next goal wins and duplicate goal delivery is idempotent', () => {
  let t = transition(finalists(), players, { type: 'start-final' }, 1000000);
  t = advanceClock(t, 1300000); assert.equal(t.phase, 'overtime');
  const goal = { type: 'final-goal', team: t.final.teams[1], goalId: 'ot-goal' };
  t = transition(t, players, goal, 1300001); assert.equal(t.phase, 'finished'); assert.equal(t.final.winner, goal.team);
  assert.equal(t.final.finishedAt, 1300001);
  assert.equal(transition(t, players, goal, 1300002).final.goals[goal.team], 1);
  assert.equal(transition(t, players, goal, 1350002).final.finishedAt, 1300001, 'retries do not restart the celebration');
});

test('Server specifies normal breaks; the fourth round has a fixed five-minute break and retries preserve its deadline', () => {
  let t=game(newTournament(),0,false,false);
  assert.throws(()=>transition(t,players,{type:'complete-round',gameId:GAMES[0].id},20000),/restSeconds/);
  t=transition(t,players,{type:'complete-round',gameId:GAMES[0].id,restSeconds:75},20000);
  assert.equal(t.rest.endsAt,95000);
  assert.throws(()=>transition(t,players,{type:'open-vote'},94999),/休息/);
  assert.equal(transition(t,players,{type:'open-vote'},95000).rest,null);
  assert.equal(transition(t,players,{type:'complete-round',gameId:GAMES[0].id,restSeconds:75},21000).rest.endsAt,95000);
  assert.throws(()=>transition(t,players,{type:'complete-round',gameId:GAMES[0].id,restSeconds:80},21000),/其他休息/);
  t=newTournament();for(let i=0;i<3;i++)t=game(t,i);
  t=game(t,3,false,false);
  assert.throws(()=>transition(t,players,{type:'complete-round',gameId:GAMES[3].id,restSeconds:60},50000),/300/);
  t=transition(t,players,{type:'complete-round',gameId:GAMES[3].id},50000);
  assert.equal(t.rest.durationSeconds,300);assert.equal(t.rest.endsAt,350000);
  assert.throws(()=>transition(t,players,{type:'open-vote'},349999),/休息/);
  assert.equal(transition(t,players,{type:'open-vote'},350000).phase,'voting');
});

test('Pause freezes voting and rejects progression; retries and delayed commands never reset timers', () => {
  let t=transition(newTournament(),players,{type:'open-vote',round:1,durationSeconds:10},1000);
  const pause={type:'pause',pauseId:'pause-1',reason:'玩家掉线'};
  t=transition(t,players,pause,4000);
  assert.equal(transition(t,players,pause,10000).pause.startedAt,4000);
  assert.throws(()=>transition(t,players,{type:'close-vote',round:1,gameId:GAMES[0].id},20000),/暂停/);
  assert.throws(()=>transition(t,players,{type:'resume',pauseId:'wrong'},20000),/不匹配/);
  t=transition(t,players,{type:'resume',pauseId:'pause-1'},20000);
  assert.equal(t.voting.endsAt,27000);assert.equal(t.pause,null);
  assert.equal(transition(t,players,{type:'open-vote',round:1,durationSeconds:10},21000).voting.endsAt,27000);
  assert.equal(transition(t,players,{type:'resume',pauseId:'pause-1'},22000).voting.endsAt,27000);
  assert.equal(transition(t,players,pause,22000).pause,null,'delayed pause delivery cannot pause again');
  t=transition(t,players,{type:'pause',pauseId:'pause-2'},23000);
  assert.equal(transition(t,players,{type:'resume',pauseId:'pause-1'},24000).pause.id,'pause-2','old resume cannot release a new pause');
});

test('Break and final timers preserve remaining time across pauses; no goals or victory during suspension', () => {
  let t=transition(game(newTournament(),0,false,false),players,{type:'complete-round',gameId:GAMES[0].id,restSeconds:60},20000);
  t=transition(t,players,{type:'pause',pauseId:'break-pause'},30000);
  t=transition(t,players,{type:'resume',pauseId:'break-pause'},100000);
  assert.equal(t.rest.endsAt,150000);
  t=finalists();t.rest.endsAt=1100000;
  assert.throws(()=>transition(t,players,{type:'start-final'},1000000),/休息/);
  t=transition(t,players,{type:'start-final'},1100000);
  t=transition(t,players,{type:'final-goal',team:t.final.teams[0],goalId:'g1'},1110000);
  t=transition(t,players,{type:'pause',pauseId:'final-pause'},1200000);
  assert.equal(advanceClock(t,1800000).phase,'final');assert.equal(t.final.winner,null);
  assert.throws(()=>transition(t,players,{type:'final-goal',team:t.final.teams[0],goalId:'g2'},1800000),/暂停/);
  t=transition(t,players,{type:'resume',pauseId:'final-pause'},1800000);
  assert.equal(t.final.endsAt,2000000);
  assert.equal(advanceClock(t,1999999).phase,'final');
  assert.equal(advanceClock(t,2000000).final.finishedAt,2000000);
});
