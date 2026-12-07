import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {initializeDatabase} from '../lib/database.mjs';
import {createRounds} from '../lib/editions.mjs';
import {createOffers} from '../lib/offers.mjs';
import {createMailer} from '../lib/mail.mjs';
import {questions,settings} from '../lib/seed.mjs';
import {validateAnswers} from '../lib/validation.mjs';

function fixture(){
  const db=new DatabaseSync(':memory:');initializeDatabase(db);
  db.prepare('INSERT INTO schema_config VALUES(1,1,?)').run(JSON.stringify({questions,settings:{...settings,events:[{name:'SRC B8',subtitle:'',date:'2027-10-01T19:30'}]}}));
  const rounds=createRounds(db);db.exec('ALTER TABLE submissions ADD COLUMN player_uuid TEXT');
  let now=Date.parse('2027-09-01T00:00Z'),fail=false;const mails=[];
  const mailer={ready:()=>({publicUrl:'http://103.39.66.9:12351'}),deliver:async msg=>{if(fail)throw Object.assign(new Error('secret must not leak'),{code:'EAUTH'});mails.push(msg);return{accepted:[msg.to]};}};
  let service=createOffers(db,rounds,mailer,{clock:()=>now});
  const roundId=rounds.current().id;
  function add(name,id=roundId){const form=rounds.form(id),key='SRC-'+randomUUID().replaceAll('-','').slice(0,12).toUpperCase();const answers=Object.fromEntries(form.questions.filter(q=>q.enabled).map(q=>[q.id,q.id==='mc_username'?name:q.id==='contact_email'?'123456@qq.com':q.type==='rating'?5:q.type==='checkbox'?q.options:q.type==='radio'?q.options[0]:'回答']));db.prepare('INSERT INTO submissions(id,player,answers,snapshot,revision,created_at,updated_at,request_key,round_id,player_uuid) VALUES(?,?,?,?,?,?,?,?,?,?)').run(key,name,JSON.stringify(answers),JSON.stringify(form.questions),form.revision,new Date(now).toISOString(),new Date(now).toISOString(),randomUUID(),id,'UUID-'+name);return key;}
  function close(id=roundId){const f=rounds.form(id);f.settings.open=false;rounds.save(id,f);}
  function set(items,id=roundId){const version=service.meta(id).version;service.saveRoster(id,{version,items});service.finalize(id,service.meta(id).version);}
  function invite(id=roundId){const preview=service.preview(id,'invite',{},'admin');return service.sendPreview(preview.token,preview.phrase,'admin');}
  const row=id=>db.prepare('SELECT * FROM submissions WHERE id=?').get(id);
  return {db,rounds,roundId,mailer,mails,add,close,set,invite,row,get service(){return service;},get now(){return now;},advance:ms=>now+=ms,fail:value=>fail=value,restart:()=>service=createOffers(db,rounds,mailer,{clock:()=>now})};
}

