import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {teamTemplateRosters} from '../server/team-template-rosters.js';

test('private poster projection includes unpublished assigned players and leaves stores untouched',()=>{
 const player=Object.freeze({id:'a'.repeat(32),name:'DraftPlayer',team:'蓝队',score:123,streamUrl:'private-stream',history:['private-history']}),event=Object.freeze({id:'draft-id',name:'Draft Event',published:false,mcSync:{apiKey:'private-key'}});
 const stores=new Map([['draft',{event,players:new Map([[player.id,player]]),saveNow(){throw Error('Projection must not save');}}],['removed',{event:{id:'removed',name:'Removed',siteLink:{missing:true}},players:new Map()}]]);
 const before=JSON.stringify([...stores.values()].map(store=>({event:store.event,players:[...store.players.values()]}))),data=teamTemplateRosters(stores);
 assert.equal(data.rounds.length,1);assert.equal(data.rounds[0].status,'draft');assert.deepEqual(data.rounds[0].players,[{name:'DraftPlayer',uuid:player.id,team:'蓝队'}]);
 assert.equal(JSON.stringify([...stores.values()].map(store=>({event:store.event,players:[...store.players.values()]}))),before);
 for(const secret of ['private-stream','private-history','private-key','score','mcSync'])assert.ok(!JSON.stringify(data).includes(secret));
});

test('Live private poster route requires bridge authorization and rejects mutation methods',{timeout:20000},async t=>{
 const directory=mkdtempSync(path.join(os.tmpdir(),'src-live-team-template-')),root=path.resolve(import.meta.dirname,'..'),key='isolated-live-poster-bridge';
 const child=spawn(process.execPath,['--input-type=module','-e',"const {leagues}=await import('./server/server.js');const event=leagues.create({name:'Unpublished Poster'});leagues.get(event.id,true).players.set('a'.repeat(32),{id:'a'.repeat(32),name:'LiveDraft',team:'蓝队'});"],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,SRC_HOST:'127.0.0.1',SRC_PORT:'0',SRC_DATA_FILE:path.join(directory,'leaderboard.json'),SRC_SEED:'empty',SRC_DISABLE_AUTH:'false',SRC_ADMIN_KEY:'isolated-live-poster-admin',SRC_ADMIN_CREDENTIALS_FILE:'',SRC_ACCOUNTS_INTERNAL_URL:'',SRC_ACCOUNTS_BRIDGE_KEY:'',SRC_REGISTRATION_INTERNAL_URL:'',SRC_MAIN_INTERNAL_URL:'',SRC_MAIN_ORIGIN:'',SRC_SITE_BRIDGE_KEY:key,SRC_PLAYER_COOKIE_DOMAIN:'',COOKIE_SECURE:'false'}});
 t.after(async()=>{if(child.exitCode===null){child.kill();await once(child,'exit');}assert.equal(path.dirname(path.resolve(directory)),path.resolve(os.tmpdir()));rmSync(directory,{recursive:true,force:true});});
 const origin=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Isolated Live startup timed out')),10000);child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('exit',()=>{clearTimeout(timer);reject(Error('Isolated Live exited'));});child.stdout.on('data',chunk=>{const match=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearTimeout(timer);resolve(match[0]);}});});
 const route=origin+'/api/internal/site-team-template-rosters';assert.equal((await fetch(route)).status,403);assert.equal((await fetch(route,{headers:{'x-src-site-bridge':'wrong'}})).status,403);
 const response=await fetch(route,{headers:{'x-src-site-bridge':key}}),data=await response.json();
 assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');
 const draft=data.rounds.find(round=>round.name==='Unpublished Poster');assert.equal(draft.status,'draft');assert.equal(draft.players[0].name,'LiveDraft');
 assert.equal((await fetch(route,{method:'POST',headers:{'x-src-site-bridge':key}})).status,405);
});
