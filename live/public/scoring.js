import { scoresHidden } from './score-privacy.js';
 
export const SCORE_SCHEMA = 2;

export function personalTotal(tournament, player) {
  if (tournament?.phase === 'archived') return Number(player.score) || 0;
  return (tournament?.rounds || []).filter(round => !scoresHidden(round)).reduce((sum, round) => sum + (Object.hasOwn(round.scores || {}, player.id) ? round.scores[player.id] : 0), 0);
}

export function teamTotal(tournament, name, gameId = null) {
  if (tournament?.phase === 'archived' && !gameId) {
    return Object.hasOwn(tournament.archivedTeamScores || {}, name) ? tournament.archivedTeamScores[name] : null;
  }
  const rounds = (tournament?.rounds || []).filter(round => !gameId || round.gameId === gameId);
  if (gameId && !rounds.length) return null;
  let total = 0;
  for (const round of rounds) {
    if(scoresHidden(round)){if(gameId)return null;continue;}
    const entry = Object.hasOwn(round.teamScores || {}, name) ? round.teamScores[name] : null;
    if (!entry || !Number.isSafeInteger(entry.score)) return null;
    total += entry.score;
  }
  return total;
}

export function validateTeams(entries, players, multiplier, archived = false) {
  const fail = message => { throw Object.assign(new Error(message), { statusCode: 400 }); };
  if (!Array.isArray(entries) || entries.length > 8) fail('teams 须为最多 8 支队伍的数组');
  const names = new Set(players.map(p => p.team)), seen = new Set();
  const scores = {};
  for (const entry of entries) {
    if (!entry || !names.has(entry.name) || seen.has(entry.name)) fail('队伍不存在或本批队伍重复');
    seen.add(entry.name);
    if (archived) {
      if (!Number.isSafeInteger(entry.score) || entry.score < 0 || entry.score > 1e12) fail('队伍最终分须为 0–10¹² 的整数');
      Object.defineProperty(scores, entry.name, { value: entry.score, enumerable: true, configurable: true, writable: true });
    } else {
      if (!Number.isSafeInteger(entry.rawScore) || entry.rawScore < 0 || entry.rawScore > 1e9) fail('队伍原始分须为 0–10⁹ 的整数');
      const score = entry.score ?? Math.round(entry.rawScore * multiplier);
      if (!Number.isSafeInteger(score) || score < 0 || score > 1e12) fail('队伍结算分须为 0–10¹² 的整数');
      Object.defineProperty(scores, entry.name, { value: { rawScore: entry.rawScore, score, source: entry.score === undefined ? 'team-multiplier' : 'reported' }, enumerable: true, configurable: true, writable: true });
    }
  }
  return scores;
}
