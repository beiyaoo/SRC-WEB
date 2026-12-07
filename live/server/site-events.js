import { teamByName } from '../public/teams.js';
import bridge from './site-bridge.cjs';
import {FORMAT} from '../public/catalog.js';
import {rosterCheck,teamSize,participantLimit} from '../public/tournament.js';
import {fail,eventFields} from './validation.js';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {initializeRosterPublication} from './roster-publication.js';
const teamName=value=>{const team=teamByName(value);if(!team)throw Error('报名分队“'+value+'”没有对应的标准插件队伍，请调整报名分队后重试');return team.name;};
const locked=store=>!!store.event.mcSync||store.event.tournament.phase!=='setup';
function rosterPlayers(rows,tournament){if(!Array.isArray(rows)||rows.length>participantLimit(tournament))throw Error('报名站返回的名单不正确');const players=rows.map(p=>{if(!p||!/^([a-f0-9]{8}-){1}[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(p.id)||!/^[A-Za-z0-9_]{3,16}$/.test(p.name))throw Error('名单中缺少有效玩家 UUID 或 MC 名字，请在报名后台核对');return {id:p.id.toLowerCase(),name:p.name,team:teamName(p.team),score:0,online:false};});rosterCheck(players,false,teamSize(tournament));return players;}
export function createSiteEvents(leagues,{fetchSchedule=()=>bridge.request(process.env.SRC_MAIN_INTERNAL_URL,'/api/internal/site-events'),publishEvent=input=>bridge.request(process.env.SRC_MAIN_INTERNAL_URL,'/api/internal/site-events',input),fetchRoster=id=>bridge.request(process.env.SRC_REGISTRATION_INTERNAL_URL,'/api/internal/site-roster?sourceId='+encodeURIComponent(id)),fetchRounds=()=>bridge.request(process.env.SRC_REGISTRATION_INTERNAL_URL,'/api/internal/site-rounds'),fetchFinalized=id=>bridge.request(process.env.SRC_REGISTRATION_INTERNAL_URL,'/api/internal/site-finalized-roster?roundId='+encodeURIComponent(id))}={}){
 let busy,stopped=false,queue=Promise.resolve(),mergeBackedUp=false;const exclusive=work=>{const result=queue.then(work);queue=result.catch(()=>{});return result;};
 const identity=s=>String(s||'').normalize('NFKC').replace(/\s+/g,'').toLowerCase();
 const summary=store=>({name:store.event.name,startsAt:store.event.scheduledAt||'',opensAt:store.event.registration?.opensAt||'',closesAt:store.event.registration?.closesAt||'',registrationControl:store.event.registration?.control||'paused'});
const status={enabled:!!process.env.SRC_MAIN_INTERNAL_URL,lastSuccess:null,error:''};
 function save(store){initializeRosterPublication(store);store.applyIngest({players:[]});store.saveNow();leagues.reconcileActive();leagues.emit('events');}
 function applySchedule(value){const snapshot=bridge.validateSnapshot(value),seen=new Set();
  for(const store of leagues.stores.values()){const link=store.event.siteLink;if(link&&snapshot.redirects?.[link.sourceId]){link.sourceId=snapshot.redirects[link.sourceId];link.scheduleHash='';save(store);}}
  for(const event of snapshot.events){if(leagues.storage.db.prepare('SELECT 1 FROM metadata WHERE key=?').get('deleted-site-event:'+event.id))continue;seen.add(event.id);let store=[...leagues.stores.values()].find(s=>s.event.siteLink?.sourceId===event.id);
   if(!store){store=[...leagues.stores.values()].find(s=>!s.event.siteLink&&identity(s.event.name)===identity(event.name)&&(!s.event.scheduledAt||!event.startsAt||Date.parse(s.event.scheduledAt)===Date.parse(event.startsAt)));if(store){store.event.siteLink={sourceId:event.id,rosterMode:store.players.size?'manual':'registration',scheduleHash:'',missing:false};if(store.event.tournament.phase==='setup'){store.event.published=true;store.event.announcement=true;}}}
   if(!store){const created=leagues.create({name:event.name,scheduledAt:event.startsAt},{sourceId:event.id,rosterMode:'registration',scheduleHash:'',missing:false});store=leagues.get(created.id,true);store.event.published=true;store.event.announcement=true;}
   const link=store.event.siteLink,fingerprint=bridge.hash(event);
   if(link.scheduleHash!==fingerprint||link.missing){store.event.name=event.name;store.event.scheduledAt=event.startsAt?new Date(event.startsAt).toISOString():null;store.event.registration={opensAt:event.opensAt||'',closesAt:event.closesAt||'',control:event.registrationControl||'schedule'};Object.assign(link,{scheduleHash:fingerprint,scheduleValue:structuredClone(event),missing:false,scheduleAt:Date.now()});save(store);}
  }
  for(const store of leagues.stores.values()){const link=store.event.siteLink;if(link&&!seen.has(link.sourceId)&&!link.missing){link.missing=true;link.rosterError='主站已取消本届联动，自动更新已暂停；历史记录保留';save(store);}}
  for(const event of snapshot.events){
   const candidates=[...leagues.stores.values()].filter(s=>(!s.event.siteLink||s.event.siteLink.sourceId===event.id)&&((identity(s.event.name)===identity(event.name)&&(!s.event.scheduledAt||!event.startsAt||Date.parse(s.event.scheduledAt)===Date.parse(event.startsAt)))||(!s.players.size&&!s.event.siteLink&&!s.event.scheduledAt&&s.event.name==='SRC 冠军联赛 · S01')));
   candidates.sort((a,b)=>Number(locked(b))-Number(locked(a))||b.players.size-a.players.size||Number(!!b.event.siteLink)-Number(!!a.event.siteLink));
   const keep=candidates[0];if(!keep)continue;
   for(const extra of candidates.slice(1)){
    if(extra.players.size||locked(extra)||extra.event.tournament.rounds.length)continue;
    if(!mergeBackedUp){leagues.saveAll();leagues.storage.db.prepare('VACUUM INTO ?').run(path.join(leagues.storage.directory,'backup-before-event-merge-'+Date.now()+'.sqlite'));mergeBackedUp=true;}
    const oldLink=extra.event.siteLink;if(!keep.event.siteLink&&oldLink)keep.event.siteLink={...oldLink,rosterMode:keep.players.size?'manual':oldLink.rosterMode};
    delete extra.event.siteLink;try{leagues.remove(extra.event.id,extra.event.name);}catch(error){extra.event.siteLink=oldLink;throw error;}
    if(keep.event.siteLink)save(keep);
   }
  }
  const marker=leagues.storage.db.prepare("SELECT value FROM metadata WHERE key='site-next-id'").get()?.value;
  if(snapshot.nextId&&marker!==snapshot.nextId){const current=leagues.stores.get(leagues.activeId),target=[...leagues.stores.values()].find(s=>s.event.siteLink?.sourceId===snapshot.nextId);if(target&&(!current||(current.event.tournament?.phase==='setup'&&!current.event.mcSync)||['finished','archived'].includes(current.event.tournament?.phase))){leagues.activate(target.event.id);leagues.storage.db.prepare("INSERT INTO metadata VALUES('site-next-id',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(snapshot.nextId);}}
 }
 async function updateRoster(store){const id=store.event.id,link=store.event.siteLink;if(!link||link.missing||link.rosterMode!=='registration')return;
  if(locked(store)){if(link.rosterError!=='比赛已开始或已绑定 MC，自动名单已锁定'){link.rosterError='比赛已开始或已绑定 MC，自动名单已锁定';save(store);}return;}
  try{const data=await fetchRoster(link.sourceId);if(stopped)return;
    
   if(leagues.stores.get(id)!==store||store.event.siteLink!==link||link.rosterMode!=='registration'||link.missing||locked(store))return;
   if(!data.ready){const note=data.reason||'等待报名站名单';if(link.rosterError!==note){link.rosterError=note;save(store);}return;}
   const players=rosterPlayers(data.players,store.event.tournament),fingerprint=bridge.hash(players),changed=link.rosterHash!==fingerprint||link.registrationRoundId!==data.roundId||link.rosterError!==(data.reason||'');
   if(link.rosterHash!==fingerprint){store.applyIngest({mode:'set',replace:true,players});link.rosterHash=fingerprint;link.rosterAt=Date.now();}
   link.registrationRoundId=data.roundId;link.rosterError=data.reason||'';if(changed)save(store);
  }catch(error){if(!stopped&&leagues.stores.get(id)===store&&link.rosterMode==='registration'&&!locked(store)){if(link.rosterError!==error.message){link.rosterError=error.message;save(store);}}}
 }
 async function syncUnlocked(){
  const snapshot=await fetchSchedule();if(stopped)return;applySchedule(snapshot);
  if(status.enabled){
   for(const store of [...leagues.stores.values()].filter(s=>!s.event.siteLink&&s.event.format===snapshotFormat())){
    if(!store.players.size&&!store.event.scheduledAt&&['SRC 冠军联赛 · S01','SRC 演示联赛'].includes(store.event.name))continue;
    const {event}=await publishEvent({source:'live',localId:store.event.id,event:summary(store),adopt:true});
    if(leagues.stores.get(store.event.id)!==store)continue;
    store.event.siteLink={sourceId:event.id,rosterMode:store.players.size?'manual':'registration',scheduleHash:'',missing:false};save(store);
   }
   applySchedule(await fetchSchedule());
  }
  await Promise.all([...leagues.stores.values()].map(updateRoster));status.lastSuccess=Date.now();status.error='';return view();
 }
 function snapshotFormat(){return FORMAT;}
 async function sync(){if(busy)return busy;busy=exclusive(syncUnlocked).catch(error=>{status.error=error.message;throw error;}).finally(()=>{busy=null;});return busy;}
 async function createShared(input){return exclusive(async()=>{
  if(!status.enabled)return leagues.create(input);
  const fields=eventFields(input,true);if((fields.round||0)>(fields.totalRounds??8))fail('当前局数不能超过总局数');
  const {event}=await publishEvent({source:'live',localId:randomUUID(),create:true,event:{name:fields.name,startsAt:fields.scheduledAt||'',registrationControl:'paused'}});
  leagues.storage.db.prepare('DELETE FROM metadata WHERE key=?').run('deleted-site-event:'+event.id);
  let store=[...leagues.stores.values()].find(s=>s.event.siteLink?.sourceId===event.id);
  if(!store){const created=leagues.create(fields,{sourceId:event.id,rosterMode:fields.status==='ended'?'manual':'registration',scheduleHash:'',missing:false});store=leagues.get(created.id,true);store.event.published=true;store.event.announcement=true;save(store);}
  applySchedule(await fetchSchedule());return store.event;
 });}
 async function updateShared(id,input){return exclusive(async()=>{
  const fields=leagues.validateUpdate(id,input),store=leagues.get(id,true),link=store.event.siteLink;
  if(status.enabled&&link){
   const patch={};if(fields.name!==undefined&&fields.name!==store.event.name)patch.name=fields.name;if(fields.scheduledAt!==undefined&&fields.scheduledAt!==store.event.scheduledAt)patch.startsAt=fields.scheduledAt||'';
   if(Object.keys(patch).length){const {event}=await publishEvent({source:'live',localId:id,id:link.sourceId,event:patch,expected:input.siteExpected||link.scheduleValue});if(leagues.stores.get(id)!==store)fail('赛事已删除，请刷新',409);link.scheduleValue=event;link.scheduleHash=bridge.hash(event);input={...input,name:event.name,scheduledAt:event.startsAt||null};store.event.registration={opensAt:event.opensAt||'',closesAt:event.closesAt||'',control:event.registrationControl};}
  }
  return leagues.update(id,input);
 });}
 async function mode(id,input){const store=leagues.get(id,true);if(locked(store))fail('比赛开始或绑定 MC 后不能切换名单来源',409);if(!['manual','registration'].includes(input.mode))fail('名单来源无效');if(!store.event.siteLink){if(input.mode==='registration')fail('本届尚未关联主站活动，请在主站新增并开启三站联动');return store.event;}
  if(input.mode==='registration'&&store.players.size&&input.confirm!==true)fail('切换自动名单会替换当前选手，请先确认',409);
  store.event.siteLink.rosterMode=input.mode;store.event.siteLink.rosterHash='';store.event.siteLink.rosterError='';save(store);if(input.mode==='registration')await updateRoster(store);return store.event;
 }
 async function registrationPreview(roundId,eventId){
  const tournament=eventId?leagues.get(eventId,true).event.tournament:undefined;
  if(typeof roundId!=='string'||!roundId||roundId.length>100)fail('请选择报名届次');
  const data=await fetchFinalized(roundId);
  if(!data.ready)fail(data.reason||'请先在报名后台保存并确认分队名单',409);
  const players=rosterPlayers(data.players,tournament);if(!players.length)fail('本届没有可导入的正式成员；替补、已退出和逾期邀请不会导入',409);
  return {...data,players,revision:bridge.hash({roundId:data.roundId,revision:data.revision,players})};
 }
 async function importRegistration(id,input){
  const store=leagues.get(id,true);if(locked(store))fail('比赛开始或绑定 MC 后不能导入报名名单',409);
  if(input.confirm!==true)fail('请先预览并确认替换名单',409);
  const version=store.version,preview=await registrationPreview(input.roundId,id);
  if(leagues.stores.get(id)!==store||locked(store)||version!==store.version)fail('赛事已更新，请重新预览后导入',409);
  if(preview.revision!==input.revision)fail('报名名单已变更，请重新预览后导入',409);
  const previous=structuredClone(store.event);
  initializeRosterPublication(store, {newEvent: true});
  if(store.event.siteLink)store.event.siteLink={...store.event.siteLink,rosterMode:'manual',rosterError:''};
  store.event.registrationImport={roundId:preview.roundId,title:preview.title,revision:preview.revision,importedAt:Date.now(),players:preview.players.length};
  try{store.applyIngest({mode:'set',replace:true,players:preview.players});store.saveNow();}
  catch(error){store.event=previous;throw error;}
  leagues.emit('events');return store.event;
 }
 function guardRoster(store){if(store.event.siteLink?.rosterMode==='registration')fail('本届名单由报名站自动更新；请先切换为手动名单再编辑',409);}
 function guardSchedule(){}
 function view(){return {...status,items:[...leagues.stores.values()].filter(s=>s.event.siteLink).map(s=>({id:s.event.id,name:s.event.name,players:s.players.size,...s.event.siteLink}))};}
 return {stop(){stopped=true;},sync,createShared,updateShared,applySchedule,updateRoster,mode,guardRoster,guardSchedule,view,registrationRounds:fetchRounds,registrationPreview,importRegistration};
}
