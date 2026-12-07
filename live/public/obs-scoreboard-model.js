import { FINAL, gameById } from './catalog.js';
import { TEAMS, teamByName } from './teams.js';
import { scoreboard, hasFinalScores } from './tournament.js';
import { personalTotal, teamTotal } from './scoring.js';
import { scoresHidden } from './score-privacy.js';
import { gamePlayerScores } from './score-history.js';

const VIEWS = ['round', 'teams', 'top10'];
const validScore = score => Number.isSafeInteger(score) && score >= 0;
const hiddenRound = round => !!round?.scoresHidden || scoresHidden(round);
const roundsOf = tournament => Array.isArray(tournament?.rounds) ? tournament.rounds.filter(round => round && typeof round.gameId === 'string') : [];
const regularRounds = tournament => roundsOf(tournament).filter(round => round.gameId !== FINAL.id);
const visibleTournament = tournament => ({ ...tournament, rounds: regularRounds(tournament).filter(round => !hiddenRound(round)) });
const teamPosition = name => { const team = teamByName(name); return team ? TEAMS.indexOf(team) : TEAMS.length; };
const compareNames = (a, b) => String(a).localeCompare(String(b), 'zh-CN');
const compareTeams = (a, b) => teamPosition(a) - teamPosition(b) || compareNames(a, b);
const teamColor = name => teamByName(name)?.color || TEAMS[[...String(name)].reduce((sum, letter) => sum + letter.codePointAt(0), 0) % TEAMS.length].color;
const color = row => ({ ...row, color: teamColor(row.team || row.name) });

function ranked(rows, qualifiedOrder = []) {
  const order = name => qualifiedOrder.indexOf(name);
  const sorted = rows.map(row => ({ ...row, score: validScore(row.score) ? row.score : null })).sort((a, b) => {
    const pending = Number(a.score === null) - Number(b.score === null);
    if (pending) return pending;
    if (a.score !== b.score) return (b.score ?? 0) - (a.score ?? 0);
    if (a.kind === 'team' && order(a.name) >= 0 && order(b.name) >= 0) return order(a.name) - order(b.name);
    return compareTeams(a.team || a.name, b.team || b.name) || compareNames(a.name, b.name) || compareNames(a.id, b.id);
  });
  let previous, rank = 0;
  return sorted.map((row, index) => {
    if (row.score === null) return { ...color(row), rank: null };
    if (row.score !== previous) rank = index + 1;
    previous = row.score;
    return { ...color(row), rank };
  });
}

function namesFor(tournament, players, round = null) {
  const rounds = round ? [round] : regularRounds(tournament);
  return [...new Set([
    ...players.map(player => player.team),
    ...rounds.flatMap(item => Object.keys(item.teamScores || {})),
    ...(!round ? Object.keys(tournament.archivedTeamScores || {}) : []),
  ].filter(name => typeof name === 'string' && name.trim()))];
}

function teamRows(tournament, players, { round = null, pending = false } = {}) {
  const names = namesFor(tournament, players, round);
  return ranked(names.map(name => ({
    id: `team:${name}`, name, team: name, kind: 'team',
    score: pending ? null : teamTotal(tournament, name, round?.gameId || null),
  })), tournament.qualifiedOrder || []).slice(0, 8);
}

function gameDetails(tournament, round) {
  const number = Number.isInteger(round?.number) ? round.number : null;
  const gameName = gameById(round?.gameId, tournament)?.name || round?.name || round?.gameId || '';
  const roundLabel = number ? `第 ${number} 局` : '本局';
  return { gameName, roundLabel, subtitle: [roundLabel, gameName].filter(Boolean).join(' · ') };
}

function currentRound(tournament) {
  return regularRounds(tournament).map((round, index) => ({ round, number: round.number ?? index + 1, index }))
    .sort((a, b) => a.number - b.number || a.index - b.index).at(-1)?.round || null;
}

function totals(tournament, players, base) {
  const visible = visibleTournament(tournament);
  const archived = tournament.phase === 'archived';
  const withheld = archived && regularRounds(tournament).some(hiddenRound);
  const rows = teamRows(visible, players, { pending: withheld });
  if (withheld) return { ...base, rows, title: '队伍总积分', subtitle: '往届联赛 · 最终队伍积分', status: 'hidden', note: '仍有游戏成绩未公开，最终积分暂不展示' };
  return { ...base, rows, title: '队伍总积分', subtitle: archived ? '往届联赛 · 最终队伍积分' : '赛事累计队伍积分',
    status: !rows.length ? 'empty' : rows.some(row => row.score !== null) ? 'ready' : 'waiting',
    note: !rows.length ? '等待公布参赛名单' : rows.some(row => row.score === null) ? '部分队伍成绩待补齐；队伍分包含各局倍率' : '队伍积分采用独立结算分，已包含各局倍率',
  };
}

