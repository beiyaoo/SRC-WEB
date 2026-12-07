import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {randomUUID} from 'node:crypto';
import Store from '../server/store.js';import {LeagueDatabase} from '../server/database.js';
import {bindSync,receiveSync,TEAM_IDS} from '../server/mc-sync.js';
import {FORMAT,GAMES,FINAL,TEAMS} from '../public/catalog.js';import {newTournament,advanceClock,scoreboard} from '../public/tournament.js';
import {streamWindow} from '../public/bilibili.js';
function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'src-mc-sync-')),file=path.join(dir,'leaderboard.json');
  const db=new LeagueDatabase(file);t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const store=new Store({dataFile:file,storage:db,seed:'empty'});store.load();
  store.event.format=FORMAT;store.event.tournament=newTournament();
  const players=Array.from({length:24},(_,i)=>({id:randomUUID(),name:'Test'+i,team:TEAMS[Math.floor(i/3)].name}));
  store.applyIngest({players});bindSync(store,{serverId:'mc-main',runId:'run1'});
  const body={schemaVersion:1,eventId:store.event.id,serverId:'mc-main',runId:'run1',sequence:1,phase:'playing',remainingSeconds:30,players:players.map(p=>({id:p.id,online:true})),rounds:[{number:1,gameId:'bunny-party',multiplier:1.5,complete:false,startedAt:Date.now(),players:players.map(p=>({id:p.id,rawScore:101})),teams:TEAM_IDS.map(id=>({id,rawScore:303,score:455}))}]};
  return {store,body,db};
}
test('revealed game survives transfer, prepare and restart without creating scores or rounds',t=>{
 const {store,body,db}=fixture(t);
 const preview={...body,phase:'voting',rounds:[],upcomingGame:{number:1,gameId:'rabbit-hole'},clockLabel:'即将传送至游戏',clockRunning:true};
 receiveSync(store,preview);
 assert.equal(store.event.currentGame,'洞如脱兔');assert.equal(store.event.tournament.rounds.length,0);assert.equal(store.event.round,0);
 assert.ok(store.snapshot().players.every(p=>p.score===0));
 receiveSync(store,{...preview,sequence:2,phase:'preparing',clockLabel:'即将开始',remainingSeconds:180});
 const restored=new Store({dataFile:store.dataFile,storage:db,seed:'empty'});restored.load();
 assert.equal(restored.event.tournament.upcomingGame.gameId,'rabbit-hole');assert.equal(restored.event.tournament.remoteClock.seconds,180);
 receiveSync(store,{...preview,sequence:3,phase:'preparing',clockLabel:'即将开始',remainingSeconds:0});
 assert.equal(store.event.tournament.phase,'preparing');assert.equal(store.event.tournament.rounds.length,0);
 receiveSync(store,{...body,sequence:4,rounds:[{...body.rounds[0],gameId:'rabbit-hole'}]});
 assert.equal(store.event.tournament.upcomingGame,undefined);assert.equal(store.event.tournament.rounds.length,1);
 assert.equal(store.snapshot().players[0].score,101);
});
test('next-game preview preserves prior settlements and rejects invalid previews atomically',t=>{
 const {store,body}=fixture(t);const settled={...body,phase:'between',rounds:[{...body.rounds[0],complete:true,completedAt:Date.now()}]};receiveSync(store,settled);
 const preview={...settled,sequence:2,phase:'preparing',upcomingGame:{number:2,gameId:'rabbit-hole'}};
 for(const invalid of [{gameId:'no-game',number:2},{gameId:'bunny-party',number:2},{gameId:'rabbit-finale',number:2},{gameId:'rabbit-hole',number:1}]){
  assert.throws(()=>receiveSync(store,{...preview,upcomingGame:invalid}),/预告/);assert.equal(store.event.mcSync.sequence,1);
 }
 assert.throws(()=>receiveSync(store,{...preview,phase:'playing'}),/预告/);
 assert.throws(()=>receiveSync(store,{...preview,upcomingGame:undefined}),/缺少游戏/);
 receiveSync(store,preview);assert.equal(store.event.tournament.rounds.length,1);assert.equal(store.snapshot().players[0].score,101);
 const reset={...preview,sequence:3,phase:'setup',resetGeneration:1,resetReason:'hc-reset-total-all',rounds:[],upcomingGame:undefined,clockRunning:false,paused:false,remainingSeconds:0};
 receiveSync(store,reset);assert.equal(store.event.tournament.upcomingGame,undefined);assert.equal(store.event.currentGame,'');
});
test('RE hides uncompleted scores from snapshots, totals, SSE and persists final scores for settlement',t=>{
  const {store,body,db}=fixture(t);let patch;store.on('update',value=>patch=value);
  body.rounds[0].gameId='cave-quest';receiveSync(store,body);
  const view=store.snapshot();
  assert.deepEqual(view.event.tournament.rounds[0].scores,{});
  assert.deepEqual(view.event.tournament.rounds[0].teamScores,{});
  assert.equal(view.players[0].score,0);assert.equal(view.teamScores[0].score,0);
  assert.deepEqual(patch.event.tournament.rounds[0].scores,{});
  assert.equal(patch.players[0].score,0);assert.deepEqual(store.getPlayer(body.players[0].id).hist,[]);
  assert.equal(store.event.tournament.rounds[0].scores[body.players[0].id],101,'canonical score retained');
  const restored=new Store({dataFile:store.dataFile,storage:db,seed:'empty'});restored.load();
  assert.equal(restored.event.tournament.rounds[0].scores[body.players[0].id],101,'disk storage retains private scores');
  assert.deepEqual(restored.snapshot().event.tournament.rounds[0].scores,{},'restart still hides scores');
  receiveSync(store,{...body,sequence:2,phase:'between',rounds:[{...body.rounds[0],complete:true,completedAt:Date.now()}]});
  assert.equal(store.snapshot().players[0].score,101);assert.equal(store.snapshot().teamScores[0].score,455);
  assert.equal(patch.event.tournament.rounds[0].scores[body.players[0].id],101);
});
test('Explicit MC reset clears scores and games, retains roster/schedule, and rejects late old-generation packets',t=>{
  const {store,body,db}=fixture(t);body.rounds[0].complete=true;body.rounds[0].completedAt=Date.now();body.phase='between';
  store.event.scheduledAt='2026-10-01T12:00:00.000Z';receiveSync(store,body);
  const roster=[...store.players.values()].map(p=>({id:p.id,name:p.name,team:p.team}));
  const reset={...body,sequence:2,resetGeneration:1,resetReason:'hc-reset-total-all',phase:'setup',rounds:[],remainingSeconds:0,clockRunning:false,paused:false};
  assert.throws(()=>receiveSync(store,{...reset,resetReason:undefined}),/重置/);
  assert.throws(()=>receiveSync(store,{...reset,rounds:body.rounds}),/重置/);
  receiveSync(store,reset);const version=store.version;
  assert.equal(store.event.status,'upcoming');assert.equal(store.event.round,0);assert.equal(store.event.tournament.rounds.length,0);
  assert.equal(store.event.scheduledAt,'2026-10-01T12:00:00.000Z');assert.equal(store.event.mcSync.runId,'run1');
  assert.deepEqual([...store.players.values()].map(p=>({id:p.id,name:p.name,team:p.team})),roster);
  assert.ok(store.snapshot().players.every(p=>p.score===0&&p.hist.length===0));assert.ok(store.snapshot().teamScores.every(p=>p.score===0));
  assert.equal(store.storage.read(store.dataFile+'.before-mc-reset-1').event.tournament.rounds.length,1);
  assert.equal(receiveSync(store,reset).duplicate,true);assert.equal(store.version,version);
  assert.throws(()=>receiveSync(store,{...body,sequence:99}),/旧比赛/);
  assert.throws(()=>receiveSync(store,{...reset,sequence:3,resetGeneration:3}),/旧比赛/);
  assert.throws(()=>receiveSync(store,{...reset,sequence:3}),/原始版本/);
  receiveSync(store,{...body,sequence:3,resetGeneration:1,phase:'playing',rounds:[{...body.rounds[0],complete:false}]});
  assert.equal(store.event.status,'live');assert.equal(store.event.round,1);
  const restored=new Store({dataFile:store.dataFile,storage:db,seed:'empty'});restored.load();assert.equal(restored.event.mcSync.resetGeneration,1);
});
test('Reset archive, receipt and current event roll back together on persistence failure',t=>{
  const {store,body,db}=fixture(t);receiveSync(store,body);
  let broadcasts=0;store.on('update',()=>broadcasts++);
  db.db.exec("CREATE TRIGGER fail_reset BEFORE INSERT ON sync_receipts WHEN NEW.sequence=2 BEGIN SELECT RAISE(FAIL,'reset storage failure'); END");
  const reset={...body,sequence:2,resetGeneration:1,resetReason:'hc-reset-total-all',phase:'setup',rounds:[],remainingSeconds:0,clockRunning:false};
  assert.throws(()=>receiveSync(store,reset),/reset storage failure/);
  assert.equal(store.event.tournament.rounds.length,1);assert.equal(store.event.mcSync.resetGeneration,0);assert.equal(broadcasts,0);
  assert.equal(store.storage.exists(store.dataFile+'.before-mc-reset-1'),false);
  db.db.exec('DROP TRIGGER fail_reset');receiveSync(store,reset);assert.equal(store.event.status,'upcoming');assert.equal(broadcasts,1);
});
test('Full snapshots are durable, idempotent, ordered and isolated by run',t=>{
  const {store,body,db}=fixture(t);let updates=0;store.on('update',()=>updates++);
  receiveSync(store,body);const version=store.version;
  assert.equal(store.snapshot().players[0].score,101);assert.equal(store.snapshot().teamScores[0].score,455);
  assert.equal(receiveSync(store,body).duplicate,true);assert.equal(store.version,version);assert.equal(updates,1);
  assert.throws(()=>receiveSync(store,{...body,remainingSeconds:29}),/不同内容/);
  assert.throws(()=>receiveSync(store,{...body,runId:'other',sequence:2}),/绑定/);
  receiveSync(store,{...body,sequence:3});
  assert.throws(()=>receiveSync(store,{...body,sequence:2}),/过期/);
  const loaded=new Store({dataFile:store.dataFile,storage:db,seed:'empty'});loaded.load();
  assert.equal(loaded.event.mcSync.sequence,3);assert.equal(receiveSync(loaded,{...body,sequence:3}).duplicate,true);
});
test('Receipt and scores rollback together without an SSE update',t=>{
  const {store,body,db}=fixture(t);let updates=0;store.on('update',()=>updates++);
  db.db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON sync_receipts BEGIN SELECT RAISE(FAIL,'receipt failure'); END");
  assert.throws(()=>receiveSync(store,body),/receipt failure/);
  assert.equal(updates,0);assert.equal(store.event.mcSync.sequence,0);assert.equal(store.event.tournament.rounds.length,0);
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM sync_receipts').get().n,0);
  db.db.exec('DROP TRIGGER fail_receipt');receiveSync(store,body);assert.equal(updates,1);
});
test('MC clock cannot award a winner and settled rounds cannot disappear',t=>{
  const {store,body}=fixture(t);body.rounds[0].complete=true;body.rounds[0].completedAt=Date.now();body.phase='between';receiveSync(store,body);
  assert.throws(()=>receiveSync(store,{...body,sequence:2,rounds:[]}),/移除/);
  const final={...body,sequence:2,phase:'final',remainingSeconds:0,final:{teams:['red','blue'],goals:{red:1,blue:0},durationSeconds:180}};
  receiveSync(store,final);
  assert.equal(advanceClock(store.event.tournament,Date.now()+100000).phase,'final');
  assert.equal(store.event.tournament.final.winner,null);
  receiveSync(store,{...final,sequence:3,phase:'finished',final:{...final.final,winner:'red',finishedAt:Date.now()}});
  assert.equal(store.event.tournament.final.winner,TEAMS[0].name);
});

