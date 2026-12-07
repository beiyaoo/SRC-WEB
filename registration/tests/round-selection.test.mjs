import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {sortRounds} from '../public/round-selection.js';
import {initializeDatabase} from '../lib/database.mjs';
import {createRounds} from '../lib/editions.mjs';
import {questions,settings} from '../lib/seed.mjs';

const now=Date.parse('2026-10-22T12:00:00+08:00');
const round=(id,date,status='正在报名',control='schedule')=>({id,status,settings:{open:['正在报名','即将开始'].includes(status),registrationControl:control,events:date?[{date}]:[]}});

test('next scheduled match wins over a paused nearer match and newer later editions',()=>{
  const items=[round('paused','2026-10-23T19:30','已暂停','paused'),round('late','2026-11-09T19:30'),round('next','2026-10-24T19:30')];
  assert.deepEqual(sortRounds(items,now).map(r=>r.id),['next','late','paused']);
  assert.equal(items[0].id,'paused');
});

test('match dates use Beijing time and passed registration deadlines keep upcoming match information visible',()=>{
  const items=[round('already-started','2026-10-22T11:59'),round('starts-now','2026-10-22T12:00'),round('after-cutoff','2026-10-22T12:01','已截止','closed'),round('cancelled','2026-10-22T12:00','已取消','cancelled')];
  assert.deepEqual(sortRounds(items,now).map(r=>r.id),['after-cutoff','starts-now','already-started','cancelled']);
});

test('when dates are absent or invalid, registration status gives a stable fallback',()=>{
  const items=[round('paused','','已暂停','paused'),round('closed','','已截止','closed'),round('upcoming','bad','即将开始'),round('open','')];
  assert.deepEqual(sortRounds(items,now).map(r=>r.id),['open','upcoming','closed','paused']);
  assert.deepEqual(sortRounds([],now),[]);
});

test('an unscheduled draft cannot replace a published paused edition',()=>{
  const published=round('published','2026-10-23T19:30','已暂停','paused');
  const draft={id:'draft',status:'即将开始',settings:{open:false,events:[]}};
  assert.deepEqual(sortRounds([draft,published],now).map(r=>r.id),['published','draft']);
});

function seed(db){
  initializeDatabase(db);
  db.prepare('INSERT INTO schema_config VALUES(1,1,?)').run(JSON.stringify({questions,settings:{...settings,title:'SRC 4 paused',open:false,registrationControl:'paused'}}));
  const rounds=createRounds(db),old=rounds.current().id;
  const next=rounds.create('SRC B8 next'),future=new Date(Date.now()+7*86400000+8*3600000).toISOString().slice(0,16);
  const form=rounds.form(next);form.settings={...form.settings,open:true,events:[{name:'SRC B8 next',subtitle:'',date:future}]};rounds.save(next,form);
  db.prepare("INSERT INTO submissions(id,player,answers,snapshot,revision,created_at,updated_at,request_key,round_id) VALUES('SRC-ABC123','Old_Player','{}','[]',1,'2026-10-01','2026-10-01','fixture-old-record',?)").run(old);
  return {rounds,old,next};
}

test('default ordering leaves stored current edition and existing submission ownership intact',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const {rounds,old,next}=seed(db);
  assert.equal(rounds.list()[0].id,next);
  assert.equal(rounds.current().id,old);
  assert.equal(rounds.form(old).round.id,old);
  assert.equal(db.prepare("SELECT value FROM app_meta WHERE key='current_round_id'").get().value,old);
  assert.equal(db.prepare("SELECT round_id FROM submissions WHERE id='SRC-ABC123'").get().round_id,old);
});

test('HTTP defaults and both lists agree, explicit rounds stay selected, and paused submissions remain blocked',async t=>{
  const directory=mkdtempSync(path.join(os.tmpdir(),'src-round-selection-'));
  const db=new DatabaseSync(path.join(directory,'registration.sqlite'));
  const {old,next}=seed(db);db.close();
  const child=spawn(process.execPath,['server.mjs'],{cwd:path.resolve(import.meta.dirname,'..'),windowsHide:true,env:{...process.env,DATA_DIR:directory,HOST:'127.0.0.1',PORT:'0',COOKIE_SECURE:'false',ADMIN_PASSWORD:'Round-Selection-Test-123',SRC_ADMIN_CREDENTIALS_FILE:'',SRC_MAIN_INTERNAL_URL:'',SRC_MAIN_CONFIG_FILE:''},stdio:['ignore','pipe','pipe']});
  t.after(async()=>{if(child.exitCode===null){child.kill();await once(child,'exit');}const absolute=path.resolve(directory);assert.equal(path.dirname(absolute),path.resolve(os.tmpdir()));assert.ok(path.basename(absolute).startsWith('src-round-selection-'));rmSync(absolute,{recursive:true,force:true});});
  const base=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Isolated server startup timeout')),15000);
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('exit',code=>{clearTimeout(timer);reject(Error('Isolated server exited: '+code));});
    child.stdout.on('data',data=>{const found=data.toString().match(/http:\/\/127\.0\.0\.1:\d+/);if(found){clearTimeout(timer);resolve(found[0]);}});
  });
  const get=async(route,cookie)=>{const response=await fetch(base+route,{headers:cookie?{cookie}:{}});return {status:response.status,data:await response.json()};};
  const post=async(route,data,cookie)=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(data)});
  assert.equal((await get('/api/form')).data.round.id,next);
  assert.equal((await get('/api/form?round='+old)).data.round.id,old);
  assert.equal((await get('/api/form?round=missing')).status,404);
  const login=await post('/api/auth/login',{password:'Round-Selection-Test-123'});
  assert.equal(login.status,200);const adminCookie=login.headers.get('set-cookie').split(';')[0];
  const publicList=(await get('/api/rounds')).data.items;
  const adminList=(await get('/api/admin/rounds',adminCookie)).data;
  assert.deepEqual(adminList.items.map(r=>r.id),publicList.map(r=>r.id));
  assert.equal(adminList.current.id,next);
  assert.equal((await get('/api/admin/rounds?round='+old,adminCookie)).data.current.id,old);
  assert.equal((await get('/api/admin/form',adminCookie)).data.round.id,next);
  assert.equal((await get('/api/admin/form?round='+old,adminCookie)).data.round.id,old);
  assert.equal((await get('/api/admin/export?round=missing',adminCookie)).status,404);
  assert.equal((await get('/api/admin/submissions',adminCookie)).data.total,0);
  assert.equal((await get('/api/admin/submissions?round='+old,adminCookie)).data.total,1);
  assert.equal((await get('/api/admin/stats?round='+old,adminCookie)).data.total,1);
  const local=new DatabaseSync(path.join(directory,'registration.sqlite'));
  const token='a'.repeat(64),uuid=randomUUID(),time=Date.now();
  local.prepare("INSERT INTO players(uuid,name,verification,created_at,updated_at,email) VALUES(?,'Fixture_Player','email',?,?,'fixture@example.invalid')").run(uuid,time,time);
  local.prepare('INSERT INTO player_sessions VALUES(?,?,?)').run(createHash('sha256').update(token).digest('hex'),uuid,time+60000);
  const denied=await post('/api/submissions',{roundId:old,revision:1,answers:{},requestKey:randomUUID()},'src_player='+token);
  assert.equal(denied.status,403);
  assert.equal(local.prepare("SELECT value FROM app_meta WHERE key='current_round_id'").get().value,old);
  assert.equal(local.prepare('SELECT COUNT(*) total FROM submissions').get().total,1);
  local.close();
});
