import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { initializeDatabase } from '../lib/database.mjs';
import { createRounds } from '../lib/editions.mjs';
import { createOffers } from '../lib/offers.mjs';
import { createRosterCarryover } from '../lib/roster-carryover.mjs';
import { createSiteEvents } from '../lib/site-events.mjs';
import { questions, settings } from '../lib/seed.mjs';

const uuid = name => { const s=createHash('md5').update(name.toLowerCase()).digest('hex');return `${s.slice(0,8)}-${s.slice(8,12)}-${s.slice(12,16)}-${s.slice(16,20)}-${s.slice(20)}`; };
function fixture(t) {
  const db = new DatabaseSync(':memory:'); t.after(()=>db.close()); initializeDatabase(db);
  db.prepare('INSERT INTO schema_config VALUES(1,1,?)').run(JSON.stringify({questions,settings:{...settings,open:false,registrationControl:'closed',events:[{name:'Previous event',date:'2026-10-01T19:30',subtitle:''}]}}));
  const rounds=createRounds(db), source=rounds.current().id;
  db.exec("ALTER TABLE submissions ADD COLUMN player_uuid TEXT; CREATE TABLE players(uuid TEXT PRIMARY KEY,name TEXT,email TEXT,verification TEXT NOT NULL DEFAULT 'email')");
  db.prepare('UPDATE rounds SET created_at=? WHERE id=?').run('2026-09-01T00:00:00Z',source);
  const target=rounds.create('Next event',source),form=rounds.form(target);
  form.settings={...form.settings,open:false,registrationControl:'closed',confirmHours:6,events:[{name:'Current event',date:'2026-12-01T19:30',subtitle:''}]};rounds.save(target,form);
  db.prepare('UPDATE rounds SET created_at=? WHERE id=?').run('2026-11-01T00:00:00Z',target);
  let now=Date.parse('2026-11-16T00:00:00Z'), ready=0;
  const mails=[],mailer={ready(){ready++;return {publicUrl:'http://127.0.0.1:5175'};},async deliver(mail){mails.push(mail);}};
  let offers=createOffers(db,rounds,mailer,{clock:()=>now});
  let carry=createRosterCarryover(db,rounds,offers,{clock:()=>now});
  function add(name,{round=source,role='pending',team='',email='previous@example.com',debug=false,playerUuid=uuid(name),offerState,offerRole=role}={}) {
    const id='SRC-'+randomUUID().replaceAll('-','').slice(0,16),date=new Date(now).toISOString();
    db.prepare('INSERT INTO submissions(id,player,player_uuid,answers,snapshot,revision,created_at,updated_at,request_key,round_id,is_debug) VALUES(?,?,?,?,?,1,?,?,?,?,?)').run(id,name,playerUuid,JSON.stringify({mc_username:name,contact_email:email,old_private_answer:'Do not copy this answer'}),'[{"id":"old_private_answer","type":"text"}]',date,date,randomUUID(),round,debug?1:0);
    if(role)db.prepare('INSERT INTO roster VALUES(?,?,?)').run(id,role,team);
    if(offerState)db.prepare('INSERT INTO offers(id,submission_id,kind,role,team,email,token_hash,state,created_at,event_title,event_date) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),id,'invite',offerRole,team,email,randomUUID(),offerState,now,'Previous event','2026-10-01T19:30');
    return id;
  }
  function finalizeSource(id=source){const m=offers.meta(id);db.prepare('UPDATE round_rosters SET confirmed_version=version,published_at=? WHERE round_id=?').run(now,id);}
  const before=()=>({submissions:db.prepare('SELECT * FROM submissions WHERE round_id=? ORDER BY id').all(source),roster:db.prepare('SELECT r.* FROM roster r JOIN submissions s ON s.id=r.submission_id WHERE s.round_id=? ORDER BY r.submission_id').all(source),offers:db.prepare('SELECT o.* FROM offers o JOIN submissions s ON s.id=o.submission_id WHERE s.round_id=? ORDER BY o.id').all(source),players:db.prepare('SELECT * FROM players ORDER BY uuid').all()});
  const preview=(items,sourceRoundId=source,owner='owner')=>carry.preview(target,{sourceRoundId,items:items.map(item=>typeof item==='string'?{id:item,role:'substitute',team:''}:item)},owner);
  const apply=(p,owner='owner',id=target)=>carry.importDraft(id,{token:p.token,phrase:p.phrase},owner);
  return {db,rounds,source,target,add,finalizeSource,before,preview,apply,mails,ready:()=>ready,advance:ms=>now+=ms,get now(){return now;},get offers(){return offers;},get carry(){return carry;},restart(){offers=createOffers(db,rounds,mailer,{clock:()=>now});carry=createRosterCarryover(db,rounds,offers,{clock:()=>now});}};
}

test('past source selection uses event dates, excludes future or later editions and does not call unconfirmed applicants unselected', t=>{
  const f=fixture(t),pending=f.add('Not_Selected'),sub=f.add('Old_Sub',{role:'substitute'});
  let view=f.carry.list(f.target);
  assert.equal(view.sourceRoundId,f.source);assert.deepEqual(view.candidates.map(x=>x.id),[sub]);
  f.finalizeSource();view=f.carry.list(f.target);assert.equal(view.candidates.find(x=>x.id===pending).category,'unselected');
  for(const [date,created] of [['2026-12-02T19:30','2026-08-01'],['2026-11-20T19:30','2026-08-02']]){
    const id=f.rounds.create(date,f.source),form=f.rounds.form(id);form.settings={...form.settings,open:false,registrationControl:'closed',events:[{name:date,date,subtitle:''}]};f.rounds.save(id,form);f.db.prepare('UPDATE rounds SET created_at=? WHERE id=?').run(created,id);
    assert.equal(f.carry.list(f.target).sources.some(row=>row.id===id),false);
    assert.throws(()=>f.carry.list(f.target,id),{status:400});
  }
  const latest=f.rounds.create('Latest past',f.source),form=f.rounds.form(latest);form.settings={...form.settings,open:false,registrationControl:'closed',events:[{name:'Latest past',date:'2026-11-15T19:30',subtitle:''}]};f.rounds.save(latest,form);
  f.db.prepare('UPDATE rounds SET created_at=? WHERE id=?').run('2026-07-01',latest);
  assert.equal(f.carry.list(f.target).defaultSourceRoundId,latest);
  const fallback=f.rounds.create('Undated older',f.source),unknown=f.rounds.form(fallback);unknown.settings.registrationControl='closed';f.rounds.save(fallback,unknown);f.db.prepare('UPDATE rounds SET created_at=? WHERE id=?').run('2026-08-01',fallback);
  assert.equal(f.carry.list(f.target).sources.find(row=>row.id===fallback).orderBasis,'created');
});

test('candidates distinguish substitutes and final unselected applicants, with explicit unsafe-row reasons',t=>{
  const f=fixture(t);const excluded=f.add('Former_Member',{role:'member',team:'Old team'}),withdrawn=f.add('Withdrawn',{role:'withdrawn'});
  const invalid=[f.add('Debug_Player',{debug:true}),f.add('Legacy_Player',{playerUuid:null}),f.add('Email_Player',{email:'invalid'}),f.add('Expired_Sub',{role:'substitute',offerState:'expired'}),f.add('Misaligned',{role:'pending',offerState:'confirmed',offerRole:'member'})];
  const eligible=f.add('Eligible',{role:'rejected'}),sub=f.add('Substitute',{role:'substitute',offerState:'confirmed'});f.finalizeSource();
  const view=f.carry.list(f.target),by=id=>view.candidates.find(row=>row.id===id);
  assert.equal(by(excluded),undefined);assert.equal(by(withdrawn),undefined);
  for(const id of invalid){assert.equal(by(id).eligible,false,id);assert.ok(by(id).reason);assert.throws(()=>f.preview([id]),{status:409});}
  assert.equal(by(eligible).eligible,true);assert.equal(by(eligible).category,'unselected');assert.equal(by(sub).category,'substitute');
  assert.equal(f.ready(),0);
});

test('draft import keeps old history, account UUID and email unchanged, creates no invitation and resets only the target confirmation',t=>{
  const f=fixture(t),a=f.add('Former_Name',{role:'rejected'}),b=f.add('Old_Sub',{role:'substitute'});f.finalizeSource();
  f.db.prepare('INSERT INTO players(uuid,name,email) VALUES(?,?,?)').run(uuid('Former_Name'),'Current_Name','private-account@example.com');
  const before=f.before(),p=f.preview([{id:a,role:'member',team:'红色杀手兔'},{id:b,role:'substitute',team:''}]);
  assert.equal(p.event.name,'Current event');assert.equal(p.confirmHours,6);assert.equal(p.items[0].player,'Current_Name');assert.equal(p.items[0].email,'previous@example.com');
  assert.deepEqual(f.before(),before);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM submissions WHERE round_id=?').get(f.target).n,0);
  const result=f.apply(p);assert.equal(result.imported,2);assert.equal(result.roster.confirmed_version,-1);assert.equal(result.roster.version,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM offers').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n,0);assert.equal(f.ready(),0);
  const row=f.db.prepare('SELECT * FROM submissions WHERE id=?').get(result.submissionIds[0]);
  assert.equal(row.player_uuid,uuid('Former_Name'));assert.deepEqual(JSON.parse(row.answers),{mc_username:'Current_Name',contact_email:'previous@example.com'});
  assert.deepEqual(JSON.parse(row.snapshot),f.rounds.form(f.target).questions);assert.deepEqual(f.before(),before);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM roster_carryover_imports').get().n,2);
  const retried=f.apply(p);assert.equal(retried.alreadyImported,true);assert.deepEqual(retried.submissionIds,result.submissionIds);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM submissions WHERE round_id=?').get(f.target).n,2);
  assert.equal(f.carry.list(f.target).candidates.every(x=>!x.eligible),true);
});

test('existing target UUID or legacy same-name records are never overwritten, including changed IDs',t=>{
  const f=fixture(t),a=f.add('Historical_Name'),b=f.add('Legacy_Name');f.finalizeSource();
  f.db.prepare('INSERT INTO players(uuid,name,email) VALUES(?,?,?)').run(uuid('Historical_Name'),'Current_Name','account@example.com');
  const current=f.add('Different_Name',{round:f.target,role:'member',team:'红色杀手兔',playerUuid:uuid('Historical_Name').replaceAll('-',''),offerState:'confirmed'});
  f.add('Legacy_Name',{round:f.target,playerUuid:null});const before=f.db.prepare('SELECT * FROM submissions WHERE round_id=? ORDER BY id').all(f.target),offers=f.db.prepare('SELECT * FROM offers').all();
  for(const id of [a,b])assert.throws(()=>f.preview([id]),{status:409});
  assert.deepEqual(f.db.prepare('SELECT * FROM submissions WHERE round_id=? ORDER BY id').all(f.target),before);assert.deepEqual(f.db.prepare('SELECT * FROM offers').all(),offers);
  assert.equal(f.db.prepare('SELECT player FROM submissions WHERE id=?').get(current).player,'Different_Name');
});

test('preview tokens bind administrator, target and intent, and reject expired or stale forms, roster or source changes',t=>{
  const f=fixture(t),a=f.add('Fresh_Player');f.finalizeSource();
  let p=f.preview([a]);assert.throws(()=>f.apply(p,'other-owner'),{status:410});assert.throws(()=>f.apply(p,'owner',f.source),{status:410});
  assert.throws(()=>f.carry.importDraft(f.target,{token:p.token,phrase:'yes'},'owner'),{status:400});
  f.advance(600000);assert.throws(()=>f.apply(p),{status:410});
  p=f.preview([a]);const form=f.rounds.form(f.target);form.settings.description='Changed target form';f.rounds.save(f.target,form);assert.throws(()=>f.apply(p),{status:409});
  p=f.preview([a]);f.db.prepare('UPDATE submissions SET answers=? WHERE id=?').run(JSON.stringify({contact_email:'changed@example.com'}),a);assert.throws(()=>f.apply(p),{status:409});
  p=f.preview([a]);f.add('Another_Player',{round:f.target});assert.throws(()=>f.apply(p),{status:409});
  const q=f.preview([a]),r=f.preview([a]);f.apply(q);assert.throws(()=>f.apply(r),{status:409});
});

test('invalid selections and open or archived targets cannot bypass draft import validation',t=>{
  const f=fixture(t),a=f.add('Valid_Player');f.finalizeSource();
  for(const input of [null,[],{sourceRoundId:f.source,items:[]},{sourceRoundId:f.target,items:[{id:a,role:'substitute',team:''}]},{sourceRoundId:f.source,items:[{id:a,role:'admin',team:''}]},{sourceRoundId:f.source,items:[{id:a,role:'member',team:'missing'}]},{sourceRoundId:f.source,items:[{id:a,role:'substitute',team:'红色杀手兔'}]},{sourceRoundId:f.source,items:[{id:a,role:'substitute',team:'',uuid:uuid('Other')}]},{sourceRoundId:f.source,items:[{id:a,role:'substitute',team:''},{id:a,role:'substitute',team:''}]}])assert.throws(()=>f.carry.preview(f.target,input,'owner'),{status:400});
  assert.throws(()=>f.carry.preview(f.target,{sourceRoundId:f.source,items:[{id:a,role:'substitute',team:''}]},''),{status:401});
  const form=f.rounds.form(f.target);form.settings.registrationControl='schedule';form.settings.open=true;f.rounds.save(f.target,form);assert.throws(()=>f.preview([a]),{status:409});
  f.db.prepare('UPDATE rounds SET archived_at=? WHERE id=?').run('2026-11-16',f.target);assert.throws(()=>f.carry.list(f.target),{status:409});
});

test('failed database writes roll back every imported row, provenance, roster version and consumed preview',t=>{
  const f=fixture(t),a=f.add('Rollback_Player');f.finalizeSource();const p=f.preview([a]),before=f.before();
  f.db.exec("CREATE TRIGGER fail_carryover BEFORE INSERT ON offer_audit BEGIN SELECT RAISE(ABORT,'fixture write failure'); END");
  assert.throws(()=>f.apply(p),/fixture write failure/);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM submissions WHERE round_id=?').get(f.target).n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM roster_carryover_imports').get().n,0);
  assert.equal(f.db.prepare('SELECT result FROM roster_carryover_previews').get().result,null);assert.deepEqual(f.before(),before);
  f.db.exec('DROP TRIGGER fail_carryover');assert.equal(f.apply(p).imported,1);
});

