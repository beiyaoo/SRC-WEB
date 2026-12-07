import { FINAL, gameById } from './catalog.js';
import { TEAMS, teamByName } from './teams.js';
import { scoresHidden } from './score-privacy.js';

const validScore = score => Number.isSafeInteger(score) && score >= 0;
const teamPosition = name => {
  const team = teamByName(name);
  return team ? TEAMS.indexOf(team) : TEAMS.length;
};
const compareTeams = (a, b) => teamPosition(a) - teamPosition(b) || a.localeCompare(b, 'zh-CN');
const recordedRounds = tournament => (tournament?.rounds || [])
  .map((round, index) => ({ round, index }))
  .filter(({ round }) => typeof round.gameId === 'string' && round.gameId && round.gameId !== FINAL.id)
  .sort((a, b) => (a.round.number ?? a.index + 1) - (b.round.number ?? b.index + 1) || a.index - b.index);

export function isEndedEvent(event) {
  return event?.status === 'ended' || ['finished', 'archived'].includes(event?.tournament?.phase) || !!event?.tournament?.manualResult;
}

export function scoreHistoryVisible(event) {
  const result = event?.tournament?.manualResult;
  return isEndedEvent(event) && result?.hideScoreHistory !== true && !['system-fault', 'custom'].includes(result?.reasonType);
}

function recordedSubRounds(round) {
  const entries = round.subRounds;
  if (scoresHidden(round) || round.scoresHidden || !Array.isArray(entries) || !entries.length || entries.length > 32) return [];
  if (entries.some((entry, index) => entry?.number !== index + 1 || !entry.teamScores || typeof entry.teamScores !== 'object' || Array.isArray(entry.teamScores))) return [];

  // A correction to the official game total can make an earlier breakdown stale.
  const recordedTeams = Object.entries(round.teamScores || {}).filter(([, total]) => validScore(total?.score));
  const complete = recordedTeams.every(([name, total]) => {
    const increments = entries.map(({ teamScores }) => Object.hasOwn(teamScores, name) ? teamScores[name] : null);
    return increments.every(validScore) && increments.reduce((sum, value) => sum + value, 0) === total.score;
  });
  if (!recordedTeams.length || !complete) return [];
  return entries.map(entry => ({
    number: entry.number,
    teamScores: Object.fromEntries(recordedTeams.map(([name]) => [name, entry.teamScores[name]])),
  }));
}

export function scoreHistory(event, players = []) {
  const tournament = event?.tournament;
  const rounds = recordedRounds(tournament);
  const games = rounds.map(({ round, index }) => {
    const number = round.number ?? index + 1;
    return {
      id: round.gameId,
      name: gameById(round.gameId, tournament)?.name || round.name || round.gameId,
      number,
      multiplier: round.multiplier ?? 1,
      label: `第 ${number} 局`,
      subRounds: recordedSubRounds(round),
    };
  });
  const names = new Set([
    ...players.map(player => player.team),
    ...rounds.flatMap(({ round }) => Object.keys(round.teamScores || {})),
  ].filter(name => typeof name === 'string' && name.trim()));
  const teams = [...names].sort(compareTeams).map((name, index) => ({
    name,
    color: teamByName(name)?.color || TEAMS[index % TEAMS.length].color,
    values: rounds.map(({ round }) => {
      if (scoresHidden(round) || round.scoresHidden) return null;
      const entry = Object.hasOwn(round.teamScores || {}, name) ? round.teamScores[name] : null;
      return validScore(entry?.score) ? entry.score : null;
    }),
  }));
  return { ended: isEndedEvent(event), visible: scoreHistoryVisible(event), games, teams };
}

function cumulativeScores(increments) {
  let total = 0;
  return increments.map(score => {
    if (total === null || !validScore(score) || !validScore(total + score)) total = null;
    else total += score;
    return total;
  });
}

export function scoreHistoryChart(history, gameId) {
  const game = history.games.find(entry => entry.id === gameId);
  const subRounds = game?.subRounds || [];
  const hasSubRounds = subRounds.length > 0;
  const points = hasSubRounds
    ? subRounds.map(round => ({ number: round.number, label: `第 ${round.number} 小回合` }))
    : history.games.map(entry => ({ gameId: entry.id, label: entry.label, name: entry.name }));
  const teams = history.teams.map(team => {
    const increments = hasSubRounds
      ? subRounds.map(round => Object.hasOwn(round.teamScores, team.name) ? round.teamScores[team.name] : null)
      : team.values;
    return { name: team.name, increments, values: cumulativeScores(increments) };
  });
  return { game, hasSubRounds, points, teams };
}

export function gamePlayerScores(tournament, players = [], gameId) {
  if (!gameId || gameId === FINAL.id) return [];
  const round = (tournament?.rounds || []).find(item => item.gameId === gameId);
  if (!round) return [];
  const hidden = scoresHidden(round) || round.scoresHidden;
  const identities = new Map(players.map(player => [player.id, player]));
  if (!hidden) for (const id of Object.keys(round.scores || {})) {
    // Older snapshots retain scores for departed players, but not their names.
    if (!identities.has(id)) identities.set(id, { id, name: id, team: '', historical: true });
  }
  const rows = [...identities.values()].map(player => ({
    ...player,
    score: !hidden && Object.hasOwn(round.scores || {}, player.id) && validScore(round.scores[player.id]) ? round.scores[player.id] : null,
    rank: null,
  })).sort((a, b) => (a.score === null) - (b.score === null) || b.score - a.score
    || compareTeams(a.team || '', b.team || '') || String(a.name).localeCompare(String(b.name), 'zh-CN'));
  let previous, rank = 0;
  rows.forEach((player, index) => {
    if (player.score === null) return;
    if (player.score !== previous) rank = index + 1;
    player.rank = rank;
    previous = player.score;
  });
  return rows;
}