test('a real MC final supersedes the eighth-game break and keeps its clock and goals separate',t=>{
  const {store,body}=fixture(t);
  const start=Date.now()-3600000;
  const rounds=GAMES.slice(0,8).map((game,index)=>({
    ...body.rounds[0],number:index+1,gameId:game.id,complete:true,
    startedAt:start+index*1000,completedAt:start+index*1000+500,
  }));
  let update;
  store.on('update',patch=>{update=patch;});
  const rest={...body,rounds,phase:'between',remainingSeconds:31,clockLabel:'剩余时间',clockRunning:true};
  receiveSync(store,rest);
  assert.equal(update.event.tournament.phase,'between');
  assert.equal(update.event.tournament.rest.afterRound,8);
  assert.deepEqual(update.event.tournament.final.teams,[]);
  const totals=store.snapshot().teamScores;

  const final={teams:['red','blue'],goals:{red:0,blue:0},durationSeconds:180};
  const ready={...rest,sequence:2,phase:'final-ready',final,remainingSeconds:5,clockLabel:'重新开球倒计时'};
  receiveSync(store,ready);
  assert.equal(update.event.tournament.phase,'final-ready');
  assert.equal(update.event.tournament.rest,null);
  assert.equal(update.event.currentGame,FINAL.name);
  assert.deepEqual(update.event.tournament.final.goals,{[TEAMS[0].name]:0,[TEAMS[5].name]:0});

  const playing={...ready,sequence:3,phase:'final',remainingSeconds:143,clockLabel:'进球暂停',clockRunning:false,
    final:{...final,goals:{red:1,blue:0}}};
  receiveSync(store,playing);
  assert.equal(update.event.tournament.phase,'final');
  assert.equal(update.event.tournament.remoteClock.label,'进球暂停');
  assert.equal(update.event.tournament.remoteClock.seconds,143);
  assert.equal(update.event.tournament.remoteClock.running,false);
  assert.equal(scoreboard(store.event.tournament,store.snapshot().players,FINAL.id).teams[0].score,1);
  assert.deepEqual(store.snapshot().teamScores,totals);

  const tied={...playing,sequence:4,phase:'overtime',remainingSeconds:0,clockLabel:'决赛比赛计时',
    final:{...final,goals:{red:1,blue:1}}};
  receiveSync(store,tied);
  assert.equal(update.event.tournament.phase,'overtime');
  assert.equal(update.event.tournament.final.winner,null);
  const finishedAt=Date.now();
  receiveSync(store,{...tied,sequence:5,phase:'finished',final:{...final,goals:{red:2,blue:1},winner:'red',finishedAt}});
  assert.equal(update.event.tournament.phase,'finished');
  assert.equal(update.event.tournament.final.winner,TEAMS[0].name);
  assert.equal(store.event.tournament.final.finishedAt,finishedAt);
  assert.deepEqual(store.snapshot().teamScores,totals);
});

