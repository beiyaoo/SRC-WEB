import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {initializeDatabase} from '../lib/database.mjs';
import {createRounds} from '../lib/editions.mjs';
import {createOffers} from '../lib/offers.mjs';
import {createSiteEvents} from '../lib/site-events.mjs';
import {questions,settings} from '../lib/seed.mjs';

const uuid=name=>{const hex=createHash('md5').update(name).digest('hex');return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5');};
function add(db,round,name,{role='member',team='蓝队',debug=false,identity=uuid(name)}={}){
 const id=randomUUID();
 db.prepare('INSERT INTO submissions(id,player,player_uuid,answers,snapshot,revision,created_at,updated_at,request_key,round_id,is_debug) VALUES(?,?,?,?,?,1,?,?,?,?,?)').run(id,name,identity,JSON.stringify({contact_email:'private@example.test',private_answer:'never-export'}),'[]','2026-11-01','2026-11-01',randomUUID(),round,debug?1:0);
 db.prepare('INSERT INTO roster VALUES(?,?,?)').run(id,role,team);return id;
}

test('poster roster feed reads saved draft members without changing invitations or exposing private records',t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());initializeDatabase(db);
 db.prepare('INSERT INTO schema_config VALUES(1,1,?)').run(JSON.stringify({questions,settings:{...settings,open:false,registrationControl:'closed',events:[{name:'Future',date:'2040-01-01T19:00',subtitle:''}]}}));
 const rounds=createRounds(db),draft=rounds.current().id,confirmed=rounds.create('Confirmed'),removed=rounds.create('Removed');
 db.exec("ALTER TABLE submissions ADD COLUMN player_uuid TEXT; CREATE TABLE players(uuid TEXT PRIMARY KEY,name TEXT,email TEXT,verification TEXT,password_hash TEXT)");
 createOffers(db,rounds,{ready(){throw Error('No mail');},deliver(){throw Error('No mail');}});
 const site=createSiteEvents(db,rounds);
 db.prepare('INSERT INTO round_rosters(round_id,version,confirmed_version) VALUES(?,3,-1)').run(draft);
 db.prepare('INSERT INTO round_rosters(round_id,version,confirmed_version) VALUES(?,4,4)').run(confirmed);
 const member=add(db,draft,'Old_Name');
 db.prepare("INSERT INTO players VALUES(?,?,?,'email',?)").run(uuid('Old_Name'),'Current_Name','account-private@example.test','private-password-hash');
 add(db,draft,'Legacy_Name',{identity:null});
 add(db,draft,'Substitute',{role:'substitute'});add(db,draft,'Unassigned',{role:'pending',team:''});add(db,draft,'Debug_Player',{debug:true});add(db,draft,'Withdrawn',{role:'withdrawn'});add(db,draft,'No_Team',{team:''});
 add(db,confirmed,'PastPlayer');add(db,removed,'RemovedPlayer');
 db.prepare("INSERT INTO site_event_links(source_id,round_id,missing) VALUES('removed',?,1)").run(removed);
 db.prepare("INSERT INTO offers(id,submission_id,kind,role,team,email,token_hash,state,created_at,deadline,event_title,event_date) VALUES(?,?,'invite','member','蓝队',?,'private-token-hash','sent',1,2,'Future','2040-01-01')").run(randomUUID(),member,'offer-private@example.test');
 const before=db.prepare('SELECT total_changes() n').get().n;
 const result=site.teamTemplateRosters();
 assert.equal(db.prepare('SELECT total_changes() n').get().n,before,'feed performs no writes');
 assert.equal(db.prepare('SELECT state FROM offers').get().state,'sent','past deadline does not mutate invitation');
 assert.equal(result.rounds.length,2);
 const draftRow=result.rounds.find(round=>round.id===draft),confirmedRow=result.rounds.find(round=>round.id===confirmed);
 assert.equal(draftRow.status,'draft');assert.equal(confirmedRow.status,'confirmed');
 assert.deepEqual(draftRow.players.map(player=>player.name).sort(),['Current_Name','Legacy_Name','Substitute']);
 assert.equal(draftRow.players.find(player=>player.name==='Substitute').role,'substitute');assert.equal(draftRow.players.find(player=>player.name==='Substitute').team,'');
 assert.deepEqual(Object.keys(draftRow.players.find(player=>player.name==='Current_Name')).sort(),['name','role','team','uuid']);
 assert.equal(draftRow.players.find(player=>player.name==='Legacy_Name').uuid,undefined);
 for(const secret of ['private@example.test','account-private','password','token','never-export',member,'submission'])assert.equal(JSON.stringify(result).includes(secret),false,secret);
});