test('imported drafts use the standard current-edition invitation and confirmation period without confirming on import',async t=>{
  const f=fixture(t),a=f.add('Invited_Player',{role:'substitute',offerState:'confirmed'});f.finalizeSource();const before=f.before();
  const added=f.apply(f.preview([{id:a,role:'member',team:'红色杀手兔'}])),id=added.submissionIds[0];
  assert.equal(f.offers.active(id),undefined);assert.throws(()=>f.offers.preview(f.target,'invite',{},'owner'),{status:409});
  f.offers.finalize(f.target,added.roster.version);const invite=f.offers.preview(f.target,'invite',{},'owner');
  assert.equal(invite.event.name,'Current event');assert.equal(invite.event.date,'2026-12-01T19:30');assert.equal(invite.confirmHours,6);
  assert.equal(f.offers.sendPreview(invite.token,invite.phrase,'owner').queued,1);assert.equal(f.offers.active(id).state,'queued');
  assert.equal(invite.recipients[0].team,'红色杀手兔');
  await f.offers.tick();assert.equal(f.mails.length,1);assert.match(f.mails[0].text,/Current event/);assert.match(f.mails[0].text,/请你在6小时内/);
  assert.equal(f.offers.active(id).deadline,f.now+6*3600000);assert.equal(f.offers.active(id).confirmed_at,null);
  assert.deepEqual(f.before(),before);
});

