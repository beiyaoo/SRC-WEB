import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { registrationState } from '../public/registration-time.js';
import { sortRounds } from '../public/round-selection.js';
import { HttpError, validateSchema } from './validation.mjs';

export const contactQuestion = { id:'contact_email', section:'basic', title:'你的联系方式是？', type:'text', required:true, enabled:true, description:'默认填入账号邮箱，可自行修改。建议使用 QQ 邮箱，我们会在报名成功时发送邮件通知。', placeholder:'例如 123456@qq.com', options:[], minSelections:0 };
export function withContact(form) {
  const copy = structuredClone(form);
  const q = copy.questions.find(q => q.id === contactQuestion.id);
  if (q) Object.assign(q, { type:'text', required:true, enabled:true });
  else copy.questions.splice(1, 0, structuredClone(contactQuestion));
  return copy;
}
export function roundInfo(row) { return { id:row.id, title:row.title, createdAt:row.created_at, archivedAt:row.archived_at, archived:false }; }
export function createRounds(db, dataDir) {
  const columns = new Set(db.prepare('PRAGMA table_info(submissions)').all().map(c=>c.name));
  db.exec(`CREATE TABLE IF NOT EXISTS rounds (id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at TEXT NOT NULL,opened_at TEXT,archived_at TEXT,form_snapshot TEXT);
    CREATE TABLE IF NOT EXISTS deleted_site_events (source_id TEXT PRIMARY KEY,deleted_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS submission_edits (request_key TEXT PRIMARY KEY,submission_id TEXT NOT NULL,device_hash TEXT NOT NULL,previous_data TEXT NOT NULL,created_at TEXT NOT NULL);`);
  const roundColumns = new Set(db.prepare('PRAGMA table_info(rounds)').all().map(c=>c.name));
  if (!roundColumns.has('form_data') && dataDir) db.prepare('VACUUM INTO ?').run(path.join(dataDir,`backup-before-editions-${Date.now()}.sqlite`));
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!columns.has('round_id')) db.exec("ALTER TABLE submissions ADD COLUMN round_id TEXT NOT NULL DEFAULT ''");
    if (!roundColumns.has('form_data')) db.exec('ALTER TABLE rounds ADD COLUMN form_data TEXT');
    if (!roundColumns.has('revision')) db.exec('ALTER TABLE rounds ADD COLUMN revision INTEGER NOT NULL DEFAULT 1');
    const activeMeta=db.prepare("SELECT value FROM app_meta WHERE key='current_round_id'").get();
    let active=activeMeta?.value;
    const old=db.prepare('SELECT * FROM schema_config WHERE id=1').get(), form=JSON.parse(old.data);
    if (!activeMeta) {
      active=`ROUND-${randomUUID()}`; const now=new Date().toISOString();
      db.prepare('INSERT INTO rounds(id,title,created_at,opened_at) VALUES(?,?,?,?)').run(active,form.settings.title,now,form.settings.open?now:null);
      db.prepare("INSERT INTO app_meta(key,value) VALUES('current_round_id',?)").run(active);
    }
    db.prepare("UPDATE submissions SET round_id=? WHERE round_id=''").run(active||'');
    for (const row of db.prepare('SELECT * FROM rounds WHERE form_data IS NULL').all()) {
      const saved=withContact(row.form_snapshot?JSON.parse(row.form_snapshot):form);
      if(row.archived_at) saved.settings.open=false;
      saved.settings.registrationStart ||= '';
      db.prepare('UPDATE rounds SET form_data=?,revision=? WHERE id=?').run(JSON.stringify(saved),Math.max(saved.revision||old.revision,1)+1,row.id);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_submissions_round_status ON submissions(round_id,status);
      CREATE INDEX IF NOT EXISTS idx_submissions_round_player ON submissions(round_id,player);
      CREATE INDEX IF NOT EXISTS idx_submissions_round_device ON submissions(round_id,device_hash); COMMIT;`);
  } catch(e){db.exec('ROLLBACK');throw e;}
  const current=()=>db.prepare("SELECT * FROM rounds WHERE id=(SELECT value FROM app_meta WHERE key='current_round_id')").get();
  const get=id=>{const row=id?db.prepare('SELECT * FROM rounds WHERE id=?').get(id):current();if(!row)throw new HttpError(404,'该届活动不存在');return row;};
  const form=id=>{const row=get(id);return {...JSON.parse(row.form_data),revision:row.revision,round:roundInfo(row)};};
  function state(row,now=Date.now()) {
    const f=JSON.parse(row.form_data), s=registrationState(f.settings,now);
    return f.settings.registrationControl==='closed'?'已截止':s.paused?'已暂停':s.expired?'已截止':s.upcoming?'即将开始':s.open?'正在报名':row.opened_at?'已截止':'即将开始';
  }
  function save(id,input){
    get(id); const clean=validateSchema(withContact(input));
    const changed=db.prepare('UPDATE rounds SET title=?,form_data=?,revision=revision+1,opened_at=COALESCE(opened_at,?) WHERE id=? AND revision=?').run(clean.settings.title,JSON.stringify(clean),clean.settings.open?new Date().toISOString():null,id,input.revision??-1);
    if(!changed.changes)throw new HttpError(409,'本届问卷已在其他窗口修改，请刷新');
    return form(id);
  }
  function create(title,sourceId){
    const previous=sourceId?form(sourceId):current()?form(current().id):JSON.parse(db.prepare('SELECT data FROM schema_config WHERE id=1').get().data), id=`ROUND-${randomUUID()}`, now=new Date().toISOString();
    const next=withContact(previous);
    const referenced = new Set(next.questions.flatMap(q=>[q.showWhen?.questionId,...(q.jumps||[]).map(r=>r.targetId)]));
    next.questions=next.questions.filter(q=>!['events','priority'].includes(q.id)||referenced.has(q.id)||q.showWhen||q.jumps?.length);
    const ack=next.questions.find(q=>q.id==='schedule_ack');if(ack)ack.title='我已知晓本届活动的举办时间';
    next.settings={...next.settings,title,open:false,registrationControl:'schedule',registrationStart:'',registrationDeadline:'',debugMode:false,events:[],successMessage:'报名信息已提交，请在「我的报名信息」查看录取结果和确认邀请。'};
    db.prepare('INSERT INTO rounds(id,title,created_at,form_data) VALUES(?,?,?,?)').run(id,title,now,JSON.stringify(next));
    if(!current())db.prepare("UPDATE app_meta SET value=? WHERE key='current_round_id'").run(id);
    return id;
  }
  function control(id,input,dryRun=false) {
    const f=form(id);
    if(f.revision!==input.revision)throw new HttpError(409,'本届设置已改变，请刷新后重试');
    if(!['open','pause','close'].includes(input.action))throw new HttpError(400,'报名操作无效');
    if(input.action==='open') {
      if(db.prepare("SELECT 1 FROM offers o JOIN submissions s ON s.id=o.submission_id WHERE s.round_id=? AND o.active=1 AND o.kind!='direct' LIMIT 1").get(id))throw new HttpError(409,'本届已发出邀请，不能重新开放报名');
      if(registrationState({...f.settings,registrationControl:'schedule'}).expired)throw new HttpError(409,'报名截止时间已过，请先修改截止时间，再开放报名；主站关联的活动请到主站修改时间');
    }
    f.settings.open=input.action==='open';
    f.settings.registrationControl={open:'schedule',pause:'paused',close:'closed'}[input.action];
    return dryRun?f:save(id,f);
  }
  function remove(id,input) {
    const row=get(id);
    if(input.confirmTitle!==row.title)throw new HttpError(400,'请输入完整的届次名称确认删除');
    if(input.revision!==row.revision)throw new HttpError(409,'本届设置已改变，请刷新后重试');
    if(db.prepare("SELECT 1 FROM mail_jobs j JOIN offers o ON o.id=j.offer_id JOIN submissions s ON s.id=o.submission_id WHERE s.round_id=? AND j.status='sending' LIMIT 1").get(id))throw new HttpError(409,'本届有邮件正在发送，请稍后重试');
    if(!dataDir)throw new HttpError(503,'未配置数据库备份目录，暂时无法删除');
    const backup='backup-before-delete-round-'+Date.now()+'-'+randomUUID()+'.sqlite';
    db.prepare('VACUUM INTO ?').run(path.join(dataDir,backup));
    db.exec('BEGIN IMMEDIATE');
    try {
      const link=db.prepare('SELECT source_id FROM site_event_links WHERE round_id=?').get(id);
      if(link)db.prepare('INSERT OR REPLACE INTO deleted_site_events VALUES(?,?)').run(link.source_id,new Date().toISOString());
      db.prepare('DELETE FROM site_event_links WHERE round_id=?').run(id);
      db.prepare('DELETE FROM submission_edits WHERE submission_id IN (SELECT id FROM submissions WHERE round_id=?)').run(id);
      db.prepare('DELETE FROM submissions WHERE round_id=?').run(id);
      for(const table of ['round_rosters','invitation_previews','offer_audit'])db.prepare(`DELETE FROM ${table} WHERE round_id=?`).run(id);
      db.prepare('DELETE FROM rounds WHERE id=?').run(id);
      if(!current())db.prepare("UPDATE app_meta SET value=? WHERE key='current_round_id'").run(db.prepare('SELECT id FROM rounds ORDER BY created_at DESC,id LIMIT 1').get()?.id||'');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return {ok:true,currentId:current()?.id||null,backup};
  }
  function list(now=Date.now()){return sortRounds(db.prepare('SELECT * FROM rounds ORDER BY created_at DESC,id').all().map(row=>{const f=JSON.parse(row.form_data);return {...roundInfo(row),status:state(row,now),settings:f.settings,revision:row.revision,total:db.prepare('SELECT COUNT(*) n FROM submissions WHERE round_id=? AND is_debug=0').get(row.id).n};}),now);}
  return {current,get,form,state,save,create,list,control,remove,archiveIfReady:()=>false,sync:()=>{}};
}
