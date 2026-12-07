import test from 'node:test';
import assert from 'node:assert/strict';
import {createQqRegistrationSource} from '../lib/qq-registration-source.mjs';

function fixture(env={SRC_REGISTRATION_PUBLIC_URL:'https://signup.example.test/old?ignored=1'}) {
  const row={id:'ROUND-one',archived_at:null};
  const form={round:{id:row.id,title:'SRC 春季赛'},revision:3,settings:{open:true,registrationControl:'schedule',registrationStart:'2026-11-19T08:00',registrationDeadline:'2026-11-20T20:00'}};
  const calls=[], rounds={get(id){calls.push(id);return row;},form(id){calls.push(id);return form;}};
  let missing=false;
  const read=createQqRegistrationSource(rounds,{env,getLink:()=>({missing}),clock:()=>Date.parse('2026-11-19T12:00:00+08:00')});
  return {read,row,form,calls,setMissing:()=>{missing=true;}};
}

test('official reminders use the configured public HTTPS origin and explicit round with the real registration state',async()=>{
  const f=fixture();
  assert.deepEqual(await f.read('ROUND-one'),{id:'ROUND-one',title:'SRC 春季赛',officialUrl:'https://signup.example.test/apply?round=ROUND-one',revision:'3',open:true});
  assert.deepEqual(f.calls,['ROUND-one','ROUND-one']);
  for(const settings of [{registrationControl:'paused'},{registrationControl:'closed'},{open:false},{registrationStart:'2026-11-20T08:00'},{registrationDeadline:'2026-11-19T11:59'}]){
    const original={...f.form.settings};Object.assign(f.form.settings,settings);
    assert.equal((await f.read('ROUND-one')).open,false);f.form.settings=original;
  }
});

test('official reminder source refuses removed or archived editions and invalid public origins without leaking credentials',async()=>{
  const f=fixture();f.row.archived_at='2026-11-18';await assert.rejects(f.read('ROUND-one'),{status:409});
  f.row.archived_at=null;f.setMissing();await assert.rejects(f.read('ROUND-one'),{status:409});
  for(const url of [undefined,'http://signup.example.test','https://localhost','https://127.0.0.1','https://[::1]','https://private:secret@signup.example.test','bad-input']){
    await assert.rejects(fixture({SRC_REGISTRATION_PUBLIC_URL:url}).read('ROUND-one'),error=>error.status===503&&!error.message.includes('private:secret'));
  }
});