test('unassigned carryover drafts remain pending and never enter invitations until they are placed in a team',async t=>{
  const f=fixture(t),a=f.add('Undecided_Player',{role:'substitute'});f.finalizeSource();
  const existingMember=f.add('Current_Member',{round:f.target,role:'member',team:'红色杀手兔',offerState:'confirmed'});
  const existingSub=f.add('Current_Sub',{round:f.target,role:'substitute',offerState:'confirmed'});
  const prior=f.db.prepare('SELECT * FROM submissions WHERE id IN (?,?) ORDER BY id').all(existingMember,existingSub);
  const priorRoster=f.db.prepare('SELECT * FROM roster WHERE submission_id IN (?,?) ORDER BY submission_id').all(existingMember,existingSub);
  const priorOffers=f.db.prepare('SELECT * FROM offers WHERE submission_id IN (?,?) ORDER BY id').all(existingMember,existingSub);
  assert.throws(()=>f.preview([{id:a,role:'pending',team:'红色杀手兔'}]),{status:400});
  const p=f.preview([{id:a,role:'pending',team:''}]);assert.equal(p.items[0].role,'pending');assert.equal(p.items[0].team,'');
  const result=f.apply(p),id=result.submissionIds[0],item=result.roster.items.find(row=>row.id===id);
  assert.equal(item.role,'pending');assert.equal(item.team,'');assert.equal(f.db.prepare('SELECT status FROM submissions WHERE id=?').get(id).status,'pending');assert.equal(item.offer,null);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n,0);
  f.offers.finalize(f.target,result.roster.version);
  assert.throws(()=>f.offers.preview(f.target,'invite',{},'owner'),{status:409});
  await f.offers.tick();assert.equal(f.mails.length,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n,0);
  assert.deepEqual(f.db.prepare('SELECT * FROM submissions WHERE id IN (?,?) ORDER BY id').all(existingMember,existingSub),prior);
  assert.deepEqual(f.db.prepare('SELECT * FROM roster WHERE submission_id IN (?,?) ORDER BY submission_id').all(existingMember,existingSub),priorRoster);
  assert.deepEqual(f.db.prepare('SELECT * FROM offers WHERE submission_id IN (?,?) ORDER BY id').all(existingMember,existingSub),priorOffers);
  f.offers.saveRoster(f.target,{version:f.offers.meta(f.target).version,items:[{id,role:'member',team:'红色杀手兔'}]});
  f.offers.finalize(f.target,f.offers.meta(f.target).version);
  const invitation=f.offers.preview(f.target,'invite',{},'owner');assert.deepEqual(invitation.recipients.map(row=>row.player),['Undecided_Player']);
  assert.equal(f.offers.sendPreview(invitation.token,invitation.phrase,'owner').queued,1);await f.offers.tick();assert.equal(f.mails.length,1);assert.equal(f.offers.active(id).state,'sent');
  assert.deepEqual(f.db.prepare('SELECT * FROM offers WHERE submission_id IN (?,?) ORDER BY id').all(existingMember,existingSub),priorOffers);
});

