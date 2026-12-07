import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Leagues} from '../server/leagues.js';
import {validateRosterChange,tournamentAction} from '../server/competition.js';
import {bindSync,receiveSync,syncConfig,TEAM_IDS} from '../server/mc-sync.js';
import {createSiteEvents} from '../server/site-events.js';
import {TEAMS} from '../public/catalog.js';
import {newTournament,rosterCheck,teamSize,participantLimit} from '../public/tournament.js';

const playersFor=size=>Array.from({length:8*size},(_,i)=>({id:randomUUID(),name:'Player'+i,team:TEAMS[Math.floor(i/size)].name}));
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'src-team-size-'));
  const leagues=new Leagues(path.join(dir,'leaderboard.json'));
  t.after(()=>{leagues.saveAll();leagues.storage.close();fs.rmSync(dir,{recursive:true,force:true});});
  return leagues;
}

test('legacy seasons stay at three; four-player rosters enforce all eight team limits',()=>{
  assert.equal(teamSize({}),3);assert.equal(participantLimit({}),24);
  assert.equal(newTournament().teamSize,4);assert.throws(()=>newTournament(5),/3 人或 4/);
  const players=playersFor(4);
  assert.equal(rosterCheck(players,true,4).ready,true);
  assert.throws(()=>rosterCheck(players,false),/超过 3/);
  assert.throws(()=>rosterCheck([...players,{id:randomUUID(),name:'Extra',team:TEAMS[0].name}],false,4),/超过 4/);
  assert.throws(()=>rosterCheck(players.slice(0,-1),true,4),/32 人/);
  assert.throws(()=>rosterCheck([{id:'one',name:'One',team:'1'},...Array.from({length:8},(_,i)=>({id:'p'+i,name:'P'+i,team:String(i+2)}))],false,4),/最多 8 队/);
});

test('each season saves its own size; invalid changes retain rosters and other seasons',t=>{
  const leagues=fixture(t),old=leagues.create({name:'Current',teamSize:3}),next=leagues.create({name:'Next',teamSize:4});
  const current=leagues.get(old.id,true),future=leagues.get(next.id,true),players=playersFor(4);
  validateRosterChange(future,players,true);future.applyIngest({replace:true,players});
  assert.throws(()=>leagues.update(next.id,{teamSize:3}),/超过 3/);
  assert.equal(future.players.size,32);assert.equal(teamSize(current.event.tournament),3);
  assert.equal(teamSize(future.event.tournament),4);
  assert.throws(()=>leagues.update(old.id,{teamSize:'4'}),/3 人或 4/);
  leagues.publish(next.id);leagues.saveAll();
  const reopened=new Leagues(leagues.dataFile);
  try{assert.equal(participantLimit(reopened.get(next.id,true).event.tournament),32);assert.equal(reopened.get(next.id,true).players.size,32);assert.equal(participantLimit(reopened.get(old.id,true).event.tournament),24);}
  finally{reopened.saveAll();reopened.storage.close();}
});

test('size may change before play, then locks when voting starts or MC binds',t=>{
  const leagues=fixture(t),event=leagues.create({name:'Test'}),store=leagues.get(event.id,true);
  leagues.update(event.id,{teamSize:4});assert.equal(store.event.tournament.teamSize,4);
  store.applyIngest({players:playersFor(4)});
  tournamentAction(store,{type:'open-vote',durationSeconds:1});
  assert.throws(()=>leagues.update(event.id,{teamSize:3}),/开赛或绑定/);
  assert.equal(store.event.tournament.teamSize,4);
  const bound=leagues.get(leagues.create({name:'Bound',teamSize:4}).id,true);
  bound.applyIngest({players:playersFor(4)});bindSync(bound,{serverId:'server',runId:'next'});
  assert.throws(()=>leagues.update(bound.event.id,{teamSize:3}),/开赛或绑定/);
});

test('MC accepts all 32 players and preserves the configured capacity across snapshots',t=>{
  const leagues=fixture(t),store=leagues.get(leagues.create({name:'MC next',teamSize:4}).id,true),players=playersFor(4);
  store.applyIngest({players});bindSync(store,{serverId:'server',runId:'four'});
  assert.equal(syncConfig(store,'server','four').teamSize,4);
  const roster=players.map((p,i)=>({id:p.id,name:p.name,teamId:TEAM_IDS[Math.floor(i/4)]}));
  const body={schemaVersion:1,serverId:'server',runId:'four',sequence:1,phase:'setup',rounds:[],players:players.map(p=>({id:p.id,online:false})),roster,rosterSync:{authority:'minecraft',applied:true,players:32}};
  receiveSync(store,body);assert.equal(store.players.size,32);assert.equal(store.event.tournament.teamSize,4);
  const bad=roster.map((p,i)=>i===4?{...p,teamId:'red'}:p);
  assert.throws(()=>receiveSync(store,{...body,sequence:2,roster:bad}),/每队最多 4/);
  assert.equal(store.event.mcSync.sequence,1);assert.equal(store.players.size,32);
  receiveSync(store,{...body,sequence:2});assert.equal(store.event.tournament.teamSize,4);
});

test('registration preview and import apply the target season capacity',async t=>{
  const leagues=fixture(t),players=playersFor(4),event=leagues.create({name:'Import next',teamSize:4}),old=leagues.create({name:'Import current',teamSize:3});
  const service=createSiteEvents(leagues,{fetchFinalized:async()=>({ready:true,roundId:'next',title:'Next',revision:1,players})});
  await assert.rejects(service.registrationPreview('next',old.id),/名单不正确|超过 3/);
  const preview=await service.registrationPreview('next',event.id);
  await service.importRegistration(event.id,{roundId:'next',revision:preview.revision,confirm:true});
  assert.equal(leagues.get(event.id,true).players.size,32);
  await assert.rejects(service.importRegistration(old.id,{roundId:'next',revision:preview.revision,confirm:true}),/名单不正确|超过 3/);
  assert.equal(leagues.get(old.id,true).players.size,0);
});

test('automatic roster follows each event capacity without replacing valid old data on errors',async t=>{
  const leagues=fixture(t),event=leagues.create({name:'Automatic next',teamSize:4},{sourceId:'next',rosterMode:'registration'}),store=leagues.get(event.id,true);
  let players=playersFor(4);
  const service=createSiteEvents(leagues,{fetchRoster:async()=>({ready:true,roundId:'next',players})});
  await service.updateRoster(store);assert.equal(store.players.size,32);
  players=[...players,{id:randomUUID(),name:'Extra',team:TEAMS[0].name}];
  await service.updateRoster(store);assert.equal(store.players.size,32);assert.match(store.event.siteLink.rosterError,/名单不正确/);
});
