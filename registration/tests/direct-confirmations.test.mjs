import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { initializeDatabase } from '../lib/database.mjs';
import { createRounds } from '../lib/editions.mjs';
import { createOffers } from '../lib/offers.mjs';
import { createDirectConfirmations } from '../lib/direct-confirmations.mjs';
import { createSiteEvents } from '../lib/site-events.mjs';
import { questions, settings } from '../lib/seed.mjs';

const uuid=name=>{const s=createHash('md5').update(name.toLowerCase()).digest('hex');return `${s.slice(0,8)}-${s.slice(8,12)}-${s.slice(12,16)}-${s.slice(16,20)}-${s.slice(20)}`;};
function fixture(t) {
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());initializeDatabase(db);
  db.prepare('INSERT INTO schema_config VALUES(1,1,?)').run(JSON.stringify({questions,settings:{...settings,open:false,registrationControl:'closed',confirmHours:6,events:[{name:'Direct Test',date:'2027-10-01T19:30',subtitle:''}]}}));
  const rounds=createRounds(db),id=rounds.current().id;
  db.exec("ALTER TABLE submissions ADD COLUMN player_uuid TEXT; CREATE TABLE players(uuid TEXT PRIMARY KEY,name TEXT,email TEXT,verification TEXT NOT NULL DEFAULT 'email')");
  let now=Date.parse('2027-09-01T00:00Z'),failure=null,delay=0,deliverHook=null;
  const mails=[],mailer={ready(){return {publicUrl:'http://127.0.0.1:5175'};},async deliver(message){if(deliverHook)await deliverHook(message);if(failure)throw failure;now+=delay;mails.push(message);return {accepted:[message.to]};}};
  const offers=createOffers(db,rounds,mailer,{clock:()=>now,lookup:async name=>({uuid:uuid(name),name})});
  let direct=createDirectConfirmations(db,rounds,offers,mailer,{clock:()=>now});
  const site=createSiteEvents(db,rounds,{fetchSchedule:async()=>{throw Error('unexpected external read');}});
  db.prepare("INSERT INTO site_event_links(round_id,source_id,schedule_hash,event_json) VALUES(?,'SOURCE','','{}')").run(id);
  async function add(name,{email='contact@example.com',role='member',team='红色杀手兔'}={}) {
    if(email)db.prepare('INSERT INTO players(uuid,name,email) VALUES(?,?,?)').run(uuid(name),name,email);
    const p=await offers.directPreview(id,{name},'owner');
    return offers.directAdd(id,{confirmation:p.confirmation,version:p.version,role,team:role==='substitute'?'':team},'owner').submissionId;
  }
  const preview=(submissionId,email)=>direct.preview(id,{submissionId,...(email===undefined?{}:{email})},'owner');
  const queue=p=>direct.sendPreview(p.token,p.phrase,'owner');
  const token=()=>mails.at(-1).text.match(/\/offer#([a-f0-9]{64})/)[1];
  const row=submissionId=>db.prepare('SELECT * FROM submissions WHERE id=?').get(submissionId);
  const protectedData=()=>Object.fromEntries(['players','submissions','roster','offers','round_rosters'].map(table=>[table,db.prepare(`SELECT * FROM ${table}`).all()]));
  return {db,rounds,id,offers,site,add,preview,queue,token,row,protectedData,mails,mailer,get direct(){return direct;},get now(){return now;},advance:ms=>now+=ms,fail:value=>failure=value,delay:ms=>delay=ms,hook:value=>deliverHook=value,restart:()=>direct=createDirectConfirmations(db,rounds,offers,mailer,{clock:()=>now})};
}