test('source deletion does not cascade into the imported target, target deletion cleans provenance, and restart keeps consumed tokens idempotent',t=>{
  const f=fixture(t),a=f.add('Saved_Player');f.finalizeSource();const p=f.preview([a]),result=f.apply(p);f.restart();
  assert.equal(f.apply(p).alreadyImported,true);
  f.db.prepare('DELETE FROM submissions WHERE round_id=?').run(f.source);f.db.prepare('DELETE FROM round_rosters WHERE round_id=?').run(f.source);f.db.prepare('DELETE FROM rounds WHERE id=?').run(f.source);
  assert.equal(f.db.prepare('SELECT player_uuid FROM submissions WHERE id=?').get(result.submissionIds[0]).player_uuid,uuid('Saved_Player'));
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM roster_carryover_imports').get().n,1);
  f.db.prepare('DELETE FROM submissions WHERE round_id=?').run(f.target);f.db.prepare('DELETE FROM round_rosters WHERE round_id=?').run(f.target);f.db.prepare('DELETE FROM rounds WHERE id=?').run(f.target);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM roster_carryover_imports').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM roster_carryover_previews').get().n,0);assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('confirmed previous members are optional candidates and may carry over without email while unconfirmed members remain excluded',t=>{
  const f=fixture(t),yes=f.add('Confirmed_Past',{role:'member',team:'Past team',offerState:'confirmed',email:''});
  const no=f.add('Unconfirmed_Past',{role:'member',team:'Past team'}),sub=f.add('Confirmed_Sub',{role:'substitute',offerState:'confirmed',email:'invalid'});f.finalizeSource();
  const view=f.carry.list(f.target),member=view.candidates.find(row=>row.id===yes),reserve=view.candidates.find(row=>row.id===sub);
  assert.equal(member.category,'confirmed');assert.equal(member.previousConfirmed,true);assert.equal(member.eligible,true);assert.equal(member.email,'');
  assert.equal(reserve.category,'substitute');assert.equal(reserve.previousConfirmed,true);assert.equal(reserve.eligible,true);assert.equal(reserve.email,'');
  assert.equal(view.candidates.some(row=>row.id===no),false);
  const added=f.apply(f.preview([yes]));assert.equal(f.carry.approvalInfo(f.target)[added.submissionIds[0]].eligible,true);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n,0);
});

