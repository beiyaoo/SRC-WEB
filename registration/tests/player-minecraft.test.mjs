import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPlayers } from '../lib/players.mjs';
import { createUuidProfileLookup, createMinecraftSync } from '../lib/player-minecraft.mjs';
import { passwordHash } from '../lib/passwords.mjs';

const uuid = 'abcdef01-2345-6789-abcd-ef0123456789', otherId = '00000000-0000-4000-8000-000000000002';
const token = 'b'.repeat(64), req = { headers: { cookie: 'src_player=' + token } };
function fixture(t, options = {}) {
  const db = new DatabaseSync(':memory:'); db.exec('CREATE TABLE submissions(round_id TEXT,player TEXT,answers TEXT)');
  let profile = { uuid, name: 'New_Player' }, count = 0, resolve;
  const lookupUuid = async value => { count++; assert.equal(value, uuid); if (options.hold) await new Promise(done => resolve = done); if (profile instanceof Error) throw profile; return profile; };
  const service = createPlayers(db, true, undefined, undefined, { lookupUuid, ...options });
  db.prepare("INSERT INTO players(uuid,name,verification,created_at,updated_at,email,password_hash,stream_url) VALUES(?,?,'email',1,2,?,?,?)").run(uuid, 'Old_Player', 'test@example.com', 'retained-slow-hash', 'https://live.bilibili.com/12345');
  db.prepare('INSERT INTO player_sessions VALUES(?,?,?)').run(createHash('sha256').update(token).digest('hex'), uuid, Date.now() + 600000);
  db.prepare('INSERT INTO account_admins VALUES(?,1)').run(uuid);
  db.prepare('INSERT INTO submissions(round_id,player,answers) VALUES(?,?,?)').run('historical', 'Old_Player', JSON.stringify({ mc_username: 'Old_Player', original: true }));
  t.after(() => db.close());
  return { db, service, count: () => count, set: value => { profile = value; }, release: () => resolve?.() };
}

test('UUID lookup uses the official endpoint, coalesces, caches, permits manual refresh and backs off outages', async () => {
  let now = 100000, calls = 0, fail = false;
  const lookup = createUuidProfileLookup(async (url, options) => {
    calls++; assert.equal(url, 'https://sessionserver.mojang.com/session/minecraft/profile/' + uuid.replaceAll('-', ''));
    assert.equal(options.redirect, 'error'); assert.ok(options.signal instanceof AbortSignal);
    return fail ? new Response('', { status: 503 }) : Response.json({ id: uuid.replaceAll('-', ''), name: 'New_Player', properties: [] });
  }, { clock: () => now });
  const [a, b] = await Promise.all([lookup(uuid), lookup(uuid.replaceAll('-', '').toUpperCase())]);
  assert.deepEqual(a, { uuid, name: 'New_Player', skinHash: '' }); assert.deepEqual(b, a); assert.equal(calls, 1);
  await lookup(uuid); assert.equal(calls, 1);
  await lookup(uuid, { force: true }); assert.equal(calls, 2);
  fail = true; await assert.rejects(lookup(uuid, { force: true }), { status: 503 });
  await assert.rejects(lookup(uuid), { status: 503 }); assert.equal(calls, 3);
  now += 60000; fail = false; await lookup(uuid, { force: true }); assert.equal(calls, 4);
  await assert.rejects(lookup('http://bad.example'), { status: 400 }); assert.equal(calls, 4);
});

test('UUID lookup rejects mismatched or malformed official profiles and bounded response bodies', async () => {
  for (const response of [Response.json({ id: otherId.replaceAll('-', ''), name: 'New_Player' }), Response.json({ id: uuid, name: 'New_Player' }),
    Response.json({ id: uuid.replaceAll('-', ''), name: '<script>' }), new Response('not json'), new Response('x'.repeat(65537))]) {
    await assert.rejects(createUuidProfileLookup(async () => response)(uuid), { status: 503 });
  }
  await assert.rejects(createUuidProfileLookup(async () => new Response('', { status: 404 }))(uuid), { status: 404 });
});

