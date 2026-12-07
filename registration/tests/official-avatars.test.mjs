import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAvatars} from '../lib/avatars.mjs';
import {createUuidProfileLookup} from '../lib/player-minecraft.mjs';
import {skinPng} from './skin-fixture.mjs';
const uuid='abcdef01-2345-6789-abcd-ef0123456789',a='a'.repeat(64),b='b'.repeat(64);
test('UUID avatars fetch only official textures, coalesce and invalidate by skin hash even when the MC name stays unchanged',async()=>{
 let hash=a,lookups=0,images=0;const fallback=Buffer.from('fallback'),bytesA=skinPng(30),bytesB=skinPng(200);
 const service=createAvatars(fallback,async(url,options)=>{images++;assert.equal(options.redirect,'error');assert.ok(options.signal);assert.ok(['https://textures.minecraft.net/texture/'+a,'https://textures.minecraft.net/texture/'+b].includes(url));return new Response(hash===a?bytesA:bytesB,{headers:{'Content-Type':'image/png'}});},{lookupUuid:async input=>{lookups++;assert.equal(input,uuid);return{uuid,name:'Same_Name',skinHash:hash};}});
 const [first,shared]=await Promise.all([service.loadUuid(uuid),service.loadUuid(uuid)]);assert.deepEqual(first.bytes,bytesA);assert.equal(shared,first);assert.equal(images,1);assert.equal(lookups,1);assert.equal(first.format,'skin');assert.equal(first.version,a);
 await service.loadUuid(uuid);assert.equal(images,1);
 hash=b;const changed=await service.loadUuid(uuid);assert.deepEqual(changed.bytes,bytesB);assert.equal(changed.version,b);assert.equal(images,2);
});
test('invalid skin dimensions, bounded bodies, network errors and default skins cannot substitute another identity or revive a removed skin',async()=>{
 const fallback=Buffer.from('fallback');
 for(const response of [new Response(skinPng(5,32,32),{headers:{'Content-Type':'image/png'}}),new Response(Buffer.alloc(262145),{headers:{'Content-Type':'image/png'}}),new Response('broken',{headers:{'Content-Type':'image/png'}}),new Response(skinPng(),{headers:{'Content-Type':'text/html'}})]){
  const service=createAvatars(fallback,async()=>response,{lookupUuid:async()=>({uuid,skinHash:a})});const value=await service.loadUuid(uuid);assert.equal(value.fallback,true);assert.equal(value.bytes,fallback);assert.equal(value.format,'image');
 }
 let hash=a,offline=false,calls=0;
 const service=createAvatars(fallback,async()=>{calls++;return new Response(skinPng(),{headers:{'Content-Type':'image/png'}});},{lookupUuid:async()=>{if(offline)throw Error('offline');return{uuid,skinHash:hash};}});
 const loaded=await service.loadUuid(uuid);offline=true;assert.equal((await service.loadUuid(uuid)).bytes,loaded.bytes,'an outage keeps previously verified pixels for the same UUID');
 offline=false;hash='';assert.equal((await service.loadUuid(uuid,{force:true})).state,'default');offline=true;assert.equal((await service.loadUuid(uuid)).bytes,fallback,'default-skin reset never resurrects the removed custom skin');
 assert.equal(calls,1);assert.equal((await service.loadUuid('https://evil.example')).fallback,true);
});
test('manual profile refresh updates the shared texture lookup immediately despite its normal TTL and failure backoff',async()=>{
 let hash=a,fail=false,calls=0;
 const lookup=createUuidProfileLookup(async()=>{calls++;if(fail)return new Response('',{status:503});return Response.json({id:uuid.replaceAll('-',''),name:'Same_Name',properties:[{name:'textures',value:Buffer.from(JSON.stringify({profileId:uuid,textures:{SKIN:{url:'http://textures.minecraft.net/texture/'+hash}}})).toString('base64')}]});});
 const service=createAvatars(Buffer.from('fallback'),async url=>new Response(skinPng(url.endsWith(a)?1:2),{headers:{'Content-Type':'image/png'}}),{lookupUuid:lookup});
 assert.equal((await service.loadUuid(uuid)).version,a);hash=b;assert.equal((await service.loadUuid(uuid)).version,a);assert.equal(calls,1);
 await lookup(uuid,{force:true});assert.equal((await service.loadUuid(uuid)).version,b);assert.equal(calls,2);
 fail=true;await assert.rejects(lookup(uuid,{force:true}));fail=false;await lookup(uuid,{force:true});assert.equal(calls,4);assert.equal((await service.loadUuid(uuid)).version,b);
});

