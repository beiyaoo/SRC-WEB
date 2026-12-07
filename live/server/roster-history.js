import {FORMAT, FINAL} from '../public/catalog.js';
import {teamSize} from '../public/tournament.js';
import {scoresHidden} from '../public/score-privacy.js';

const own=(object,key)=>Object.hasOwn(object||{},key);
const validScore=value=>Number.isSafeInteger(value)&&value>=0&&value<=1e12;
const name=value=>typeof value==='string'&&/^[A-Za-z0-9_]{1,16}$/.test(value)?value.toLowerCase():null;
export const historyUuid=value=>typeof value==='string'&&/^(?:[a-f\d]{32}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/i.test(value)?value.replaceAll('-','').toLowerCase():null;
const stamp=value=>typeof value==='number'&&Number.isFinite(value)&&value>0?value:typeof value==='string'&&value?Date.parse(value):NaN;
const playersOf=store=>store.players instanceof Map?[...store.players.values()]:Array.isArray(store.players)?store.players:[];
const error=message=>Object.assign(new Error(message),{statusCode:400});

function candidates(input){
  if(!Array.isArray(input)||input.length>32)throw error('每批最多查询32位分队玩家');
  const seen=new Set();
  return input.map(row=>{
    if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(key=>!['key','uuid','name','aliases'].includes(key))
      ||typeof row.key!=='string'||!row.key||row.key.length>100||seen.has(row.key)||!name(row.name)
      ||row.uuid!=null&&!historyUuid(row.uuid)||row.aliases!==undefined&&(!Array.isArray(row.aliases)||row.aliases.length>8||row.aliases.some(alias=>!name(alias))))throw error('分队玩家身份参数无效');
    seen.add(row.key);
    return {key:row.key,uuid:historyUuid(row.uuid),names:new Set([name(row.name),...(row.aliases||[]).map(name)])};
  });
}

function targetStore(stores,reference){
  if(!reference||typeof reference!=='object'||Object.keys(reference).length!==1||!['sourceId','roundId'].includes(Object.keys(reference)[0]))throw error('请选择唯一的关联赛事或报名届次');
  const [key,value]=Object.entries(reference)[0];
  if(typeof value!=='string'||!value||value.length>100||/[\u0000-\u001f]/.test(value))throw error('关联届次编号无效');
  const matches=stores.filter(store=>!store.event.siteLink?.missing&&(key==='sourceId'?store.event.siteLink?.sourceId===value:store.event.registrationImport?.roundId===value||store.event.siteLink?.registrationRoundId===value));
  if(matches.length>1)throw Object.assign(new Error('本届关联了多个 Live 赛事，请先核对'),{statusCode:409});
  return matches[0]||null;
}

function historical(event,cutoff,current){
  if(!event||event.id===current?.id||event.published!==true||event.format!==FORMAT||event.siteLink?.missing||event.isDebug===true||event.debug===true)return false;
  if(!['finished','archived'].includes(event.tournament?.phase)&&event.status!=='ended')return false;
  const manual=event.tournament?.manualResult;
  if(manual?.hideScoreHistory===true||['system-fault','custom'].includes(manual?.reasonType))return false;
  const time=stamp(event.scheduledAt)||stamp(event.startedAt)||stamp(event.createdAt);
  const completed=[stamp(event.endedAt),stamp(event.tournament?.finishedAt),stamp(event.tournament?.final?.finishedAt),...(event.tournament?.rounds||[]).map(round=>stamp(round.completedAt))].filter(Number.isFinite);
  if(completed.some(ended=>ended>=cutoff))return false;
  return Number.isFinite(time)&&time<cutoff;
}

function ownership(stores,input){
  const owners=new Map();
  const add=(n,u)=>{if(!n||!u)return;const values=owners.get(n)||new Set();values.add(u);owners.set(n,values);};
  for(const store of stores)for(const player of playersOf(store))add(name(player.name),historyUuid(player.id)||historyUuid(player.uuid));
  for(const candidate of input)for(const n of candidate.names)add(n,candidate.uuid);
  return owners;
}

function identity(store,candidate,owners){
  const players=playersOf(store),direct=candidate.uuid?players.filter(player=>(historyUuid(player.id)||historyUuid(player.uuid))===candidate.uuid):[];
  if(direct.length)return {ids:new Set(direct.map(player=>String(player.id).toLowerCase())),match:'uuid'};
  if(candidate.uuid&&(store.event.tournament?.rounds||[]).some(round=>Object.keys(round.scores||{}).some(key=>historyUuid(key)===candidate.uuid)))return {ids:new Set(),match:'uuid'};
  const found=players.filter(player=>{
    if(historyUuid(player.id)||historyUuid(player.uuid))return false;
    const n=name(player.name);
    if(!candidate.names.has(n))return false;
    const held=owners.get(n);
    return !held?.size||candidate.uuid&&held.size===1&&held.has(candidate.uuid);
  });
  return found.length===1?{ids:new Set([String(found[0].id).toLowerCase()]),match:'name'}:null;
}