test('UUID lookup caps simultaneous distinct requests while sharing the same identity request', async () => {
  const releases = [], lookup = createUuidProfileLookup(async url => {
    await new Promise(resolve => releases.push(resolve)); return Response.json({ id: url.split('/').at(-1), name: 'New_Player', properties: [] });
  }, { maxPending: 1 });
  const first = lookup(uuid), shared = lookup(uuid);
  await assert.rejects(lookup(otherId), { status: 503 });
  assert.equal(releases.length, 1); releases[0](); await Promise.all([first, shared]);
});

test('manual sync changes only the verified name and sync metadata while all identities and historical rows stay intact', async t => {
  const f = fixture(t); f.db.prepare("INSERT INTO account_settings VALUES('owner_uuid',?)").run(uuid);
  f.db.prepare('UPDATE players SET email=? WHERE uuid=?').run('710412233@qq.com', uuid);
  const sessions = f.db.prepare('SELECT * FROM player_sessions').all(), historical = f.db.prepare('SELECT * FROM submissions').all();
  const before = f.db.prepare('SELECT * FROM players').get(), result = await f.service.syncMinecraft(req, {});
  assert.equal(result.name, 'New_Player'); assert.equal(result.uuid, uuid); assert.equal(result.admin, true); assert.equal(result.owner, true);
  assert.equal(result.syncMinecraft, true); assert.ok(result.minecraftSyncedAt > 0);
  const after = f.db.prepare('SELECT * FROM players').get();
  for (const key of ['uuid', 'email', 'password_hash', 'stream_url', 'verification', 'created_at', 'sync_minecraft']) assert.equal(after[key], before[key]);
  assert.deepEqual(f.db.prepare('SELECT * FROM player_sessions').all(), sessions);
  assert.deepEqual(f.db.prepare('SELECT * FROM submissions').all(), historical);
  assert.equal(f.service.current(req).name, 'New_Player');
  assert.deepEqual(f.service.streams([uuid]), [{ id: uuid, name: 'New_Player', streamUrl: before.stream_url }]);
  assert.equal(Object.hasOwn(result, 'password_hash'), false);
});

test('typing the official new MC ID verifies the existing UUID and preserves account ownership, sessions and history',async t=>{
  const f=fixture(t,{minecraftClock:()=>1000000});f.db.prepare("INSERT INTO account_settings VALUES('owner_uuid',?)").run(uuid);
  f.db.prepare('UPDATE players SET email=?,sync_minecraft=0 WHERE uuid=?').run('710412233@qq.com',uuid);
  f.set({uuid,name:'New_Player',skinHash:'a'.repeat(64)});
  const before=f.db.prepare('SELECT * FROM players').get(),sessions=f.db.prepare('SELECT * FROM player_sessions').all(),history=f.db.prepare('SELECT * FROM submissions').all(),roles=f.db.prepare('SELECT * FROM account_admins').all();
  const changed=await f.service.syncMinecraft(req,{name:'nEw_pLaYeR'}),after=f.db.prepare('SELECT * FROM players').get();
  assert.equal(f.count(),1);assert.equal(changed.name,'New_Player');assert.equal(changed.uuid,uuid);assert.equal(changed.owner,true);assert.equal(changed.admin,true);assert.equal(changed.syncMinecraft,false);assert.equal(changed.avatarVersion,'a'.repeat(64));
  for(const key of ['uuid','email','password_hash','stream_url','verification','created_at','sync_minecraft'])assert.equal(after[key],before[key],key);
  assert.deepEqual(f.db.prepare('SELECT * FROM player_sessions').all(),sessions);assert.deepEqual(f.db.prepare('SELECT * FROM submissions').all(),history);assert.deepEqual(f.db.prepare('SELECT * FROM account_admins').all(),roles);
  assert.equal(f.service.current(req).name,'New_Player');
});

