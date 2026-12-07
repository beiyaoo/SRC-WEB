import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,scryptSync} from 'node:crypto';
import {createPlayers} from '../lib/players.mjs';
function fixture(loginOptions = {}){
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON;CREATE TABLE submissions(round_id TEXT,player TEXT)');
 const mails=[];let failing=false;
 const mailer={ready(){},async deliver(m){if(failing)throw Error('test SMTP failed');mails.push(m);}};
 const lookup=async name=>({uuid:createHash('md5').update(name.toLowerCase()).digest('hex'),name});
 const service=createPlayers(db,true,lookup,mailer,{lookupUuid:async()=>{throw Error('Minecraft lookup disabled in isolated account tests');},...loginOptions}),req={headers:{}};
 const code=()=>mails.at(-1).text.match(/验证码：(\d{6})/)[1];
 const cool=()=>db.exec('UPDATE account_codes SET sent=0');
 async function register(name='Test_Player',email='test@example.com'){
   const p=await service.preview(name);await service.sendCode({purpose:'register',email,confirmation:p.confirmation});
   const result=await service.register(req,{confirmation:p.confirmation,email,code:code(),password:'Test-Password-123'});
   return {result,cookie:result.cookie.split(';')[0],email,name};
 }
 return {db,mails,mailer,lookup,service,req,code,cool,register,fail:()=>{failing=true;}};
}
test('password guessing is limited per normalized email across IPs and code recovery remains available',async()=>{
 let now=Date.now();const f=fixture({clock:()=>now});
 try{
  const {email}=await f.register();
  for(let i=0;i<10;i++)await assert.rejects(f.service.login({headers:{},socket:{remoteAddress:'ip-'+i}},{mode:'password',email:i%2?' TEST@EXAMPLE.COM ':email,password:'incorrect'}),{status:401});
  await assert.rejects(f.service.login({headers:{},socket:{remoteAddress:'fresh-ip'}},{mode:'password',email,password:'Test-Password-123'}),error=>error.status===429&&error.retryAfter===900);
  f.cool();await f.service.sendCode({purpose:'login',email});
  assert.equal((await f.service.login(f.req,{mode:'code',email,code:f.code()})).player.email,email);
  now+=900000;
  assert.equal((await f.service.login(f.req,{mode:'password',email,password:'Test-Password-123'})).player.email,email);
 }finally{f.db.close();}
});
test('email registration hashes secrets, preserves MC UUID, authenticates password and email code',async()=>{
 const f=fixture();try{
  const {result,cookie}=await f.register();assert.match(result.cookie,/HttpOnly; SameSite=Lax; Max-Age=2592000; Secure/);
  assert.equal(result.player.email,'test@example.com');assert.equal(result.player.admin,false);assert.equal(result.player.verification,'email');
  const row=f.db.prepare('SELECT * FROM players').get();assert.notEqual(row.password_hash,'Test-Password-123');assert.ok(!JSON.stringify(result).includes('password_hash'));
  const saved=f.db.prepare('SELECT * FROM account_codes').get();assert.notEqual(saved.hash,f.code());assert.equal(saved.used,1);
  assert.equal(f.service.current({headers:{cookie}}).name,'Test_Player');
  await assert.rejects(f.service.login(f.req,{confirmation:'legacy-token'}),{status:400});
  await assert.rejects(f.service.login(f.req,{mode:'password',email:result.player.email,password:'wrong'}),{status:401});
  assert.equal((await f.service.login(f.req,{mode:'password',email:'TEST@EXAMPLE.COM',password:'Test-Password-123'})).player.uuid,result.player.uuid);
  f.cool();await f.service.sendCode({purpose:'login',email:result.player.email});
  assert.equal((await f.service.login(f.req,{mode:'code',email:result.player.email,code:f.code()})).player.uuid,result.player.uuid);
  await assert.rejects(f.service.login(f.req,{mode:'code',email:result.player.email,code:f.code()}),{status:400});
  f.service.logout({headers:{cookie}});assert.equal(f.service.current({headers:{cookie}}),null);
 }finally{f.db.close();}
});
test('legacy password login upgrades its hash without losing account details or other sessions',async()=>{
 const f=fixture();try{
  const account=await f.register(),row=f.db.prepare('SELECT * FROM players').get();
  const old='legacy-account-salt:'+scryptSync('Test-Password-123','legacy-account-salt',64).toString('hex');
  f.db.prepare('UPDATE players SET password_hash=? WHERE uuid=?').run(old,row.uuid);
  await assert.rejects(f.service.login(f.req,{mode:'password',email:account.email,password:'wrong'}),{status:401});
  assert.equal(f.db.prepare('SELECT password_hash FROM players').get().password_hash,old);
  const logged=await f.service.login(f.req,{mode:'password',email:account.email,password:'Test-Password-123'});
  const upgraded=f.db.prepare('SELECT * FROM players').get();assert.ok(upgraded.password_hash.startsWith('scrypt$32768$8$3$'));
  assert.equal(upgraded.uuid,row.uuid);assert.equal(upgraded.email,row.email);assert.equal(upgraded.created_at,row.created_at);
  assert.equal(f.service.current({headers:{cookie:account.cookie}}).uuid,row.uuid);
  const token=logged.cookie.split(';')[0].slice('src_player='.length);
  assert.equal(f.db.prepare('SELECT COUNT(*) count FROM player_sessions WHERE token=?').get(token).count,0);
  assert.equal(f.db.prepare('SELECT COUNT(*) count FROM player_sessions WHERE token=?').get(createHash('sha256').update(token).digest('hex')).count,1);
  assert.match(logged.cookie,/HttpOnly/);assert.match(logged.cookie,/Secure/);assert.match(logged.cookie,/SameSite=Lax/);
  assert.ok(!JSON.stringify(logged.player).includes('password_hash'));
 }finally{f.db.close();}
});

