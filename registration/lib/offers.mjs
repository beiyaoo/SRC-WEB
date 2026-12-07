import { TEAMS } from '../public/teams.js';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {HttpError,validateAnswers} from './validation.mjs';
import {registrationState} from '../public/registration-time.js';
import {resolveQuestions} from '../public/question-flow.js';
import {createProfileLookup} from './players.mjs';
import {mailFailureCode,mailFailureInfo} from '../public/mail-failures.js';
const digest=v=>createHash('sha256').update(v).digest('hex');
const HOUR=3600000;
const emailValid=v=>/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/i.test(v||'');
export function createOffers(db,rounds,mailer,{clock=Date.now,lookup=createProfileLookup()}={}) {
  db.exec(`CREATE TABLE IF NOT EXISTS round_rosters(round_id TEXT PRIMARY KEY REFERENCES rounds(id),version INTEGER NOT NULL DEFAULT 0,confirmed_version INTEGER NOT NULL DEFAULT -1,published_at INTEGER);
    CREATE TABLE IF NOT EXISTS roster(submission_id TEXT PRIMARY KEY REFERENCES submissions(id) ON DELETE CASCADE,role TEXT NOT NULL,team TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS offers(id TEXT PRIMARY KEY,submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,kind TEXT NOT NULL,role TEXT NOT NULL,team TEXT NOT NULL,email TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,state TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,sent_at INTEGER,deadline INTEGER,confirmed_at INTEGER,forced INTEGER NOT NULL DEFAULT 0,event_title TEXT NOT NULL,event_date TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_offer_active ON offers(submission_id) WHERE active=1;
    CREATE TABLE IF NOT EXISTS mail_jobs(id TEXT PRIMARY KEY,offer_id TEXT NOT NULL UNIQUE REFERENCES offers(id) ON DELETE CASCADE,token TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL DEFAULT 0,error TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS invitation_previews(token TEXT PRIMARY KEY,owner TEXT NOT NULL,round_id TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,fingerprint TEXT NOT NULL,expires INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS direct_roster_previews(token TEXT PRIMARY KEY,owner TEXT NOT NULL,round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,data TEXT NOT NULL,expires INTEGER NOT NULL,result TEXT);
    CREATE TABLE IF NOT EXISTS offer_audit(id INTEGER PRIMARY KEY,round_id TEXT NOT NULL,action TEXT NOT NULL,detail TEXT NOT NULL,created_at INTEGER NOT NULL);`);
   
  db.exec("UPDATE mail_jobs SET status='pending' WHERE status='sending'");
  if (!db.prepare('PRAGMA table_info(round_rosters)').all().some(c=>c.name==='teams_json')) db.exec("ALTER TABLE round_rosters ADD COLUMN teams_json TEXT NOT NULL DEFAULT '[]'");
  const transaction=fn=>{db.exec('BEGIN IMMEDIATE');try{const value=fn();db.exec('COMMIT');return value;}catch(e){db.exec('ROLLBACK');throw e;}};
  const audit=(id,action,data)=>db.prepare('INSERT INTO offer_audit(round_id,action,detail,created_at) VALUES(?,?,?,?)').run(id,action,JSON.stringify(data),clock());
  function meta(id){rounds.get(id);db.prepare('INSERT OR IGNORE INTO round_rosters(round_id) VALUES(?)').run(id);return db.prepare('SELECT * FROM round_rosters WHERE round_id=?').get(id);}
  const bump=id=>db.prepare('UPDATE round_rosters SET version=version+1,confirmed_version=-1 WHERE round_id=?').run(id);
  const submission=id=>{const row=db.prepare('SELECT * FROM submissions WHERE id=?').get(id);if(!row)throw new HttpError(404,'报名记录不存在');return row;};
  function expire(){return db.prepare("UPDATE offers SET state='expired' WHERE active=1 AND state='sent' AND deadline<=?").run(clock()).changes;}
  const active=id=>db.prepare('SELECT * FROM offers WHERE submission_id=? AND active=1').get(id);
  const safeMail=job=>job?{...job,error:job.error?mailFailureInfo(job.error).code:'',...(job.error?{reason:mailFailureInfo(job.error).reason,action:mailFailureInfo(job.error).action}:{})}:null;
  const plain=(input,keys)=>{if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!keys.includes(key)))throw new HttpError(400,'直接添加参数无效');};
  const canonicalUuid=value=>{
    if(typeof value!=='string'||!/^(?:[a-f\d]{32}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/i.test(value))return null;
    const raw=value.replaceAll('-','').toLowerCase();return `${raw.slice(0,8)}-${raw.slice(8,12)}-${raw.slice(12,16)}-${raw.slice(16,20)}-${raw.slice(20)}`;
  };
  function directRound(id){const row=rounds.get(id);if(row.archived_at)throw new HttpError(409,'已归档届次不能直接添加玩家');ensureClosed(id);return rounds.form(id);}
  function existingDirect(id,profile){
    const rows=db.prepare("SELECT * FROM submissions WHERE round_id=? AND (replace(lower(player_uuid),'-','')=? OR player=? COLLATE NOCASE) ORDER BY is_debug,id").all(id,profile.uuid.replaceAll('-',''),profile.name);
    const formal=rows.filter(row=>!row.is_debug);
    if(formal.length>1)throw new HttpError(409,'本届存在重复或冲突的玩家记录，请先核对');
    const row=formal[0]||rows[0];
    if(row?.is_debug)throw new HttpError(409,'本届已有该玩家的 Debug 记录，请先核对正式报名');
    if(row&&!row.player_uuid)throw new HttpError(409,'本届同名旧记录尚未绑定 UUID，请先核对玩家身份，不能直接认领旧问卷');
    if(row?.player_uuid&&canonicalUuid(row.player_uuid)!==profile.uuid)throw new HttpError(409,'该 MC 名称已关联其他身份，请先核对本届记录');
    if(row&&active(row.id))throw new HttpError(409,'该玩家已在本届名单中或已有邀请，请在原记录中管理');
    return row;
  }
  function directFingerprint(id,profile){
    const form=directRound(id),m=meta(id),row=existingDirect(id,profile);
    return {revision:form.revision,version:m.version,submissionId:row?.id||null,updatedAt:row?.updated_at||null};
  }
  async function directPreview(id,input,owner){
    plain(input,['name']);directRound(id);
    if(typeof owner!=='string'||!owner)throw new HttpError(401,'请先登录管理后台');
    const raw=await lookup(input.name),uuid=canonicalUuid(raw?.uuid);
    if(!uuid||typeof raw.name!=='string'||!/^[A-Za-z0-9_]{3,16}$/.test(raw.name))throw new HttpError(503,'Minecraft 账号资料无效，请重新查询');
    const profile={uuid,name:raw.name},fingerprint=directFingerprint(id,profile),row=fingerprint.submissionId?submission(fingerprint.submissionId):null;
    const assigned=row&&db.prepare('SELECT role,team FROM roster WHERE submission_id=?').get(row.id);
    const confirmation=randomBytes(32).toString('hex'),expires=clock()+600000;
    db.prepare('DELETE FROM direct_roster_previews WHERE expires<?').run(clock());
    db.prepare('INSERT INTO direct_roster_previews(token,owner,round_id,data,expires) VALUES(?,?,?,?,?)').run(digest(confirmation),owner,id,JSON.stringify({profile,fingerprint}),expires);
    return {player:{...profile,avatarUrl:`/api/player/avatar/${profile.name}.png`},confirmation,version:fingerprint.version,
      existingSubmission:row?{id:row.id,player:row.player,role:assigned?.role||'pending',team:assigned?.team||'',label:result(row).label}:null};
  }
  function directAdd(id,input,owner){
    plain(input,['confirmation','role','team','version','reason']);
    if(typeof input.confirmation!=='string'||!/^[a-f\d]{64}$/.test(input.confirmation)||!Number.isSafeInteger(input.version)||input.version<0
      ||!['member','substitute'].includes(input.role)||typeof input.team!=='string'||input.team.length>60
      ||(input.reason!==undefined&&(typeof input.reason!=='string'||input.reason.length>1000)))throw new HttpError(400,'请确认玩家身份、角色和队伍后重试');
    const team=input.team.trim(),reason=(input.reason||'').trim();
    if(input.role==='member'&&!team||input.role==='substitute'&&team)throw new HttpError(400,'正式成员须指定队伍；替补无需分队');
    return transaction(()=>{
      const preview=db.prepare('SELECT * FROM direct_roster_previews WHERE token=?').get(digest(input.confirmation));
      if(!preview||preview.owner!==owner||preview.round_id!==id||preview.expires<=clock())throw new HttpError(410,'玩家确认已过期或不属于当前届次，请重新查询');
      const intent={role:input.role,team,version:input.version,reason};
      if(preview.result){const saved=JSON.parse(preview.result);if(JSON.stringify(saved.intent)!==JSON.stringify(intent))throw new HttpError(409,'该确认已使用，请重新查询玩家');return {...saved.response,alreadyAdded:true,roster:list(id)};}
      const {profile,fingerprint}=JSON.parse(preview.data),form=directRound(id),current=directFingerprint(id,profile);
      if(input.version!==fingerprint.version||JSON.stringify(current)!==JSON.stringify(fingerprint))throw new HttpError(409,'名单或报名资料已更新，请重新查询玩家');
      if(input.role==='member'&&!list(id).teams.includes(team))throw new HttpError(400,'所选队伍不存在，请刷新分队面板');
      const m=meta(id),empty=!db.prepare('SELECT 1 FROM submissions WHERE round_id=? LIMIT 1').get(id);
      let row=fingerprint.submissionId?submission(fingerprint.submissionId):null,created=!row;
      const now=new Date(clock()).toISOString();
      if(!row){
        const submissionId='SRC-'+randomBytes(8).toString('hex').toUpperCase();
        const account=db.prepare("SELECT email FROM players WHERE replace(lower(uuid),'-','')=? AND verification='email'").get(profile.uuid.replaceAll('-',''));
        const answers={mc_username:profile.name,contact_email:account?.email||''};
        db.prepare('INSERT INTO submissions(id,player,answers,snapshot,revision,created_at,updated_at,request_key,round_id,player_uuid) VALUES(?,?,?,?,?,?,?,?,?,?)').run(submissionId,profile.name,JSON.stringify(answers),JSON.stringify(form.questions),form.revision,now,now,'direct:'+randomUUID(),id,profile.uuid);
        row=submission(submissionId);
      }
      db.prepare('INSERT INTO roster VALUES(?,?,?) ON CONFLICT(submission_id) DO UPDATE SET role=excluded.role,team=excluded.team').run(row.id,input.role,team);
      db.prepare('UPDATE submissions SET status=?,player_uuid=?,updated_at=? WHERE id=?').run(input.role==='member'?'approved':'waitlist',profile.uuid,new Date(Math.max(clock(),Date.parse(row.updated_at)+1)).toISOString(),row.id);
      const event=form.settings.events[0]||{name:form.settings.title,date:''};
      db.prepare("INSERT INTO offers(id,submission_id,kind,role,team,email,token_hash,state,created_at,confirmed_at,forced,event_title,event_date) VALUES(?,?,'direct',?,?,?,?,'confirmed',?,?,1,?,?)").run(randomUUID(),row.id,input.role,team,JSON.parse(row.answers).contact_email||'',digest(randomBytes(32)),clock(),clock(),event.name,event.date||'');
      db.prepare('UPDATE round_rosters SET version=version+1,confirmed_version=? WHERE round_id=?').run(m.confirmed_version===m.version||empty?m.version+1:-1,id);
      audit(id,'direct-add',{submissionId:row.id,player:profile.name,uuid:profile.uuid,role:input.role,team,reason,owner});
      const response={ok:true,created,submissionId:row.id};
      db.prepare('UPDATE direct_roster_previews SET result=? WHERE token=?').run(JSON.stringify({intent,response}),preview.token);
      return {...response,roster:list(id)};
    });
  }
  // Internal grant used only after the carryover service has verified provenance
  // and started its transaction. This must not create invitations or mail jobs.
  function approveCarryover(id,input,owner){
    plain(input,['submissionId','uuid','version']);
    if(typeof owner!=='string'||!owner)throw new HttpError(401,'请先登录管理后台');
    const uuid=canonicalUuid(input.uuid);
    if(typeof input.submissionId!=='string'||!uuid||!Number.isSafeInteger(input.version)||input.version<0)throw new HttpError(400,'往届资格同意参数无效');
    const form=directRound(id),m=meta(id),row=submission(input.submissionId);
    if(m.version!==input.version)throw new HttpError(409,'本届名单已更新，请重新预览');
    if(row.round_id!==id||row.is_debug||canonicalUuid(row.player_uuid)!==uuid)throw new HttpError(409,'本届玩家身份已变更，不能直接同意');
    if(active(row.id))throw new HttpError(409,'该玩家本届已有邀请或确认资格，请管理原记录');
    const roster=db.prepare('SELECT role,team FROM roster WHERE submission_id=?').get(row.id);
    if(!['member','substitute'].includes(roster?.role)||roster.role==='member'&&!roster.team.trim()||roster.role==='substitute'&&roster.team)throw new HttpError(409,'请先将玩家分入正式队伍或设为替补，再直接同意');
    const event=form.settings.events[0]||{name:form.settings.title,date:''};
    db.prepare("INSERT INTO offers(id,submission_id,kind,role,team,email,token_hash,state,created_at,confirmed_at,forced,event_title,event_date) VALUES(?,?,'direct',?,?,?,?,'confirmed',?,?,1,?,?)").run(randomUUID(),row.id,roster.role,roster.team,JSON.parse(row.answers).contact_email||'',digest(randomBytes(32)),clock(),clock(),event.name,event.date||'');
    db.prepare('UPDATE submissions SET status=?,updated_at=? WHERE id=?').run(roster.role==='member'?'approved':'waitlist',new Date(Math.max(clock(),Date.parse(row.updated_at)+1)).toISOString(),row.id);
    db.prepare('UPDATE round_rosters SET version=version+1,confirmed_version=? WHERE round_id=?').run(m.confirmed_version===m.version?m.version+1:-1,id);
    return {ok:true,submissionId:row.id};
  }
   
  function confirmHours(id){const value=Number(rounds.form(id).settings.confirmHours);return Number.isInteger(value)&&value>=1&&value<=168?value:24;}
   
  function confirmWindowLocked(id){return !!db.prepare("SELECT 1 FROM offers o JOIN submissions s ON s.id=o.submission_id WHERE s.round_id=? AND o.active=1 AND o.state IN ('queued','sent') LIMIT 1").get(id);}
  function assertConfirmWindow(id,nextHours){
    const next=nextHours===undefined||nextHours===''?24:Number(nextHours);
    if(next!==confirmHours(id)&&confirmWindowLocked(id))throw new HttpError(409,'本届还有未确认的邀请，确认时限不能在发出邀请后修改；请先确认或清理过期名额');
  }
  function publicOffer(o){return o?{id:o.id,kind:o.kind,role:o.role,team:o.team,state:o.state,sentAt:o.sent_at,deadline:o.deadline,confirmedAt:o.confirmed_at,forced:!!o.forced}:null;}
  function result(row){
    expire();const m=meta(row.round_id), o=active(row.id), p=db.prepare('SELECT * FROM roster WHERE submission_id=?').get(row.id);
    let label='已提交';
    if(o)label=o.state==='confirmed'?(o.role==='member'?'参赛成功':'替补资格已确认'):o.state==='expired'?'已放弃（逾期未确认）':o.role==='substitute'?'报名成功（替补）':'报名成功';
    else if(m.published_at || m.confirmed_version===m.version)label=p?.role==='member'?'报名成功':p?.role==='substitute'?'报名成功（替补）':'未入选';
    return {label,offer:publicOffer(o),canEdit:registrationState(rounds.form(row.round_id).settings).open&&!o};
  }
  function list(id){expire();const m=meta(id), savedTeams=JSON.parse(m.teams_json);const assignedTeams=db.prepare("SELECT DISTINCT r.team FROM roster r JOIN submissions s ON s.id=r.submission_id WHERE s.round_id=? AND r.role='member'").all(id).map(r=>r.team);const teams=[...new Set([...savedTeams,...assignedTeams])];return {...m,confirmHours:confirmHours(id),confirmWindowLocked:confirmWindowLocked(id),teams:teams.length?teams:TEAMS.map(t=>t.name),registrationClosed:rounds.state(rounds.get(id))==='已截止',items:db.prepare('SELECT s.*,r.role,r.team FROM submissions s LEFT JOIN roster r ON r.submission_id=s.id WHERE s.round_id=? ORDER BY s.created_at').all(id).map(row=>{const o=active(row.id),job=o?db.prepare('SELECT status,attempts,error FROM mail_jobs WHERE offer_id=?').get(o.id):null;return {id:row.id,player:row.player,email:JSON.parse(row.answers).contact_email||'',role:row.role||'pending',team:row.team||'',isDebug:!!row.is_debug,updatedAt:row.updated_at,...result(row),mail:safeMail(job)};})};}
  function ensureClosed(id){if(rounds.state(rounds.get(id))!=='已截止')throw new HttpError(409,'请先截止本届报名，再确认参赛名单和发送邀请');}
  function saveRoster(id,input){ensureClosed(id);return transaction(()=>{
    const m=meta(id);if(input.version!==m.version)throw new HttpError(409,'名单已更新，请刷新后重新分队');
    if(!Array.isArray(input.items)||input.items.length>5000||input.items.some(p=>!p||typeof p!=='object'||typeof p.id!=='string'))throw new HttpError(400,'名单格式不正确');
    const teams=input.teams ?? [...new Set([...list(id).teams,...input.items.filter(p=>p.role==='member').map(p=>String(p.team).trim())])];
    if(!Array.isArray(teams)||teams.length<1||teams.length>32||teams.some(t=>typeof t!=='string'||!t.trim()||t!==t.trim()||t.length>60)||new Set(teams).size!==teams.length)throw new HttpError(400,'队伍名称须唯一且非空，最多32支队伍');
    const seen=new Set(),changes=[];
    for(const p of input.items){
      const row=submission(p.id);if(row.round_id!==id||seen.has(p.id))throw new HttpError(400,'名单包含其他届次或重复玩家');seen.add(p.id);
      if(!['pending','member','substitute','rejected'].includes(p.role)||typeof p.team!=='string'||p.team.length>60||(p.role==='member'&&!p.team.trim()))throw new HttpError(400,'参赛成员必须指定队伍；队伍名称最多 60 字');
      if(p.role==='member'&&!teams.includes(p.team.trim()))throw new HttpError(400,'所选队伍不存在，请刷新分队面板');
      if(row.is_debug&&['member','substitute'].includes(p.role))throw new HttpError(400,'Debug 报名不能发出正式邀请');
      const old=db.prepare('SELECT * FROM roster WHERE submission_id=?').get(p.id),o=active(p.id);
      const team=p.role==='member'?p.team.trim():'';
      if(old?.role!==p.role||old?.team!==team){
        let invitation='none';
        if(o){
          if(['member','substitute'].includes(p.role)&&((o.kind==='direct'&&o.state==='confirmed')||(o.role===p.role&&o.state!=='expired'))){
            db.prepare('UPDATE offers SET team=?,role=? WHERE id=?').run(team,p.role,o.id);
            invitation='kept';
          }else{
            db.prepare("UPDATE offers SET active=0,state='replaced' WHERE id=?").run(o.id);
            db.prepare("UPDATE mail_jobs SET status='cancelled',token='' WHERE offer_id=? AND status IN ('pending','failed','sending')").run(o.id);
            invitation='cancelled';
          }
        }
        changes.push({id:p.id,player:row.player,from:{role:old?.role||'pending',team:old?.team||''},to:{role:p.role,team},invitation});
      }
      db.prepare('INSERT INTO roster VALUES(?,?,?) ON CONFLICT(submission_id) DO UPDATE SET role=excluded.role,team=excluded.team').run(p.id,p.role,team);
      db.prepare('UPDATE submissions SET status=?,updated_at=? WHERE id=?').run({pending:'pending',member:'approved',substitute:'waitlist',rejected:'rejected'}[p.role],new Date(Math.max(clock(),Date.parse(row.updated_at)+1)).toISOString(),p.id);
    }
    const occupied=db.prepare("SELECT DISTINCT r.team FROM roster r JOIN submissions s ON s.id=r.submission_id WHERE s.round_id=? AND r.role='member'").all(id);
    if(occupied.some(r=>!teams.includes(r.team)))throw new HttpError(409,'不能删除仍有参赛成员的队伍');
    db.prepare('UPDATE round_rosters SET teams_json=? WHERE round_id=?').run(JSON.stringify(teams),id);
    bump(id);audit(id,'save-roster',{players:input.items.length,teams,changes});return list(id);
  });}
  function finalize(id,version){ensureClosed(id);const m=meta(id);if(m.version!==version)throw new HttpError(409,'名单已更新，请刷新');db.prepare('UPDATE round_rosters SET confirmed_version=version WHERE round_id=?').run(id);audit(id,'confirm-roster',{version});return list(id);}
  function fingerprint(id){return digest(JSON.stringify({form:rounds.form(id),list:list(id)}));}
  function candidates(id,kind,data){
    ensureClosed(id);const m=meta(id);if(kind==='invite'&&m.confirmed_version!==m.version)throw new HttpError(409,'请先保存并确认分队名单');
    if(kind==='promote') {
      const row=submission(data.submissionId),o=active(row.id),team=String(data.team||'').trim();
      if(row.round_id!==id||!o||o.role!=='substitute'||o.state!=='confirmed')throw new HttpError(409,'请选择已确认替补资格的本届玩家');
      if(!team||team.length>60)throw new HttpError(400,'请填写递补队伍');
      return [{...row,role:'member',team}];
    }
    return db.prepare("SELECT s.*,r.role,r.team FROM submissions s JOIN roster r ON r.submission_id=s.id WHERE s.round_id=? AND r.role IN ('member','substitute') AND s.is_debug=0 AND NOT EXISTS(SELECT 1 FROM offers o WHERE o.submission_id=s.id AND o.active=1)").all(id);
  }
  function preview(id,kind,data,owner){
    mailer.ready();expire();if(!['invite','promote'].includes(kind))throw new HttpError(400,'无效邀请类型');
    const event=rounds.form(id).settings.events;
    if(event.length!==1)throw new HttpError(400,'每届活动请设置一个赛事名称和开赛时间；旧的合并问卷请先核对所属活动');
    const rows=candidates(id,kind,data);if(!rows.length)throw new HttpError(409,'没有需要发送新邀请的玩家');
    const missing=rows.filter(r=>!emailValid(JSON.parse(r.answers).contact_email));if(missing.length)throw new HttpError(400,`请先补齐这些玩家的 QQ 邮箱：${missing.map(r=>r.player).join('、')}`);
    const token=randomBytes(32).toString('hex');
    db.prepare('DELETE FROM invitation_previews WHERE expires<?').run(clock());
    db.prepare('INSERT INTO invitation_previews VALUES(?,?,?,?,?,?,?,0)').run(digest(token),owner,id,kind,JSON.stringify(data),fingerprint(id),clock()+600000);
    return {token,kind,event:event[0],confirmHours:confirmHours(id),recipients:rows.map(r=>({player:r.player,email:JSON.parse(r.answers).contact_email,role:r.role,team:r.team})),phrase:kind==='promote'?'确认递补邀请':'确认发出邀请'};
  }
  function queue(row,kind){
    const id=randomUUID(),token=randomBytes(32).toString('hex'),event=rounds.form(row.round_id).settings.events[0];
    db.prepare('INSERT INTO offers(id,submission_id,kind,role,team,email,token_hash,state,created_at,event_title,event_date) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,row.id,kind,row.role,row.team,JSON.parse(row.answers).contact_email,digest(token),'queued',clock(),event.name,event.date);
    db.prepare('INSERT INTO mail_jobs(id,offer_id,token) VALUES(?,?,?)').run(randomUUID(),id,token);
  }
  function sendPreview(token,phrase,owner){return transaction(()=>{
    const p=db.prepare('SELECT * FROM invitation_previews WHERE token=?').get(digest(String(token||'')));
    if(!p||p.owner!==owner||p.expires<=clock())throw new HttpError(410,'邀请确认已过期，请重新预览');
    if(p.used)return {ok:true,alreadyQueued:true};
    if(phrase!==(p.kind==='promote'?'确认递补邀请':'确认发出邀请'))throw new HttpError(400,'请输入完整确认文字');
    mailer.ready();if(p.fingerprint!==fingerprint(p.round_id))throw new HttpError(409,'名单、问卷或确认状态已改变，请重新预览邀请');
    const rows=candidates(p.round_id,p.kind,JSON.parse(p.data));
    for(const row of rows){
      if(p.kind==='promote'){
        db.prepare("UPDATE offers SET active=0,state='replaced' WHERE submission_id=? AND active=1").run(row.id);
        db.prepare("UPDATE roster SET role='member',team=? WHERE submission_id=?").run(row.team,row.id);
        db.prepare("UPDATE submissions SET status='approved' WHERE id=?").run(row.id);
      }
      queue(row,p.kind);
    }
    db.prepare('UPDATE invitation_previews SET used=1 WHERE token=?').run(p.token);
    db.prepare('UPDATE round_rosters SET published_at=COALESCE(published_at,?) WHERE round_id=?').run(clock(),p.round_id);
    audit(p.round_id,p.kind,{players:rows.map(r=>r.player)});return {ok:true,queued:rows.length};
  });}
  function tokenOffer(token){expire();const o=db.prepare('SELECT * FROM offers WHERE token_hash=? AND active=1').get(digest(String(token||'')));if(!o)throw new HttpError(404,'邀请链接不存在或已被新的邀请替换');return o;}
  function describe(o){const row=submission(o.submission_id);return {...publicOffer(o),player:row.player,event:o.event_title,eventDate:o.event_date};}
  function confirm(o,force=false,reason=''){
    expire();o=active(o.submission_id);if(!o)throw new HttpError(404,'邀请不存在');
    if(o.state==='confirmed')return {ok:true,alreadyConfirmed:true};
    if(!force&&(o.state!=='sent'||o.deadline<=clock()))throw new HttpError(409,o.state==='expired'?'邀请已过期，无法确认':'邀请邮件尚未发出，请稍后确认');
    if(force&&!String(reason).trim())throw new HttpError(400,'请填写管理员代确认原因');
    const row=submission(o.submission_id),r=db.prepare('SELECT role FROM roster WHERE submission_id=?').get(row.id);
    if(!r||r.role==='withdrawn')throw new HttpError(409,'玩家已移出名单');
    return transaction(()=>{db.prepare("UPDATE offers SET state='confirmed',confirmed_at=?,forced=? WHERE id=?").run(clock(),force?1:0,o.id);db.prepare("UPDATE mail_jobs SET status='cancelled',token='' WHERE offer_id=? AND status IN ('pending','failed')").run(o.id);audit(row.round_id,force?'force-confirm':'confirm',{player:row.player,reason:String(reason).slice(0,1000)});return {ok:true};});
  }
  function forceConfirm(id,reason){const row=submission(id),o=active(id);if(!o)throw new HttpError(409,'请先发出邀请');const job=db.prepare('SELECT status FROM mail_jobs WHERE offer_id=?').get(o.id);if(job?.status==='sending')throw new HttpError(409,'邮件正在发送，请稍后再代确认');return confirm(o,true,reason);}
  function clearExpired(id){expire();return transaction(()=>{meta(id);const rows=db.prepare("SELECT o.*,s.player FROM offers o JOIN submissions s ON s.id=o.submission_id JOIN roster r ON r.submission_id=s.id WHERE s.round_id=? AND o.active=1 AND o.state='expired' AND r.role!='withdrawn'").all(id);for(const row of rows){db.prepare("UPDATE roster SET role='withdrawn',team='' WHERE submission_id=?").run(row.submission_id);db.prepare("UPDATE submissions SET status='rejected' WHERE id=?").run(row.submission_id);}audit(id,'clear-expired',{players:rows.map(r=>r.player)});return {removed:rows.length};});}
  function retry(id){const row=submission(id),o=active(id);if(!o||o.state!=='queued')throw new HttpError(409,'仅未成功发送的邀请可以重试');mailer.ready();db.prepare("UPDATE mail_jobs SET status='pending',attempts=0,next_attempt=0,error='' WHERE offer_id=? AND status='failed'").run(o.id);audit(row.round_id,'retry-mail',{player:row.player});return {ok:true};}
  function editable(id){if(active(id))throw new HttpError(409,'已发邀请的报名不能修改或删除；请先处理邀请状态');}
  function editAnswers(id,input){const row=submission(id);editable(id);if(input.updatedAt!==row.updated_at)throw new HttpError(409,'记录已改变，请刷新');const form=rounds.form(row.round_id),answers=validateAnswers(form.questions,input.answers);if(answers.mc_username.toLowerCase()!==row.player.toLowerCase())throw new HttpError(400,'不能更换玩家 MC ID');const now=new Date(Math.max(clock(),Date.parse(row.updated_at)+1)).toISOString();db.prepare('UPDATE submissions SET answers=?,snapshot=?,revision=?,notes=?,updated_at=? WHERE id=?').run(JSON.stringify(answers),JSON.stringify(resolveQuestions(form.questions,answers).questions),form.revision,String(input.notes??row.notes).slice(0,4000),now,id);audit(row.round_id,'edit-answers',{player:row.player});return {ok:true};}
  let busy=false,stopped=false;
  async function tick(){
    if(busy||stopped)return;busy=true;
    try{
      expire();const job=db.prepare("SELECT j.*,o.*,j.id AS job_id,j.token AS raw_token FROM mail_jobs j JOIN offers o ON o.id=j.offer_id WHERE j.status='pending' AND j.next_attempt<=? AND o.active=1 AND o.state='queued' ORDER BY o.created_at LIMIT 1").get(clock());if(!job)return;
      const row=submission(job.submission_id);
      db.prepare("UPDATE mail_jobs SET status='sending',attempts=attempts+1 WHERE id=?").run(job.job_id);
      try{
        const c=mailer.ready(),date=job.event_date.slice(5).replace('-','月').replace('T','日')+'（北京时间）';
        const url=`${c.publicUrl}/offer#${job.raw_token}`;
        const hours=confirmHours(row.round_id);
        const intro=job.kind==='promote'?`你已从替补递补成为 ${job.event_title} 的参赛成员，所属队伍为 ${job.team}。`:`你已被成功入选成为 ${job.event_title} 的${job.role==='member'?'参赛成员':'替补成员'}。`;
        await mailer.deliver({to:job.email,subject:'SRC报名通知',messageId:`<${job.offer_id}@src-registration.local>`,text:`${row.player}：\n${intro}活动时间为${date}。\n请你在${hours}小时内点击以下链接确认参赛，逾期将自动视为放弃参赛资格。\n${url}\n\n具体确认截止时间可在链接页面查看。打开页面后请点击确认按钮。${job.role==='substitute'?'确认后保留替补资格，递补时将另发邀请。':''}`});
        transaction(()=>{
          if(!db.prepare("SELECT 1 FROM mail_jobs j JOIN offers o ON o.id=j.offer_id WHERE j.id=? AND j.status='sending' AND o.active=1 AND o.state='queued'").get(job.job_id))return;
          const sentAt=clock();db.prepare("UPDATE mail_jobs SET status='sent',error='',token='' WHERE id=?").run(job.job_id);db.prepare("UPDATE offers SET state='sent',sent_at=?,deadline=? WHERE id=? AND active=1 AND state='queued'").run(sentAt,sentAt+hours*HOUR,job.offer_id);audit(row.round_id,'mail-sent',{player:row.player,offer:job.offer_id,confirmHours:hours});
        });
      }catch(e){
        if(!db.prepare("SELECT 1 FROM mail_jobs j JOIN offers o ON o.id=j.offer_id WHERE j.id=? AND j.status='sending' AND o.active=1 AND o.state='queued'").get(job.job_id))return;
        const attempts=job.attempts+1;db.prepare("UPDATE mail_jobs SET status=?,next_attempt=?,error=? WHERE id=?").run(attempts>=3?'failed':'pending',clock()+attempts*60000,mailFailureCode(e),job.job_id);
         
        db.prepare('UPDATE offers SET deadline=NULL WHERE id=? AND state=\'queued\'').run(job.offer_id);
      }
    }finally{busy=false;}
  }
  return {meta,list,result,saveRoster,finalize,preview,sendPreview,directPreview,directAdd,approveCarryover,expire,active,publicOffer,confirmHours,confirmWindowLocked,assertConfirmWindow,tokenView:t=>describe(tokenOffer(t)),confirmToken:t=>confirm(tokenOffer(t)),confirmPlayer:(id,uuid)=>{const row=submission(id);if(row.player_uuid!==uuid)throw new HttpError(403,'这不是你的邀请');const o=active(id);if(!o)throw new HttpError(404,'邀请不存在');return confirm(o);},forceConfirm,clearExpired,retry,editable,editAnswers,tick,stop:async()=>{stopped=true;while(busy)await new Promise(r=>setTimeout(r,50));},audit};
}