test('typed names belonging to another account or not yet official never modify the bound account or histories',async t=>{
  const f=fixture(t,{minecraftClock:()=>1000000});f.db.prepare('UPDATE players SET sync_minecraft=0,minecraft_skin_checked_at=1000000 WHERE uuid=?').run(uuid);
  const before=f.db.prepare('SELECT * FROM players').all(),sessions=f.db.prepare('SELECT * FROM player_sessions').all(),history=f.db.prepare('SELECT * FROM submissions').all();
  for(const name of ['Other_Player','Old_Player','Not_Official'])await assert.rejects(f.service.syncMinecraft(req,{name}),error=>error.status===409&&error.message.includes('不能换绑其他账号'));
  assert.equal(f.count(),3);assert.deepEqual(f.db.prepare('SELECT * FROM players').all(),before);
  f.set({uuid:otherId,name:'Other_Player',skinHash:'b'.repeat(64)});await assert.rejects(f.service.syncMinecraft(req,{name:'Other_Player'}),{status:503});
  assert.deepEqual(f.db.prepare('SELECT * FROM players').all(),before);assert.deepEqual(f.db.prepare('SELECT * FROM player_sessions').all(),sessions);assert.deepEqual(f.db.prepare('SELECT * FROM submissions').all(),history);
  f.set({uuid,name:'New_Player'});f.db.prepare("INSERT INTO players(uuid,name,verification,created_at,updated_at,email) VALUES(?,'New_Player','email',1,1,'other@example.com')").run(otherId);
  const conflict=f.db.prepare('SELECT * FROM players ORDER BY uuid').all();await assert.rejects(f.service.syncMinecraft(req,{name:'New_Player'}),{status:409});assert.deepEqual(f.db.prepare('SELECT * FROM players ORDER BY uuid').all(),conflict);
});

test('typed sync validates an independent official result when differently constrained refreshes are already in flight',async()=>{
  let row={uuid,name:'Old_Player',verification:'email',sync_minecraft:1,minecraft_synced_at:null,minecraft_skin_checked_at:null},calls=0,applied=0;
  const releases=[];
  const sync=createMinecraftSync({clock:()=>1000000,read:()=>row,lookupUuid:async(value,options)=>{assert.equal(value,uuid);assert.equal(options.force,true);calls++;return new Promise(resolve=>releases.push(()=>resolve({uuid,name:'New_Player'})));},apply:(value,profile)=>{assert.equal(value,uuid);applied++;row={...row,...profile};return row;}});
  const first=sync.refresh(uuid,{force:true,expectedName:'New_Player'}),rejected=assert.rejects(sync.refresh(uuid,{force:true,expectedName:'Other_Player'}),{status:409});
  releases[0]();assert.equal((await first).name,'New_Player');await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,2);releases[1]();await rejected;assert.equal(applied,1);
  row={...row,name:'Old_Player'};const rejectedFirst=assert.rejects(sync.refresh(uuid,{force:true,expectedName:'Other_Player'}),{status:409}),unbound=sync.refresh(uuid,{force:true});
  releases[2]();await rejectedFirst;await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,4);releases[3]();assert.equal((await unbound).name,'New_Player');assert.equal(applied,2);
});

test('a wrong typed name never promotes a paused automatic name sync into a manual rename',async()=>{
  let row={uuid,name:'Old_Player',verification:'email',sync_minecraft:1,minecraft_synced_at:null,minecraft_skin_checked_at:null},applied=0;
  const releases=[];
  const sync=createMinecraftSync({clock:()=>1000000,read:()=>row,lookupUuid:async value=>{assert.equal(value,uuid);return new Promise(resolve=>releases.push(()=>resolve({uuid,name:'New_Player'})));},apply:()=>{applied++;throw Error('Unexpected account mutation');}});
  const automatic=sync.refresh(uuid,{automatic:true});row={...row,sync_minecraft:0};
  const wrong=assert.rejects(sync.refresh(uuid,{force:true,expectedName:'Other_Player'}),{status:409});
  releases[0]();await automatic;await new Promise(resolve=>setImmediate(resolve));releases[1]();await wrong;
  assert.equal(row.name,'Old_Player');assert.equal(applied,0);
});

