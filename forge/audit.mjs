import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

export const actionLabels={view:'浏览项目',raw:'读取原始文件',archive:'下载项目压缩包',attachment:'下载发布附件',git:'通过 Git 获取项目'};
const reserved=new Set(['-','assets','api','user','admin','explore','repo','org','avatar','avatars','attachments','notifications','issues','pulls','milestones','settings']);
export function projectRequest(method,pathname,resolveAttachment=()=>null) {
  let route;try{route=decodeURIComponent(pathname);}catch{return null;}
  const parts=route.split('/').filter(Boolean);
  if(method==='POST'&&parts.length===3&&parts[1].endsWith('.git')&&parts[2]==='git-upload-pack')return {project:parts[0]+'/'+parts[1].slice(0,-4),action:'git'};
  if(method!=='GET')return null;
  if(parts[0]==='attachments'&&parts.length===2){const project=resolveAttachment(parts[1]);return project?{project,action:'attachment'}:null;}
  if(parts.slice(0,3).join('/')==='api/v1/repos') {
    if(parts.length<5)return null;
    const [, , ,owner,repo,section]=parts;
    return {project:owner+'/'+repo,action:section==='archive'?'archive':section==='raw'?'raw':'view'};
  }
  if(parts.length<2||reserved.has(parts[0])||parts[1].endsWith('.git'))return null;
  return {project:parts[0]+'/'+parts[1],action:parts[2]==='archive'?'archive':parts[2]==='raw'?'raw':parts[2]==='releases'&&parts[3]==='download'?'attachment':'view'};
}

export function createAudit(file) {
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const db=new DatabaseSync(file);
  fs.chmodSync(file,0o600);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS access_events (
      id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL, account_uuid TEXT NOT NULL,
      account_name TEXT NOT NULL, project TEXT NOT NULL, action TEXT NOT NULL,
      request_path TEXT NOT NULL, http_status INTEGER NOT NULL DEFAULT 0,
      bytes_sent INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0,
      finished_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_access_account ON access_events(account_uuid,id DESC);
    CREATE INDEX IF NOT EXISTS idx_access_project ON access_events(project,id DESC);
    CREATE INDEX IF NOT EXISTS idx_access_created ON access_events(created_at,id DESC);`);
  if(!db.prepare('PRAGMA table_info(access_events)').all().some(column=>column.name==='finished_at'))db.exec('ALTER TABLE access_events ADD COLUMN finished_at INTEGER NOT NULL DEFAULT 0');
  db.prepare('UPDATE access_events SET finished_at=?,completed=0 WHERE finished_at=0').run(Date.now());
  const start=db.prepare('INSERT INTO access_events(created_at,account_uuid,account_name,project,action,request_path) VALUES(?,?,?,?,?,?)');
  const finish=db.prepare('UPDATE access_events SET http_status=?,bytes_sent=?,completed=?,finished_at=? WHERE id=?');
  return {
    begin(player,event,requestPath){
      if(!/^[a-f0-9-]{32,36}$/i.test(player.uuid)||!Object.hasOwn(actionLabels,event.action))throw Error('访问记录身份无效');
      return Number(start.run(Date.now(),player.uuid,player.name.slice(0,32),event.project.slice(0,256),event.action,requestPath.slice(0,2048)).lastInsertRowid);
    },
    finish(id,status,bytes,completed){finish.run(status,Math.max(0,bytes),completed?1:0,Date.now(),id);},
    list(params){
      const q=(params.get('q')||'').trim().slice(0,100),project=(params.get('project')||'').trim().slice(0,256),action=params.get('action')||'';
      const requested=Number(params.get('page')||1),where=[],values=[];
      const like=value=>'%'+value.replace(/[\\%_]/g,'\\$&')+'%';
      if(q){where.push("(account_name LIKE ? ESCAPE '\\' OR account_uuid LIKE ? ESCAPE '\\')");values.push(like(q),like(q));}
      if(project){where.push("project LIKE ? ESCAPE '\\'");values.push(like(project));}
      if(Object.hasOwn(actionLabels,action)){where.push('action=?');values.push(action);}
      const clause=where.length?' WHERE '+where.join(' AND '):'';
      const stats=db.prepare(`SELECT COUNT(*) total, COUNT(DISTINCT account_uuid) accounts,
        COALESCE(SUM(CASE WHEN action IN ('archive','attachment','git') AND completed=1 AND http_status BETWEEN 200 AND 299 THEN 1 ELSE 0 END),0) downloads FROM access_events`+clause).get(...values);
      const pages=Math.max(1,Math.ceil(stats.total/50)),page=Math.min(pages,Math.max(1,Number.isSafeInteger(requested)?requested:1));
      const items=db.prepare('SELECT * FROM access_events'+clause+' ORDER BY id DESC LIMIT 50 OFFSET ?').all(...values,(page-1)*50);
      return {items,stats,filters:{q,project,action:Object.hasOwn(actionLabels,action)?action:''},page,pages};
    },
    close(){db.close();}
  };
}
