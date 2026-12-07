import { createHash } from 'node:crypto';
import { FORMAT, TEAMS, FINAL, gameById } from '../public/catalog.js';
import { newTournament, rosterCheck, teamSize, participantLimit } from '../public/tournament.js';
import { fail } from './validation.js';
import {validateRoundBreakdown} from './round-breakdown.js';

export const TEAM_IDS = ['red','orange','yellow','green','cyan','blue','purple','pink'];
const token = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
function demand(ok, message, status = 400) { if (!ok) fail(message, status); }
function integer(value, max = 1e12) { demand(Number.isSafeInteger(value) && value >= 0 && value <= max, '同步数值超出范围'); return value; }
function roster(store, requirePlayers = false) {
  const players = [...store.players.values()]; rosterCheck(players,false,teamSize(store.event.tournament)); demand(!requirePlayers || players.length>0,'请先添加至少一位选手');
  return players.map(p => {
    demand(uuid(p.id), 'MC 同步名单必须使用带连字符的 Java UUID；请重新导入 UUID 名单');
    demand(/^[A-Za-z0-9_]{3,16}$/.test(p.name), 'MC 同步请填写有效的 Java 玩家名字');
    const teamId = TEAM_IDS[TEAMS.findIndex(t => t.name === p.team)];
    demand(teamId, 'MC 同步请使用八支标准颜色队伍');
    return { id:p.id, name:p.name, teamId };
  });
}
export function bindSync(store, body) {
  demand(store.event.format === FORMAT && store.event.tournament.phase === 'setup', '只允许绑定尚未开赛的赛事');
  demand(!store.event.mcSync, '赛事已绑定；重赛请新建赛事，不能重置已有版本',409);
  demand(token(body.serverId) && token(body.runId), 'serverId 与 runId 须为 1–80 位字母、数字、短横线或下划线');
  roster(store,true);
  store.event.mcSync = {serverId:body.serverId,runId:body.runId,sequence:0,receivedAt:null};
  store.event.tournament.authority = 'minecraft';
  store.applyIngest({players:[]});
  return store.event.mcSync;
}
export function syncConfig(store, serverId, runId) {
  const binding = store.event.mcSync;
  demand(binding && binding.serverId === serverId && binding.runId === runId, '同步赛事或服务器绑定不匹配',409);
  return {eventId:store.event.id,...binding,teamSize:teamSize(store.event.tournament),teamCount:8,players:roster(store)};
}
function commandRoster(value, tournament) {
  const size=teamSize(tournament),limit=participantLimit(tournament);
  demand(Array.isArray(value) && value.length<=limit,`MC 名单最多 ${limit} 位选手`);
  const names=new Set(),ids=new Set(),counts=new Map();
  return value.map(p=>{
    demand(p&&uuid(p.id)&&p.id===p.id.toLowerCase()&&typeof p.name==='string'&&/^[A-Za-z0-9_]{3,16}$/.test(p.name)&&TEAM_IDS.includes(p.teamId),'MC 名单须包含有效的 UUID、Java 名字和标准队伍');
    demand(!ids.has(p.id)&&!names.has(p.name.toLowerCase()),'MC 名单有重复选手');ids.add(p.id);names.add(p.name.toLowerCase());
    const count=(counts.get(p.teamId)||0)+1;counts.set(p.teamId,count);demand(count<=size,`MC 名单每队最多 ${size} 位选手`);
    return {id:p.id,name:p.name,teamId:p.teamId};
  });
}
export function receiveSync(store, body) {
  demand(!store.event.tournament?.manualResult, '本届已由管理员结束，手动结果已锁定', 409);
  const binding=syncConfig(store,body.serverId,body.runId);
  const sequence=integer(body.sequence,Number.MAX_SAFE_INTEGER);
  demand(sequence > 0,'sequence 必须大于零');
  const digest=createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const db=store.storage.db;
  const prior=db.prepare('SELECT digest FROM sync_receipts WHERE event_id=? AND run_id=? AND sequence=?').get(store.event.id,body.runId,sequence);
  if(prior) { demand(prior.digest===digest,'同一版本携带了不同内容',409); return {duplicate:true,sequence}; }
  demand(sequence > binding.sequence,'已拒绝过期快照',409);
  demand(body.schemaVersion===1,'不支持的 MC 同步协议版本');
  const generation=integer(body.resetGeneration??0,Number.MAX_SAFE_INTEGER),previousGeneration=binding.resetGeneration??0;
  const resetting=generation===previousGeneration+1;
  demand(generation===previousGeneration||resetting,'已拒绝旧比赛或跳跃重置版本',409);
  demand(!resetting || (body.resetReason==='hc-reset-total-all'&&body.phase==='setup'&&Array.isArray(body.rounds)&&body.rounds.length===0&&!body.final&&!body.paused&&body.clockRunning===false&&(body.remainingSeconds??0)===0),'重置须为明确的清分命令和空比赛快照',409);
  demand(resetting || body.resetReason===undefined,'重复重置须使用原始版本重试',409);
  const dynamicRoster=body.roster!==undefined;
  const members=dynamicRoster?commandRoster(body.roster,store.event.tournament):binding.players;
  demand(!dynamicRoster||body.rosterSync?.authority==='minecraft','服内名单变更必须带 MC 管理回执');
  const supplied=body.players;
  demand(Array.isArray(supplied) && supplied.length===members.length,'同步必须包含当前名单中的全部选手');
  const ids=new Set(members.map(p=>p.id));
  demand(new Set(supplied.map(p=>p.id)).size===members.length && supplied.every(p=>ids.has(p.id)&&typeof p.online==='boolean'),'同步选手不匹配');
  let rosterSync;
  if(body.rosterSync!==undefined){
    demand(body.rosterSync?.authority===(dynamicRoster?'minecraft':'live')&&body.rosterSync.applied===true&&body.rosterSync.players===members.length,'名单同步回执无效');
    rosterSync={authority:dynamicRoster?'minecraft':'live',applied:true,players:members.length,online:supplied.filter(p=>p.online).length};
  }
  const teamName=id=> {const index=TEAM_IDS.indexOf(id); demand(index>=0,'未知队伍 ID');return TEAMS[index].name;};
  const current=store.event.tournament;
  const next=newTournament(teamSize(current)); next.games=current.games; next.authority='minecraft';
  const phases=['setup','voting','preparing','playing','between','qualification','final-ready','final','overtime','finished'];
  demand(phases.includes(body.phase),'未知比赛阶段');next.phase=body.phase;
  demand(Array.isArray(body.rounds)&&body.rounds.length<=8,'轮次数量无效');
  const seenGames=new Set();
  next.rounds=body.rounds.map((r,index)=>{
    const game=gameById(r.gameId,next);
    demand(game && game.id!==FINAL.id && !seenGames.has(game.id),'未知或重复常规游戏');seenGames.add(game.id);
    demand(r.number===index+1 && [1,1.5,2,2.5,3].includes(r.multiplier) && typeof r.complete==='boolean','局号或倍率无效');
    demand(index===body.rounds.length-1 || r.complete,'前序比赛尚未结算');
    demand(Array.isArray(r.players)&&r.players.length<=1000&&new Set(r.players.map(p=>p.id)).size===r.players.length,'单局个人成绩无效');
    const scoreIds=new Set(r.players.map(p=>p.id));
    demand([...ids].every(id=>scoreIds.has(id))&&r.players.every(p=>dynamicRoster?uuid(p.id):ids.has(p.id)),'单局个人成绩不完整');
    demand(dynamicRoster||r.players.length===members.length,'单局个人成绩不完整');
    if(!resetting&&current.rounds[index])demand(Object.keys(current.rounds[index].scores).every(id=>scoreIds.has(id)),'不能删除历史选手的单局成绩',409);
    demand(Array.isArray(r.teams)&&r.teams.length===8&&new Set(r.teams.map(t=>t.id)).size===8,'单局队伍成绩不完整');
    const result={number:r.number,gameId:game.id,name:game.name,logo:game.logo,multiplier:r.multiplier,complete:r.complete,startedAt:integer(r.startedAt,Number.MAX_SAFE_INTEGER),completedAt:r.complete?integer(r.completedAt,Number.MAX_SAFE_INTEGER):null,
      scores:Object.fromEntries(r.players.map(p=>[p.id,integer(p.rawScore,1e9)])),
      teamScores:Object.fromEntries(r.teams.map(t=>[teamName(t.id),{rawScore:integer(t.rawScore,1e9),score:integer(t.score),source:'reported'}]))};
    if(r.subRounds!==undefined)result.subRounds=validateRoundBreakdown(result,r.subRounds,{teamKey:'id'});
    else if(!resetting&&current.rounds[index]?.gameId===game.id&&Object.hasOwn(current.rounds[index],'subRounds'))result.subRounds=structuredClone(current.rounds[index].subRounds);
    return result;
  });
  if(body.upcomingGame!==undefined){
    const preview=body.upcomingGame,game=gameById(preview?.gameId,next);
    demand(['voting','preparing'].includes(next.phase)&&game&&game.id!==FINAL.id&&!seenGames.has(game.id),'预告游戏或阶段无效');
    demand(next.rounds.length<8&&next.rounds.every(r=>r.complete)&&preview.number===next.rounds.length+1,'预告游戏局号无效');
    next.upcomingGame={number:preview.number,gameId:game.id};
  }
  demand(next.phase!=='preparing'||next.upcomingGame,'准备阶段缺少游戏');
   
  demand(resetting || next.rounds.length>=current.rounds.length,'不能移除已存在的轮次',409);
  for(let i=0;!resetting&&i<current.rounds.length;i++) {
    demand(next.rounds[i].gameId===current.rounds[i].gameId,'轮次游戏发生变化，请新建重赛赛事',409);
    demand(!current.rounds[i].complete || next.rounds[i].complete,'不能撤回已结算轮次',409);
  }
  const now=Date.now(), seconds=integer(body.remainingSeconds ?? 0,86400);
  next.remoteClock={seconds,receivedAt:now,label:typeof body.clockLabel==='string'?body.clockLabel.slice(0,80):'',running:body.clockRunning===true};
  if(body.paused===true) {
    const startedAt=!resetting&&current.pause?.id==='mc-pause'&&Number.isFinite(current.pause.startedAt)&&current.pause.startedAt>0 ? current.pause.startedAt : now;
    next.pause={id:'mc-pause',startedAt,reason:'游戏服务器暂停'};
  }
  if(next.phase==='voting') next.voting={round:next.rounds.length+1,endsAt:now+seconds*1000};
  if(next.phase==='between') next.rest={afterRound:next.rounds.length,endsAt:now+seconds*1000};
  if(['final-ready','final','overtime','finished'].includes(next.phase)) {
    demand(body.final && Array.isArray(body.final.teams)&&body.final.teams.length===2&&body.final.teams[0]!==body.final.teams[1],'决赛队伍无效');
    next.final.teams=body.final.teams.map(teamName);
    next.final.goals=Object.fromEntries(body.final.teams.map(id=>[teamName(id),integer(body.final.goals?.[id],1000)]));
    next.final.durationSeconds=integer(body.final.durationSeconds,86400);
    next.final.endsAt=now+seconds*1000;
    if(next.phase==='finished') {
      demand(body.final.teams.includes(body.final.winner),'缺少游戏端确认的冠军');
      const finishedAt=integer(body.final.finishedAt,Number.MAX_SAFE_INTEGER);
      next.final.winner=teamName(body.final.winner);
      next.final.finishedAt=!resetting&&current.phase==='finished' ? current.final?.finishedAt??null : finishedAt;
    }
  }
  demand(resetting || current.phase!=='finished' || next.phase==='finished','已结束赛事不能重新开赛',409);
  next.log=resetting?[]:current.log || [];
  const oldVersion=store.version;
  let patch;
  try {
    store.storage.transaction(()=>{
      store.deferredUpdates=[];
      if(resetting){
        store.storage.write(store.dataFile+'.before-mc-reset-'+generation,store.storage.read(store.dataFile));
        store.event.startedAt=null;
        for(const player of store.players.values())Object.assign(player,{score:0,hist:[],stats:{},lastDelta:0,lastChangeAt:null,prevRank:1,rank:1});
        store._lastRanks=new Map([...store.players.keys()].map(id=>[id,1]));
      }
      store.event.tournament=next;store.event.round=next.rounds.length;
      store.event.currentGame=gameById(['final-ready','final','overtime','finished'].includes(next.phase)?FINAL.id:next.upcomingGame?.gameId||next.rounds.at(-1)?.gameId,next)?.name||'';
      store.event.status=next.phase==='finished'?'ended':next.phase==='setup'?'upcoming':'live';
      store.event.mcSync={serverId:body.serverId,runId:body.runId,sequence,receivedAt:now,resetGeneration:generation,...(rosterSync?{rosterSync}:{} )};
      const presence=new Map(supplied.map(p=>[p.id,p.online]));
      store.applyIngest(dynamicRoster
        ? {replace:true,players:members.map(p=>({id:p.id,name:p.name,team:teamName(p.teamId),online:presence.get(p.id)}))}
        : {players:supplied.map(p=>({id:p.id,online:p.online}))});
      db.prepare('INSERT INTO sync_receipts VALUES(?,?,?,?,?)').run(store.event.id,body.runId,sequence,digest,now);
      patch=store.deferredUpdates.at(-1);
    });
  } catch(error) {store.load();store._dirty=false;throw error;}
  finally {store.deferredUpdates=null;}
  if(patch) store.emit('update',patch);
  return {sequence,version:store.version,previousVersion:oldVersion};
}
