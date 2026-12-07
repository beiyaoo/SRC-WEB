import bridge from './site-bridge.cjs';
import {HttpError,validateSchema} from './validation.mjs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
export function createSiteEvents(db,rounds,{fetchSchedule=()=>bridge.request(process.env.SRC_MAIN_INTERNAL_URL,'/api/internal/site-events'),publishEvent=input=>bridge.request(process.env.SRC_MAIN_INTERNAL_URL,'/api/internal/site-events',input),dataDir=null}={}){
 db.exec(`CREATE TABLE IF NOT EXISTS site_event_links(source_id TEXT PRIMARY KEY,round_id TEXT NOT NULL UNIQUE REFERENCES rounds(id),schedule_hash TEXT NOT NULL DEFAULT '',missing INTEGER NOT NULL DEFAULT 0,synced_at INTEGER);`);
 if(!db.prepare('PRAGMA table_info(site_event_links)').all().some(c=>c.name==='event_json'))db.exec("ALTER TABLE site_event_links ADD COLUMN event_json TEXT NOT NULL DEFAULT '{}'");
 let queue=Promise.resolve(),mergeBackedUp=false;
 const exclusive=work=>{const result=queue.then(work);queue=result.catch(()=>{});return result;};
 const identity=s=>String(s||'').normalize('NFKC').replace(/\s+/g,'').toLowerCase();
 const iso=value=>value?new Date(value+':00+08:00').toISOString():'';
 const summary=form=>({name:form.settings.title,startsAt:iso(form.settings.events[0]?.date),opensAt:iso(form.settings.registrationStart),closesAt:iso(form.settings.registrationDeadline),registrationControl:form.settings.registrationControl|| (form.settings.open?'schedule':'paused')});
 const status={enabled:!!process.env.SRC_MAIN_INTERNAL_URL,lastSuccess:null,error:''};let inFlight,stopped=false;
 const get=roundId=>db.prepare('SELECT * FROM site_event_links WHERE round_id=?').get(roundId);
 function apply(value){const snapshot=bridge.validateSnapshot(value),seen=new Set();
  reconcileEmpty(snapshot);
  for(const event of snapshot.events){seen.add(event.id);if(db.prepare('SELECT 1 FROM deleted_site_events WHERE source_id=?').get(event.id))continue;const fingerprint=bridge.hash(event);let linked=db.prepare('SELECT * FROM site_event_links WHERE source_id=?').get(event.id);
   if(linked?.schedule_hash===fingerprint&&!linked.missing)continue;
   db.exec('BEGIN IMMEDIATE');try{
    if(!linked){const match=rounds.list().filter(r=>!get(r.id)&&identity(r.title)===identity(event.name)&&(!r.settings.events[0]?.date||!event.startsAt||iso(r.settings.events[0].date)===new Date(event.startsAt).toISOString())).sort((a,b)=>b.total-a.total)[0];const id=match?.id||rounds.create(event.name);db.prepare('INSERT INTO site_event_links(source_id,round_id) VALUES(?,?)').run(event.id,id);linked=get(id);}
    const form=rounds.form(linked.round_id),closed=!!db.prepare('SELECT 1 FROM offers o JOIN submissions s ON s.id=o.submission_id WHERE s.round_id=? LIMIT 1').get(linked.round_id);
    form.settings={...form.settings,title:event.name,registrationStart:bridge.beijing(event.opensAt),registrationDeadline:bridge.beijing(event.closesAt),registrationControl:event.registrationControl||form.settings.registrationControl||'schedule',open:!!event.startsAt&&!closed && (event.registrationControl||form.settings.registrationControl||'schedule')==='schedule',events:event.startsAt?[{name:event.name,subtitle:'',date:bridge.beijing(event.startsAt)}]:[]};
    rounds.save(linked.round_id,form);
    db.prepare('UPDATE site_event_links SET schedule_hash=?,missing=0,synced_at=?,event_json=? WHERE source_id=?').run(fingerprint,Date.now(),JSON.stringify(event),event.id);
    db.exec('COMMIT');
   }catch(error){db.exec('ROLLBACK');throw error;}
  }
  for(const linked of db.prepare('SELECT * FROM site_event_links WHERE missing=0').all())if(!seen.has(linked.source_id)){
   db.exec('BEGIN IMMEDIATE');try{const form=rounds.form(linked.round_id);form.settings.open=false;rounds.save(linked.round_id,form);db.prepare('UPDATE site_event_links SET missing=1,synced_at=? WHERE source_id=?').run(Date.now(),linked.source_id);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
  }
  status.lastSuccess=Date.now();status.error='';return view();
 }
 function reconcileEmpty(snapshot){
  for(const event of snapshot.events){
   const candidates=rounds.list().filter(r=>{const link=get(r.id);return (!link||link.source_id===event.id||snapshot.redirects?.[link.source_id]===event.id)&&((identity(r.title)===identity(event.name)&&(!r.settings.events[0]?.date||!event.startsAt||iso(r.settings.events[0].date)===new Date(event.startsAt).toISOString()))||(r.title==='SRC B7 / SRC 4 报名问卷'&&!r.total));});
   candidates.sort((a,b)=>b.total-a.total||Number(!!get(b.id))-Number(!!get(a.id)));
   const keep=candidates[0];if(!keep)continue;
   for(const extra of candidates.slice(1)){
    if(db.prepare('SELECT 1 FROM submissions WHERE round_id=? LIMIT 1').get(extra.id))continue;
    if(extra.title!=='SRC B7 / SRC 4 报名问卷'&&JSON.stringify(rounds.form(extra.id).questions)!==JSON.stringify(rounds.form(keep.id).questions))continue;
    if(!dataDir)continue;
    if(!mergeBackedUp){db.prepare('VACUUM INTO ?').run(path.join(dataDir,'backup-before-event-merge-'+Date.now()+'.sqlite'));mergeBackedUp=true;}
    db.exec('BEGIN IMMEDIATE');try{
     const oldLink=get(extra.id);db.prepare('DELETE FROM site_event_links WHERE round_id=?').run(extra.id);
     if(oldLink&&!get(keep.id))db.prepare('INSERT INTO site_event_links(source_id,round_id) VALUES(?,?)').run(oldLink.source_id,keep.id);
     for(const table of ['round_rosters','invitation_previews','offer_audit'])db.prepare(`DELETE FROM ${table} WHERE round_id=?`).run(extra.id);
     db.prepare("UPDATE app_meta SET value=? WHERE key='current_round_id' AND value=?").run(keep.id,extra.id);
     db.prepare('DELETE FROM rounds WHERE id=?').run(extra.id);db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
   }
  }
  for(const [oldId,newId] of Object.entries(snapshot.redirects||{})){
   const row=db.prepare('SELECT * FROM site_event_links WHERE source_id=?').get(oldId);
   if(row&&!db.prepare('SELECT 1 FROM site_event_links WHERE source_id=?').get(newId))db.prepare("UPDATE site_event_links SET source_id=?,schedule_hash='' WHERE source_id=?").run(newId,oldId);
  }
 }
 async function syncUnlocked(){
  const snapshot=await fetchSchedule();if(stopped)return;apply(snapshot);
  if(status.enabled){
   for(const row of rounds.list().filter(r=>!get(r.id))){
    if(row.title==='SRC B7 / SRC 4 报名问卷'&&!row.total)continue;
    const {event}=await publishEvent({source:'registration',localId:row.id,event:summary(rounds.form(row.id)),adopt:true});
    if(!db.prepare('SELECT 1 FROM site_event_links WHERE source_id=?').get(event.id))db.prepare('INSERT INTO site_event_links(source_id,round_id) VALUES(?,?)').run(event.id,row.id);
   }
   apply(await fetchSchedule());
  }
  return view();
 }
 async function sync(){if(inFlight)return inFlight;inFlight=exclusive(syncUnlocked).catch(error=>{status.error=error.message;throw error;}).finally(()=>{inFlight=null;});return inFlight;}
 function guardSave(){}
 async function createShared(title,sourceId){return exclusive(async()=>{
  if(!status.enabled)return rounds.create(title,sourceId);
  if(sourceId)rounds.get(sourceId);
  const {event}=await publishEvent({source:'registration',localId:randomUUID(),create:true,event:{name:title,registrationControl:'paused'}});
  db.prepare('DELETE FROM deleted_site_events WHERE source_id=?').run(event.id);
  let id=db.prepare('SELECT round_id FROM site_event_links WHERE source_id=?').get(event.id)?.round_id;
  if(!id){id=rounds.create(title,sourceId);db.prepare('INSERT INTO site_event_links(source_id,round_id) VALUES(?,?)').run(event.id,id);}
  apply(await fetchSchedule());return id;
 });}
 async function saveUnlocked(id,input){
  const old=rounds.form(id);if(old.revision!==input.revision)throw new HttpError(409,'本届问卷已在其他窗口修改，请刷新');
  validateSchema(input);if(status.enabled&&input.settings.events.length>1)throw new HttpError(400,'每届只能设置一场赛事，请将不同届次分别创建');
  const before=summary(old),after=summary(input),patch=Object.fromEntries(Object.entries(after).filter(([key,value])=>value!==before[key]));
  if(status.enabled&&Object.keys(patch).length){
   const link=get(id);if(!link)throw new HttpError(409,'本届赛事正在关联其他网站，请稍后刷新');
   const expected=JSON.parse(link.event_json||'{}');
   const {event}=await publishEvent({source:'registration',localId:id,id:link.source_id,event:patch,expected});
   input={...input,settings:{...input.settings,title:event.name,registrationStart:bridge.beijing(event.opensAt),registrationDeadline:bridge.beijing(event.closesAt),registrationControl:event.registrationControl,open:!!event.startsAt&&event.registrationControl==='schedule',events:event.startsAt?[{name:event.name,subtitle:input.settings.events[0]?.subtitle||'',date:bridge.beijing(event.startsAt)}]:[]}};
   db.prepare('UPDATE site_event_links SET event_json=?,schedule_hash=? WHERE round_id=?').run(JSON.stringify(event),bridge.hash(event),id);
  }
  return rounds.save(id,input);
 }
 const saveShared=(id,input)=>exclusive(()=>saveUnlocked(id,input));
 const controlShared=(id,input)=>exclusive(()=>saveUnlocked(id,rounds.control(id,input,true)));
 const removeLocal=(id,input)=>exclusive(()=>rounds.remove(id,input));
 function rosterNames(roundId,rows){
  const round=rounds.get(roundId),date=rounds.form(roundId).settings.events[0]?.date;
  // Past/archived imports keep the submitted name. Live refreshes ongoing names by UUID itself.
  const current=!round.archived_at&&(date?Date.parse(iso(date))>Date.now():round.id===rounds.current()?.id||!round.opened_at);
  return rows.map(({account_name,...row})=>({...row,name:current&&/^[A-Za-z0-9_]{3,16}$/.test(account_name||'')?account_name:row.name}));
 }
 function roster(sourceId){const linked=db.prepare('SELECT * FROM site_event_links WHERE source_id=?').get(sourceId);if(!linked||linked.missing)return {ready:false,reason:'等待主站活动同步到报名站',players:[]};
  const meta=db.prepare('SELECT * FROM round_rosters WHERE round_id=?').get(linked.round_id);
  if(!meta||meta.confirmed_version!==meta.version)return {ready:false,roundId:linked.round_id,reason:'报名后台尚未确认最新分队名单',players:[]};
  const rows=rosterNames(linked.round_id,db.prepare("SELECT s.player_uuid id,s.player name,p.name account_name,r.team FROM submissions s JOIN roster r ON r.submission_id=s.id JOIN offers o ON o.submission_id=s.id AND o.active=1 LEFT JOIN players p ON replace(lower(p.uuid),'-','')=replace(lower(s.player_uuid),'-','') AND p.verification='email' WHERE s.round_id=? AND s.is_debug=0 AND r.role='member' AND o.role='member' AND o.state='confirmed' ORDER BY s.player_uuid,s.id").all(linked.round_id));
  return {ready:true,roundId:linked.round_id,players:rows,revision:bridge.hash(rows),reason:rows.length?'':'等待正式成员确认参赛邀请'};
 }
 function finalizedRoster(roundId){
  const round=rounds.get(roundId),meta=db.prepare('SELECT * FROM round_rosters WHERE round_id=?').get(round.id);
  if(!meta||meta.confirmed_version!==meta.version)return {ready:false,roundId:round.id,title:round.title,reason:'请先在报名后台保存并确认最新分队名单',players:[]};
  const rows=rosterNames(round.id,db.prepare("SELECT s.player_uuid id,s.player name,p.name account_name,r.team,o.state offerState FROM submissions s JOIN roster r ON r.submission_id=s.id LEFT JOIN offers o ON o.submission_id=s.id AND o.active=1 LEFT JOIN players p ON replace(lower(p.uuid),'-','')=replace(lower(s.player_uuid),'-','') AND p.verification='email' WHERE s.round_id=? AND s.is_debug=0 AND r.role='member' AND ((o.id IS NULL AND NOT EXISTS(SELECT 1 FROM offers old WHERE old.submission_id=s.id AND old.kind='direct')) OR (o.role='member' AND o.state NOT IN ('expired','cancelled','declined') AND (o.state='confirmed' OR o.deadline IS NULL OR o.deadline>?))) ORDER BY s.player_uuid,s.id").all(round.id,Date.now()));
  return {ready:true,roundId:round.id,title:round.title,players:rows,revision:bridge.hash({version:meta.version,rows}),reason:'管理员已确认的正式成员；导入不会替玩家确认邀请或发送邮件'};
 }
 function registrationRounds(){return {rounds:db.prepare('SELECT id,title FROM rounds ORDER BY created_at DESC,id').all().map(round=>{const data=finalizedRoster(round.id);return {...round,ready:data.ready,players:data.players.length,reason:data.reason};})};}
 function teamTemplateRosters(){
  // Poster imports show the saved assignments, including drafts. Reading this feed must
  // never expire invitations, confirm a roster, send mail, or update signup records.
  const editions=db.prepare("SELECT r.id,r.title,m.version,m.confirmed_version FROM rounds r LEFT JOIN round_rosters m ON m.round_id=r.id LEFT JOIN site_event_links l ON l.round_id=r.id WHERE coalesce(l.missing,0)=0 ORDER BY r.created_at DESC,r.id LIMIT 50").all();
  const assigned=db.prepare("SELECT s.player_uuid id,s.player name,p.name account_name,r.team,r.role FROM submissions s JOIN roster r ON r.submission_id=s.id LEFT JOIN players p ON replace(lower(p.uuid),'-','')=replace(lower(s.player_uuid),'-','') AND p.verification='email' WHERE s.round_id=? AND s.is_debug=0 AND r.role IN ('member','substitute') AND (r.role='substitute' OR trim(r.team)<>'') ORDER BY s.created_at,s.id LIMIT 512");
  return {rounds:editions.map(round=>({
   id:round.id,name:round.title,status:round.version!=null&&round.confirmed_version===round.version?'confirmed':'draft',
   players:rosterNames(round.id,assigned.all(round.id)).flatMap(row=>{
    if(typeof row.name!=='string'||!/^[A-Za-z0-9_]{1,16}$/.test(row.name))return [];
    const compact=String(row.id||'').replaceAll('-','').toLowerCase(),uuid=/^[a-f0-9]{32}$/.test(compact)?compact.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5'):'';
    return [{name:row.name,...(uuid?{uuid}:{}),team:row.role==='substitute'?'':String(row.team).trim().slice(0,80),role:row.role}];
   }),
  }))};
 }
 function streamRoster(input={}){
  const keys=Object.keys(input);
  if(keys.length!==1||!['sourceId','roundId'].includes(keys[0])||typeof input[keys[0]]!=='string'||!input[keys[0]]||input[keys[0]].length>100)throw new HttpError(400,'请选择唯一的本届活动编号或报名届次');
  const link=input.sourceId?db.prepare('SELECT * FROM site_event_links WHERE source_id=?').get(input.sourceId):get(input.roundId);
  const roundId=input.roundId||link?.round_id;
  const base={sourceId:link?.source_id||input.sourceId||null,roundId:roundId||null,players:[]};
  if((input.sourceId&&!link)||link?.missing)return {...base,ready:false,reason:'本届活动尚未关联或已取消'};
  const round=rounds.get(roundId),meta=db.prepare('SELECT * FROM round_rosters WHERE round_id=?').get(round.id);
  if(!meta||meta.confirmed_version!==meta.version)return {...base,ready:false,reason:'请先在报名后台保存并确认本届名单'};
  const rows=rosterNames(round.id,db.prepare("SELECT s.player_uuid id,s.player name,p.name account_name,r.team,r.role FROM submissions s JOIN roster r ON r.submission_id=s.id LEFT JOIN offers o ON o.submission_id=s.id AND o.active=1 LEFT JOIN players p ON replace(lower(p.uuid),'-','')=replace(lower(s.player_uuid),'-','') AND p.verification='email' WHERE s.round_id=? AND s.is_debug=0 AND s.player_uuid IS NOT NULL AND r.role IN ('member','substitute') AND ((o.id IS NULL AND NOT EXISTS(SELECT 1 FROM offers old WHERE old.submission_id=s.id AND (old.kind='direct' OR old.state IN ('expired','cancelled','declined')))) OR (o.role=r.role AND o.state='confirmed')) ORDER BY s.player_uuid,s.id").all(round.id));
  return {...base,ready:true,players:rows,revision:bridge.hash({version:meta.version,rows}),reason:'已确认本届资格的正式选手及替补；无邀请记录时使用已确认名单'};
 }
 // Registration counts come from submitted forms, independently of roster approval.
 function view(){return {...status,items:db.prepare('SELECT l.*,r.title,(SELECT COUNT(*) FROM submissions s WHERE s.round_id=l.round_id AND s.is_debug=0) AS registration_count FROM site_event_links l JOIN rounds r ON r.id=l.round_id').all()};}
 return {stop(){stopped=true;},sync,apply,get,guardSave,createShared,saveShared,controlShared,removeLocal,roster,view,finalizedRoster,registrationRounds,teamTemplateRosters,streamRoster};
}
