import fs from 'node:fs';
import { SCORE_SCHEMA, personalTotal } from '../public/scoring.js';
import { FORMAT } from '../public/catalog.js';

 
export function migrateScores(store) {
  const tournament = store.event.tournament;
  if (store.event.format !== FORMAT || !tournament || tournament.scoreSchema >= SCORE_SCHEMA) return false;
  if (fs.existsSync(store.dataFile)) fs.copyFileSync(store.dataFile, `${store.dataFile}.before-score-v2-${Date.now()}.bak`, fs.constants.COPYFILE_EXCL);
  tournament.scoreSchema = SCORE_SCHEMA;
  tournament.archivedTeamScores ||= {};
  tournament.personalScoresNeedReview = tournament.phase === 'archived' && store.players.size > 0;
  tournament.migration = { from: 1, at: Date.now(), note: '个人分恢复为原始分；缺少的队伍成绩需单独核对，已结束的比赛结果保持不变。' };
  for (const round of tournament.rounds || []) round.teamScores ||= {};
  if (tournament.phase !== 'archived') for (const player of store.players.values()) {
    player.score = personalTotal(tournament, player);
    player.hist = [player.score];
  }
  store.markDirty(); store.saveNow();
  return true;
}