test('direct member and substitute optional confirmation emails never change qualification, roster feeds or original invitations',async t=>{
  const f=fixture(t),member=await f.add('Manual_Member'),sub=await f.add('Manual_Sub',{role:'substitute'}),before=f.protectedData();
  const rosterBefore=f.site.roster('SOURCE'),streamsBefore=f.site.streamRoster({roundId:f.id});
  for(const [id,role] of [[member,'member'],[sub,'substitute']]){
    const p=f.preview(id);assert.equal(p.kind,'direct-confirmation');assert.equal(p.phrase,'确认再次发送');assert.equal(p.event.name,'Direct Test');assert.equal(p.confirmHours,6);assert.match(p.notice,/不会自动移出名单/);assert.equal(p.recipients[0].role,role);
    const sent=f.queue(p);assert.equal(sent.queued,1);assert.equal(f.mails.length,role==='member'?0:1);
    assert.equal(f.direct.listForRound(f.id)[id].status,'pending');await f.direct.tick();
    const token=f.token(),view=f.direct.tokenView(token);assert.equal(view.kind,'direct-confirmation');assert.equal(view.state,'sent');assert.equal(view.qualificationPreserved,true);assert.equal(view.deadline,f.now+6*3600000);
    assert.match(f.mails.at(-1).text,/当前资格已确认/);assert.match(f.mails.at(-1).text,/6小时内/);assert.equal(f.direct.confirmToken(token).ok,true);assert.equal(f.direct.confirmToken(token).alreadyConfirmed,true);
    assert.equal(f.direct.listForRound(f.id)[id].status,'confirmed');
  }
  assert.deepEqual(f.protectedData(),before);assert.deepEqual(f.site.roster('SOURCE'),rosterBefore);assert.deepEqual(f.site.streamRoster({roundId:f.id}),streamsBefore);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n,0);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM direct_confirmation_jobs WHERE token!=''").get().n,0);
});

test('explicit per-mail contact address supports unregistered direct players without changing accounts or old answers',async t=>{
  const f=fixture(t),id=await f.add('Unregistered',{email:''}),before=f.protectedData();
  assert.throws(()=>f.preview(id),{status:400});
  for(const email of ['invalid','to@example.com\r\nBcc:other@example.com','two@example.com,three@example.com',null])assert.throws(()=>f.preview(id,email),{status:400});
  const p=f.preview(id,'temporary@example.com');assert.equal(p.recipients[0].email,'temporary@example.com');f.queue(p);await f.direct.tick();assert.equal(f.mails[0].to,'temporary@example.com');
  assert.deepEqual(f.protectedData(),before);assert.equal(JSON.parse(f.row(id).answers).contact_email,'');assert.equal(f.db.prepare('SELECT COUNT(*) n FROM players').get().n,0);
});

test('admin owner, phrase, stale context, expiry and concurrent preview guards prevent silent or duplicate resend',async t=>{
  const f=fixture(t),id=await f.add('Guard_Player');
  let p=f.preview(id);
  assert.throws(()=>f.direct.sendPreview(p.token,p.phrase,'other-owner'),{status:410});assert.throws(()=>f.direct.sendPreview(p.token,'yes','owner'),{status:400});
  f.advance(600000);assert.throws(()=>f.queue(p),{status:410});
  p=f.preview(id);const form=f.rounds.form(f.id);form.settings.description='Changed';f.rounds.save(f.id,form);assert.throws(()=>f.queue(p),{status:409});
  const a=f.preview(id),b=f.preview(id),result=f.queue(a);assert.equal(f.queue(a).alreadyQueued,true);assert.equal(f.queue(a).confirmationId,result.confirmationId);assert.throws(()=>f.queue(b),{status:409});
  assert.throws(()=>f.preview(id),{status:409});await f.direct.tick();assert.throws(()=>f.preview(id),{status:409});
  f.direct.confirmToken(f.token());assert.throws(()=>f.preview(id),{status:429});f.advance(600000);const next=f.preview(id);f.queue(next);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM direct_confirmation_jobs').get().n,2);
});