test('explicit approval grants only the traceable imported player a direct qualification and reaches the live feeds without email',t=>{
  const f=fixture(t),source=f.add('Returning_Player',{role:'member',team:'Old team',offerState:'confirmed'});f.finalizeSource();
  const current=f.add('Existing_Player',{round:f.target,role:'member',team:'红色杀手兔',offerState:'confirmed'}),currentRow=f.db.prepare('SELECT * FROM submissions WHERE id=?').get(current),currentOffer=f.offers.active(current),before=f.before();
  const imported=f.apply(f.preview([{id:source,role:'pending',team:''}])),id=imported.submissionIds[0];
  let info=f.carry.approvalInfo(f.target)[id];assert.equal(info.previousConfirmed,true);assert.equal(info.eligible,false);assert.match(info.reason,/先分入正式队伍/);assert.throws(()=>f.carry.approvePreview(f.target,{submissionId:id},'owner'),{status:409});
  f.offers.saveRoster(f.target,{version:f.offers.meta(f.target).version,items:[{id,role:'member',team:'红色杀手兔'}]});f.offers.finalize(f.target,f.offers.meta(f.target).version);
  const site=createSiteEvents(f.db,f.rounds,{fetchSchedule:async()=>{throw Error('unexpected');}});f.db.prepare("INSERT INTO site_event_links(round_id,source_id,schedule_hash,event_json) VALUES(?,'TARGET','','{}')").run(f.target);
  const row=f.db.prepare('SELECT * FROM submissions WHERE id=?').get(id),p=f.carry.approvePreview(f.target,{submissionId:id},'owner');
  assert.equal(p.phrase,'确认直接同意');assert.equal(p.player,'Returning_Player');assert.equal(p.team,'红色杀手兔');assert.equal(p.sourceTitle,f.rounds.get(f.source).title);
  const result=f.carry.approve(f.target,{token:p.token,phrase:p.phrase},'owner'),after=f.db.prepare('SELECT * FROM submissions WHERE id=?').get(id),offer=f.offers.active(id);
  assert.equal(result.ok,true);assert.equal(offer.kind,'direct');assert.equal(offer.state,'confirmed');assert.equal(offer.forced,1);assert.equal(offer.sent_at,null);assert.equal(offer.deadline,null);
  assert.equal(result.roster.confirmed_version,result.roster.version);
  for(const field of ['answers','snapshot','revision','created_at','request_key','player_uuid','player','device_hash','ip_hash'])assert.equal(after[field],row[field],field);
  assert.deepEqual(f.before(),before);assert.deepEqual(f.db.prepare('SELECT * FROM submissions WHERE id=?').get(current),currentRow);assert.deepEqual(f.offers.active(current),currentOffer);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n,0);assert.equal(f.ready(),0);
  assert.equal(site.roster('TARGET').players.some(player=>player.id===uuid('Returning_Player')),true);assert.equal(site.streamRoster({roundId:f.target}).players.some(player=>player.id===uuid('Returning_Player')),true);
  assert.equal(f.carry.approvalInfo(f.target)[id].eligible,false);
});

