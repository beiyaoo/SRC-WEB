import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Leagues} from '../server/leagues.js';
import {createSiteEvents} from '../server/site-events.js';
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'src-delete-')),file=path.join(dir,'leaderboard.json');let leagues=new Leagues(file);function close(){for(const store of leagues.stores.values())clearTimeout(store._saveTimer);leagues.saveAll();leagues.storage.close();}t.after(()=>{close();fs.rmSync(dir,{recursive:true,force:true});});return {get leagues(){return leagues;},restart(){close();leagues=new Leagues(file);return leagues;}};}
test('deleting an active archive clears scores and receipts, falls back, and survives restart',t=>{
 const f=fixture(t),l=f.leagues,id=l.create({name:'Archive',status:'ended'}).id,s=l.get(id,true),fallback=l.activeId;
 s.event.published=true;s.markDirty();s.saveNow();l.activate(id);
 l.storage.db.prepare('INSERT INTO sync_receipts VALUES(?,?,?,?,?)').run(id,'run',1,'digest',1);
 assert.throws(()=>l.remove(id,'wrong'),/确认/);l.remove(id,'Archive');assert.equal(l.activeId,fallback);assert.equal(l.storage.exists(s.dataFile),false);assert.equal(s._saveTimer,null);
 assert.equal(l.storage.db.prepare('SELECT count(*) AS n FROM sync_receipts WHERE event_id=?').get(id).n,0);
 assert.throws(()=>f.restart().get(id,true),/不存在/);
});
test('failed deletion rolls back database, selection and memory without broadcasting',t=>{
 const {leagues:l}=fixture(t),id=l.activeId,s=l.get(id,true),saved=l.saveManifest;let broadcasts=0;l.on('events',()=>broadcasts++);l.saveManifest=()=>{throw Error('disk full');};
 assert.throws(()=>l.remove(id,s.event.name),/disk full/);l.saveManifest=saved;assert.equal(l.get(id,true),s);assert.equal(l.activeId,id);assert.equal(l.storage.exists(s.dataFile),true);assert.equal(broadcasts,0);
});
test('deleting every event stays empty after restart and allows creating a new event',t=>{
 const f=fixture(t),l=f.leagues;for(const e of l.list(true)){const s=l.get(e.id,true);s.event.status='ended';l.remove(e.id,e.name);}assert.deepEqual(l.list(),[]);assert.equal(l.activeId,null);assert.deepEqual(f.restart().list(true),[]);
 const e=f.leagues.create({name:'New event'});assert.equal(f.leagues.get(e.id,true).event.name,'New event');
});
test('running events require exact name and explicit boolean confirmation in every active phase',t=>{
 const {leagues:l}=fixture(t);
 for(const phase of ['voting','playing','between','tiebreak','final']){
  const e=l.create({name:'Delete '+phase}),s=l.get(e.id,true);s.event.tournament.phase=phase;s.event.status='live';
  for(const flag of [undefined,false,'true',1])assert.throws(()=>l.remove(e.id,e.name,flag),/比赛进行中/);
  assert.throws(()=>l.remove(e.id,'wrong',true),/确认/);assert.equal(l.get(e.id,true),s);
  l.remove(e.id,e.name,true);assert.throws(()=>l.get(e.id,true),/不存在/);
 }
});
test('confirmed running deletion rolls back on storage failure and persists on success',t=>{
 const f=fixture(t),l=f.leagues,s=l.get(),id=s.event.id;s.event.tournament.phase='playing';s.event.status='live';s.markDirty();s.saveNow();
 const save=l.saveManifest;l.saveManifest=()=>{throw Error('disk full');};let broadcasts=0;l.on('events',()=>broadcasts++);
 assert.throws(()=>l.remove(id,s.event.name,true),/disk full/);l.saveManifest=save;
 assert.equal(l.get(id,true),s);assert.equal(l.activeId,id);assert.equal(l.storage.exists(s.dataFile),true);assert.equal(broadcasts,0);
 l.remove(id,s.event.name,true);assert.equal(broadcasts,1);assert.equal(s._saveTimer,null);assert.throws(()=>f.restart().get(id,true),/不存在/);
});
test('deleted linked events stay deleted through polling, in-flight roster requests, and restart',async t=>{
 const f=fixture(t),l=f.leagues,schedule={events:[{id:'delete-me',name:'Linked',startsAt:'2027-10-01T12:00:00Z'}],nextId:'delete-me'};
 let release;const service=createSiteEvents(l,{fetchRoster:()=>new Promise(r=>release=r)});service.applySchedule(schedule);
 const s=[...l.stores.values()].find(s=>s.event.siteLink),pending=service.updateRoster(s);l.remove(s.event.id,s.event.name);release({ready:false,reason:'pending'});await pending;service.applySchedule(schedule);assert.equal(l.storage.exists(s.dataFile),false);assert.ok(![...l.stores.values()].some(s=>s.event.siteLink));
 const restarted=f.restart();createSiteEvents(restarted).applySchedule(schedule);assert.ok(![...restarted.stores.values()].some(s=>s.event.siteLink));
});

test('main deletion removes a linked event from public access while retaining scores across restart',t=>{
 const f=fixture(t),l=f.leagues,event={id:'main-removed',name:'新联赛',startsAt:'2027-10-01T12:00:00Z'},service=createSiteEvents(l);
 service.applySchedule({events:[event],nextId:event.id});
 const store=[...l.stores.values()].find(s=>s.event.siteLink?.sourceId===event.id),id=store.event.id;
 store.event.tournament.rounds=[{number:1,gameId:'bunny-party',multiplier:1,scores:{'kept-player':37},teamScores:{'红色杀手兔':37},completedAt:Date.now()}];
 store.applyIngest({players:[{id:'kept-player',name:'Saved_Player',team:'红色杀手兔',score:37}]});store.event.tournament.phase='finished';store.saveNow();assert.equal(store.players.get('kept-player').score,37);
 service.applySchedule({events:[],nextId:null});
 assert.ok(!l.list().some(e=>e.id===id));assert.throws(()=>l.get(id),/不存在/);assert.equal(l.activeId,null);
 assert.equal(l.get(id,true).players.get('kept-player').score,37);
 const reopened=f.restart();assert.throws(()=>reopened.get(id),/不存在/);assert.equal(reopened.activeId,null);assert.equal(reopened.get(id,true).players.size,1);
 const restored=createSiteEvents(reopened);restored.applySchedule({events:[{...event,id:'replacement'}],nextId:'replacement'});
 const replacement=reopened.list().find(e=>e.siteLink?.sourceId==='replacement')||reopened.list().find(e=>e.id!==id);
 assert.ok(replacement);assert.notEqual(replacement.id,id);assert.equal(reopened.get(id,true).players.get('kept-player').score,37);assert.equal(reopened.get(id,true).event.siteLink.missing,true);
});

test('main deletion switches the active event to another publicly available event',t=>{
 const {leagues:l}=fixture(t),service=createSiteEvents(l),first={id:'main-first',name:'First',startsAt:'2027-10-01T12:00:00Z'},second={id:'main-second',name:'Second',startsAt:'2027-11-01T12:00:00Z'};
 service.applySchedule({events:[first,second],nextId:first.id});const old=l.activeId;
 service.applySchedule({events:[second],nextId:second.id});assert.notEqual(l.activeId,old);assert.equal(l.get().event.name,'Second');assert.deepEqual(l.list().map(e=>e.name),['Second']);
});