test('unknown tokens fall back to standard invitations while own unsent tokens cannot confirm before SMTP acceptance',async t=>{
  const f=fixture(t),id=await f.add('Token_Player');
  for(const token of ['unknown','a'.repeat(64),null]){assert.equal(f.direct.sendPreview(token,'anything','owner'),null);assert.equal(f.direct.tokenView(token),null);assert.equal(f.direct.confirmToken(token),null);}
  const p=f.preview(id);f.queue(p);const raw=f.db.prepare('SELECT token FROM direct_confirmation_jobs').get().token;
  assert.equal(f.direct.tokenView(raw).state,'queued');assert.throws(()=>f.direct.confirmToken(raw),{status:409});assert.deepEqual(f.protectedData().offers[0].state,'confirmed');
  await f.direct.tick();assert.equal(f.direct.tokenView(raw).state,'sent');assert.equal(f.db.prepare('SELECT token FROM direct_confirmation_jobs').get().token,'');
});

test('unsent failures use bounded safe reasons, retry three times and survive restart without starting deadlines',async t=>{
  const f=fixture(t),id=await f.add('Failure_Player'),before=f.protectedData();f.queue(f.preview(id));
  const secret='Fixture-Authorization-Secret';f.fail(Object.assign(Error(secret),{code:'EAUTH',response:secret}));
  for(let i=0;i<3;i++){await f.direct.tick();f.advance(180000);}
  let state=f.direct.listForRound(f.id)[id];assert.equal(state.status,'failed');assert.equal(state.attempts,3);assert.equal(state.error,'EAUTH');assert.match(state.failure.reason,/拒绝/);assert.equal(state.deadline,null);assert.equal(f.mails.length,0);assert.ok(!JSON.stringify(state).includes(secret));
  f.restart();f.fail(null);f.direct.retry(id);await f.direct.tick();state=f.direct.listForRound(f.id)[id];assert.equal(state.status,'sent');assert.equal(state.deadline,f.now+6*3600000);assert.deepEqual(f.protectedData(),before);
  f.direct.confirmToken(f.token());f.advance(600000);f.queue(f.preview(id));f.fail(Object.assign(Error(secret),{code:secret}));await f.direct.tick();state=f.direct.listForRound(f.id)[id];assert.equal(state.error,'SMTP_SEND_FAILED');assert.ok(!JSON.stringify(state).includes(secret));
});

test('SMTP acceptance starts the stored deadline after connection delay and expiry leaves direct qualification intact',async t=>{
  const f=fixture(t),id=await f.add('Expiry_Player'),before=f.protectedData();f.queue(f.preview(id));const start=f.now;f.delay(17000);await f.direct.tick();
  const raw=f.token(),sent=f.direct.tokenView(raw);assert.equal(sent.sentAt,start+17000);assert.equal(sent.deadline,start+17000+6*3600000);
  f.advance(6*3600000);assert.equal(f.direct.tokenView(raw).state,'expired');assert.throws(()=>f.direct.confirmToken(raw),{status:409});assert.deepEqual(f.protectedData(),before);assert.equal(f.direct.listForRound(f.id)[id].status,'expired');
  assert.equal(f.queue(f.preview(id)).queued,1);
});

test('revoked, pending or changed direct qualification cancels queued emails and old links can never restore it',async t=>{
  for(const change of ['pending','rejected','substitute']){
    const f=fixture(t),id=await f.add('Test_'+change),p=f.preview(id);f.queue(p);const raw=f.db.prepare('SELECT token FROM direct_confirmation_jobs').get().token;
    f.offers.saveRoster(f.id,{version:f.offers.meta(f.id).version,items:[{id,role:change,team:''}]});
    const changed=f.protectedData();await f.direct.tick();assert.equal(f.mails.length,0);assert.equal(f.direct.listForRound(f.id)[id].status,'cancelled');assert.throws(()=>f.direct.tokenView(raw),{status:409});assert.throws(()=>f.direct.confirmToken(raw),{status:409});assert.deepEqual(f.protectedData(),changed);
    assert.equal(f.db.prepare('SELECT token FROM direct_confirmation_jobs').get().token,'');
  }
});