test('finished MC updates retain the first finish time, while an explicit reset permits a new finish',t=>{
  const {store,body,db}=fixture(t);
  const ended={...body,phase:'finished',rounds:[{...body.rounds[0],complete:true,completedAt:Date.now()}],final:{teams:['red','blue'],goals:{red:2,blue:1},winner:'red',durationSeconds:180,finishedAt:1000}};
  receiveSync(store,ended);
  const scores=structuredClone(store.event.tournament.rounds),goals=structuredClone(store.event.tournament.final.goals);
  receiveSync(store,{...ended,sequence:2,final:{...ended.final,finishedAt:2000}});
  assert.equal(store.event.tournament.final.finishedAt,1000,'later finished snapshots cannot move the post-event cutoff');
  assert.deepEqual(store.event.tournament.rounds,scores);assert.deepEqual(store.event.tournament.final.goals,goals);
  assert.throws(()=>receiveSync(store,{...ended,sequence:3,final:{...ended.final,finishedAt:-1}}),/同步数值/);
  assert.equal(store.event.mcSync.sequence,2,'incoming finish timestamps remain validated');
  delete store.event.tournament.final.finishedAt;
  receiveSync(store,{...ended,sequence:3,final:{...ended.final,finishedAt:3000}});
  assert.equal(store.event.tournament.final.finishedAt,null,'old missing finish time is not recreated by a later snapshot');
  const restored=new Store({dataFile:store.dataFile,storage:db,seed:'empty'});restored.load();
  assert.equal(restored.event.tournament.final.finishedAt,null);
  receiveSync(store,{...body,sequence:4,resetGeneration:1,resetReason:'hc-reset-total-all',phase:'setup',rounds:[],remainingSeconds:0,clockRunning:false,paused:false});
  receiveSync(store,{...ended,sequence:5,resetGeneration:1,final:{...ended.final,finishedAt:4000}});
  assert.equal(store.event.tournament.final.finishedAt,4000,'a new reset generation has its own finish boundary');
  assert.deepEqual(store.event.tournament.rounds,scores);assert.deepEqual(store.event.tournament.final.goals,goals);
});