test('skin-only changes update the stable avatar version and UUID URL without replacing the existing account or histories', async t => {
  let now=1000000;const f=fixture(t,{minecraftClock:()=>now}),a='a'.repeat(64),b='b'.repeat(64);
  f.set({uuid,name:'Old_Player',skinHash:a});
  const sessions=f.db.prepare('SELECT * FROM player_sessions').all(),history=f.db.prepare('SELECT * FROM submissions').all(),roles=f.db.prepare('SELECT * FROM account_admins').all();
  const first=await f.service.syncMinecraft(req,{}),before=f.db.prepare('SELECT * FROM players').get();
  assert.equal(first.avatarVersion,a);assert.equal(first.avatarFormat,'skin');assert.equal(first.avatarUrl,`/api/player/avatar/${uuid}.png?v=${a}`);
  now+=1000;f.set({uuid,name:'Old_Player',skinHash:b});
  const second=await f.service.syncMinecraft(req,{}),after=f.db.prepare('SELECT * FROM players').get();
  assert.equal(second.avatarVersion,b);assert.notEqual(second.avatarUrl,first.avatarUrl);
  for(const field of Object.keys(before).filter(name=>!['minecraft_skin_hash','minecraft_skin_checked_at','minecraft_synced_at','updated_at'].includes(name)))assert.equal(after[field],before[field],field);
  assert.deepEqual(f.db.prepare('SELECT * FROM player_sessions').all(),sessions);assert.deepEqual(f.db.prepare('SELECT * FROM submissions').all(),history);assert.deepEqual(f.db.prepare('SELECT * FROM account_admins').all(),roles);
  now+=1000;await f.service.syncMinecraft(req,{});assert.equal(f.db.prepare('SELECT updated_at FROM players').get().updated_at,after.updated_at,'unchanged skin does not create an avatar version');
  now+=1000;f.set({uuid,name:'Renamed_Player',skinHash:b});const renamed=await f.service.syncMinecraft(req,{});assert.equal(renamed.uuid,uuid);assert.equal(renamed.avatarVersion,b);assert.equal(renamed.avatarUrl,second.avatarUrl);
  now+=1000;f.set({uuid,name:'Renamed_Player',properties:[]});const cleared=await f.service.syncMinecraft(req,{});assert.equal(cleared.avatarVersion,'');
});

test('automatic skins keep refreshing while name sync is off, including switching off during a pending request',async t=>{
  let now=1000000;const f=fixture(t,{minecraftClock:()=>now,hold:true});
  f.set({uuid,name:'New_Player',skinHash:'c'.repeat(64)});
  f.service.current(req);f.service.updateMinecraft(req,{syncMinecraft:false});f.release();await new Promise(done=>setImmediate(done));
  let player=f.service.current(req);assert.equal(player.name,'Old_Player');assert.equal(player.avatarVersion,'c'.repeat(64));assert.equal(player.syncMinecraft,false);
  assert.equal(f.count(),1);now+=86400001;f.set({uuid,name:'Newer_Player',skinHash:'d'.repeat(64)});
  f.service.current(req);f.release();await new Promise(done=>setImmediate(done));
  player=f.service.current(req);assert.equal(player.name,'Old_Player');assert.equal(player.avatarVersion,'d'.repeat(64));assert.equal(player.syncMinecraft,false);
});