test('revocation during an SMTP request cancels the delivered link and never revives direct qualification on completion',async t=>{
  const f=fixture(t),id=await f.add('Race_Player');f.queue(f.preview(id));
  let release;const gate=new Promise(resolve=>release=resolve);f.hook(async()=>gate);
  const sending=f.direct.tick();assert.equal(f.direct.listForRound(f.id)[id].status,'sending');
  f.offers.saveRoster(f.id,{version:f.offers.meta(f.id).version,items:[{id,role:'pending',team:''}]});const changed=f.protectedData();release();await sending;
  assert.equal(f.direct.listForRound(f.id)[id].status,'cancelled');assert.throws(()=>f.direct.confirmToken(f.token()),{status:409});assert.deepEqual(f.protectedData(),changed);
});

test('preview rejects non-direct, other-round, debug and archived records and unsupported input fields',async t=>{
  const f=fixture(t),id=await f.add('Invalid_Player'),other=f.rounds.create('Other');
  assert.throws(()=>f.direct.preview(other,{submissionId:id},'owner'),{status:404});assert.throws(()=>f.direct.preview(f.id,{submissionId:id},''),{status:401});
  for(const value of [null,[],{submissionId:id,kind:'invite'},{submissionId:id,password:'invalid'}])assert.throws(()=>f.direct.preview(f.id,value,'owner'),{status:400});
  f.db.prepare('UPDATE submissions SET is_debug=1 WHERE id=?').run(id);assert.throws(()=>f.preview(id),{status:409});f.db.prepare('UPDATE submissions SET is_debug=0 WHERE id=?').run(id);
  f.db.prepare("UPDATE offers SET kind='invite' WHERE submission_id=?").run(id);assert.throws(()=>f.preview(id),{status:409});f.db.prepare("UPDATE offers SET kind='direct' WHERE submission_id=?").run(id);
  f.db.prepare('UPDATE rounds SET archived_at=? WHERE id=?').run('2027-09-01',f.id);assert.throws(()=>f.preview(id),{status:409});
});

test('queue transaction failure rolls back own queue, audit and used preview without changing direct qualification',async t=>{
  const f=fixture(t),id=await f.add('Atomic_Player'),p=f.preview(id),before=f.protectedData();
  f.db.exec("CREATE TRIGGER fail_direct_mail BEFORE INSERT ON offer_audit BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
  assert.throws(()=>f.queue(p),/fixture failure/);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM direct_confirmations').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM direct_confirmation_jobs').get().n,0);assert.equal(f.db.prepare('SELECT result FROM direct_confirmation_previews').get().result,null);assert.deepEqual(f.protectedData(),before);
  f.db.exec('DROP TRIGGER fail_direct_mail');assert.equal(f.queue(p).queued,1);
});

test('deleted rounds cascade all confirmation records and restarting keeps send idempotency and queue progress',async t=>{
  const f=fixture(t),id=await f.add('Persist_Player'),p=f.preview(id);f.queue(p);f.restart();assert.equal(f.queue(p).alreadyQueued,true);await f.direct.tick();assert.equal(f.mails.length,1);f.restart();await f.direct.tick();assert.equal(f.mails.length,1);
  const raw=f.token();f.db.prepare('DELETE FROM submissions WHERE round_id=?').run(f.id);f.db.prepare('DELETE FROM round_rosters WHERE round_id=?').run(f.id);f.db.prepare('DELETE FROM site_event_links WHERE round_id=?').run(f.id);f.db.prepare('DELETE FROM rounds WHERE id=?').run(f.id);
  for(const table of ['direct_confirmation_previews','direct_confirmations','direct_confirmation_jobs'])assert.equal(f.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n,0,table);
  assert.equal(f.direct.tokenView(raw),null);assert.equal(f.direct.confirmToken(raw),null);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