test('approval requires actual current source confirmation and matching UUID provenance rather than frontend claims',t=>{
  const f=fixture(t),unconfirmed=f.add('Old_Unselected'),confirmed=f.add('Old_Confirmed',{role:'substitute',offerState:'confirmed'});f.finalizeSource();
  const ids=f.apply(f.preview([unconfirmed,confirmed])).submissionIds,[unselectedId,confirmedId]=ids;
  assert.equal(f.carry.approvalInfo(f.target)[unselectedId].previousConfirmed,false);assert.throws(()=>f.carry.approvePreview(f.target,{submissionId:unselectedId},'owner'),{status:409});
  assert.throws(()=>f.carry.approvePreview(f.target,{submissionId:unselectedId,previousConfirmed:true},'owner'),{status:400});
  const manual=f.add('No_Provenance',{round:f.target});assert.throws(()=>f.carry.approvePreview(f.target,{submissionId:manual},'owner'),{status:409});
  const p=f.carry.approvePreview(f.target,{submissionId:confirmedId},'owner');f.db.prepare('UPDATE submissions SET player_uuid=? WHERE id=?').run(uuid('Changed_Identity'),confirmedId);
  assert.equal(f.carry.approvalInfo(f.target)[confirmedId].previousConfirmed,false);assert.throws(()=>f.carry.approve(f.target,{token:p.token,phrase:p.phrase},'owner'),{status:409});assert.equal(f.offers.active(confirmedId),undefined);
  f.db.prepare('UPDATE submissions SET player_uuid=? WHERE id=?').run(uuid('Old_Confirmed'),confirmedId);f.db.prepare("UPDATE offers SET state='expired' WHERE submission_id=?").run(confirmed);
  assert.equal(f.carry.approvalInfo(f.target)[confirmedId].eligible,false);assert.throws(()=>f.carry.approvePreview(f.target,{submissionId:confirmedId},'owner'),{status:409});
  f.db.prepare("UPDATE offers SET state='confirmed',role='member' WHERE submission_id=?").run(confirmed);assert.equal(f.carry.approvalInfo(f.target)[confirmedId].previousConfirmed,false);
});

