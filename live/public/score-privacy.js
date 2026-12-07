export const scoresHidden = round => round?.gameId === 'cave-quest' && !round.complete && !round.completedAt;
export const validPublicEndNote = value => typeof value === 'string' && value.trim().length <= 120 && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029<>]/.test(value);

function publicManualResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  // Only presentation metadata belongs in public snapshots. Older imported
  // results may contain an operator reason, actor or other private audit data.
  const copy = {};
  if (typeof result.revision === 'string') copy.revision = result.revision;
  if (Number.isSafeInteger(result.updatedAt) && result.updatedAt > 0) copy.updatedAt = result.updatedAt;
  if (['normal', 'system-fault', 'custom'].includes(result.reasonType)) copy.reasonType = result.reasonType;
  if (typeof result.hideScoreHistory === 'boolean') copy.hideScoreHistory = result.hideScoreHistory;
  if (result.reasonType === 'custom' && validPublicEndNote(result.publicEndNote) && result.publicEndNote.trim()) copy.publicEndNote = result.publicEndNote.trim();
  return copy;
}

export function publicEvent(event) {
  const hasResult = Object.hasOwn(event?.tournament || {}, 'manualResult');
  if(!hasResult && !event?.tournament?.rounds?.some(scoresHidden))return event;
  const copy=structuredClone(event);
  if (hasResult) copy.tournament.manualResult = publicManualResult(copy.tournament.manualResult);
  for(const round of copy.tournament.rounds || [])if(scoresHidden(round)){
    round.scores={};round.teamScores={};delete round.subRounds;round.scoresHidden=true;
  }
  return copy;
}
