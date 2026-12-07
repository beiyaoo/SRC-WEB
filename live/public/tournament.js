import { scoresHidden } from './score-privacy.js';
 
import { FORMAT, FINAL, TEAMS, gameIcon, defaultGames, catalogGames, gameById, resolveGameId } from './catalog.js';
import { SCORE_SCHEMA, personalTotal, teamTotal, validateTeams } from './scoring.js';
import { teamByName } from './teams.js';
const teamPosition = name => { const team = teamByName(name); return team ? TEAMS.indexOf(team) : TEAMS.length; };
function demand(condition, message, statusCode = 400) { if (!condition) throw Object.assign(new Error(message), { statusCode }); }
export function teamSize(tournament) { return tournament?.teamSize === 4 ? 4 : 3; }
export function participantLimit(tournament) { return 8 * teamSize(tournament); }
export function hasFinalScores(tournament) {
  const final = tournament?.final;
  return Array.isArray(final?.teams) && final.teams.length === 2 && new Set(final.teams).size === 2
    && final.teams.every(name => typeof name === 'string' && name.trim() && Number.isSafeInteger(final.goals?.[name]) && final.goals[name] >= 0);
}
export function newTournament(size = 4) {
  demand(size === 3 || size === 4, '每队人数只能选择 3 人或 4 人');
  return { format: FORMAT, teamSize: size, scoreSchema: SCORE_SCHEMA, archivedTeamScores: {}, games: defaultGames(), phase: 'setup', rounds: [], voting: null, rest: null, pause: null, pauseHistory: [], final: { durationSeconds: 300, teams: [], goals: {}, winner: null, startedAt: null, endsAt: null, finishedAt: null, goalIds: [] }, qualifiedOrder: [], log: [] };
}
export function rosterCheck(players, full = true, size = 3) {
  demand(size === 3 || size === 4, '每队人数只能选择 3 人或 4 人');
  const limit = 8 * size;
  const teams = new Map(); const ids = new Set(); const names = new Set();
  for (const player of players) {
    demand(player.id && !ids.has(player.id), '玩家 ID 不能重复'); ids.add(player.id);
    demand(player.name && !names.has(player.name.toLowerCase()), '同一选手不能重复参赛'); names.add(player.name.toLowerCase());
    demand(player.team?.trim(), `${player.name} 尚未分队`);
    teams.set(player.team, (teams.get(player.team) || 0) + 1);
    demand(teams.get(player.team) <= size, `${player.team} 超过 ${size} 人，每队最多 ${size} 位选手`);
  }
  demand(teams.size <= 8 && players.length <= limit, `本赛制最多 8 队、${limit} 位选手`);
  const ready = teams.size === 8 && players.length === limit && [...teams.values()].every(n => n === size);
  if (full) demand(ready, `开赛需要完整的 8 支队伍，每队 ${size} 人，共 ${limit} 人`);
  return { teams: teams.size, players: players.length, ready };
}
export function scoreboard(tournament, players, gameId = null) {
  if (gameId === FINAL.id) {
    const totals = scoreboard(tournament, players);
    const teams = hasFinalScores(tournament) ? tournament.final.teams.map(name => ({
      ...(totals.teams.find(team => team.name === name) || { name, members: [], color: teamByName(name)?.color }),
      score: tournament.final.goals[name], scorePending: false,
    })).sort((a, b) => b.score - a.score) : [];
    teams.forEach((team, index) => { team.rank = index && team.score === teams[index - 1].score ? teams[index - 1].rank : index + 1; });
    return { players: totals.players, teams };
  }
  const rounds = tournament?.rounds || [];
  const map = new Map();
  for (const player of players) if (!map.has(player.team)) map.set(player.team, { name: player.team, score: teamTotal(tournament, player.team, gameId), members: [] });
  const order = tournament?.qualifiedOrder || [];
  const teams = [...map.values()].sort((a, b) => (a.score === null) - (b.score === null) || b.score - a.score || (order.includes(a.name) && order.includes(b.name) ? order.indexOf(a.name) - order.indexOf(b.name) : teamPosition(a.name) - teamPosition(b.name)));
  const positions = new Map(teams.map((team, index) => [team.name, index]));
  const playerRows = players.map(player => {
    const total = personalTotal(tournament, player);
    const round = gameId ? rounds.find(r => r.gameId === gameId) : null;
    return { ...player, score: total, displayedScore: gameId ? (round && !scoresHidden(round) && Object.hasOwn(round.scores, player.id) ? round.scores[player.id] : 0) : total };
  }).sort((a, b) => b.displayedScore - a.displayedScore || positions.get(a.team) - positions.get(b.team));
  let rank = 0, previous = null;
  playerRows.forEach((p, i) => { if (p.displayedScore !== previous) rank = i + 1; p.rank = rank; previous = p.displayedScore; });
  for (const player of playerRows) map.get(player.team).members.push(player);
  teams.forEach((team, i) => { team.rank = team.score === null ? null : i + 1; team.scorePending = team.score === null; team.color = TEAMS.find(t => t.name === team.name)?.color || TEAMS[i % 8].color; });
  return { players: playerRows, teams };
}
export function availableGames(tournament) { return catalogGames(tournament).filter(game => game.id !== FINAL.id && !tournament.rounds.some(round => round.gameId === game.id)); }
export function needsTiebreak(tournament, players) {
  const teams = scoreboard(tournament, players).teams;
  return teams.length >= 3 && teams[1].score === teams[2].score;
}
export function advanceClock(current, now = Date.now()) {
  const next = structuredClone(current);
  if (next.authority === 'minecraft') return next;
  if (next.pause) return next;
  if (next.phase !== 'final' || !next.final.endsAt || now < next.final.endsAt) return next;
  const [a, b] = next.final.teams;
  if (next.final.goals[a] === next.final.goals[b]) {
    next.phase = 'overtime'; next.log.unshift({ at: now, message: '常规时间结束，比分持平。加时下一球制胜！' });
  } else {
    next.phase = 'finished'; next.final.winner = next.final.goals[a] > next.final.goals[b] ? a : b;
    next.final.finishedAt = next.final.endsAt;
    next.log.unshift({ at: now, message: `${next.final.winner} 在五分钟进球赛中获胜，成为 SRC 总冠军！` });
  }
  next.log = next.log.slice(0, 30); return next;
}
export function transition(current, players, action, now = Date.now()) {
  demand(current?.format === FORMAT, '请创建 SRC 八队联赛');
  if (current.phase === 'archived') {
    demand(action?.type === 'archive-scores', '往届联赛已结束，请在后台导入或编辑最终积分');
    const next = structuredClone(current);
    next.archivedTeamScores = { ...next.archivedTeamScores, ...validateTeams(action.teams, players, 1, true) };
    if (action.confirmPersonalRaw === true) next.personalScoresNeedReview = false;
    return next;
  }
  const next = advanceClock(current, now);
  if (action?.gameId) action = { ...action, gameId: resolveGameId(action.gameId, next) || action.gameId };
  const type = action?.type;
  if (type === 'review-team-scores') {
    const round = next.rounds.find(r => r.gameId === action.gameId);
    demand(round && action.teams?.length, '请选择已有轮次并填写队伍成绩');
    round.teamScores = { ...round.teamScores, ...validateTeams(action.teams, players, round.multiplier) };
     
    return next;
  }
  const record = message => { next.log.unshift({ at: now, message }); next.log = next.log.slice(0, 30); };
  const playing = () => { demand(next.phase === 'playing', '当前没有正在进行的小游戏'); return next.rounds.at(-1); };
  if (type === 'pause' || type === 'resume') {
    demand(typeof action.pauseId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(action.pauseId), '暂停与恢复须携带唯一 pauseId');
    next.pauseHistory ||= [];
    const previous = next.pauseHistory.find(pause => pause.id === action.pauseId);
    if (type === 'pause') {
      demand(action.reason === undefined || (typeof action.reason === 'string' && action.reason.length <= 200 && !/[\u0000-\u001f]/.test(action.reason)), '暂停原因须为不超过 200 字符的文本');
      if (previous) { demand(action.reason === undefined || previous.reason === action.reason.trim(), '该 pauseId 已用于其他暂停原因', 409); return next; }
      demand(!next.pause, '比赛已经暂停，请恢复后再发起新的暂停', 409);
      demand(['voting', 'playing', 'between', 'qualification', 'final-ready', 'final', 'overtime'].includes(next.phase), '当前阶段不能暂停比赛');
      demand(next.pauseHistory.length < 1000, '本场暂停次数已达到上限');
      next.pause = { id: action.pauseId, reason: action.reason?.trim() || '', startedAt: now };
      next.pauseHistory.push({ ...next.pause, resumedAt: null });
      record(`游戏已暂停${next.pause.reason ? `：${next.pause.reason}` : ''}`);
    } else {
      if (previous?.resumedAt != null) return next;
      demand(next.pause?.id === action.pauseId, 'pauseId 与当前暂停不匹配', 409);
      const elapsed = Math.max(0, now - next.pause.startedAt);
      const timer = next.phase === 'voting' ? next.voting : next.phase === 'final' ? next.final : ['between', 'qualification', 'final-ready'].includes(next.phase) ? next.rest : null;
      if (timer?.endsAt != null) {
        timer.durationSeconds ??= (timer.endsAt - timer.startedAt) / 1000;
        timer.endsAt += elapsed;
      }
      previous.resumedAt = now;
      next.pause = null;
      record('比赛已恢复');
    }
    return next;
  }
  demand(!next.pause, '游戏已暂停，请先同步恢复状态', 409);
  if (type === 'open-vote') {
    if (next.phase === 'voting' && action.round === next.voting?.round) {
      demand(action.durationSeconds === undefined || action.durationSeconds === (next.voting.durationSeconds ?? (next.voting.endsAt - next.voting.startedAt) / 1000), '本轮投票已开启，倒计时不能被重试覆盖', 409); return next;
    }
    demand(['setup', 'between'].includes(next.phase), '只能在开赛前或局间休息时开启投票');
    demand(!next.rest || now >= next.rest.endsAt, '休息倒计时尚未结束', 409);
    rosterCheck(players,false,teamSize(next)); demand(players.length>0,'请先添加至少一位选手'); demand(next.rounds.length < 8, '八个小游戏已经完成');
    const seconds = action.durationSeconds ?? 60;
    demand(Number.isInteger(seconds) && seconds >= 1 && seconds <= 3600, '投票时长须为 1–3600 秒');
    demand(action.round === undefined || action.round === next.rounds.length + 1, '投票轮次不匹配');
    next.rest = null;
    next.phase = 'voting'; next.voting = { round: next.rounds.length + 1, durationSeconds: seconds, startedAt: now, endsAt: now + seconds * 1000 }; record(`第 ${next.rounds.length + 1} 轮游戏投票开启`);
  } else if (type === 'close-vote') {
    demand(Number.isInteger(action.round) && action.round >= 1 && action.round <= 8, '须指定投票轮次 round（1–8）');
    const previous = next.rounds.find(r => r.number === action.round);
    if (previous) { demand(previous.gameId === action.gameId && (action.logo === undefined || action.logo === previous.logo) && (action.multiplier === undefined || action.multiplier === previous.multiplier), '本轮已接收其他结果', 409); return next; }
    demand(next.phase === 'voting', '当前不在投票阶段');
    demand(action.round === next.voting.round, '投票轮次不匹配', 409);
    demand(now >= next.voting.endsAt, '投票倒计时尚未结束', 409);
    const gameId = action.gameId;
    demand(availableGames(next).some(g => g.id === gameId), '游戏不存在或已经进行过');
    const logo = action.logo ?? gameById(gameId, next)?.logo ?? gameIcon(gameId);
    demand(typeof logo === 'string' && logo.length <= 500 && (/^\/assets\/games\/[a-z0-9-]+\.png$/.test(logo) || /^\/api\/v1\/game-logos\/[a-f0-9]{64}\.(png|jpg|webp)$/.test(logo) || /^https:\/\//.test(logo) || (logo === gameById(gameId, next)?.logo && !!gameById(gameId, next)?.siteSource)), 'logo 须为本站游戏图片路径或 HTTPS 图片地址');
    if (logo.startsWith('https:')) { let valid = false; try { const u = new URL(logo); valid = !u.username && !u.password && !!u.hostname; } catch {} demand(valid, 'logo 地址无效'); }
    const multiplier = action.multiplier ?? 1;
    demand([1, 1.5, 2, 2.5, 3].includes(multiplier), '倍率可选 1 / 1.5 / 2 / 2.5 / 3');
    next.rounds.push({ number: next.rounds.length + 1, gameId, logo, multiplier, scores: {}, teamScores: {}, startedAt: now, completedAt: null });
    next.phase = 'playing'; record(`第 ${next.rounds.length} 局：${gameById(gameId, next).name} · ×${multiplier}`);
  } else if (type === 'score') {
    const round = playing(); demand(action.gameId === round.gameId, '计分项目与正在进行的小游戏不一致');
    demand(Array.isArray(action.players ?? []) && ((action.players?.length || 0) + (action.teams?.length || 0) > 0), '请提供选手或队伍的单局绝对积分');
    const seen = new Set();
    for (const entry of action.players || []) {
      demand(players.some(p => p.id === entry.id), `选手 ${entry.id} 不在参赛名单中`, 404);
      demand(!seen.has(entry.id), '本批计分选手重复'); seen.add(entry.id);
      demand(Number.isSafeInteger(entry.score) && entry.score >= 0 && entry.score <= 10000000, '单局积分必须为 0–10000000 的整数');
      round.scores = { ...round.scores, [entry.id]: entry.score };
    }
    if (action.teams !== undefined) round.teamScores = { ...round.teamScores, ...validateTeams(action.teams, players, round.multiplier) };
  } else if (type === 'complete-round') {
    demand(typeof action.gameId === 'string', '结算时须指定 gameId');
    const previous = next.rounds.find(round => round.gameId === action.gameId);
    if (previous?.completedAt) {
      demand(action.restSeconds === undefined || action.restSeconds === previous.restSeconds, '本局已使用其他休息时长结算', 409);
      return next;
    }
    const round = playing();
    demand(action.gameId === round.gameId, '结算游戏不匹配', 409);
    demand(players.every(p => Object.hasOwn(round.scores, p.id)), '请先提交当前名单中所有选手的单局成绩（零分也需提交）');
    demand([...new Set(players.map(p => p.team))].every(name => Object.hasOwn(round.teamScores || {}, name)), '请先提交本届所有参赛队伍的原始分（零分也需提交）');
    const seconds = round.number === 4 ? 300 : action.restSeconds;
    demand(Number.isInteger(seconds) && seconds >= 0 && seconds <= 3600, '请由服务器指定 restSeconds（0–3600 秒）');
    demand(round.number !== 4 || action.restSeconds === undefined || action.restSeconds === 300, '第四局后的中场休息固定为 300 秒');
    round.restSeconds = seconds;
    round.completedAt = now;
    next.rest = { afterRound: round.number, durationSeconds: seconds, startedAt: now, endsAt: now + seconds * 1000 };
    next.voting = null;
    next.phase = next.rounds.length === 8 ? 'qualification' : 'between';
    record(`第 ${next.rounds.length} 局成绩已结算`);
  } else if (type === 'qualify') {
    demand(next.phase === 'qualification' && next.rounds.length === 8 && next.rounds.every(r => r.completedAt), '完成八个小游戏后才能确认决赛资格');
    const teams = scoreboard(next, players).teams;
    demand(teams.length>=2,'决赛至少需要两支参赛队伍；单队测试可记录常规赛成绩');
    demand(teams.every(team => team.score !== null), '队伍成绩不完整，请先核对并补齐各局队伍分');
    if (needsTiebreak(next, players)) {
      demand(Array.isArray(action.tieOrder), '晋级线出现同分，请裁判先确认同分队伍顺序');
      const tied = teams.filter(t => t.score === teams[1].score).map(t => t.name);
      demand(action.tieOrder.length === tied.length && new Set(action.tieOrder).size === tied.length && action.tieOrder.every(name => tied.includes(name)), '请按加赛结果排列所有晋级线同分队伍');
      next.qualifiedOrder = action.tieOrder;
    }
    next.final.teams = scoreboard(next, players).teams.slice(0, 2).map(t => t.name);
    next.final.goals = Object.fromEntries(next.final.teams.map(name => [name, 0])); next.phase = 'final-ready';
    record(`${next.final.teams.join(' 与 ')} 晋级「寸兔必争」`);
  } else if (type === 'start-final') {
    demand(!next.rest || now >= next.rest.endsAt, '决赛前休息倒计时尚未结束', 409);
    demand(next.phase === 'final-ready', '请先确认两支决赛队伍'); next.phase = 'final'; next.final.startedAt = now; next.final.endsAt = now + 300000;
    next.rest = null;
    record('「寸兔必争」开赛！五分钟进球赛开始计时');
  } else if (type === 'final-goal') {
    demand(typeof action.goalId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(action.goalId), '每次进球须携带唯一 goalId，防止重试重复计数');
    if (next.final.goalIds.includes(action.goalId)) return next;
    demand(['final', 'overtime'].includes(next.phase), '决赛尚未开始或已经结束'); demand(next.final.teams.includes(action.team), '进球队伍必须是决赛队伍');
    demand(next.final.goalIds.length < 10000, '本场进球记录达到上限');
    next.final.goalIds.push(action.goalId); next.final.goals[action.team]++; record(`${action.team} 进球！${next.final.teams.map(team => next.final.goals[team]).join(' : ')}`);
    if (next.phase === 'overtime') { next.final.winner = action.team; next.final.finishedAt = now; next.phase = 'finished'; record(`${action.team} 加时绝杀，获得 SRC 总冠军！`); }
  } else if (type === 'final-tick') {
    demand(['final', 'overtime', 'finished'].includes(current.phase), '决赛尚未开始');
  } else demand(false, '未知的赛事操作');
  return next;
}