test('malicious or mismatched textures cannot rename the account or replace its skin metadata',async t=>{
  const f=fixture(t),before=f.db.prepare('SELECT * FROM players').get();
  const payload=value=>[{name:'textures',value:Buffer.from(JSON.stringify(value)).toString('base64')}];
  const texture=url=>({profileId:uuid.replaceAll('-',''),profileName:'Historical_Name',textures:{SKIN:{url}}});
  for(const profile of [
    {uuid,name:'Unsafe_Name',skinHash:'https://evil.example/skin'},
    {uuid,name:'Unsafe_Name',properties:payload(texture('https://evil.example/texture/'+'a'.repeat(64)))},
    {uuid,name:'Unsafe_Name',properties:payload({...texture('http://textures.minecraft.net/texture/'+'a'.repeat(64)),profileId:otherId})},
    {uuid,name:'Unsafe_Name',properties:[{name:'textures',value:'not base64!'}]},
    {uuid,name:'Unsafe_Name',properties:null},
  ]) {f.set(profile);await assert.rejects(f.service.syncMinecraft(req,{}),{status:503});assert.deepEqual(f.db.prepare('SELECT * FROM players').get(),before);}
});

test('official texture parsing verifies UUID, normalizes only the fixed Minecraft host and clears the hash for default skins',async()=>{
  const skinHash='a'.repeat(64),profile={id:uuid.replaceAll('-',''),name:'New_Player',properties:[{name:'textures',value:Buffer.from(JSON.stringify({profileId:uuid.replaceAll('-',''),profileName:'Previous_Name',textures:{SKIN:{url:'http://textures.minecraft.net/texture/'+skinHash}}})).toString('base64')}]};
  const parsed=await createUuidProfileLookup(async()=>Response.json(profile))(uuid);assert.equal(parsed.skinHash,skinHash);assert.equal(parsed.name,'New_Player');
  const properties=profile.properties;const duplicate={...profile,properties:[...properties,...properties]};await assert.rejects(createUuidProfileLookup(async()=>Response.json(duplicate))(uuid),{status:503});
  assert.equal((await createUuidProfileLookup(async()=>Response.json({...profile,properties:[]}))(uuid)).skinHash,'');
  assert.equal((await createUuidProfileLookup(async()=>Response.json({...profile,properties:[],skinHash:'forged'}))(uuid)).skinHash,'');
  const {properties:ignored,...missing}=profile;await assert.rejects(createUuidProfileLookup(async()=>Response.json(missing))(uuid),{status:503});
});

test('independent skin refresh commits only verified skin metadata, never a returned MC name, and failed image downloads preserve the entire account',async t=>{
 let now=1000000;const f=fixture(t,{minecraftClock:()=>now}),before=f.db.prepare('SELECT * FROM players').get(),sessions=f.db.prepare('SELECT * FROM player_sessions').all(),history=f.db.prepare('SELECT * FROM submissions').all();
 const refreshed=await f.service.refreshSkin(req,{},async storedUuid=>{assert.equal(storedUuid,uuid);return{state:'ready',version:'a'.repeat(64),profile:{uuid,name:'Must_Not_Rename'}};});
 assert.equal(refreshed.player.name,'Old_Player');assert.equal(refreshed.player.avatarState,'ready');assert.equal(refreshed.player.avatarCheckedAt,now);
 const after=f.db.prepare('SELECT * FROM players').get();for(const key of Object.keys(before).filter(key=>!['minecraft_skin_hash','minecraft_skin_checked_at','updated_at'].includes(key)))assert.equal(after[key],before[key],key);
 now+=1000;await assert.rejects(f.service.refreshSkin(req,{},async()=>{throw Error('PNG failed');}),error=>error.status===503&&error.skin.state==='unavailable');assert.deepEqual(f.db.prepare('SELECT * FROM players').get(),after);
 for(const input of [{uuid},{name:'Other_Name'},{force:true},[],null])await assert.rejects(f.service.refreshSkin(req,input,async()=>{}),{status:400});
 await assert.rejects(f.service.refreshSkin({headers:{}},{},async()=>{}),{status:401});
 assert.deepEqual(f.db.prepare('SELECT * FROM player_sessions').all(),sessions);assert.deepEqual(f.db.prepare('SELECT * FROM submissions').all(),history);
 const stale=f.service.recordSkin(req,{state:'ready',version:'b'.repeat(64)},{version:'',checkedAt:null});assert.equal(stale.avatarVersion,'a'.repeat(64),'an old unknown-avatar GET cannot overwrite a later successful skin refresh');
 assert.deepEqual(f.db.prepare('SELECT * FROM players').get(),after);
});

