import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {passwordHash} from '../lib/passwords.mjs';

test('signup publication HTTP requires an administrator player, binds the selected edition and preserves invitations and accounts',{timeout:30000},async t=>{
  const folder=mkdtempSync(path.join(os.tmpdir(),'src-publication-signup-'));
  const bridge='publication-fixture-site-key',password='PublicationFixture123!';
  const published=new Map([['publication-one',0],['publication-two',0]]),calls=[];
  const revision=source=>createHash('sha256').update(source+':'+published.get(source)).digest('hex');
  const live=http.createServer(async(req,res)=>{
    assert.equal(req.headers['x-src-site-bridge'],bridge);assert.equal(req.headers.cookie,undefined);
    const url=new URL(req.url,'http://localhost');assert.equal(url.pathname,'/api/internal/site-roster-publication');
    let body;
    if(req.method==='POST'){const chunks=[];for await(const chunk of req)chunks.push(chunk);body=JSON.parse(Buffer.concat(chunks));}
    const source=body?.sourceId||url.searchParams.get('sourceId');assert.ok(published.has(source));calls.push({source,method:req.method});
    res.setHeader('Content-Type','application/json');
    if(body){
      if(body.revision!==revision(source)){res.writeHead(409);res.end(JSON.stringify({error:'分队名单或公布状态已更新'}));return;}
      published.set(source,published.get(source)+body.batchSize);
    }
    res.end(JSON.stringify({ok:true,eventId:source,revision:revision(source),publishedCount:published.get(source),totalTeams:8,teams:[]}));
  });
  live.listen(0,'127.0.0.1');await once(live,'listening');
  const child=spawn(process.execPath,['server.mjs'],{cwd:path.resolve(import.meta.dirname,'..'),windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,
    DATA_DIR:folder,HOST:'127.0.0.1',PORT:'0',COOKIE_SECURE:'false',ADMIN_PASSWORD:password,SRC_ADMIN_CREDENTIALS_FILE:'',SRC_MAIN_INTERNAL_URL:'',SRC_ACCOUNTS_INTERNAL_URL:'',SRC_ACCOUNTS_BRIDGE_KEY:'',SRC_PLAYER_COOKIE_DOMAIN:'',SRC_SITE_BRIDGE_KEY:bridge,SRC_LIVE_INTERNAL_URL:'http://127.0.0.1:'+live.address().port}});
  let db;
  t.after(async()=>{
    db?.close();if(child.exitCode===null){const stopped=once(child,'exit');child.kill();await stopped;}
    live.closeAllConnections();await new Promise(resolve=>live.close(resolve));
    assert.equal(path.dirname(path.resolve(folder)),path.resolve(os.tmpdir()));assert.ok(path.basename(folder).startsWith('src-publication-signup-'));rmSync(folder,{recursive:true,force:true});
  });
  const origin=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Publication signup fixture startup timed out')),10000);
    child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('exit',()=>{clearTimeout(timer);reject(Error('Publication signup fixture exited'));});
    child.stdout.on('data',chunk=>{const match=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearTimeout(timer);resolve(match[0]);}});
  });
  db=new DatabaseSync(path.join(folder,'registration.sqlite'));db.exec('PRAGMA foreign_keys=ON');
  const first=db.prepare('SELECT * FROM rounds LIMIT 1').get(),second='publication-second-round';
  db.prepare('INSERT INTO rounds(id,title,created_at,form_data) VALUES(?,?,?,?)').run(second,'Other edition',new Date().toISOString(),first.form_data);
  for(const [id,source]of [[first.id,'publication-one'],[second,'publication-two']])db.prepare('INSERT INTO site_event_links(source_id,round_id) VALUES(?,?)').run(source,id);
  const admin='11111111-1111-4111-8111-111111111111',player='22222222-2222-4222-8222-222222222222',hash=await passwordHash(password),now=Date.now();
  for(const[uuid,name,email]of[[admin,'Pub_Admin','publication-admin@example.com'],[player,'Pub_Player','publication-player@example.com']])db.prepare("INSERT INTO players(uuid,name,verification,created_at,updated_at,email,password_hash,sync_minecraft,minecraft_synced_at,minecraft_skin_checked_at) VALUES(?,?,'email',1,1,?,?,0,?,?)").run(uuid,name,email,hash,now,now);
  db.prepare('INSERT INTO account_admins VALUES(?,1)').run(admin);
  const before=db.prepare('SELECT uuid,name,email,password_hash FROM players ORDER BY uuid').all();
  async function call(route,{method='GET',body,cookie,originHeader=origin,status=200}={}){
    const response=await fetch(origin+route,{method,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{}),...(originHeader?{Origin:originHeader}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const data=await response.json();assert.equal(response.status,status,route+' '+JSON.stringify(data));return{response,data};
  }
  const endpoint=id=>'/api/admin/roster/publication?round='+encodeURIComponent(id);
  await call(endpoint(first.id),{status:401});assert.equal(calls.length,0);
  const login=async email=>(await call('/api/player/login',{method:'POST',body:{mode:'password',email,password}})).response.headers.get('set-cookie').split(';')[0];
  const userCookie=await login('publication-player@example.com');await call(endpoint(first.id),{cookie:userCookie,status:401});
  const legacy=(await call('/api/auth/login',{method:'POST',body:{password}})).response.headers.get('set-cookie').split(';')[0];
  await call(endpoint(first.id),{cookie:legacy,status:401});await call(endpoint(first.id),{cookie:legacy+'; '+userCookie,status:403});assert.equal(calls.length,0);
  const cookie=await login('publication-admin@example.com');
  const state=await call(endpoint(first.id),{cookie});assert.equal(state.data.publishedCount,0);assert.equal(state.response.headers.get('cache-control'),'private, no-store');
  for(const originHeader of[null,'https://foreign.example'])await call(endpoint(first.id),{method:'POST',cookie,body:{revision:state.data.revision,batchSize:1},originHeader,status:403});
  await call(endpoint(first.id)+'&sourceId=publication-two',{cookie,status:400});
  await call(endpoint(first.id),{method:'POST',cookie,body:{revision:state.data.revision,batchSize:1,sourceId:'publication-two'},status:400});
  const updated=await call(endpoint(first.id),{method:'POST',cookie,body:{revision:state.data.revision,batchSize:1,teamIds:['red']}});assert.equal(updated.data.publishedCount,1);
  await call(endpoint(first.id),{method:'POST',cookie,body:{revision:state.data.revision,batchSize:1},status:409});
  assert.equal((await call(endpoint(second),{cookie})).data.publishedCount,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM offers').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM submissions').get().n,0);
  assert.deepEqual(db.prepare('SELECT uuid,name,email,password_hash FROM players ORDER BY uuid').all(),before);
  const callCount=calls.length;db.prepare('DELETE FROM account_admins WHERE uuid=?').run(admin);await call(endpoint(first.id),{cookie,status:401});assert.equal(calls.length,callCount);
});
