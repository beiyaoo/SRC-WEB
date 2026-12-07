import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {initializeDatabase} from '../lib/database.mjs';
import {createRounds} from '../lib/editions.mjs';
import {createOffers} from '../lib/offers.mjs';
import {createSiteEvents} from '../lib/site-events.mjs';
import {questions,settings} from '../lib/seed.mjs';

const uuid=name=>{const s=createHash('md5').update(name.toLowerCase()).digest('hex');return `${s.slice(0,8)}-${s.slice(8,12)}-${s.slice(12,16)}-${s.slice(16,20)}-${s.slice(20)}`;};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());initializeDatabase(db);
 db.prepare('INSERT INTO schema_config VALUES(1,1,?)').run(JSON.stringify({questions,settings:{...settings,open:false,registrationControl:'closed',events:[{name:'Direct Test',date:'2027-10-01T19:30',subtitle:''}]}}));
 const rounds=createRounds(db),id=rounds.current().id;
 db.exec("ALTER TABLE submissions ADD COLUMN player_uuid TEXT; CREATE TABLE players(uuid TEXT PRIMARY KEY,name TEXT,email TEXT,verification TEXT DEFAULT 'email')");
 let now=Date.parse('2027-09-01T12:00Z');let attempts=0;
 const mailer={ready(){attempts++;throw Error('SMTP must not be used');},deliver(){attempts++;throw Error('SMTP must not be used');}};
 const options={clock:()=>now,lookup:async name=>{if(name==='Unavailable')throw Error('official offline');if(typeof name!=='string'||!/^[A-Za-z0-9_]{3,16}$/.test(name))throw Error('bad name');return{uuid:uuid(name),name};}};
 const offers=createOffers(db,rounds,mailer,options);
 const site=createSiteEvents(db,rounds,{fetchSchedule:async()=>{throw Error('unexpected');}});
 db.prepare("INSERT INTO site_event_links(round_id,source_id,schedule_hash,event_json) VALUES(?,'SOURCE','','{}')").run(id);
 const row=key=>db.prepare('SELECT * FROM submissions WHERE id=?').get(key);
 const addExisting=(name,{role,team='',debug=false,playerUuid=uuid(name)}={})=>{
  const key='SRC-'+randomUUID().replaceAll('-','').slice(0,16).toUpperCase();
  db.prepare('INSERT INTO submissions(id,player,player_uuid,answers,snapshot,revision,created_at,updated_at,request_key,round_id,is_debug) VALUES(?,?,?,?,?,1,?,?,?,?,?)').run(key,name,playerUuid,JSON.stringify({mc_username:name,rating:5,contact_email:'contact@example.com'}),'[{"id":"rating","type":"rating"}]',new Date(now).toISOString(),new Date(now).toISOString(),randomUUID(),id,debug?1:0);
  if(role)db.prepare('INSERT INTO roster VALUES(?,?,?)').run(key,role,team);return key;
 };
 const preview=name=>offers.directPreview(id,{name},'admin');
 const add=(p,role='member',team='红色杀手兔',extra={})=>offers.directAdd(id,{confirmation:p.confirmation,version:p.version,role,team,...extra},'admin');
 return{db,rounds,id,offers,site,row,addExisting,preview,add,options,attempts:()=>attempts,advance:ms=>now+=ms};
}

test('directly adding an unregistered MC player creates no account or mail, confirms only that player and reaches all roster feeds',async t=>{
 const f=fixture(t),p=await f.preview('Direct_Player');
 assert.equal(p.player.uuid,uuid('Direct_Player'));assert.equal(p.existingSubmission,null);
 const added=f.add(p),item=added.roster.items.find(r=>r.id===added.submissionId),o=f.offers.active(added.submissionId);
 assert.equal(added.created,true);assert.equal(item.label,'参赛成功');assert.equal(item.offer.kind,'direct');assert.equal(item.offer.forced,true);
 assert.equal(o.state,'confirmed');assert.equal(o.sent_at,null);assert.equal(o.deadline,null);assert.equal(o.email,'');
 assert.equal(added.roster.version,1);assert.equal(added.roster.confirmed_version,1);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM players').get().n,0);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n,0);assert.equal(f.attempts(),0);
 assert.deepEqual(JSON.parse(f.row(added.submissionId).answers),{mc_username:'Direct_Player',contact_email:''});
 assert.equal(f.site.roster('SOURCE').players[0].id,p.player.uuid);
 assert.equal(f.site.finalizedRoster(f.id).players[0].id,p.player.uuid);
 assert.equal(f.site.streamRoster({roundId:f.id}).players[0].role,'member');
 const retry=f.add(p);assert.equal(retry.alreadyAdded,true);assert.equal(retry.submissionId,added.submissionId);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM submissions').get().n,1);
 assert.throws(()=>f.add(p,'substitute',''),{status:409});
 await f.offers.tick();assert.equal(f.attempts(),0);
 assert.match(f.db.prepare("SELECT detail FROM offer_audit WHERE action='direct-add'").get().detail,/Direct_Player/);
});

