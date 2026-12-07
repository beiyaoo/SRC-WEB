import { FORMAT, FINAL, gameById } from '../public/catalog.js';
import { advanceClock, rosterCheck, scoreboard, transition, teamSize } from '../public/tournament.js';
import { fail } from './validation.js';

export function validateRosterChange(store, entries, replace = false) {
  if (store.event.mcSync) fail('此赛事已绑定 MC，名单由绑定配置锁定',409);
  if (store.event.format !== FORMAT) return;
  const archived = store.event.tournament.phase === 'archived';
  const current = [...store.players.values()];
  const projected = new Map(replace ? [] : current.map(p => [p.id, { ...p }]));
  for (const entry of entries) {
    const id = entry.id || entry.name.toLowerCase();
    const old = store.players.get(id);
    projected.set(id, { ...(old || { id, name: entry.name || id }), ...entry, id });
    if (archived) {
      if (entry.score !== undefined && (!Number.isSafeInteger(entry.score) || entry.score < 0 || entry.score > 1e12)) fail('往届最终积分须为 0–10¹² 的整数');
    } else if (entry.score !== undefined && entry.score !== (old?.score || 0)) fail('积分由小游戏成绩自动计算，请通过单局计分接口上报');
    if (entry.delta !== undefined || entry.statsDelta?.score !== undefined) fail('SRC 联赛采用单局绝对积分，不支持直接修改总积分');
  }
  rosterCheck([...projected.values()], false, teamSize(store.event.tournament));
  if (!archived && store.event.tournament.phase !== 'setup') {
    if (projected.size !== current.length || [...projected].some(([id, p]) => !store.players.has(id) || store.players.get(id).team !== p.team)) fail('比赛开始后名单和队伍已锁定');
  }
}
export function commitTournament(store, tournament) {
  const board = scoreboard(tournament, [...store.players.values()]);
  store.event.tournament = tournament;
  store.event.round = tournament.rounds.length;
  store.event.totalRounds = 8;
  store.event.currentGame = gameById(['final-ready', 'final', 'overtime', 'finished'].includes(tournament.phase) ? FINAL.id : tournament.upcomingGame?.gameId || tournament.rounds.at(-1)?.gameId, tournament)?.name || '';
   
  if (tournament.phase !== 'setup') store.event.status = ['finished', 'archived'].includes(tournament.phase) ? 'ended' : 'live';
  store.applyIngest({ mode: 'set', players: board.players.map(p => ({ id: p.id, score: p.score })) });
  store.saveNow();
  return store.event;
}
export function tickTournament(store, now = Date.now()) {
  if (store.event.format !== FORMAT || store.event.tournament?.manualResult) return false;
  const next = advanceClock(store.event.tournament, now);
  if (next.phase === store.event.tournament.phase) return false;
  commitTournament(store, next); return true;
}
export function tournamentAction(store, action) {
  if (store.event.tournament?.manualResult && action?.type !== 'archive-scores') fail('本届手动结果已锁定，请通过后台修改冠军', 409);
  if (store.event.mcSync) fail('此赛事由 MC 控制，请在游戏服务器操作',409);
  if (store.event.format !== FORMAT) fail('旧版赛事为存档，请创建新的 SRC 联赛');
  tickTournament(store);
  const next = transition(store.event.tournament, [...store.players.values()], action);
  return commitTournament(store, next);
}