test('automatic sync keeps current synchronous, coalesces sessions, honors disable during a request and still permits manual sync', async t => {
  const f = fixture(t, { hold: true });
  const first = f.service.current(req); assert.equal(first instanceof Promise, false); assert.equal(first.name, 'Old_Player');
  f.service.current(req); assert.equal(f.count(), 1);
  f.service.updateMinecraft(req, { syncMinecraft: false }); f.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.service.current(req).name, 'Old_Player'); assert.equal(f.count(), 1);
  const manual = f.service.syncMinecraft(req, {}); f.release();
  assert.equal((await manual).name, 'New_Player'); assert.equal(f.service.current(req).syncMinecraft, false);
});

test('collisions, upstream errors and UUID mismatch preserve the account, and automatic errors are throttled', async t => {
  const f = fixture(t);
  f.db.prepare("INSERT INTO players(uuid,name,verification,created_at,updated_at,email) VALUES(?,'New_Player','email',1,1,'other@example.com')").run(otherId);
  const before = f.db.prepare('SELECT * FROM players WHERE uuid=?').get(uuid);
  await assert.rejects(f.service.syncMinecraft(req, {}), { status: 409 });
  f.set({ uuid: otherId, name: 'Stolen_Name' }); await assert.rejects(f.service.syncMinecraft(req, {}), { status: 503 });
  f.set(Error('upstream unavailable')); await assert.rejects(f.service.syncMinecraft(req, {}), /upstream unavailable/);
  const count = f.count(); f.service.current(req); f.service.current(req);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(f.count(), count, 'automatic retry waits through the failure backoff');
  assert.deepEqual(f.db.prepare('SELECT * FROM players WHERE uuid=?').get(uuid), before);
});

test('Minecraft controls reject identity spoofing and anonymous users', async t => {
  const f = fixture(t);
  assert.throws(() => f.service.updateMinecraft({ headers: {} }, { syncMinecraft: true }), { status: 401 });
  await assert.rejects(f.service.syncMinecraft({ headers: {} }, {}), { status: 401 });
  for (const input of [{ syncMinecraft: 'false' }, {}, { syncMinecraft: true, uuid: otherId }, { syncMinecraft: false, name: 'New_Player' }]) {
    assert.throws(() => f.service.updateMinecraft(req, input), { status: 400 });
  }
  for (const input of [{ uuid: otherId }, { name:'New_Player',uuid:otherId }, { email: 'other@example.com' }, { syncMinecraft: false },{name:''},{name:'ab'},{name:'a'.repeat(17)},{name:'bad name'},{name:null},{name:3}]) {
    await assert.rejects(f.service.syncMinecraft(req, input), { status: 400 });
  }
  assert.equal(f.count(), 0);
});

test('upstream downtime never blocks valid email/password login and existing sessions remain valid', async t => {
  const f = fixture(t); f.set(Error('isolated upstream unavailable'));
  const hashed = await passwordHash('SyncOutagePassword123');
  f.db.prepare('UPDATE players SET password_hash=? WHERE uuid=?').run(hashed, uuid);
  const logged = await f.service.login({ headers: {} }, { mode: 'password', email: 'test@example.com', password: 'SyncOutagePassword123' });
  assert.equal(logged.player.name, 'Old_Player'); assert.equal(logged.player.uuid, uuid); assert.equal(f.count(), 1);
  assert.equal(f.service.current(req).uuid, uuid);
  assert.equal(f.service.current({ headers: { cookie: logged.cookie.split(';')[0] } }).uuid, uuid);
  assert.equal(f.db.prepare('SELECT password_hash FROM players WHERE uuid=?').get(uuid).password_hash, hashed);
  f.set({ uuid, name: 'New_Player' });
  assert.equal((await f.service.syncMinecraft(req, {})).name, 'New_Player');
});