test('existing forms are preserved, registered identities are not changed, and another unconfirmed draft is never confirmed',async t=>{
 const f=fixture(t),key=f.addExisting('Existing_Player',{role:'pending'}),other=f.addExisting('Other_Draft',{role:'member',team:'蓝色雪地兔'});
 f.db.prepare('INSERT INTO players(uuid,name,email) VALUES(?,?,?)').run(uuid('Existing_Player'),'Existing_Player','account@example.com');
 const account=f.db.prepare('SELECT * FROM players').all(),before=f.row(key),otherBefore=f.row(other);
 const p=await f.preview('Existing_Player');assert.equal(p.existingSubmission.id,key);
 const saved=f.add(p,'substitute','');assert.equal(saved.created,false);assert.equal(saved.submissionId,key);
 const after=f.row(key);for(const field of ['answers','snapshot','revision','created_at','request_key','device_hash','ip_hash'])assert.equal(after[field],before[field],field);
 assert.equal(saved.roster.confirmed_version,-1);assert.equal(saved.roster.version,1);
 assert.deepEqual(f.row(other),otherBefore);assert.deepEqual(f.db.prepare('SELECT * FROM players').all(),account);
 assert.equal(f.site.streamRoster({roundId:f.id}).ready,false);
 f.offers.finalize(f.id,saved.roster.version);
 assert.equal(f.site.streamRoster({roundId:f.id}).players.find(row=>row.id===uuid('Existing_Player')).role,'substitute');
 assert.equal(f.site.roster('SOURCE').players.some(row=>row.id===uuid('Existing_Player')),false);
});

test('adding to a confirmed roster preserves existing invitations and its exact confirmation state',async t=>{
 const f=fixture(t),first=f.add(await f.preview('First_Player'));
 const original=f.offers.active(first.submissionId),row=f.row(first.submissionId);
 const next=f.add(await f.preview('Second_Player'),'substitute','');
 assert.equal(next.roster.version,2);assert.equal(next.roster.confirmed_version,2);
 assert.deepEqual(f.offers.active(first.submissionId),original);assert.deepEqual(f.row(first.submissionId),row);
 assert.equal(f.site.roster('SOURCE').players.length,1);assert.equal(f.site.streamRoster({sourceId:'SOURCE'}).players.length,2);
 assert.throws(()=>f.offers.directAdd(f.id,{confirmation:'a'.repeat(64),version:0,role:'member',team:'红色杀手兔'},'admin'),{status:410});
 await assert.rejects(f.preview('First_Player'),{status:409});
});

test('previews bind owner, edition, form and roster revisions, expire, and stale concurrent additions cannot duplicate a UUID',async t=>{
 const f=fixture(t),p=await f.preview('Race_Player'),q=await f.preview('Race_Player');
 const input={confirmation:p.confirmation,version:p.version,role:'member',team:'红色杀手兔'};
 assert.throws(()=>f.offers.directAdd(f.id,input,'other-admin'),{status:410});
 const otherId=f.rounds.create('Other Event');assert.throws(()=>f.offers.directAdd(otherId,input,'admin'),{status:410});
 f.add(p);assert.throws(()=>f.add(q),{status:409});
 const form=f.rounds.form(f.id),stale=await f.preview('Stale_Player');f.rounds.save(f.id,{...form,settings:{...form.settings,description:'Changed'}});
 assert.throws(()=>f.add(stale),{status:409});
 const expired=await f.preview('Expired_Player');f.advance(600000);assert.throws(()=>f.add(expired),{status:410});
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM submissions').get().n,1);
});