test('reset codes are purpose bound, expire, resist guessing and revoke all old sessions',async()=>{
 const f=fixture();try{
  const a=await f.register();f.cool();await f.service.sendCode({purpose:'login',email:a.email});
  await assert.rejects(f.service.reset(f.req,{email:a.email,code:f.code(),password:'Replacement-123'}),{status:400});
  f.cool();await f.service.sendCode({purpose:'reset',email:a.email});
  const oldCode=f.code();f.db.exec("UPDATE account_codes SET expires=0 WHERE purpose='reset'");await assert.rejects(f.service.reset(f.req,{email:a.email,code:oldCode,password:'Replacement-123'}),{status:400});
  f.cool();await f.service.sendCode({purpose:'reset',email:a.email});const valid=f.code();
  for(let i=0;i<5;i++)await assert.rejects(f.service.reset(f.req,{email:a.email,code:valid==='111111'?'222222':'111111',password:'Replacement-123'}),{status:400});
  await assert.rejects(f.service.reset(f.req,{email:a.email,code:valid,password:'Replacement-123'}),{status:400});
  f.cool();await f.service.sendCode({purpose:'reset',email:a.email});
  const reset=await f.service.reset(f.req,{email:a.email,code:f.code(),password:'Replacement-123'});assert.equal(f.service.current({headers:{cookie:a.cookie}}),null);assert.ok(reset.player);
  await assert.rejects(f.service.login(f.req,{mode:'password',email:a.email,password:'Test-Password-123'}),{status:401});
  assert.ok((await f.service.login(f.req,{mode:'password',email:a.email,password:'Replacement-123'})).player);
 }finally{f.db.close();}
});
test('reserved owner needs its fixed mailbox; admin grants and revocation apply to existing sessions',async()=>{
 const f=fixture();try{
  const p=await f.service.preview('forever_ning');
  await assert.rejects(f.service.sendCode({purpose:'register',email:'attacker@example.com',confirmation:p.confirmation}),{status:403});
  const owner=await f.register('forever_ning','710412233@qq.com');assert.equal(owner.result.player.owner,true);assert.equal(owner.result.player.admin,true);
  const other=await f.register('Another_Player','other@example.com');assert.equal(f.service.current({headers:{cookie:other.cookie}}).admin,false);
  f.service.setAdmin({name:'another_player'});assert.equal(f.service.current({headers:{cookie:other.cookie}}).admin,true);
  assert.equal(f.service.admins().length,2);f.service.setAdmin({name:'Another_Player',remove:true});assert.equal(f.service.current({headers:{cookie:other.cookie}}).admin,false);
  assert.throws(()=>f.service.setAdmin({name:'forever_ning',remove:true}),{status:400});
  assert.throws(()=>f.service.setAdmin({name:'Unregistered'}),{status:404});
 }finally{f.db.close();}
});
test('mail cooldown, daily limits, delivery failure and generic unknown-account response',async()=>{
 const f=fixture();try{
  const p=await f.service.preview('Test_Player'),input={purpose:'register',email:'test@example.com',confirmation:p.confirmation};
  await f.service.sendCode(input);await assert.rejects(f.service.sendCode(input),{status:429});
  f.cool();f.db.exec('UPDATE account_mail_limits SET count=20');await assert.rejects(f.service.sendCode(input),{status:429});
  const count=f.mails.length;const generic=await f.service.sendCode({purpose:'login',email:'missing@example.com'});assert.equal(generic.ok,true);assert.equal(f.mails.length,count);
  f.cool();f.db.exec('UPDATE account_mail_limits SET count=1');f.fail();await assert.rejects(f.service.sendCode(input),{status:503});assert.equal(f.db.prepare("SELECT used FROM account_codes WHERE purpose='register'").get().used,1);
 }finally{f.db.close();}
});
test('registered emails are reported before sending mail or consuming quotas and original accounts remain unchanged',async()=>{
 const f=fixture();try{
  const existing=await f.register(),profile=await f.service.preview('New_Player','register');
  const before=f.db.prepare('SELECT * FROM players').get(),codes=f.db.prepare('SELECT * FROM account_codes').all(),limits=f.db.prepare('SELECT * FROM account_mail_limits').all();
  const conflict=error=>error.status===409&&error.message==='该邮箱已注册，请登录或重置密码'&&error.fields.email==='该邮箱已注册';
  assert.throws(()=>f.service.checkRegistration({email:' TEST@EXAMPLE.COM '}),conflict);
  await assert.rejects(f.service.sendCode({purpose:'register',email:'TEST@EXAMPLE.COM',confirmation:profile.confirmation}),conflict);
  await assert.rejects(f.service.register(f.req,{email:existing.email,password:'Replacement-123',code:'000000',confirmation:profile.confirmation}),conflict);
  assert.equal(f.mails.length,1);assert.deepEqual(f.db.prepare('SELECT * FROM account_codes').all(),codes);assert.deepEqual(f.db.prepare('SELECT * FROM account_mail_limits').all(),limits);
  assert.deepEqual(f.db.prepare('SELECT * FROM players').get(),before);assert.equal(f.service.current({headers:{cookie:existing.cookie}}).uuid,existing.result.player.uuid);
  assert.equal((await f.service.login(f.req,{mode:'password',email:existing.email,password:'Test-Password-123'})).player.uuid,existing.result.player.uuid);
  assert.deepEqual(f.service.checkRegistration({email:'unused@example.com'}),{ok:true});assert.throws(()=>f.service.checkRegistration({email:'invalid'}),{status:400});
 }finally{f.db.close();}
});
test('registered MC names and UUIDs are reported during registration lookup and code requests',async()=>{
 const f=fixture();try{
  const existing=await f.register(),conflict=error=>error.status===409&&error.fields.name==='该 MC ID 已注册'&&error.message.includes('该 MC ID 已注册');
  const count=f.db.prepare('SELECT COUNT(*) n FROM player_previews').get().n;
  await assert.rejects(f.service.preview('test_player','register'),conflict);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM player_previews').get().n,count);
  const renamed=createPlayers(f.db,true,async name=>({uuid:existing.result.player.uuid,name}),f.mailer);
  await assert.rejects(renamed.preview('Renamed_Player','register'),conflict);
  const sameName=createPlayers(f.db,true,async name=>({uuid:'different-uuid',name}),f.mailer);
  await assert.rejects(sameName.preview('Test_Player','register'),conflict);
  const preview=await f.service.preview('Test_Player');
  await assert.rejects(f.service.sendCode({purpose:'register',email:'other@example.com',confirmation:preview.confirmation}),conflict);
  await assert.rejects(f.service.register(f.req,{email:'other@example.com',password:'Replacement-123',code:'000000',confirmation:preview.confirmation}),conflict);
  assert.equal(f.mails.length,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM players').get().n,1);
 }finally{f.db.close();}
});
test('registration reports both conflicting fields when the email and MC ID are registered',async()=>{
 const f=fixture();try{
  await f.register();const preview=await f.service.preview('Test_Player');
  await assert.rejects(f.service.sendCode({purpose:'register',email:'test@example.com',confirmation:preview.confirmation}),error=>{
   assert.equal(error.status,409);assert.deepEqual(error.fields,{email:'该邮箱已注册',name:'该 MC ID 已注册'});return true;
  });
 }finally{f.db.close();}
});
test('simultaneous registrations of the same MC account keep one account and return a specific conflict',async()=>{
 const f=fixture();try{
  const inputs=[];
  for(const email of ['first@example.com','second@example.com']){
   const preview=await f.service.preview('Shared_Player','register');await f.service.sendCode({purpose:'register',email,confirmation:preview.confirmation});
   inputs.push({email,password:'Test-Password-123',code:f.code(),confirmation:preview.confirmation});
  }
  const results=await Promise.allSettled(inputs.map(input=>f.service.register(f.req,input)));
  const successful=results.filter(r=>r.status==='fulfilled'),failed=results.filter(r=>r.status==='rejected');
  assert.equal(successful.length,1);assert.equal(failed.length,1);assert.equal(failed[0].reason.status,409);assert.equal(failed[0].reason.fields.name,'该 MC ID 已注册');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM players').get().n,1);assert.equal(f.db.prepare('SELECT email FROM players').get().email,successful[0].value.player.email);
  assert.equal(f.service.current({headers:{cookie:successful[0].value.cookie.split(';')[0]}}).email,successful[0].value.player.email);
 }finally{f.db.close();}
});
test('email collisions detected after password derivation return a specific error without overwriting either identity',async()=>{
 const f=fixture();try{
  const existing=await f.register(),profile=await f.service.preview('New_Player','register'),email='new@example.com';
  await f.service.sendCode({purpose:'register',email,confirmation:profile.confirmation});
  const pending=f.service.register(f.req,{email,password:'Replacement-123',code:f.code(),confirmation:profile.confirmation});
  f.db.prepare('UPDATE players SET email=? WHERE uuid=?').run(email,existing.result.player.uuid);
  await assert.rejects(pending,error=>error.status===409&&error.fields.email==='该邮箱已注册');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM players').get().n,1);assert.equal(f.service.current({headers:{cookie:existing.cookie}}).name,existing.name);
  assert.equal((await f.service.login(f.req,{mode:'password',email,password:'Test-Password-123'})).player.uuid,existing.result.player.uuid);
 }finally{f.db.close();}
});
test('unverified legacy MC records can still complete email registration',async()=>{
 const f=fixture();try{
  const profile=await f.lookup('Legacy_Player');f.db.prepare("INSERT INTO players(uuid,name,verification,created_at,updated_at) VALUES(?,?,'name-only',1,1)").run(profile.uuid,profile.name);
  const preview=await f.service.preview(profile.name,'register'),email='legacy@example.com';
  await f.service.sendCode({purpose:'register',email,confirmation:preview.confirmation});
  const result=await f.service.register(f.req,{email,password:'Test-Password-123',code:f.code(),confirmation:preview.confirmation});
  assert.equal(result.player.uuid,profile.uuid);assert.equal(result.player.verification,'email');assert.equal(f.db.prepare('SELECT COUNT(*) n FROM players').get().n,1);
 }finally{f.db.close();}
});
test('forge identity lookup uses verified UUID and exposes only account permissions',async()=>{
 const f=fixture();try{
  const account=await f.register();
  assert.deepEqual(f.service.forgeAccount(account.result.player.uuid.toUpperCase()),{
   uuid:account.result.player.uuid,name:account.name,admin:false,owner:false
  });
  assert.equal(f.service.forgeAccount(account.name),null);
  assert.equal(f.service.forgeAccount('f'.repeat(32)),null);
  f.service.setAdmin({name:account.name});assert.equal(f.service.forgeAccount(account.result.player.uuid).admin,true);
  f.service.setAdmin({name:account.name,remove:true});assert.equal(f.service.forgeAccount(account.result.player.uuid).admin,false);
  f.db.prepare("UPDATE players SET verification='name-only' WHERE uuid=?").run(account.result.player.uuid);
  assert.equal(f.service.forgeAccount(account.result.player.uuid),null);
 }finally{f.db.close();}
});

test('migration invalidates name-only sessions but preserves submissions and is idempotent',async()=>{
 const db=new DatabaseSync(':memory:');try{
  db.exec("CREATE TABLE submissions(round_id TEXT,player TEXT,player_uuid TEXT);INSERT INTO submissions VALUES('old','OldPlayer','old-uuid');CREATE TABLE players(uuid TEXT PRIMARY KEY,name TEXT,verification TEXT,created_at INTEGER,updated_at INTEGER);INSERT INTO players VALUES('old-uuid','OldPlayer','name-only',1,1);CREATE TABLE player_sessions(token TEXT PRIMARY KEY,uuid TEXT,expires INTEGER);INSERT INTO player_sessions VALUES('old-token','old-uuid',9999999999999)");
  createPlayers(db,false);assert.equal(db.prepare('SELECT COUNT(*) n FROM player_sessions').get().n,0);assert.equal(db.prepare('SELECT player_uuid FROM submissions').get().player_uuid,'old-uuid');
  createPlayers(db,false);assert.equal(db.prepare('SELECT COUNT(*) n FROM submissions').get().n,1);
 }finally{db.close();}
});

test('existing verified owner is restored without trusting a matching name alone',async()=>{
  for(const [email,verification,expected]of [['710412233@qq.com','email',true],['other@example.com','email',false],['710412233@qq.com','name-only',false]]){
    const f=fixture();try{
      const account=await f.register('Existing_Player','existing@example.com');
      f.db.prepare('UPDATE players SET name=?,email=?,verification=? WHERE uuid=?').run('forever_ning',email,verification,account.result.player.uuid);
      const service=createPlayers(f.db,true,f.lookup,f.mailer);
      const owner=service.current({headers:{cookie:account.cookie}});
      assert.equal(owner?.owner===true,expected);assert.equal(owner?.admin===true,expected);
      assert.equal(!!f.db.prepare("SELECT value FROM account_settings WHERE key='owner_uuid'").get(),expected);
      createPlayers(f.db,true,f.lookup,f.mailer);
      assert.equal(!!f.db.prepare("SELECT value FROM account_settings WHERE key='owner_uuid'").get(),expected);
    }finally{f.db.close();}
  }
});