test('poster roster HTTP feed requires the local bridge key, rejects writes and imports draft assignments',{timeout:20000},async t=>{
 const folder=mkdtempSync(path.join(os.tmpdir(),'src-team-template-rosters-')),root=path.resolve(import.meta.dirname,'..'),bridge='isolated-team-template-bridge';
 const child=spawn(process.execPath,['server.mjs'],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,DATA_DIR:folder,HOST:'127.0.0.1',PORT:'0',COOKIE_SECURE:'false',ADMIN_PASSWORD:'',SRC_ADMIN_CREDENTIALS_FILE:'',SRC_ACCOUNTS_BRIDGE_KEY:'',SRC_ACCOUNTS_INTERNAL_URL:'',SRC_MAIN_INTERNAL_URL:'',SRC_SITE_BRIDGE_KEY:bridge,SRC_PLAYER_COOKIE_DOMAIN:'example.test',SRC_TMLST_PUBLIC_ORIGIN:'https://tmlst.example.test'}});
 let db;t.after(async()=>{db?.close();if(child.exitCode===null){child.kill();await once(child,'exit');}assert.equal(path.dirname(path.resolve(folder)),path.resolve(os.tmpdir()));rmSync(folder,{recursive:true,force:true});});
 const origin=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Isolated startup timed out')),10000);child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('exit',()=>{clearTimeout(timer);reject(Error('Isolated server exited'));});child.stdout.on('data',chunk=>{const match=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearTimeout(timer);resolve(match[0]);}});});
 db=new DatabaseSync(path.join(folder,'registration.sqlite'));db.exec('PRAGMA foreign_keys=ON');const round=db.prepare('SELECT id FROM rounds LIMIT 1').get().id;add(db,round,'Draft_Player');
 const route=origin+'/api/internal/site-team-template-rosters';
 assert.equal((await fetch(route)).status,403);assert.equal((await fetch(route,{headers:{'x-src-site-bridge':'wrong'}})).status,403);
 const response=await fetch(route,{headers:{'x-src-site-bridge':bridge}}),data=await response.json();
 assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');
 assert.equal(data.rounds[0].status,'draft');assert.equal(data.rounds[0].players[0].name,'Draft_Player');
 assert.equal((await fetch(route,{method:'POST',headers:{'x-src-site-bridge':bridge}})).status,405);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM offers').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM players').get().n,0);
 const returnRoute=origin+'/api/player/login-return?site=tmlst&next=%2F';
 assert.equal((await fetch(returnRoute)).status,401);
 const admin=uuid('TemplateAdmin'),regular=uuid('TemplateRegular'),insert=db.prepare("INSERT INTO players(uuid,name,email,verification,created_at,updated_at) VALUES(?,?,?,'email',1,1)");
 insert.run(admin,'TemplateAdmin','admin@example.test');insert.run(regular,'TemplateRegular','regular@example.test');
 const session=db.prepare('INSERT INTO player_sessions(token,uuid,expires) VALUES(?,?,?)');session.run(createHash('sha256').update('a'.repeat(64)).digest('hex'),admin,Date.now()+60000);session.run(createHash('sha256').update('b'.repeat(64)).digest('hex'),regular,Date.now()+60000);db.prepare('INSERT INTO account_admins VALUES(?,1)').run(admin);
 assert.equal((await fetch(returnRoute,{headers:{Cookie:'src_player='+'b'.repeat(64)}})).status,403);
 const adminReturn=await fetch(returnRoute,{headers:{Cookie:'src_player='+'a'.repeat(64)}});assert.equal(adminReturn.status,200);assert.equal((await adminReturn.json()).url,'https://tmlst.example.test/');
 assert.equal((await fetch(returnRoute+'&site=attacker',{headers:{Cookie:'src_player='+'a'.repeat(64)}})).status,400);
 db.prepare('DELETE FROM account_admins WHERE uuid=?').run(admin);assert.equal((await fetch(returnRoute,{headers:{Cookie:'src_player='+'a'.repeat(64)}})).status,403,'revoked admin cannot return');
});