test('approval preview binds owner, edition, roster and source revisions, expires and retries without duplicate qualifications',t=>{
  const f=fixture(t),source=f.add('Approval_Player',{role:'substitute',offerState:'confirmed'});f.finalizeSource();const id=f.apply(f.preview([source])).submissionIds[0];
  const preview=()=>f.carry.approvePreview(f.target,{submissionId:id},'owner'),approve=(p,owner='owner',round=f.target)=>f.carry.approve(round,{token:p.token,phrase:p.phrase},owner);
  let p=preview();assert.throws(()=>approve(p,'other-owner'),{status:410});assert.throws(()=>approve(p,'owner',f.source),{status:410});assert.throws(()=>f.carry.approve(f.target,{token:p.token,phrase:'yes'},'owner'),{status:400});
  f.advance(600000);assert.throws(()=>approve(p),{status:410});
  p=preview();f.db.prepare('UPDATE submissions SET updated_at=? WHERE id=?').run(new Date(f.now+1000).toISOString(),source);assert.throws(()=>approve(p),{status:409});
  p=preview();f.offers.saveRoster(f.target,{version:f.offers.meta(f.target).version,items:[{id,role:'member',team:'红色杀手兔'}]});assert.throws(()=>approve(p),{status:409});
  const a=preview(),b=preview(),result=approve(a);assert.equal(result.roster.confirmed_version,-1,'other roster drafts are never confirmed by a single-player approval');
  assert.equal(approve(a).alreadyApproved,true);assert.throws(()=>approve(b),{status:409});assert.equal(f.db.prepare('SELECT COUNT(*) n FROM offers WHERE submission_id=?').get(id).n,1);
  const existing=f.offers.active(id);assert.throws(()=>preview(),{status:409});assert.deepEqual(f.offers.active(id),existing);
});

test('deleted sources, current active invitations, duplicate identities and archived targets cannot be directly approved',t=>{
  const f=fixture(t),source=f.add('Disappearing',{role:'substitute',offerState:'confirmed'});f.finalizeSource();const id=f.apply(f.preview([source])).submissionIds[0];
  f.offers.finalize(f.target,f.offers.meta(f.target).version);const invite=f.offers.preview(f.target,'invite',{},'owner');f.offers.sendPreview(invite.token,invite.phrase,'owner');
  assert.equal(f.carry.approvalInfo(f.target)[id].eligible,false);assert.throws(()=>f.carry.approvePreview(f.target,{submissionId:id},'owner'),{status:409});const offer=f.offers.active(id);
  f.db.prepare('UPDATE offers SET active=0 WHERE id=?').run(offer.id);const duplicate=f.add('Duplicate_Source',{playerUuid:uuid('Disappearing')});assert.equal(f.carry.approvalInfo(f.target)[id].eligible,false);f.db.prepare('DELETE FROM submissions WHERE id=?').run(duplicate);
  f.db.prepare('UPDATE rounds SET archived_at=? WHERE id=?').run('2026-11-16',f.target);assert.equal(f.carry.approvalInfo(f.target)[id].eligible,false);f.db.prepare('UPDATE rounds SET archived_at=NULL WHERE id=?').run(f.target);
  f.db.prepare('DELETE FROM submissions WHERE id=?').run(source);const info=f.carry.approvalInfo(f.target)[id];assert.equal(info.eligible,false);assert.equal(info.previousConfirmed,false);assert.match(info.reason,/来源届次或报名已不存在/);
  assert.throws(()=>f.carry.approvePreview(f.target,{submissionId:id},'owner'),{status:409});assert.deepEqual(f.offers.active(id),undefined);
});