test('each edition owns its schedule, revision and form; migration retains historical answers',()=>{
  const f=fixture();try{const id=f.add('Old_Player'),before=f.row(id),a=f.rounds.form(),b=f.rounds.create('SRC 5');const other=f.rounds.form(b);other.settings.description='Independent';f.rounds.save(b,other);assert.equal(f.rounds.form().settings.description,a.settings.description);assert.equal(f.row(id).answers,before.answers);assert.equal(f.rounds.form(b).questions.some(q=>['events','priority'].includes(q.id)),false);assert.throws(()=>f.rounds.save(b,other),{status:409});assert.equal(f.rounds.form().questions.filter(q=>q.id==='contact_email').length,1);createRounds(f.db);assert.equal(f.rounds.form().questions.filter(q=>q.id==='contact_email').length,1);}finally{f.db.close();}
});
test('Email contact is required and cannot be disabled by edition settings',()=>{const f=fixture();try{const id=f.add('Player_A'),form=f.rounds.form();const a=JSON.parse(f.row(id).answers);delete a.contact_email;assert.throws(()=>validateAnswers(form.questions,a),{status:400});a.contact_email='123456@example.com';assert.equal(validateAnswers(form.questions,a).contact_email,a.contact_email);a.contact_email='invalid';assert.throws(()=>validateAnswers(form.questions,a),{status:400});form.questions=form.questions.filter(q=>q.id!=='contact_email');f.rounds.save(form.round.id,form);assert.ok(f.rounds.form().questions.find(q=>q.id==='contact_email').required);}finally{f.db.close();}});
test('preview and second confirmation bind to admin, exact roster and edition; repeated sends are idempotent',()=>{
  const f=fixture();try{const id=f.add('Player_A');assert.throws(()=>f.set([{id,role:'member',team:'红队'}]),{status:409});f.close();f.set([{id,role:'member',team:'红队'}]);let p=f.service.preview(f.roundId,'invite',{},'admin');assert.throws(()=>f.service.sendPreview(p.token,p.phrase,'other'),{status:410});assert.throws(()=>f.service.sendPreview(p.token,'yes','admin'),{status:400});f.service.saveRoster(f.roundId,{version:f.service.meta(f.roundId).version,items:[{id,role:'member',team:'蓝队'}]});assert.throws(()=>f.service.sendPreview(p.token,p.phrase,'admin'),{status:409});f.service.finalize(f.roundId,f.service.meta(f.roundId).version);p=f.service.preview(f.roundId,'invite',{},'admin');assert.equal(f.service.sendPreview(p.token,p.phrase,'admin').queued,1);assert.equal(f.service.sendPreview(p.token,p.phrase,'admin').alreadyQueued,true);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM mail_jobs').get().n,1);assert.equal(f.service.list(f.roundId).items[0].offer.team,'蓝队');}finally{f.db.close();}
});
test('both members and substitutes receive email; GET-equivalent preview does not confirm and tokens expire at exact boundary',async()=>{
  const f=fixture();try{const a=f.add('Player_A'),b=f.add('Player_B'),c=f.add('Player_C');f.close();f.set([{id:a,role:'member',team:'红队'},{id:b,role:'substitute',team:''}]);assert.equal(f.service.result(f.row(a)).label,'报名成功');f.invite();assert.equal(f.service.result(f.row(c)).label,'未入选');await f.service.tick();await f.service.tick();assert.equal(f.mails.length,2);f.mails.sort((a,b)=>a.text.localeCompare(b.text));assert.equal(f.mails[0].subject,'SRC报名通知');assert.match(f.mails[0].text,/Player_A：/);assert.match(f.mails[1].text,/替补成员/);assert.match(f.mails[0].text,/http:\/\/103\.39\.66\.9:12351\/offer#/);const token=f.mails[0].text.match(/\/offer#([a-f0-9]+)/)[1];assert.equal(f.service.tokenView(token).state,'sent');assert.equal(f.service.active(a).confirmed_at,null);assert.throws(()=>f.service.confirmPlayer(a,'wrong-uuid'),{status:403});assert.equal(f.service.confirmToken(token).ok,true);assert.equal(f.service.confirmToken(token).alreadyConfirmed,true);assert.equal(f.service.result(f.row(a)).label,'参赛成功');f.advance(86400000);assert.equal(f.service.result(f.row(b)).offer.state,'expired');assert.throws(()=>f.service.confirmPlayer(b,'UUID-Player_B'),{status:409});assert.equal(f.service.clearExpired(f.roundId).removed,1);assert.equal(f.service.clearExpired(f.roundId).removed,0);assert.equal(f.service.result(f.row(a)).offer.state,'confirmed');assert.throws(()=>f.service.forceConfirm(b,'too late'),{status:409});}finally{f.db.close();}
});
test('failed SMTP delivery does not expire applicants; queue retries and survives restart without exposing errors',async()=>{
  const f=fixture();try{const id=f.add('Player_A');f.close();f.set([{id,role:'member',team:'红队'}]);f.invite();f.fail(true);for(let i=0;i<3;i++){await f.service.tick();f.advance(180000);}let r=f.service.list(f.roundId).items[0];assert.equal(r.offer.state,'queued');assert.equal(r.offer.deadline,null);assert.equal(r.mail.status,'failed');assert.equal(r.mail.error,'EAUTH');f.advance(86400000*2);assert.equal(f.service.clearExpired(f.roundId).removed,0);f.restart();f.fail(false);f.service.retry(id);await f.service.tick();r=f.service.list(f.roundId).items[0];assert.equal(r.offer.state,'sent');assert.equal(r.offer.deadline,f.now+86400000);assert.equal(f.mails.length,1);assert.throws(()=>f.service.editable(id),{status:409});}finally{f.db.close();}
});
test('manual substitute promotion supersedes old link and issues a new team invitation with a fresh deadline',async()=>{
  const f=fixture();try{const id=f.add('Player_B');f.close();f.set([{id,role:'substitute',team:''}]);f.invite();await f.service.tick();const old=f.mails[0].text.match(/\/offer#([a-f0-9]+)/)[1];assert.throws(()=>f.service.preview(f.roundId,'promote',{submissionId:id,team:'蓝队'},'admin'),{status:409});f.service.confirmToken(old);f.advance(86400000*2);const p=f.service.preview(f.roundId,'promote',{submissionId:id,team:'蓝队'},'admin');f.service.sendPreview(p.token,p.phrase,'admin');assert.throws(()=>f.service.tokenView(old),{status:404});await f.service.tick();assert.match(f.mails[1].text,/从替补递补成为/);assert.match(f.mails[1].text,/蓝队/);const token=f.mails[1].text.match(/\/offer#([a-f0-9]+)/)[1];assert.notEqual(token,old);assert.equal(f.service.active(id).deadline,f.now+86400000);f.service.confirmToken(token);assert.equal(f.service.result(f.row(id)).label,'参赛成功');}finally{f.db.close();}
});
test('force confirmation records reason; confirmed applicant is never cleared as expired',async()=>{const f=fixture();try{const id=f.add('Player_A');f.close();f.set([{id,role:'member',team:'红队'}]);f.invite();assert.throws(()=>f.service.forceConfirm(id,''),{status:400});f.service.forceConfirm(id,'玩家已在 QQ 确认');f.advance(86400000*3);assert.equal(f.service.clearExpired(f.roundId).removed,0);await f.service.tick();assert.equal(f.mails.length,0);assert.equal(f.service.active(id).forced,1);assert.match(f.db.prepare("SELECT detail FROM offer_audit WHERE action='force-confirm'").get().detail,/QQ/);}finally{f.db.close();}});
test('roster changes are atomic, reject stale saves, cross-edition and Debug applicants',()=>{const f=fixture();try{const a=f.add('Player_A'),other=f.rounds.create('SRC 5'),b=f.add('Player_B',other);f.close();const v=f.service.meta(f.roundId).version;assert.throws(()=>f.service.saveRoster(f.roundId,{version:v,items:[{id:a,role:'member',team:'红队'},{id:b,role:'member',team:'红队'}]}),{status:400});assert.equal(f.db.prepare('SELECT COUNT(*) n FROM roster').get().n,0);f.db.prepare('UPDATE submissions SET is_debug=1 WHERE id=?').run(a);assert.throws(()=>f.set([{id:a,role:'member',team:'红队'}]),{status:400});assert.equal(f.db.prepare('SELECT COUNT(*) n FROM roster').get().n,0);}finally{f.db.close();}});
test('admin can supplement missing historical QQ email but cannot change identity or overwrite stale answers',()=>{const f=fixture();try{const id=f.add('Player_A'),row=f.row(id),answers=JSON.parse(row.answers);delete answers.contact_email;f.db.prepare('UPDATE submissions SET answers=? WHERE id=?').run(JSON.stringify(answers),id);f.close();f.set([{id,role:'member',team:'红队'}]);assert.throws(()=>f.service.preview(f.roundId,'invite',{},'admin'),{status:400});const current=f.row(id);answers.contact_email='999999@qq.com';f.service.editAnswers(id,{answers,updatedAt:current.updated_at});assert.equal(JSON.parse(f.row(id).answers).contact_email,'999999@qq.com');assert.throws(()=>f.service.editAnswers(id,{answers,updatedAt:current.updated_at}),{status:409});const updated=f.row(id);assert.throws(()=>f.service.editAnswers(id,{answers:{...answers,mc_username:'Other'},updatedAt:updated.updated_at}),{status:400});}finally{f.db.close();}});
test('SMTP config hides credentials, retains password on blank update and requires encryption',async()=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'src-smtp-test-'));let opts,msg;
  const mail=createMailer(dir,c=>{opts=c;return {sendMail:async m=>{msg=m;return{accepted:[m.to]};},close(){}};});
  assert.equal(mail.view().from,'710412233@qq.com');assert.equal(mail.view().password,undefined);assert.throws(()=>mail.ready(),{status:400});
  mail.save({...mail.view(),password:'fake-test-token'});mail.save({password:'',secure:false,port:587});await mail.test('123456@qq.com');assert.equal(opts.requireTLS,true);assert.equal(opts.auth.pass,'fake-test-token');assert.equal(opts.disableFileAccess,true);assert.equal(msg.from.address,'710412233@qq.com');assert.equal(mail.view().password,undefined);assert.throws(()=>mail.save({publicUrl:'http://example.com/evil'}),{status:400});assert.ok(readFileSync(path.join(dir,'smtp.json'),'utf8').includes('fake-test-token'));
});
test('confirmation period starts after SMTP acceptance, excluding connection delay',async()=>{const f=fixture();try{const id=f.add('Player_A');f.close();f.set([{id,role:'member',team:'红队'}]);f.invite();const deliver=f.mailer.deliver;f.mailer.deliver=async m=>{f.advance(15000);return deliver(m);};const before=f.now;await f.service.tick();assert.equal(f.service.active(id).sent_at,before+15000);assert.equal(f.service.active(id).deadline,before+15000+86400000);}finally{f.db.close();}});
test('past archived snapshots migrate separately and original answers remain unchanged',()=>{const f=fixture();try{const id=f.add('Old_Player'),original=f.row(id).answers,form=f.rounds.form();f.db.prepare('UPDATE rounds SET archived_at=?,form_snapshot=?,form_data=NULL WHERE id=?').run('2025-01-01',JSON.stringify({...form,settings:{...form.settings,title:'历史 SRC 3',open:false}}),f.roundId);const migrated=createRounds(f.db);assert.equal(migrated.form(f.roundId).settings.title,'历史 SRC 3');assert.equal(migrated.state(migrated.get(f.roundId)),'已截止');assert.equal(f.row(id).answers,original);const revision=migrated.form().revision;createRounds(f.db);assert.equal(migrated.form().revision,revision);}finally{f.db.close();}});

test('team board persists empty teams per edition and preserves occupied teams and issued invitations',()=>{
  const f=fixture();try{
    const id=f.add('Board_Player'),other=f.rounds.create('SRC 6');f.close();
    const save=(teams,items=[])=>f.service.saveRoster(f.roundId,{version:f.service.meta(f.roundId).version,teams,items});
    save(['红队','自定义队'],[{id,role:'member',team:'红队'}]);f.restart();
    assert.deepEqual(f.service.list(f.roundId).teams,['红队','自定义队']);
    assert.equal(f.service.list(other).teams.includes('自定义队'),false);
    assert.throws(()=>save(['自定义队']),{status:409});
    assert.throws(()=>save(['红队','红队']),{status:400});
    assert.throws(()=>save(['红队'],[{id,role:'member',team:'不存在'}]),{status:400});
    assert.deepEqual(f.service.list(f.roundId).teams,['红队','自定义队']);
    f.service.finalize(f.roundId,f.service.meta(f.roundId).version);f.invite();
    const before=f.service.active(id);
    save(['红队','自定义队'],[{id,role:'member',team:'自定义队'}]);
    assert.equal(f.service.active(id).team,'自定义队');
    assert.equal(f.service.active(id).id,before.id);
    assert.equal(f.service.active(id).state,'queued');
  }finally{f.db.close();}
});
test('edition confirmation window drives new invitations and locks once an invitation is pending',async()=>{
  const f=fixture();try{
    const form=f.rounds.form();form.settings.confirmHours=6;f.rounds.save(f.roundId,form);
    assert.equal(f.service.confirmHours(f.roundId),6);assert.equal(f.service.confirmWindowLocked(f.roundId),false);
    const id=f.add('Player_Window');f.close();f.set([{id,role:'member',team:'红队'}]);
    assert.deepEqual(f.service.preview(f.roundId,'invite',{},'admin').confirmHours,6);
    f.invite();await f.service.tick();
    assert.equal(f.service.active(id).deadline,f.now+6*3600000);
    assert.match(f.mails[0].text,/请你在6小时内点击以下链接确认参赛/);
    assert.equal(f.service.list(f.roundId).confirmHours,6);assert.equal(f.service.list(f.roundId).confirmWindowLocked,true);
     
    assert.throws(()=>f.service.assertConfirmWindow(f.roundId,5),{status:409});
    f.service.assertConfirmWindow(f.roundId,6);f.service.assertConfirmWindow(f.roundId,'6');
    f.advance(6*3600000+1000);
    assert.equal(f.service.list(f.roundId).items[0].offer.state,'expired');
    assert.equal(f.service.confirmWindowLocked(f.roundId),false);
    f.service.assertConfirmWindow(f.roundId,3);
    const next=f.rounds.form();next.settings.confirmHours=3;f.rounds.save(f.roundId,next);
    assert.equal(f.service.confirmHours(f.roundId),3);
  }finally{f.db.close();}
});

test('queued, sent and confirmed invitations never lock team changes and retain their original confirmation deadline',async()=>{
  for(const state of ['queued','sent','confirmed']){
    const f=fixture();try{
      const id=f.add('Move_Player');f.close();f.set([{id,role:'member',team:'红队'}]);f.invite();
      if(state!=='queued')await f.service.tick();
      if(state==='confirmed')f.service.confirmPlayer(id,'UUID-Move_Player');
      const before=f.service.active(id),row=f.row(id);
      f.service.saveRoster(f.roundId,{version:f.service.meta(f.roundId).version,items:[{id,role:'member',team:'蓝队'}]});
      assert.deepEqual({...f.service.active(id)},{...before,team:'蓝队'});
      assert.equal(f.row(id).answers,row.answers);assert.equal(f.row(id).snapshot,row.snapshot);
      f.service.finalize(f.roundId,f.service.meta(f.roundId).version);
      if(state==='queued')await f.service.tick();
      const token=f.mails[0].text.match(/\/offer#([a-f0-9]+)/)[1];
      assert.equal(f.service.tokenView(token).team,'蓝队');
      assert.equal(f.service.tokenView(token).state,state==='queued'?'sent':state);
      f.service.confirmToken(token);
      assert.equal(f.service.result(f.row(id)).label,'参赛成功');
      const saved=f.service.active(id);f.restart();assert.deepEqual(f.service.active(id),saved);
    }finally{f.db.close();}
  }
});

test('changing an invited member to substitute revokes the old link and requires a new invitation without losing answers',async()=>{
  const f=fixture();try{
    const id=f.add('Role_Player');f.close();f.set([{id,role:'member',team:'红队'}]);f.invite();await f.service.tick();
    const oldToken=f.mails[0].text.match(/\/offer#([a-f0-9]+)/)[1];f.service.confirmToken(oldToken);
    const original=f.row(id),oldOffer=f.service.active(id);
    f.service.saveRoster(f.roundId,{version:f.service.meta(f.roundId).version,items:[{id,role:'substitute',team:''}]});
    assert.equal(f.service.active(id),undefined);assert.throws(()=>f.service.tokenView(oldToken),{status:404});
    assert.throws(()=>f.service.confirmPlayer(id,'UUID-Role_Player'),{status:404});
    assert.equal(f.db.prepare('SELECT state FROM offers WHERE id=?').get(oldOffer.id).state,'replaced');
    assert.equal(f.row(id).answers,original.answers);assert.equal(f.row(id).snapshot,original.snapshot);assert.equal(f.mails.length,1);
    f.service.finalize(f.roundId,f.service.meta(f.roundId).version);f.invite();await f.service.tick();
    assert.notEqual(f.service.active(id).id,oldOffer.id);assert.equal(f.service.active(id).role,'substitute');
    assert.equal(f.service.active(id).state,'sent');assert.equal(f.service.active(id).confirmed_at,null);
    f.service.confirmPlayer(id,'UUID-Role_Player');assert.equal(f.service.result(f.row(id)).label,'替补资格已确认');
    for(const role of ['pending','rejected']){
      f.service.saveRoster(f.roundId,{version:f.service.meta(f.roundId).version,items:[{id,role,team:''}]});
      assert.equal(f.service.active(id),undefined);assert.equal(f.row(id).answers,original.answers);
    }
  }finally{f.db.close();}
});

test('saving a roster while SMTP is sending never locks it or revives an invitation cancelled during delivery',async()=>{
  for(const fail of [false,true]){
    const f=fixture();try{
      const id=f.add('Sending_Player');f.close();f.set([{id,role:'member',team:'红队'}]);f.invite();
      let release;const pending=new Promise(resolve=>release=resolve);
      f.mailer.deliver=async message=>{f.mails.push(message);await pending;if(fail)throw Object.assign(new Error('fixture failure'),{code:'EAUTH'});return {accepted:[message.to]};};
      const delivering=f.service.tick(),offer=f.service.active(id);
      assert.equal(f.db.prepare('SELECT status FROM mail_jobs WHERE offer_id=?').get(offer.id).status,'sending');
      f.service.saveRoster(f.roundId,{version:f.service.meta(f.roundId).version,items:[{id,role:'rejected',team:''}]});
      release();await delivering;
      assert.equal(f.service.active(id),undefined);
      assert.equal(f.db.prepare('SELECT state FROM offers WHERE id=?').get(offer.id).state,'replaced');
      assert.equal(f.db.prepare('SELECT status FROM mail_jobs WHERE offer_id=?').get(offer.id).status,'cancelled');
      const token=f.mails[0].text.match(/\/offer#([a-f0-9]+)/)[1];assert.throws(()=>f.service.confirmToken(token),{status:404});
      f.restart();assert.equal(f.db.prepare('SELECT status FROM mail_jobs WHERE offer_id=?').get(offer.id).status,'cancelled');
    }finally{f.db.close();}
  }
});

test('expired and withdrawn players can be assigned again with a fresh invitation while historical records remain',async()=>{
  const f=fixture();try{
    const id=f.add('Return_Player');f.close();f.set([{id,role:'member',team:'红队'}]);f.invite();await f.service.tick();
    const before=f.row(id),old=f.service.active(id);f.advance(86400001);f.service.clearExpired(f.roundId);
    assert.equal(f.db.prepare('SELECT role FROM roster WHERE submission_id=?').get(id).role,'withdrawn');
    f.service.saveRoster(f.roundId,{version:f.service.meta(f.roundId).version,items:[{id,role:'member',team:'蓝队'}]});
    assert.equal(f.service.active(id),undefined);
    f.service.finalize(f.roundId,f.service.meta(f.roundId).version);f.invite();await f.service.tick();
    assert.notEqual(f.service.active(id).id,old.id);assert.equal(f.service.active(id).state,'sent');
    assert.equal(f.row(id).answers,before.answers);assert.equal(f.row(id).snapshot,before.snapshot);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM offers WHERE submission_id=?').get(id).n,2);
  }finally{f.db.close();}
});

test('invalid or stale roster saves roll back invitation changes together with team changes',async()=>{
  const f=fixture();try{
    const id=f.add('Atomic_Player'),other=f.rounds.create('Other'),outside=f.add('Other_Player',other);
    f.close();f.set([{id,role:'member',team:'红队'}]);f.invite();await f.service.tick();
    const before=f.service.active(id),row=f.row(id),version=f.service.meta(f.roundId).version;
    assert.throws(()=>f.service.saveRoster(f.roundId,{version,items:[{id,role:'rejected',team:''},{id:outside,role:'member',team:'蓝队'}]}),{status:400});
    assert.deepEqual(f.service.active(id),before);assert.deepEqual(f.row(id),row);
    assert.throws(()=>f.service.saveRoster(f.roundId,{version:version-1,items:[{id,role:'member',team:'蓝队'}]}),{status:409});
    assert.deepEqual(f.service.active(id),before);assert.equal(f.service.meta(f.roundId).version,version);
  }finally{f.db.close();}
});