test('first-fetch failures are unavailable rather than default, cool down without traffic and recover immediately on explicit refresh',async()=>{
 let offline=true,calls=0;const service=createAvatars(Buffer.from('fallback'),async()=>new Response(skinPng(),{headers:{'Content-Type':'image/png'}}),{lookupUuid:async(_uuid,options)=>{calls++;if(offline)throw Error('upstream unavailable');assert.equal(options.force,true);return{uuid,skinHash:a};}});
 const first=await service.loadUuid(uuid);assert.equal(first.state,'unavailable');assert.equal(first.version,'');
 const again=await service.loadUuid(uuid);assert.equal(again.state,'unavailable');assert.equal(calls,1);
 offline=false;const manual=await service.loadUuid(uuid,{force:true,strict:true});assert.equal(manual.state,'ready');assert.equal(manual.version,a);assert.equal(calls,2);
});

test('saved skin hashes serve from cache without repeated official profile checks, while force always downloads the PNG again',async()=>{
 let profiles=0,images=0,broken=false;
 const service=createAvatars(Buffer.from('fallback'),async()=>{images++;if(broken)throw Error('image transport unavailable');return new Response(skinPng(images),{headers:{'Content-Type':'image/png'}});},{lookupUuid:async(_uuid,options)=>{profiles++;assert.equal(options.force,true);return{uuid,skinHash:a};}});
 for(let i=0;i<20;i++)assert.equal((await service.loadUuid(uuid,{knownHash:a})).state,'ready');assert.equal(images,1);assert.equal(profiles,0);
 const forced=await service.loadUuid(uuid,{force:true,strict:true});assert.equal(images,2);assert.equal(profiles,1);
 broken=true;await assert.rejects(service.loadUuid(uuid,{force:true,strict:true}),error=>error.status===503&&error.skin.state==='stale'&&error.skin.version===a);
 const old=await service.loadUuid(uuid,{knownHash:a});assert.deepEqual(old.bytes,forced.bytes);assert.equal(old.state,'ready');
 assert.equal((await service.loadUuid(uuid,{knownHash:''})).state,'default');assert.equal(images,3);assert.equal(profiles,2);
});

test('a delayed old GET cannot replace the last verified pixels from a newer explicit refresh',async()=>{
 let hash=a,release,offline=false;
 const service=createAvatars(Buffer.from('fallback'),async url=>{if(url.endsWith(a))await new Promise(done=>release=done);return new Response(skinPng(url.endsWith(a)?1:2),{headers:{'Content-Type':'image/png'}});},{lookupUuid:async()=>{if(offline)throw Error('offline');return{uuid,skinHash:hash};}});
 const old=service.loadUuid(uuid);while(!release)await new Promise(done=>setImmediate(done));
 hash=b;await service.loadUuid(uuid,{force:true,strict:true});release();await old;
 offline=true;const stale=await service.loadUuid(uuid,{force:true});assert.equal(stale.state,'stale');assert.equal(stale.version,b);assert.deepEqual(stale.bytes,skinPng(2));
});

test('a forced official profile query never reuses a normal request that started before the refresh',async()=>{
 let calls=0,release;const lookup=createUuidProfileLookup(async()=>{
  const first=++calls===1,hash=first?a:b;
  if(first)await new Promise(done=>release=done);
  return Response.json({id:uuid.replaceAll('-',''),name:'Same_Player',properties:[{name:'textures',value:Buffer.from(JSON.stringify({profileId:uuid,textures:{SKIN:{url:'http://textures.minecraft.net/texture/'+hash}}})).toString('base64')}]});
 });
 const old=lookup(uuid),manual=lookup(uuid,{force:true}),shared=lookup(uuid,{force:true});release();
 assert.equal((await old).skinHash,a);assert.equal((await manual).skinHash,b);assert.equal((await shared).skinHash,b);assert.equal(calls,2);assert.equal((await lookup(uuid)).skinHash,b);
});
