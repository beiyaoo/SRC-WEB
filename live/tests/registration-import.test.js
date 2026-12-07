import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {Leagues} from '../server/leagues.js';import {createSiteEvents} from '../server/site-events.js';import {migrateTeamNames} from '../server/team-migration.js';import {TEAMS,normalizeTeam} from '../public/teams.js';import {syncConfig,bindSync} from '../server/mc-sync.js';import {scoreboard} from '../public/tournament.js';
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'src-import34-')),l=new Leagues(path.join(dir,'leaderboard.json'));t.after(()=>{for(const s of l.stores.values())clearTimeout(s._saveTimer);l.saveAll();l.storage.close();fs.rmSync(dir,{recursive:true,force:true});});const event=l.create({name:'Independent'});let data={ready:true,roundId:'ROUND-independent',title:'报名测试',revision:'1',players:[{id:randomUUID(),name:'ImportOne',team:'红色杀手兔'},{id:randomUUID(),name:'ImportTwo',team:'blue'}]};const service=createSiteEvents(l,{fetchFinalized:async()=>data});return {l,event,service,data};}
test('direct import accepts finalized independent edition without offers and preserves roster after automatic polling',async t=>{
 const {l,event,service,data}=fixture(t),s=l.get(event.id,true);const p=await service.registrationPreview(data.roundId);
 assert.equal(p.players[0].team,TEAMS[0].name);assert.equal(p.players[1].team,TEAMS[5].name);
 await assert.rejects(service.importRegistration(event.id,{roundId:data.roundId,revision:p.revision}),/确认/);
 await service.importRegistration(event.id,{roundId:data.roundId,revision:p.revision,confirm:true});assert.equal(s.players.size,2);assert.equal(s.event.registrationImport.roundId,data.roundId);await service.updateRoster(s);assert.equal(s.players.size,2);
 bindSync(s,{serverId:'test',runId:'test'});assert.deepEqual(syncConfig(s,'test','test').players.map(p=>p.teamId),['red','blue']);
 await assert.rejects(service.importRegistration(event.id,{roundId:data.roundId,revision:p.revision,confirm:true}),/绑定 MC/);
});
test('stale, unconfirmed, empty and invalid source rosters never replace current players',async t=>{
 const {l,event,service,data}=fixture(t),s=l.get(event.id,true);s.applyIngest({players:[{id:'old',name:'KeepMe',team:TEAMS[0].name}]});const p=await service.registrationPreview(data.roundId);data.revision='2';
 await assert.rejects(service.importRegistration(event.id,{roundId:data.roundId,revision:p.revision,confirm:true}),/已变更/);assert.ok(s.players.has('old'));
 data.ready=false;await assert.rejects(service.registrationPreview(data.roundId),/确认/);data.ready=true;data.players=[];await assert.rejects(service.registrationPreview(data.roundId),/正式成员/);
 data.players=[{id:randomUUID(),name:'InvalidTeam',team:'unknown'}];await assert.rejects(service.registrationPreview(data.roundId),/插件队伍/);assert.ok(s.players.has('old'));
});
test('binding during remote fetch cancels import, and manual import disables the linked auto roster',async t=>{
 const {l,event,data}=fixture(t),s=l.get(event.id,true);s.event.siteLink={sourceId:'source',rosterMode:'registration'};let resolve;const pendingService=createSiteEvents(l,{fetchFinalized:()=>new Promise(r=>resolve=r)});
 const pending=pendingService.importRegistration(event.id,{roundId:data.roundId,revision:'x',confirm:true});s.event.mcSync={serverId:'new'};resolve(data);await assert.rejects(pending,/已更新/);delete s.event.mcSync;
 const service=createSiteEvents(l,{fetchFinalized:async()=>data}),p=await service.registrationPreview(data.roundId);await service.importRegistration(event.id,{roundId:data.roundId,revision:p.revision,confirm:true});assert.equal(s.event.siteLink.rosterMode,'manual');
});
test('renaming legacy teams preserves weighted scores, final winner, qualification order and MC identity',t=>{
 const {l,event}=fixture(t),s=l.get(event.id,true),uuid=randomUUID();s.applyIngest({players:[{id:uuid,name:'KeepPlayer',team:'赤焰红兔',score:17}]});const tournament=s.event.tournament;
 tournament.phase='finished';tournament.rounds=[{number:1,gameId:'bunny-party',scores:{[uuid]:17},multiplier:2,teamScores:{'赤焰红兔':{rawScore:17,score:34}}}];tournament.qualifiedOrder=['赤焰红兔','苍穹蓝兔'];tournament.final={...tournament.final,teams:['赤焰红兔','苍穹蓝兔'],goals:{'赤焰红兔':2,'苍穹蓝兔':1},winner:'赤焰红兔'};s.event.mcSync={serverId:'same',runId:'same',sequence:19};s.markDirty();s.saveNow();
 assert.equal(migrateTeamNames(s),true);assert.equal(s.players.get(uuid).team,TEAMS[0].name);assert.equal(scoreboard(s.event.tournament,[...s.players.values()]).teams[0].score,34);assert.equal(s.event.tournament.final.winner,TEAMS[0].name);assert.equal(s.event.tournament.final.goals[TEAMS[0].name],2);assert.equal(s.event.mcSync.sequence,19);assert.equal(syncConfig(s,'same','same').players[0].teamId,'red');assert.equal(l.storage.read(s.dataFile+'.before-team-names-v34').players[0].team,'赤焰红兔');assert.equal(migrateTeamNames(s),false);
 for(const [i,alias] of ['红队','橙光跃兔','yellow','绿色森林兔','cyan','苍穹蓝兔','紫队','pink'].entries())assert.equal(normalizeTeam(alias),TEAMS[i].name);
});