function topPlayers(tournament, players, base) {
  const visible = tournament ? visibleTournament(tournament) : null;
  const withheld = tournament?.phase === 'archived' && regularRounds(tournament).some(hiddenRound);
  const storedPlayers = new Map(players.map(player => [player.id, player]));
  // Reuse the native total and ordering, but do not turn missing archive/round records into zero.
  const native = visible ? scoreboard(visible, players).players : players;
  const rows = ranked(native.map(player => {
    let score;
    if (withheld) score = null;
    else if (!visible || visible.phase === 'archived') {
      const stored = storedPlayers.get(player.id);
      score = validScore(stored?.score) ? stored.score : null;
    }
    else {
      const incomplete = visible.rounds.some(round => !Object.hasOwn(round.scores || {}, player.id) || !validScore(round.scores[player.id]));
      score = incomplete ? null : personalTotal(visible, player);
    }
    return { id: player.id, name: player.name || player.id, team: player.team || '', kind: 'player', score };
  })).slice(0, 10);
  if (withheld) return { ...base, rows, title: '个人积分前十', subtitle: '个人累计原始积分 · TOP 10', status: 'hidden', note: '仍有游戏成绩未公开，最终积分暂不展示' };
  return { ...base, rows, title: '个人积分前十', subtitle: '个人累计原始积分 · TOP 10',
    status: !rows.length ? 'empty' : rows.some(row => row.score !== null) ? 'ready' : 'waiting',
    note: !rows.length ? '等待公布参赛名单' : rows.some(row => row.score === null) ? '个人积分不乘倍率；部分成绩待上报' : '个人积分不乘比赛倍率；同分显示并列名次',
  };
}

function finalView(tournament, players, base) {
  const gameName = gameById(FINAL.id, tournament)?.name || FINAL.name;
  const detail = { ...base, gameName, roundLabel: '决赛', subtitle: `决赛 · ${gameName}`, unit: '进球', title: '本局比分' };
  if (!hasFinalScores(tournament)) return { ...detail, status: 'waiting', note: '等待公布决赛对阵与进球数据' };
  const final = scoreboard(tournament, players, FINAL.id);
  const rows = ranked(final.teams.map(team => ({ id: `team:${team.name}`, name: team.name, team: team.name, score: team.score, kind: 'team' })));
  return { ...detail, status: 'ready', rows, note: '决赛按进球计分，进球数不计入赛事总积分' };
}

/** Public presentation only. No score, game stage, or tournament object is modified. */
export function scoreboardView(snapshot, { view = 'round', roundType = 'teams' } = {}) {
  view = VIEWS.includes(view) ? view : 'round';
  const base = { view, title: view === 'teams' ? '队伍总积分' : view === 'top10' ? '个人积分前十' : '本局积分', subtitle: '', note: '等待赛事数据',
    status: 'waiting', rows: [], unit: '积分', gameName: '', roundLabel: '' };
  if (!snapshot?.event) return base;
  const players = (Array.isArray(snapshot.players) ? snapshot.players : []).filter(player => player && typeof player.id === 'string' && player.id);
  const tournament = snapshot.event.tournament;
  if (view === 'top10') return topPlayers(tournament, players, base);
  if (!tournament) return { ...base, note: view === 'teams' ? '此赛事暂无独立队伍积分记录' : '此赛事暂无逐局积分记录' };
  if (view === 'teams') return totals(tournament, players, base);

  const upcoming = tournament.upcomingGame;
  if (upcoming?.gameId) {
    const details = gameDetails(tournament, upcoming);
    const rows = roundType === 'players'
      ? ranked(players.map(player => ({ id: player.id, name: player.name || player.id, team: player.team || '', score: null, kind: 'player' }))).slice(0, 32)
      : teamRows(tournament, players, { round: upcoming, pending: true });
    return { ...base, ...details, rows, note: '游戏已选出，等待本局开始计分' };
  }
  if (['final-ready', 'final', 'overtime'].includes(tournament.phase) || hasFinalScores(tournament)) return finalView(tournament, players, base);
  const round = currentRound(tournament);
  if (!round) return { ...base, note: tournament.phase === 'archived' ? '此往届联赛仅记录总分，没有逐局成绩' : '等待游戏开始后显示本局积分' };
  const details = gameDetails(tournament, round);
  const hidden = hiddenRound(round);
  const rows = roundType === 'players'
    ? ranked(gamePlayerScores(tournament, players, round.gameId).map(player => ({ id: player.id, name: player.name || player.id, team: player.team || '', score: hidden ? null : player.score, kind: 'player' }))).slice(0, 32)
    : teamRows(tournament, players, { round, pending: hidden });
  if (hidden) return { ...base, ...details, rows, status: 'hidden', note: '本游戏结束后公布最终得分' };
  return { ...base, ...details, rows, status: !rows.length ? 'empty' : rows.some(row => row.score !== null) ? 'ready' : 'waiting',
    note: !rows.length ? '等待公布参赛名单' : rows.every(row => row.score === null) ? '等待本局成绩上报'
      : roundType === 'players' ? '本局个人原始积分，不乘比赛倍率'
        : rows.some(row => row.score === null) ? '部分队伍本局成绩待补齐；已记录分数包含本局倍率' : `本局队伍独立积分，已含 ×${Number.isFinite(round.multiplier) ? round.multiplier : 1} 倍率`,
  };
}
