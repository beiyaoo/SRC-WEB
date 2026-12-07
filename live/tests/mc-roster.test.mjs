import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {Store} from '../server/store.js';
import {LeagueDatabase} from '../server/database.js';
import {bindSync,receiveSync,syncConfig,TEAM_IDS} from '../server/mc-sync.js';
import {FORMAT,TEAMS} from '../public/catalog.js';
import {newTournament} from '../public/tournament.js';

const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
const member=(n,teamId)=>({id:id(n),name:'Player'+n,teamId});
const red=member(1,'red'),blue=member(2,'blue'),extra=member(3,'cyan');
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'src-mc-roster-'));
  const dataFile=path.join(dir,'leaderboard.json'),storage=new LeagueDatabase(dataFile);
  const store=new Store({dataFile,storage,seed:'empty'});
  store.event={id:'test-event',name:'Test',format:FORMAT,status:'upcoming',tournament:newTournament()};
  store.applyIngest({replace:true,players:[red,blue].map(p=>({id:p.id,name:p.name,team:TEAMS[TEAM_IDS.indexOf(p.teamId)].name,online:false}))});
  bindSync(store,{serverId:'mc-main',runId:'run'});
  t.after(()=>{clearTimeout(store._saveTimer);storage.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  return store;
}
function round(players,complete=true){return {number:1,gameId:'rabbit-hole',multiplier:1,complete,startedAt:100,completedAt:200,
  players:players.map((p,i)=>({id:p.id,rawScore:(i+1)*100})),
  teams:TEAM_IDS.map((id,i)=>({id,rawScore:i===0?100:i===5?200:0,score:i===0?100:i===5?200:0}))};}
function packet(sequence,members=[red,blue],rounds=[]){return {schemaVersion:1,eventId:'test-event',serverId:'mc-main',runId:'run',sequence,resetGeneration:0,
  phase:rounds.length?'between':'setup',rounds,roster:members,players:members.map(p=>({id:p.id,online:true})),
  rosterSync:{authority:'minecraft',applied:true,players:members.length},remainingSeconds:0,clockRunning:false,paused:false};}
test('manual team change moves player and emits updated team without moving settled team scores',t=>{
  const store=fixture(t);receiveSync(store,packet(1,[red,blue],[round([red,blue])]));
  const before=structuredClone(store.event.tournament.rounds[0].teamScores);let patch;store.on('update',p=>patch=p);
  receiveSync(store,packet(2,[{...red,teamId:'pink'},blue],[round([red,blue])]));
  assert.equal(store.players.get(red.id).team,TEAMS[7].name);assert.equal(store.players.get(red.id).score,100);
  assert.deepEqual(store.event.tournament.rounds[0].teamScores,before);
  assert.equal(patch.players.find(p=>p.id===red.id).team,TEAMS[7].name);
  assert.equal(syncConfig(store,'mc-main','run').players.find(p=>p.id===red.id).teamId,'pink');
});
test('leave removes current entry and retains settled individual history across restart',t=>{
  const store=fixture(t);receiveSync(store,packet(1,[red,blue],[round([red,blue])]));let patch;store.on('update',p=>patch=p);
  receiveSync(store,packet(2,[blue],[round([red,blue])]));
  assert.equal(store.players.has(red.id),false);assert.deepEqual(patch.removed,[red.id]);
  assert.equal(store.event.tournament.rounds[0].scores[red.id],100);
  store.load();assert.equal(store.players.has(red.id),false);assert.equal(syncConfig(store,'mc-main','run').players.length,1);
});
test('leave all produces empty roster and can later accept a manually assigned replacement',t=>{
  const store=fixture(t);receiveSync(store,packet(1,[]));assert.equal(store.players.size,0);
  assert.deepEqual(syncConfig(store,'mc-main','run').players,[]);
  receiveSync(store,packet(2,[extra]));assert.equal(store.players.size,1);assert.equal(store.players.get(extra.id).team,TEAMS[4].name);
});
test('reassignment after leave keeps prior personal points; new entrant receives zero historical points',t=>{
  const store=fixture(t);const game=round([red,blue]);receiveSync(store,packet(1,[red,blue],[game]));
  receiveSync(store,packet(2,[blue],[game]));receiveSync(store,packet(3,[{...red,teamId:'green'},blue],[game]));
  assert.equal(store.players.get(red.id).score,100);
  const withNew=structuredClone(game);withNew.players.push({id:extra.id,rawScore:0});
  receiveSync(store,packet(4,[red,blue,extra],[withNew]));assert.equal(store.players.get(extra.id).score,0);
});
test('full snapshots tolerate skipped network delivery, reject stale versions, and retry idempotently',t=>{
  const store=fixture(t),latest=packet(5,[{...blue,teamId:'green'}]);receiveSync(store,latest);
  assert.equal(store.players.has(red.id),false);assert.equal(store.players.get(blue.id).team,TEAMS[3].name);
  assert.equal(receiveSync(store,latest).duplicate,true);
  assert.throws(()=>receiveSync(store,packet(4)),/过期/);
  assert.throws(()=>receiveSync(store,{...latest,roster:[]}),/不同内容/);
});
test('invalid roster, presence, history and binding packets leave state intact',t=>{
  const store=fixture(t);const game=round([red,blue]);receiveSync(store,packet(1,[red,blue],[game]));
  const baseline=JSON.stringify(store.snapshot());
  const invalid=[packet(2,[red,red],[game]),packet(2,[{...red,teamId:'white'},blue],[game]),packet(2,[{...red,name:'bad name'},blue],[game]),
    {...packet(2),serverId:'wrong'}, {...packet(2),rosterSync:{authority:'live',applied:true,players:2}},
    {...packet(2),players:[{id:red.id,online:true}]},
    packet(2,[blue],[{...game,players:[game.players[1]]}]),
    packet(2,[blue],[{...game,players:[...game.players,{id:blue.id,rawScore:0}]}]),
    packet(2,[red,blue],[{...game,players:game.players.map(p=>({...p,rawScore:-1}))}])];
  for(const body of invalid){assert.throws(()=>receiveSync(store,body));assert.equal(JSON.stringify(store.snapshot()),baseline);}
});
test('reset works after leave all; legacy plugin packets still work',t=>{
  const store=fixture(t);const legacy=packet(1);delete legacy.roster;legacy.rosterSync.authority='live';receiveSync(store,legacy);
  receiveSync(store,packet(2,[red,blue],[round([red,blue])]));receiveSync(store,packet(3,[],[round([red,blue])]));
  const reset={...packet(4,[]),resetGeneration:1,resetReason:'hc-reset-total-all'};receiveSync(store,reset);
  assert.equal(store.players.size,0);assert.equal(store.event.tournament.rounds.length,0);assert.equal(store.event.status,'upcoming');
});
test('database failure rolls back roster and sequence without publishing SSE',t=>{
  const store=fixture(t);let updates=0;store.on('update',()=>updates++);const original=store.storage.write;
  store.storage.write=()=>{throw Error('simulated disk error');};
  assert.throws(()=>receiveSync(store,packet(1,[])),/disk error/);store.storage.write=original;
  assert.equal(updates,0);assert.equal(store.players.size,2);assert.equal(store.event.mcSync.sequence,0);
  receiveSync(store,packet(1,[]));assert.equal(store.players.size,0);
});
test('HTTP public IP is accepted and origin paths and credential URLs are rejected',()=>{
  const configUrl=new URL('../server/config.js',import.meta.url).href;
  for(const [url,valid] of [['http://192.0.2.76:8787',true],['https://live.mcsrc.cn',true],['http://127.0.0.1:8787',true],['ftp://192.0.2.76',false],['http://192.0.2.76:8787/api',false],['http://user:pass@192.0.2.76:8787',false]]){
    const result=spawnSync(process.execPath,['--input-type=module','-e',`const {config}=await import(${JSON.stringify(configUrl)});console.log(config.syncPublicOrigin);`],{env:{...process.env,SRC_LIVE_PUBLIC_ORIGIN:url,SRC_MAIN_ORIGIN:''},encoding:'utf8'});
    assert.equal(result.status===0,valid,url);if(valid)assert.equal(result.stdout.trim(),url);
  }
});