test('registration defaults auto sync on, accepts an explicit off switch and always binds the preview UUID', async t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec('CREATE TABLE submissions(round_id TEXT,player TEXT)');
  const mails = [], service = createPlayers(db, true, async name => ({ uuid: name === 'First_Player' ? uuid : otherId, name }), { ready() {}, async deliver(value) { mails.push(value); } });
  for (const [name, email, enabled] of [['First_Player', 'first@example.com', false], ['Second_Player', 'second@example.com', undefined]]) {
    const preview = await service.preview(name, 'register');
    await service.sendCode({ purpose: 'register', email, confirmation: preview.confirmation });
    const input = { email, password: 'SyncRegisterPassword123', confirmation: preview.confirmation,
      code: mails.at(-1).text.match(/验证码：(\d{6})/)[1], uuid: 'forged-client-uuid', name: 'Forged_Name' };
    await assert.rejects(service.register({ headers: {} }, { ...input, syncMinecraft: 'false' }), { status: 400 });
    if (enabled !== undefined) input.syncMinecraft = enabled;
    const result = await service.register({ headers: {} }, input);
    assert.equal(result.player.uuid, preview.player.uuid);
    assert.equal(result.player.name, name);
    assert.equal(result.player.syncMinecraft, enabled ?? true);
    assert.ok(result.player.minecraftSyncedAt > 0);
  }
});

test('migration enables auto sync for old accounts without revoking sessions, and user preferences survive reopening', t => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'src-minecraft-migration-')), file = path.join(folder, 'accounts.sqlite');
  let db = new DatabaseSync(file);
  t.after(() => { db.close(); assert.equal(path.dirname(path.resolve(folder)), path.resolve(os.tmpdir())); rmSync(folder, { recursive: true, force: true }); });
  db.exec(`CREATE TABLE submissions(round_id TEXT,player TEXT,player_uuid TEXT);
    CREATE TABLE players(uuid TEXT PRIMARY KEY,name TEXT,verification TEXT,created_at INTEGER,updated_at INTEGER,email TEXT,password_hash TEXT,stream_url TEXT);
    CREATE TABLE account_settings(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO account_settings VALUES('email_migration','1');
    CREATE TABLE player_sessions(token TEXT PRIMARY KEY,uuid TEXT,expires INTEGER);`);
  db.prepare("INSERT INTO players VALUES(?,?,'email',1,2,?,?,?)").run(uuid, 'Old_Player', 'old@example.com', 'existing-slow-hash', 'https://live.bilibili.com/1');
  db.prepare('INSERT INTO player_sessions VALUES(?,?,?)').run(createHash('sha256').update(token).digest('hex'), uuid, Date.now() + 600000);
  const sessions = db.prepare('SELECT * FROM player_sessions').all();
  const options = { lookupUuid: async () => { throw Error('isolated migration test does not use upstream'); } };
  let service = createPlayers(db, true, undefined, undefined, options);
  assert.equal(service.current(req).syncMinecraft, true);
  assert.equal(service.current(req).minecraftSyncedAt, null);
  service.updateMinecraft(req, { syncMinecraft: false });
  db.close(); db = new DatabaseSync(file); service = createPlayers(db, true, undefined, undefined, options);
  const restored = service.current(req);
  assert.equal(restored.syncMinecraft, false);
  assert.equal(restored.uuid, uuid);
  assert.equal(restored.name, 'Old_Player');
  assert.equal(restored.streamUrl, 'https://live.bilibili.com/1');
  assert.equal(db.prepare('SELECT minecraft_skin_hash FROM players').get().minecraft_skin_hash, '');
  assert.equal(db.prepare('SELECT password_hash FROM players').get().password_hash, 'existing-slow-hash');
  assert.deepEqual(db.prepare('SELECT * FROM player_sessions').all(), sessions);
});