test('Live roster receipt validates assignments count, persists, and never changes score values',t=>{
  const {store,body,db}=fixture(t);
  assert.throws(()=>receiveSync(store,{...body,rosterSync:{authority:'live',applied:true,players:1}}),/回执无效/);
  assert.equal(store.event.mcSync.sequence,0);
  receiveSync(store,{...body,rosterSync:{authority:'live',applied:true,players:24}});
  assert.deepEqual(store.event.mcSync.rosterSync,{authority:'live',applied:true,players:24,online:24});
  assert.equal(store.snapshot().players[0].score,101);assert.equal(store.snapshot().teamScores[0].score,455);
  const restored=new Store({dataFile:store.dataFile,storage:db,seed:'empty'});restored.load();assert.equal(restored.event.mcSync.rosterSync.applied,true);
  receiveSync(store,{...body,sequence:2});assert.equal(store.event.mcSync.rosterSync,undefined,'old plugin packets must not claim current team application');
});

test('Decision Dome starts an event with no game rounds and no edition-title comparison',t=>{
  const {store,body}=fixture(t);store.event.name='SRC B7';
  const stages=['准备投票','游戏介绍','游戏投票','即将传送至游戏'];
  for(const [index,label] of stages.entries()){
    receiveSync(store,{...body,sequence:index+1,rounds:[],phase:'voting',clockLabel:label,remainingSeconds:20-index,clockRunning:true});
    assert.equal(store.event.status,'live');assert.equal(store.event.tournament.phase,'voting');
    assert.equal(store.event.tournament.remoteClock.label,label);assert.equal(store.event.tournament.remoteClock.seconds,20-index);
    assert.equal(store.event.tournament.rounds.length,0);assert.equal(store.event.round,0);
  }
  receiveSync(store,{...body,sequence:5});assert.equal(store.event.tournament.phase,'playing');assert.equal(store.event.round,1);
});

