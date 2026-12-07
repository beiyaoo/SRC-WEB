import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Leagues } from '../server/leagues.js';
import { resultState, saveManualResult } from '../server/manual-result.js';
import { bindSync, receiveSync } from '../server/mc-sync.js';
import { tournamentAction, tickTournament } from '../server/competition.js';
import { participantLimit, teamSize } from '../public/tournament.js';
import { TEAMS } from '../public/catalog.js';
import { scoreHistory, scoreHistoryVisible, gamePlayerScores } from '../public/score-history.js';
import {streamWindow} from '../public/bilibili.js';

function fixture(t, status = 'upcoming') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'src-manual-result-'));
  const leagues = new Leagues(path.join(directory, 'leaderboard.json'));
  t.after(() => { leagues.saveAll(); leagues.storage.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const store = leagues.get(leagues.create({ name: 'Result QA', status }).id, true);
  store.applyIngest({ players: [0, 1].map(i => ({ id: randomUUID(), name: 'Player' + i, team: TEAMS[i].name, ...(status === 'ended' ? { score: 100 + i } : {}) })) });
  store.saveNow(); return { leagues, store };
}
const input = (store, extra = {}) => ({ action: 'finish', confirmName: store.event.name, revision: resultState(store).revision, winner: TEAMS[0].name, reason: '裁判确认', ...extra });

test('new events default to four while existing legacy events keep three', t => {
  const { leagues, store } = fixture(t);
  assert.equal(participantLimit(store.event.tournament), 32);
  const old = leagues.get(leagues.create({ name: 'Legacy', teamSize: 3 }).id, true);
  delete old.event.tournament.teamSize; old.markDirty(); old.saveNow();
  const reopened = new Leagues(leagues.dataFile);
  try { assert.equal(teamSize(reopened.get(old.event.id, true).event.tournament), 3); assert.equal(participantLimit(reopened.get(store.event.id, true).event.tournament), 32); }
  finally { reopened.saveAll(); reopened.storage.close(); }
});

test('manual finish preserves scores and goals, broadcasts once, and correction survives restart', t => {
  const { leagues, store } = fixture(t);
  const ids = [...store.players.keys()];
  store.event.tournament.phase = 'playing';
  store.event.tournament.rounds = [{ number: 1, gameId: 'bunny-party', multiplier: 1.5, scores: { [ids[0]]: 123, [ids[1]]: 456 }, teamScores: { [TEAMS[0].name]: { rawScore: 123, score: 185 }, [TEAMS[1].name]: { rawScore: 456, score: 684 } }, startedAt: 1, completedAt: null }];
  store.event.tournament.final.teams = [TEAMS[0].name, TEAMS[1].name]; store.event.tournament.final.goals = { [TEAMS[0].name]: 1, [TEAMS[1].name]: 9 };
  store.applyIngest({ players: [] });
  const before = structuredClone(store.snapshot()), oldState = resultState(store), rounds = structuredClone(store.event.tournament.rounds);
  let updates = 0; store.on('update', () => updates++);
  saveManualResult(store, input(store), { type: 'signup', uuid: 'a1'.repeat(16), name: 'SyntheticAdmin' }, 1000);
  assert.equal(updates, 1); assert.equal(store.event.status, 'ended'); assert.equal(store.event.tournament.phase, 'finished');
  assert.equal(store.event.tournament.manualResult.rosterStarted,true,'a correction retains the previous actual playing phase');
  assert.equal(store.event.tournament.final.finishedAt, 1000);
  assert.deepEqual(store.event.tournament.rounds, rounds); assert.deepEqual(store.snapshot().players.map(p => p.score), before.players.map(p => p.score));
  assert.equal(store.event.tournament.final.goals[TEAMS[1].name], 9); assert.equal(store.event.tournament.final.winner, TEAMS[0].name);
  assert.throws(() => saveManualResult(store, { ...input(store), revision: oldState.revision }), e => e.statusCode === 409);
  saveManualResult(store, input(store, { action: 'champion', winner: TEAMS[1].name }), undefined, 2000);
  assert.equal(store.event.tournament.final.winner, TEAMS[1].name); assert.equal(tickTournament(store, 9999999), false);
  assert.equal(store.event.tournament.final.finishedAt, 1000, 'champion corrections preserve the original finish boundary');
  assert.throws(() => tournamentAction(store, { type: 'open-vote' }), /锁定/);
  const records = leagues.storage.db.prepare("SELECT payload FROM documents WHERE key LIKE 'manual-results/%'").all().map(r => JSON.parse(r.payload));
  assert.equal(records.length, 2); assert.ok(records.some(r => r.actor.name === 'SyntheticAdmin' && r.previous.phase === 'playing'));
  const reopened = new Leagues(leagues.dataFile);
  try { const saved = reopened.get(store.event.id, true); assert.equal(saved.event.tournament.final.winner, TEAMS[1].name); assert.deepEqual(saved.event.tournament.rounds, rounds); }
  finally { reopened.saveAll(); reopened.storage.close(); }
});

test('correcting or finishing an already-ended event does not invent a missing finish time', t => {
  const { store } = fixture(t);
  store.event.status = 'ended'; store.event.tournament.phase = 'finished';
  for (const missing of [null, undefined, 0]) {
    store.event.tournament.final.finishedAt = missing;
    saveManualResult(store, input(store, { action: 'champion' }), undefined, 2000000);
    assert.equal(store.event.tournament.final.finishedAt, missing);
    saveManualResult(store, input(store, { action: 'finish' }), undefined, 3000000);
    assert.equal(store.event.tournament.final.finishedAt, missing);
  }
});

test('invalid winner, missing confirmation, bad reason and premature correction leave all state unchanged', t => {
  const { store } = fixture(t), before = structuredClone(store.event), version = store.version;
  for (const extra of [{ winner: '未知队伍' }, { winner: 5 }, { confirmName: 'wrong' }, { reason: '' }, { reason: 'x'.repeat(301) }, { action: 'champion' }, { action: 'reset' }]) assert.throws(() => saveManualResult(store, input(store, extra)));
  assert.deepEqual(store.event, before); assert.equal(store.version, version);
  saveManualResult(store, input(store, { winner: null })); assert.equal(store.event.tournament.final.winner, null); assert.equal(resultState(store).ended, true);
});

test('archived champion changes preserve imported personal/team scores and archive behavior', t => {
  const { store } = fixture(t, 'ended');
  store.event.tournament.archivedTeamScores = { [TEAMS[0].name]: 800, [TEAMS[1].name]: 500 };
  store.applyIngest({ players: [] }); const before = structuredClone(store.snapshot());
  saveManualResult(store, input(store, { action: 'champion' }));
  assert.equal(store.event.tournament.phase, 'archived'); assert.equal(store.event.tournament.final.winner, TEAMS[0].name);
  assert.deepEqual(store.snapshot().players.map(p => p.score), before.players.map(p => p.score));
  assert.deepEqual(store.snapshot().teamScores, before.teamScores);
  tournamentAction(store, { type: 'archive-scores', teams: [{ name: TEAMS[0].name, score: 900 }] });
  assert.equal(store.event.tournament.final.winner, TEAMS[0].name);
});

test('manual result blocks MC snapshots including explicit MC reset without rewriting receipts', t => {
  const { store, leagues } = fixture(t); bindSync(store, { serverId: 'mc', runId: 'result' });
  saveManualResult(store, input(store)); const before = structuredClone(store.event), version = store.version;
  const body = { serverId: 'mc', runId: 'result', sequence: 1, resetGeneration: 1, resetReason: 'hc-reset-total-all', phase: 'setup', rounds: [] };
  assert.throws(() => receiveSync(store, body), e => e.statusCode === 409 && /锁定/.test(e.message));
  assert.deepEqual(store.event, before); assert.equal(store.version, version);
  assert.equal(leagues.storage.db.prepare('SELECT COUNT(*) AS n FROM sync_receipts').get().n, 0);
});

test('storage failure rolls back result, private audit and memory without publishing', t => {
  const { store, leagues } = fixture(t), before = structuredClone(store.event), version = store.version;
  let updates = 0; store.on('update', () => updates++);
  const write = leagues.storage.write.bind(leagues.storage); leagues.storage.write = (file, value) => { if (file === store.dataFile) throw Error('Synthetic write failure'); return write(file, value); };
  try { assert.throws(() => saveManualResult(store, input(store)), /Synthetic write failure/); }
  finally { leagues.storage.write = write; }
  assert.deepEqual(store.event, before); assert.equal(store.version, version); assert.equal(updates, 0);
  assert.equal(leagues.storage.db.prepare("SELECT COUNT(*) AS n FROM documents WHERE key LIKE 'manual-results/%'").get().n, 0);
});

for (const reasonType of ['system-fault', 'custom']) test(`${reasonType} finish hides only the chart, survives restart and stays hidden after champion corrections`, t => {
  const { leagues, store } = fixture(t), ids = [...store.players.keys()];
  bindSync(store, { serverId: 'mc', runId: 'abnormal-result' });
  store.event.status = 'live'; store.event.tournament.phase = 'playing';
  store.event.tournament.rounds = [{ number: 1, gameId: 'bunny-party', multiplier: 1.5, complete: true,
    scores: { [ids[0]]: 123, [ids[1]]: 456 }, teamScores: { [TEAMS[0].name]: { rawScore: 123, score: 185 }, [TEAMS[1].name]: { rawScore: 456, score: 684 } }, startedAt: 1, completedAt: 2 }];
  store.event.tournament.final.teams = [TEAMS[0].name, TEAMS[1].name];
  store.event.tournament.final.goals = { [TEAMS[0].name]: 2, [TEAMS[1].name]: 1 };
  store.applyIngest({ players: [] });
  const before = structuredClone(store.snapshot()), history = scoreHistory(store.event, before.players), privateReason = 'Synthetic private operator detail';
  saveManualResult(store, input(store, { endReasonType: reasonType, reason: privateReason }), undefined, 1000);
  assert.equal(resultState(store).reasonType, reasonType); assert.equal(resultState(store).hideScoreHistory, true);
  assert.equal(scoreHistoryVisible(store.event), false);
  assert.deepEqual(scoreHistory(store.event, before.players).games, history.games);
  assert.deepEqual(scoreHistory(store.event, before.players).teams, history.teams);
  assert.deepEqual(gamePlayerScores(store.event.tournament, before.players, 'bunny-party').map(p => p.score), [456, 123]);
  assert.deepEqual(store.snapshot().players.map(p => p.score), before.players.map(p => p.score));
  assert.deepEqual(store.snapshot().teamScores, before.teamScores);
  assert.equal(JSON.stringify(store.snapshot()).includes(privateReason), false, 'private explanation never enters public event or log');
  assert.throws(() => receiveSync(store, { serverId: 'mc', runId: 'abnormal-result', sequence: 1 }), e => e.statusCode === 409 && /锁定/.test(e.message));
  const reopened = new Leagues(leagues.dataFile);
  try {
    const saved = reopened.get(store.event.id, true);
    assert.equal(saved.event.tournament.manualResult.reasonType, reasonType);
    assert.equal(saved.event.tournament.manualResult.hideScoreHistory, true);
    assert.equal(scoreHistoryVisible(saved.event), false);
    saveManualResult(saved, input(saved, { action: 'champion', winner: TEAMS[1].name }), undefined, 2000);
    saveManualResult(saved, input(saved, { action: 'finish' }), undefined, 3000);
    assert.equal(saved.event.tournament.manualResult.reasonType, reasonType);
    assert.equal(saved.event.tournament.manualResult.hideScoreHistory, true);
    assert.equal(saved.event.tournament.final.finishedAt, 1000);
    assert.equal(scoreHistoryVisible(saved.event), false, 'omitted new fields cannot bring back the chart');
    assert.deepEqual(saved.event.tournament.rounds, store.event.tournament.rounds);
    assert.deepEqual(saved.event.tournament.final.goals, store.event.tournament.final.goals);
    const records = reopened.storage.db.prepare("SELECT payload FROM documents WHERE key LIKE 'manual-results/%'").all().map(r => JSON.parse(r.payload));
    assert.ok(records.some(record => record.reason === privateReason && record.reasonType === reasonType));
  } finally { reopened.saveAll(); reopened.storage.close(); }
});

test('ended results can repeatedly change their ending type with or without a champion correction while preserving all scores and the original finish boundary',t=>{
  const {leagues,store}=fixture(t),ids=[...store.players.keys()],actor={type:'signup',uuid:'a1'.repeat(16),name:'SyntheticAdmin'};
  bindSync(store,{serverId:'mc',runId:'type-corrections'});
  store.event.status='live';store.event.tournament.phase='playing';
  store.event.tournament.rounds=[{number:1,gameId:'bunny-party',multiplier:1.5,scores:{[ids[0]]:123,[ids[1]]:456},teamScores:{[TEAMS[0].name]:{rawScore:123,score:185},[TEAMS[1].name]:{rawScore:456,score:684}},startedAt:1,completedAt:2}];
  store.event.tournament.final.teams=[TEAMS[0].name,TEAMS[1].name];
  store.event.tournament.final.goals={[TEAMS[0].name]:2,[TEAMS[1].name]:1};
  store.applyIngest({players:[]});
  const before=structuredClone(store.snapshot({admin:true})),rounds=structuredClone(store.event.tournament.rounds),goals=structuredClone(store.event.tournament.final.goals);
  const finish=1000;
  saveManualResult(store,input(store,{endReasonType:'system-fault'}),actor,finish);
  const patches=[];store.on('update',patch=>patches.push(patch));
  const types=['normal','system-fault','custom','normal','custom','normal'];
  for(const [index,reasonType]of types.entries()){
    const previous=resultState(store),winner=index<3?TEAMS[0].name:TEAMS[1].name,reason='Private type correction '+index;
    saveManualResult(store,input(store,{action:'champion',winner,endReasonType:reasonType,reason}),actor,finish+(index+1)*3600000);
    const current=resultState(store),snapshot=store.snapshot({admin:true});
    assert.equal(current.reasonType,reasonType);assert.equal(current.hideScoreHistory,reasonType!=='normal');assert.equal(current.winner,winner);
    assert.notEqual(current.revision,previous.revision);assert.equal(store.event.status,'ended');assert.equal(store.event.tournament.phase,'finished');
    assert.equal(store.event.tournament.final.finishedAt,finish);assert.deepEqual(store.event.tournament.rounds,rounds);assert.deepEqual(store.event.tournament.final.goals,goals);
    assert.deepEqual(snapshot.players,before.players);assert.deepEqual(snapshot.teamScores,before.teamScores);
    assert.equal(scoreHistoryVisible(store.event),reasonType==='normal');
    assert.equal(streamWindow(store.event,finish+31*60000,store.event.id).visible,false,'result corrections cannot extend post-match viewing');
    assert.equal(patches.length,index+1,'one committed update per correction');
    assert.equal(patches.at(-1).event.tournament.manualResult.reasonType,reasonType);
    assert.equal(patches.at(-1).event.tournament.manualResult.hideScoreHistory,reasonType!=='normal');
    assert.equal(JSON.stringify(patches.at(-1)).includes(reason),false,'operation reasons remain private');
    const unchanged=structuredClone(store.event),version=store.version;
    assert.throws(()=>saveManualResult(store,{...input(store,{action:'champion',endReasonType:reasonType}),revision:previous.revision}),error=>error.statusCode===409);
    assert.throws(()=>receiveSync(store,{serverId:'mc',runId:'type-corrections',sequence:index+1,resetGeneration:1,resetReason:'hc-reset-total-all',phase:'setup',rounds:[]}),error=>error.statusCode===409&&/锁定/.test(error.message));
    assert.throws(()=>tournamentAction(store,{type:'open-vote'}),/锁定/);assert.equal(tickTournament(store,999999999),false);
    assert.deepEqual(store.event,unchanged);assert.equal(store.version,version);
    const reopened=new Leagues(leagues.dataFile);
    try{
      const saved=reopened.get(store.event.id,true),state=resultState(saved);
      assert.equal(state.reasonType,reasonType);assert.equal(state.winner,winner);assert.equal(scoreHistoryVisible(saved.event),reasonType==='normal');
      assert.equal(saved.event.tournament.final.finishedAt,finish);assert.deepEqual(saved.event.tournament.rounds,rounds);assert.deepEqual(saved.event.tournament.final.goals,goals);
    }finally{reopened.saveAll();reopened.storage.close();}
  }
  const records=leagues.storage.db.prepare("SELECT payload FROM documents WHERE key LIKE 'manual-results/%'").all().map(row=>JSON.parse(row.payload));
  for(const [index,reasonType]of types.entries()){
    const record=records.find(item=>item.reason==='Private type correction '+index);assert.ok(record);assert.equal(record.reasonType,reasonType);assert.equal(record.actor.name,actor.name);assert.ok(record.previous.manualResult);
  }
  assert.equal(leagues.storage.db.prepare('SELECT COUNT(*) n FROM sync_receipts').get().n,0);
});

test('archived results permit type corrections and explicit normal clears an old hidden-chart policy, while omitted fields preserve it',t=>{
  const {store}=fixture(t,'ended');
  saveManualResult(store,input(store,{action:'champion',endReasonType:'custom'}),undefined,1000);
  assert.equal(store.event.tournament.phase,'archived');assert.equal(scoreHistoryVisible(store.event),false);
  saveManualResult(store,input(store,{action:'champion',endReasonType:'normal'}),undefined,2000);
  assert.equal(resultState(store).reasonType,'normal');assert.equal(scoreHistoryVisible(store.event),true);assert.equal(store.event.tournament.final.finishedAt,null);
  store.event.tournament.manualResult.hideScoreHistory=true;
  saveManualResult(store,input(store,{action:'champion'}),undefined,3000);assert.equal(scoreHistoryVisible(store.event),false);
  saveManualResult(store,input(store,{action:'champion',endReasonType:'normal'}),undefined,4000);assert.equal(scoreHistoryVisible(store.event),true);
});

test('a natural MC finish without round or final-start records retains kickoff proof through later result corrections and reopening',t=>{
  const {leagues,store}=fixture(t);bindSync(store,{serverId:'mc',runId:'direct-final'});
  receiveSync(store,{schemaVersion:1,eventId:store.event.id,serverId:'mc',runId:'direct-final',sequence:1,phase:'finished',remainingSeconds:0,clockRunning:false,
    players:[...store.players.values()].map(player=>({id:player.id,online:true})),rounds:[],
    final:{teams:['red','orange'],goals:{red:2,orange:1},durationSeconds:300,winner:'red',finishedAt:1000}});
  assert.equal(store.event.tournament.phase,'finished');assert.equal(store.event.tournament.manualResult,undefined);
  assert.equal(store.event.tournament.final.startedAt,null);assert.deepEqual(store.event.tournament.rounds,[]);
  const goals=structuredClone(store.event.tournament.final.goals),scores=store.snapshot({admin:true}).players.map(player=>[player.id,player.score]);
  for(const [index,endReasonType]of ['custom','normal','system-fault','normal'].entries()){
    saveManualResult(store,input(store,{action:'champion',endReasonType}),undefined,2000+index*1000);
    assert.equal(store.event.tournament.manualResult.rosterStarted,true);assert.equal(store.event.tournament.final.finishedAt,1000);
    assert.equal(store.event.tournament.final.startedAt,null);assert.deepEqual(store.event.tournament.rounds,[]);assert.deepEqual(store.event.tournament.final.goals,goals);
    assert.deepEqual(store.snapshot({admin:true}).players.map(player=>[player.id,player.score]),scores);
  }
  const reopened=new Leagues(leagues.dataFile);
  try{
    const saved=reopened.get(store.event.id,true);assert.equal(saved.event.tournament.manualResult.rosterStarted,true);
    saveManualResult(saved,input(saved,{action:'champion',endReasonType:'custom',winner:TEAMS[1].name}),undefined,7000);
    assert.equal(saved.event.tournament.manualResult.rosterStarted,true);assert.equal(saved.event.tournament.final.finishedAt,1000);
  }finally{reopened.saveAll();reopened.storage.close();}
});

test('pre-match manual endings never acquire kickoff proof from their own finished phase, status, schedule or finish timestamp',t=>{
  const {store}=fixture(t);
  store.event.status='live';store.event.scheduledAt='2000-01-01T00:00:00Z';store.event.startedAt=100;
  store.event.tournament.final.finishedAt=500;
  assert.throws(()=>saveManualResult(store,input(store,{rosterStarted:true})),/未知字段/);
  saveManualResult(store,input(store,{endReasonType:'custom'}),undefined,1000);
  assert.equal(store.event.tournament.phase,'finished');assert.equal(store.event.tournament.manualResult.rosterStarted,false);
  for(const endReasonType of ['normal','system-fault','custom','normal']){
    saveManualResult(store,input(store,{action:'champion',endReasonType}),undefined,2000);
    assert.equal(store.event.tournament.manualResult.rosterStarted,false);assert.equal(store.event.tournament.final.finishedAt,500);
  }
  delete store.event.tournament.manualResult.rosterStarted;
  saveManualResult(store,input(store,{action:'champion'}),undefined,3000);
  assert.equal(store.event.tournament.manualResult.rosterStarted,false,'legacy manual results cannot use their synthetic finished phase as kickoff proof');
});

test('legacy manual results can recover actual kickoff evidence only from valid recorded game or final starts',t=>{
  for(const startKind of ['round','final']){
    const {store}=fixture(t);saveManualResult(store,input(store),undefined,1000);
    for(const startedAt of [null,0,-1,'100',NaN,Infinity,100]){
      delete store.event.tournament.manualResult.rosterStarted;
      store.event.tournament.rounds=startKind==='round'?[{number:1,gameId:'bunny-party',startedAt,scores:{},teamScores:{}}]:[];
      store.event.tournament.final.startedAt=startKind==='final'?startedAt:null;
      saveManualResult(store,input(store,{action:'champion'}),undefined,2000);
      assert.equal(store.event.tournament.manualResult.rosterStarted,startedAt===100,startKind+' / '+String(startedAt));
    }
    store.event.tournament.rounds=[];store.event.tournament.final.startedAt=null;
    saveManualResult(store,input(store,{action:'champion',endReasonType:'custom'}),undefined,3000);
    assert.equal(store.event.tournament.manualResult.rosterStarted,true,'a trusted saved kickoff flag survives later corrections');
  }
});

test('normal and legacy manual endings retain charts, while invalid types and policy overrides are rejected atomically', t => {
  const { store, leagues } = fixture(t), before = structuredClone(store.event), version = store.version;
  for (const endReasonType of ['', 'unknown', 'normal ', 'SYSTEM-FAULT', null, false, {}, []]) {
    assert.throws(() => saveManualResult(store, input(store, { endReasonType })), /结束类型/);
  }
  assert.throws(() => saveManualResult(store, input(store, { endReasonType: 'custom', reason: ' ' })), /操作原因/);
  assert.throws(() => saveManualResult(store, input(store, { hideScoreHistory: true })), /未知字段/);
  assert.deepEqual(store.event, before); assert.equal(store.version, version);
  assert.equal(leagues.storage.db.prepare("SELECT COUNT(*) AS n FROM documents WHERE key LIKE 'manual-results/%'").get().n, 0);
  saveManualResult(store, input(store, { endReasonType: 'normal', winner: null }));
  assert.equal(store.event.tournament.manualResult.reasonType, 'normal');
  assert.equal(store.event.tournament.manualResult.hideScoreHistory, false);
  assert.equal(scoreHistoryVisible(store.event), true, 'a pending champion does not suppress ordinary charts');
  delete store.event.tournament.manualResult.reasonType; delete store.event.tournament.manualResult.hideScoreHistory;
  saveManualResult(store, input(store, { action: 'champion' }));
  assert.equal(resultState(store).reasonType, 'normal'); assert.equal(scoreHistoryVisible(store.event), true);
});