function scoreFor(round,candidate,identity){
  const entries=Object.entries(round.scores||{}).filter(([id])=>identity.ids.has(id.toLowerCase())||identity.match==='uuid'&&historyUuid(id)===candidate.uuid);
  return entries.length===1&&validScore(entries[0][1])?entries[0][1]:null;
}

// Only reads competition stores. Scores are individual raw values, never team
// totals, multiplied settlement values, final goals or a browser-provided score.
export function rosterScoreHistory(storeMap,reference,input,{before,clock=Date.now}={}){
  const stores=[...storeMap.values()],requested=candidates(input),target=targetStore(stores,reference),now=clock();
  if(!Number.isFinite(now)||!Number.isFinite(before)||before<=0)throw error('历史截止时间无效');
  const targetTime=stamp(target?.event.scheduledAt)||stamp(target?.event.startedAt);
  const cutoff=Math.min(before,now,Number.isFinite(targetTime)?targetTime:Infinity);
  const owners=ownership(stores,requested),events=stores.filter(store=>historical(store.event,cutoff,target?.event));
  const bySubmissionId={};
  for(const candidate of requested){
    const samples=[];let partialEventCount=0,match='none';
    for(const store of events){
      const resolved=identity(store,candidate,owners);if(!resolved)continue;
      const event=store.event,tournament=event.tournament,allRounds=Array.isArray(tournament.rounds)?tournament.rounds:[];
      // Migrated archived totals can still use the old multiplied convention.
      // Only an administrator's raw-score confirmation clears this marker.
      if(tournament.personalScoresNeedReview===true){partialEventCount++;continue;}
      if(!allRounds.length&&tournament.phase==='archived'){
        const archived=playersOf(store).filter(player=>resolved.ids.has(String(player.id).toLowerCase()));
        if(archived.length===1&&own(archived[0],'score')&&validScore(archived[0].score))samples.push({id:event.id,name:event.name,score:archived[0].score,games:null,source:'archived-personal-total',match:resolved.match});
        else partialEventCount++;
        continue;
      }
      const expected=Number.isSafeInteger(event.totalRounds)&&event.totalRounds>0&&event.totalRounds<=32?event.totalRounds:8;
      const rounds=allRounds.filter(round=>typeof round.gameId==='string'&&round.gameId&&round.gameId!==FINAL.id);
      const complete=rounds.length===expected&&new Set(rounds.map(round=>round.gameId)).size===expected&&rounds.every(round=>!scoresHidden(round)&&round.scoresHidden!==true&&(round.complete===true||round.complete!==false&&Number.isFinite(stamp(round.completedAt))));
      const values=rounds.map(round=>scoreFor(round,candidate,resolved));
      if(!complete||values.some(score=>score===null)||!validScore(values.reduce((sum,value)=>sum+value,0))){partialEventCount++;continue;}
      samples.push({id:event.id,name:event.name,score:values.reduce((sum,value)=>sum+value,0),games:rounds.length,source:'round-scores',match:resolved.match});
    }
    const totalScore=samples.length?samples.reduce((sum,event)=>sum+event.score,0):null;
    if(samples.some(sample=>sample.match==='uuid'))match='uuid';else if(samples.length)match='name';
    Object.defineProperty(bySubmissionId,candidate.key,{value:{average:totalScore===null?null:totalScore/samples.length,eventCount:samples.length,gameCount:samples.reduce((sum,event)=>sum+(event.games||0),0),totalScore,partialEventCount,events:samples,match},enumerable:true});
  }
  return {available:true,metric:'average-event-personal-total',unit:'分/届',description:'已结束完整赛事的个人原始总分均值；不含队伍倍率和决赛比分，缺失不记0。仅导入个人总分的往届按官方个人总分计入，尚待核对旧分口径的赛事不计入。',cutoff,teamSize:target?.event.format===FORMAT?teamSize(target.event.tournament):null,linkedEventId:target?.event.id||null,bySubmissionId};
}

export function createRosterHistoryRoutes({leagues,bridge,sendJson,fail,clock=Date.now}){
  return async function(req,res,url){
    if(url.pathname!=='/api/internal/site-roster-history')return false;
    if(!bridge.authorized(req))fail('无权访问',403);
    res.setHeader('Cache-Control','private, no-store');
    if(req.method!=='GET'){sendJson(res,405,{error:'请使用 GET 请求'},{Allow:'GET'});return true;}
    const keys=[...url.searchParams.keys()];
    if(keys.some(key=>!['sourceId','roundId','before','players'].includes(key)||url.searchParams.getAll(key).length!==1))fail('历史成绩查询参数无效',400);
    const reference=Object.fromEntries([...url.searchParams].filter(([key])=>['sourceId','roundId'].includes(key)));
    const encoded=url.searchParams.get('players');if(!encoded||encoded.length>10000)fail('分队玩家查询过大或为空',400);
    let input;try{input=JSON.parse(encoded);}catch{fail('分队玩家身份参数无效',400);}
    const data=rosterScoreHistory(leagues.stores,reference,input,{before:Number(url.searchParams.get('before')),clock});
    sendJson(res,200,data);return true;
  };
}
