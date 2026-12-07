import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {createProfileLookup,normalizeJavaUUID,bindWithPlayerProfiles} from '../server/player-profiles.js';import {Leagues} from '../server/leagues.js';import {TEAMS} from '../public/catalog.js';import {syncConfig} from '../server/mc-sync.js';
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'src-uuid35-')),leagues=new Leagues(path.join(dir,'board.json'));t.after(()=>{for(const s of leagues.stores.values())clearTimeout(s._saveTimer);leagues.saveAll();leagues.storage.close();fs.rmSync(dir,{recursive:true,force:true});});const id=leagues.create({name:'UUID test'}).id,store=leagues.get(id,true);store.applyIngest({mode:'set',players:[{name:'Existing',id:randomUUID(),team:TEAMS[0].name},{name:'MissingID',team:TEAMS[1].name,score:9,stats:{kills:3}}]});return {leagues,id,store};}
const binding={serverId:'mc-main',runId:'same-run'};
test('official Mojang endpoint is used when the primary service is unavailable',async()=>{
 const calls=[],id=randomUUID(),lookup=createProfileLookup(async url=>{calls.push(url);if(calls.length===1)throw Error('primary offline');return Response.json({id:id.replaceAll('-',''),name:'FallbackUser'});});assert.equal((await lookup('FallbackUser')).id,id);assert.equal(calls.length,2);assert.equal(calls[1],'https://api.mojang.com/users/profiles/minecraft/FallbackUser');
});
test('official lookup validates identity and coalesces/cache requests, compact UUID is normalized',async()=>{
 let calls=0;const id=randomUUID(),lookup=createProfileLookup(async(url,options)=>{calls++;assert.equal(url,'https://api.minecraftservices.com/minecraft/profile/lookup/name/PlayerOne');assert.equal(options.redirect,'error');return new Response(JSON.stringify({id:id.replaceAll('-',''),name:'PlayerOne'}));});
 const result=await Promise.all([lookup('PlayerOne'),lookup('playerone')]);assert.equal(calls,1);assert.equal(result[0].id,id);assert.equal((await lookup('PLAYERONE')).id,id);assert.equal(calls,1);assert.equal(normalizeJavaUUID(id.replaceAll('-','').toUpperCase()),id);assert.equal(normalizeJavaUUID('playerone'),null);
});
test('missing account, rate limit, network failure and mismatched profile are distinct errors',async()=>{
 for(const [status,pattern]of [[404,/找不到玩家“MissingID”/],[429,/限流/],[500,/连接失败/]])await assert.rejects(createProfileLookup(async()=>new Response(null,{status}))('MissingID'),pattern);
 await assert.rejects(createProfileLookup(async()=>{throw Error('network');})('MissingID'),/MissingID.*连接失败/);
 await assert.rejects(createProfileLookup(async()=>new Response(JSON.stringify({id:randomUUID(),name:'SomeoneElse'})))('MissingID'),/连接失败/);
});
test('bind resolves existing name IDs, keeps valid IDs, teams, stats and history, and saves one binding',async t=>{
 const {leagues,id,store}=fixture(t),uuid=randomUUID(),before=structuredClone(store.players.get('missingid'));let calls=0;
 await bindWithPlayerProfiles(leagues,id,binding,async name=>{calls++;assert.equal(name,'MissingID');return {id:uuid,name};});assert.equal(calls,1);assert.equal(store.players.size,2);assert.equal(store.players.has('missingid'),false);assert.equal(store.players.get(uuid).score,before.score);assert.deepEqual(store.players.get(uuid).hist,before.hist);assert.deepEqual(store.players.get(uuid).stats,before.stats);assert.equal(store.players.get(uuid).team,before.team);
 assert.equal(syncConfig(store,binding.serverId,binding.runId).players[1].id,uuid);assert.ok(leagues.storage.read(store.dataFile).players.some(p=>p.id===uuid));
});
test('compact UUID needs no network and failed lookup never partially rewrites or binds',async t=>{
 const {leagues,id,store}=fixture(t);const original=JSON.stringify(leagues.storage.read(store.dataFile));await assert.rejects(bindWithPlayerProfiles(leagues,id,binding,async()=>{throw Error('offline');}),/offline/);assert.equal(JSON.stringify(leagues.storage.read(store.dataFile)),original);assert.ok(store.players.has('missingid'));assert.equal(store.event.mcSync,undefined);
 const p=store.players.get('missingid'),uuid=randomUUID();store.players.delete('missingid');p.id=uuid.replaceAll('-','');store.players.set(p.id,p);store.markDirty();store.saveNow();await bindWithPlayerProfiles(leagues,id,binding,async()=>{throw Error('must not query');});assert.ok(store.players.has(uuid));
});
test('UUID collision and roster edits while querying are rejected without binding',async t=>{
 const {leagues,id,store}=fixture(t),known=[...store.players.keys()][0];await assert.rejects(bindWithPlayerProfiles(leagues,id,binding,async name=>({id:known,name})),/同一个 UUID/);assert.ok(store.players.has('missingid'));
 let release;const pending=bindWithPlayerProfiles(leagues,id,binding,()=>new Promise(r=>release=r));store.applyIngest({players:[{id:'missingid',name:'MissingID',team:TEAMS[2].name}]});release({id:randomUUID(),name:'MissingID'});await assert.rejects(pending,/名单已更新/);assert.equal(store.event.mcSync,undefined);
});
test('disk failure rolls back both resolved identities and binding without broadcasting',async t=>{
 const {leagues,id,store}=fixture(t),write=leagues.storage.write.bind(leagues.storage),version=store.version;let updates=0;store.on('update',()=>updates++);leagues.storage.write=()=>{throw Error('disk full');};
 await assert.rejects(bindWithPlayerProfiles(leagues,id,binding,async name=>({id:randomUUID(),name})),/disk full/);leagues.storage.write=write;assert.ok(store.players.has('missingid'));assert.equal(store.event.mcSync,undefined);assert.equal(store.version,version);assert.equal(updates,0);
});