test('approval rolls back grants and preview consumption on audit failure and permits a safe retry',t=>{
  const f=fixture(t),source=f.add('Rollback_Approve',{role:'substitute',offerState:'confirmed'});f.finalizeSource();const id=f.apply(f.preview([source])).submissionIds[0],p=f.carry.approvePreview(f.target,{submissionId:id},'owner');
  const row=f.db.prepare('SELECT * FROM submissions WHERE id=?').get(id),meta=f.offers.meta(f.target),history=f.before();
  f.db.exec("CREATE TRIGGER approval_fail BEFORE INSERT ON offer_audit BEGIN SELECT RAISE(ABORT,'fixture approval failure'); END");
  assert.throws(()=>f.carry.approve(f.target,{token:p.token,phrase:p.phrase},'owner'),/fixture approval failure/);assert.equal(f.offers.active(id),undefined);assert.deepEqual(f.offers.meta(f.target),meta);assert.deepEqual(f.db.prepare('SELECT * FROM submissions WHERE id=?').get(id),row);assert.deepEqual(f.before(),history);
  assert.equal(f.db.prepare('SELECT result FROM roster_carryover_approval_previews').get().result,null);f.db.exec('DROP TRIGGER approval_fail');assert.equal(f.carry.approve(f.target,{token:p.token,phrase:p.phrase},'owner').ok,true);
});

test('current and future editions require manual import even for a UUID confirmed in the previous edition',t=>{
  const f=fixture(t);
  const oldMember=f.add('Returning_Member',{role:'member',team:'Old team',offerState:'confirmed'});
  f.add('Returning_Sub',{role:'substitute',offerState:'confirmed'});
  f.finalizeSource();
  const member=f.add('Renamed_Member',{round:f.target,role:'member',team:'红色杀手兔',playerUuid:uuid('Returning_Member')});
  const reserve=f.add('Returning_Sub',{round:f.target,role:'substitute'});
  const before=f.before();
  for(const id of [member,reserve]){
    assert.equal(f.carry.approvalInfo(f.target)[id],undefined);
    assert.throws(()=>f.carry.approvePreview(f.target,{submissionId:id},'owner'),{status:409,message:/手动筛选并导入/});
    assert.equal(f.offers.active(id),undefined);
  }
  assert.equal(f.carry.list(f.target).candidates.find(row=>row.id===oldMember).eligible,false,'a current application cannot be overwritten by importing the same UUID');
  const confirmed=f.add('Existing_Member',{round:f.target,role:'member',team:'红色杀手兔',offerState:'confirmed'});
  const confirmedOffer=f.offers.active(confirmed);
  f.finalizeSource(f.target);
  f.advance(30*86400000);
  const future=f.rounds.create('Future event',f.target);
  const form=f.rounds.form(future);
  form.settings={...form.settings,registrationControl:'closed',events:[{name:'Future event',date:'2027-01-15T19:30',subtitle:''}]};
  f.rounds.save(future,form);
  assert.equal(f.carry.list(future).sourceRoundId,f.target);
  assert.deepEqual(f.offers.list(future).items,[],'creating a new edition never copies players');
  const applicant=f.add('Existing_Member',{round:future,role:'member',team:'红色杀手兔'});
  assert.equal(f.carry.approvalInfo(future)[applicant],undefined);
  assert.throws(()=>f.carry.approvePreview(future,{submissionId:applicant},'owner'),{status:409});
  assert.equal(f.offers.active(applicant),undefined);
  assert.deepEqual(f.offers.active(confirmed),confirmedOffer);
  assert.deepEqual(f.before(),before);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM roster_carryover_imports').get().n,0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n,0);
});

test('an approval preview cannot grant a qualification once its manual import record is absent',t=>{
  const f=fixture(t);
  const source=f.add('Preview_Only',{role:'member',team:'Old team',offerState:'confirmed'});
  f.finalizeSource();
  const id=f.apply(f.preview([source])).submissionIds[0];
  const preview=f.carry.approvePreview(f.target,{submissionId:id},'owner');
  f.db.prepare('DELETE FROM roster_carryover_imports WHERE submission_id=?').run(id);
  assert.throws(()=>f.carry.approve(f.target,{token:preview.token,phrase:preview.phrase},'owner'),{status:409});
  assert.equal(f.offers.active(id),undefined);
  assert.equal(f.db.prepare('SELECT result FROM roster_carryover_approval_previews').get().result,null);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n,0);
});
