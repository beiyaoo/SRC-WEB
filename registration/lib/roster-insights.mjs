import {HttpError} from './validation.mjs';
import {createRosterSelfRatings} from './roster-self-ratings.mjs';

// These projections only read the current edition. This endpoint never saves a
// roster, expires invitations or creates email jobs.
export function createRosterInsights(db,rounds,{history,preferences,selfRatings=createRosterSelfRatings(db,rounds),clock=Date.now}={}) {
  if(!history?.read||!preferences?.view)throw new TypeError('Roster insight services are required');
  async function view(roundId){
    if(typeof roundId!=='string'||!roundId||roundId.length>100)throw new HttpError(400,'请选择报名届次');
    rounds.get(roundId);
    const rosterVersion=db.prepare('SELECT version FROM round_rosters WHERE round_id=?').get(roundId)?.version??0;
    const teammatePreferences=preferences.view(roundId);
    const ratings=selfRatings.view(roundId);
    let scores;
    try { scores=await history.read(roundId); }
    catch {
      scores={available:false,metric:'average-event-personal-total',unit:'分/届',description:'仅统计有效完整往届赛事的个人原始总分均值，缺失不记0。',error:'历史成绩暂时不可用，请检查 Live 服务与三站联动配置后重试；仍可手动分队和查看互选意愿。',teamSize:null,linkedEventId:null,bySubmissionId:{}};
    }
    return {roundId,rosterVersion,generatedAt:clock(),history:scores,preferences:teammatePreferences,selfRatings:ratings};
  }
  return {view};
}
