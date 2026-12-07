import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createPlayerStreams} from '../server/player-streams.js';

const member='00000000-0000-4000-8000-000000000001', reserve='00000000-0000-4000-8000-000000000002';
function fixture(t){
 const leagues=new EventEmitter(), store={event:{id:'live',name:'Live',status:'live',streamUrl:'https://live.bilibili.com/12345',siteLink:{sourceId:'source',rosterMode:'registration'},mcSync:{runId:'locked'},tournament:{phase:'playing',rounds:[]}},players:new Map([[member,{id:member,name:'Member',team:'红队',score:123}]])};
 Object.assign(leagues,{activeId:'live',stores:new Map([['live',store]]),isPublic:id=>id==='live'});
 let value={ready:true,sourceId:'source',roundId:'round',players:[{id:member,name:'Member',team:'红队',role:'member'},{id:reserve,name:'Reserve',team:'',role:'substitute'}]}, failProfiles=false, calls=[];
 const service=createPlayerStreams(leagues,{fetchStreamRoster:async query=>{calls.push(query);if(value instanceof Error)throw value;return value;},fetchProfiles:async ids=>{if(failProfiles)throw Error('profiles offline');return{players:ids.map(id=>({id,streamUrl:'https://live.bilibili.com/12345'}))};}});
 t.after(()=>service.stop());
 return{leagues,store,service,calls,set:valueNext=>{value=valueNext;},get:()=>value,failProfiles:()=>{failProfiles=true;}};
}
test('confirmed substitutes appear after the official and regular member, support both visibility scopes and never enter the MC roster',async t=>{
 const f=fixture(t),before=structuredClone(f.store);await f.service.sync();
 assert.deepEqual(f.service.list(f.store).players.map(p=>p.id),['official',member,reserve]);
 const player=f.service.list(f.store).players.at(-1);assert.equal(player.role,'substitute');assert.equal(player.team,'替补');
 const admin=f.service.adminList(f.store).players.find(p=>p.id===reserve);assert.equal(admin.inRoster,true);assert.equal(admin.role,'substitute');
 const account={uuid:reserve,name:'Reserve'};assert.equal(f.service.playerVisibility(account).event.editable,true);
 f.service.setPlayerVisibility(account,{eventVisible:false});assert.equal(f.service.list(f.store).players.length,2);
 f.service.setPlayerVisibility(account,{eventVisible:true,futureVisible:false});assert.equal(f.service.list(f.store).players.length,3);
 f.service.setVisibility(f.store,{playerId:reserve,eventVisible:false,futureVisible:false});assert.equal(f.service.list(f.store).players.length,2);
 f.service.setPlayerVisibility(account,{eventVisible:true});assert.equal(f.service.list(f.store).players.length,2,'self opt-in cannot bypass admin');
 f.service.setVisibility(f.store,{playerId:reserve,eventVisible:true});assert.equal(f.service.list(f.store).players.length,3);
 assert.deepEqual(f.store,before);assert.equal(f.store.players.has(reserve),false);
 assert.throws(()=>f.service.setVisibility(f.store,{playerId:'00000000-0000-4000-8000-000000000099',eventVisible:true}),{statusCode:404});
});
test('revocation, unconfirmed lists and bridge/profile failures fail closed for substitutes while members and official remain',async t=>{
 const f=fixture(t);await f.service.sync();const notifications=[];f.leagues.on('streams',v=>notifications.push(v));
 f.set(Error('roster offline'));await f.service.sync();assert.deepEqual(f.service.list(f.store).players.map(p=>p.id),['official',member]);
 assert.match(f.service.view().error,/roster offline/);assert.equal(f.service.playerVisibility({uuid:reserve,name:'Reserve'}).event.inRoster,false);
 assert.ok(notifications.some(v=>v.players.length===2));
 f.set({ready:false,sourceId:'source',roundId:'round',players:[]});await f.service.sync();assert.equal(f.service.list(f.store).players.length,2);
 f.set({ready:true,sourceId:'source',roundId:'round',players:[{id:reserve,name:'Reserve',team:'绿队',role:'substitute'}]});await f.service.sync();assert.equal(f.service.list(f.store).players.length,3);
 f.failProfiles();await assert.rejects(f.service.sync(),/profiles offline/);assert.equal(f.service.list(f.store).players.length,2);
});
test('invalid identities, duplicates and source changes cannot grant substitute eligibility',async t=>{
 const f=fixture(t);await f.service.sync();
 const original=structuredClone(f.get());
 for(const players of [[{id:'Reserve',name:'Reserve',role:'substitute',team:''}],[original.players[1],original.players[1]],[{...original.players[1],role:'admin'}]]){
  f.set({...original,players});await f.service.sync();assert.equal(f.service.list(f.store).players.length,2);
 }
 f.set(original);await f.service.sync();f.store.event.registrationImport={roundId:'different'};
 assert.equal(f.service.list(f.store).players.length,2,'changing the source immediately revokes the cached qualification');
 await f.service.sync();assert.equal(f.service.list(f.store).players.length,2);
 assert.deepEqual(f.calls.at(-1),{roundId:'different'});
});
test('game suspension keeps qualified substitute selectors and changes only stream rules',async t=>{
 const f=fixture(t);await f.service.sync();
 f.store.event.tournament.rounds=[{number:1,gameId:'cave-quest',startedAt:1,complete:false}];
 const before=structuredClone(f.store),messages=[];f.leagues.on('streams',value=>messages.push(value));
 f.service.tick();
 assert.equal(f.service.list(f.store).suspension.gameId,'cave-quest');
 assert.equal(f.service.list(f.store).players.length,3,'qualified selectors remain available while the front end unloads playback');
 f.service.setGameRules(f.store,{blockedGameIds:[]});
 assert.equal(f.service.list(f.store).suspension,null);
 assert.equal(f.service.adminList(f.store).blockedGameIds.length,0);
 assert.ok(messages.some(value=>value.suspension===null));
 assert.deepEqual(f.store,before);
});
test('late responses from a previous qualification source cannot restore revoked substitutes',async t=>{
 const f=fixture(t);await f.service.sync();const response=structuredClone(f.get());
 let release;f.set(new Promise(resolve=>release=resolve));const pending=f.service.sync();
 f.store.event.registrationImport={roundId:'replacement'};release(response);await pending;
 assert.equal(f.service.list(f.store).players.length,2);
 assert.equal(f.service.playerVisibility({uuid:reserve,name:'Reserve'}).event.inRoster,false);
});