test('invalid fields, identity collisions, debug-only rows, active invitations and archived editions cannot bypass validation',async t=>{
 const f=fixture(t),p=await f.preview('Valid_Player');
 for(const input of [null,[],{...p,uuid:uuid('Other')},{confirmation:p.confirmation,version:p.version,role:'member',team:''},{confirmation:p.confirmation,version:p.version,role:'substitute',team:'红色杀手兔'},{confirmation:p.confirmation,version:p.version,role:'admin',team:''},{confirmation:p.confirmation,version:p.version,role:'member',team:'Missing'},{confirmation:p.confirmation,version:p.version,role:'member',team:'红色杀手兔',password:'bad'}])assert.throws(()=>f.offers.directAdd(f.id,input,'admin'),{status:400});
 await assert.rejects(f.offers.directPreview(f.id,{name:'Valid_Player',uuid:uuid('Other')},'admin'),{status:400});
 f.addExisting('Collision',{playerUuid:uuid('Different_Player')});await assert.rejects(f.preview('Collision'),{status:409});
 f.addExisting('Legacy_Name',{playerUuid:null});await assert.rejects(f.preview('Legacy_Name'),{status:409});
 f.addExisting('Only_Debug',{debug:true});await assert.rejects(f.preview('Only_Debug'),{status:409});
 const duplicate=f.addExisting('Uuid_Player');f.db.prepare('UPDATE submissions SET player_uuid=? WHERE id=?').run(uuid('Valid_Player').replaceAll('-',''),duplicate);
 const first=f.add(await f.preview('Valid_Player'));assert.equal(first.created,false);
 const row=f.row(first.submissionId);assert.equal(row.player,'Uuid_Player');assert.equal(row.player_uuid,uuid('Valid_Player'));
 f.db.prepare('UPDATE rounds SET archived_at=? WHERE id=?').run('2027-01-01',f.id);
 await assert.rejects(f.preview('Archived_Player'),{status:409});
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n,0);
});

test('failed database writes roll back the submission, qualification, version, audit and consumed token together',async t=>{
 const f=fixture(t),p=await f.preview('Rollback_Player'),before=f.offers.meta(f.id);
 f.db.exec("CREATE TRIGGER direct_fail BEFORE INSERT ON offer_audit BEGIN SELECT RAISE(ABORT,'fixture disk failure'); END");
 assert.throws(()=>f.add(p),/fixture disk failure/);
 for(const table of ['submissions','roster','offers','offer_audit','mail_jobs'])assert.equal(f.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n,0,table);
 assert.deepEqual(f.offers.meta(f.id),before);
 assert.equal(f.db.prepare('SELECT result FROM direct_roster_previews').get().result,null);
 f.db.exec('DROP TRIGGER direct_fail');assert.equal(f.add(p).created,true);
});

test('direct members can change teams and roles without invitations, while removal revokes confirmation permanently until explicitly added again',async t=>{
 const f=fixture(t),a=f.add(await f.preview('Move_Player')),id=a.submissionId,original=f.offers.active(id);
 const move=(role,team)=>{f.offers.saveRoster(f.id,{version:f.offers.meta(f.id).version,items:[{id,role,team}]});f.offers.finalize(f.id,f.offers.meta(f.id).version);};
 move('member','蓝色雪地兔');assert.equal(f.offers.active(id).id,original.id);assert.equal(f.offers.active(id).state,'confirmed');
 move('substitute','');assert.equal(f.offers.active(id).role,'substitute');assert.equal(f.offers.active(id).kind,'direct');
 move('member','红色杀手兔');assert.equal(f.offers.active(id).role,'member');
 move('pending','');assert.equal(f.offers.active(id),undefined);
 move('member','红色杀手兔');assert.equal(f.offers.active(id),undefined);assert.equal(f.site.roster('SOURCE').players.length,0);
 assert.equal(f.site.finalizedRoster(f.id).players.length,0,'manual imports cannot revive a revoked direct member');
 move('substitute','');assert.equal(f.site.streamRoster({roundId:f.id}).players.length,0,'ordinary reassignment cannot revive a revoked direct substitute');
 const again=f.add(await f.preview('Move_Player'));assert.equal(again.created,false);assert.notEqual(f.offers.active(id).id,original.id);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n,0);assert.equal(f.attempts(),0);
 const form=f.rounds.form(f.id);f.rounds.save(f.id,{...form,settings:{...form.settings,events:[]}});
 assert.doesNotThrow(()=>f.rounds.control(f.id,{action:'open',revision:f.rounds.form(f.id).revision},true));
 const restarted=createOffers(f.db,f.rounds,{},f.options);assert.equal(restarted.active(id).kind,'direct');
});