test('MC pause origin survives heartbeats, duplicate delivery and restart; resume and reset start a new pause',t=>{
  const start=Date.parse('2026-11-08T12:00:00Z'),minute=60000;
  let now=start;t.mock.method(Date,'now',()=>now);
  const {store,body,db}=fixture(t),paused={...body,paused:true};
  receiveSync(store,paused);
  const scores=structuredClone(store.event.tournament.rounds),players=structuredClone(store.players);
  assert.equal(store.event.tournament.pause.startedAt,start);
  now+=29*minute;
  receiveSync(store,{...paused,sequence:2});
  assert.equal(store.event.tournament.pause.startedAt,start,'fresh paused heartbeats cannot postpone stream closure');
  assert.equal(store.event.mcSync.receivedAt,now);
  const restored=new Store({dataFile:store.dataFile,storage:db,seed:'empty'});restored.load();
  assert.equal(restored.event.tournament.pause.startedAt,start,'the same continuous pause survives restart');
  now=start+30*minute;
  receiveSync(restored,{...paused,sequence:3});
  assert.equal(streamWindow(restored.event,now).reason,'pause-timeout','fresh MC traffic cannot reopen a thirty-minute pause');
  now+=minute;
  assert.equal(receiveSync(restored,{...paused,sequence:3}).duplicate,true);
  assert.equal(restored.event.mcSync.receivedAt,start+30*minute,'a duplicate packet is not a new heartbeat');
  assert.throws(()=>receiveSync(restored,{...paused,sequence:2,remainingSeconds:29}),/不同内容/);
  assert.equal(restored.event.tournament.pause.startedAt,start);
  receiveSync(restored,{...body,sequence:4,paused:false});
  assert.equal(restored.event.tournament.pause,null);
  assert.equal(streamWindow(restored.event,now).visible,true);
  now+=minute;
  receiveSync(restored,{...paused,sequence:5});
  assert.equal(restored.event.tournament.pause.startedAt,now,'a later pause gets its own origin');
  assert.deepEqual(restored.event.tournament.rounds,scores);
  assert.deepEqual([...restored.players].map(([id,p])=>[id,p.score,p.hist]),[...players].map(([id,p])=>[id,p.score,p.hist]),'viewing timeouts do not alter scores or history');
  now+=minute;
  receiveSync(restored,{...body,sequence:6,resetGeneration:1,resetReason:'hc-reset-total-all',phase:'setup',rounds:[],remainingSeconds:0,clockRunning:false,paused:false});
  assert.equal(restored.event.tournament.pause,null);
  now+=minute;
  receiveSync(restored,{...paused,sequence:7,resetGeneration:1});
  assert.equal(restored.event.tournament.pause.startedAt,now,'a reset generation never inherits the previous pause');
});
