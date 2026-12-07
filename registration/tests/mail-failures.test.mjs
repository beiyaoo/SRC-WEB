import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mailFailureCode,mailFailureInfo} from '../public/mail-failures.js';
import {createMailer} from '../lib/mail.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('mail failures preserve actionable fixed causes without exposing SMTP replies or arbitrary codes',()=>{
  const secret='RawSecretAuthorizationCode';
  for(const [error,code]of[
    [{code:'EAUTH',responseCode:535},'EAUTH'],[{code:'ETIMEDOUT'},'ETIMEDOUT'],
    [{code:'ESOCKET',cause:{code:'ECONNREFUSED'}},'ECONNREFUSED'],
    [{code:'ESOCKET',cause:{code:'ERR_SSL_WRONG_VERSION_NUMBER'}},'TLS_MODE_MISMATCH'],
    [{code:'ESOCKET',cause:{code:'CERT_HAS_EXPIRED'}},'SMTP_TLS_CERTIFICATE'],
    [{responseCode:421},'SMTP_TEMPORARY'],[{code:'EENVELOPE',responseCode:550},'EENVELOPE'],
    [{code:secret,message:secret,response:secret},'SMTP_SEND_FAILED'],
  ]){
    assert.equal(mailFailureCode({...error,message:secret,response:secret,stack:secret}),code);
    const result=mailFailureInfo(code);assert.ok(result.reason&&result.action);assert.equal(JSON.stringify(result).includes(secret),false);
  }
  assert.equal(mailFailureInfo(secret).code,'SMTP_SEND_FAILED');
  assert.equal(JSON.stringify(mailFailureInfo(secret)).includes(secret),false);
});

test('mailer rejected recipients and SMTP failures expose only classified descriptions',async t=>{
  const folder=mkdtempSync(path.join(os.tmpdir(),'src-safe-mail-failures-'));t.after(()=>{assert.equal(path.dirname(folder),os.tmpdir());rmSync(folder,{recursive:true,force:true});});
  let mode='reject',closed=0;
  const mailer=createMailer(folder,()=>({async sendMail(){if(mode==='auth')throw Object.assign(new Error('RawSecretAuthorizationCode'),{code:'EAUTH',response:'RawSecretAuthorizationCode'});return{accepted:[]};},close(){closed++;}}));
  assert.throws(()=>mailer.ready(),e=>e.code==='SMTP_NOT_CONFIGURED');
  mailer.save({password:'FixtureOnlyAuthorizationCode'});
  await assert.rejects(()=>mailer.deliver({to:'test@example.com',text:'fixture'}),e=>e.code==='EMAIL_REJECTED'&&!e.message.includes('RawSecret'));
  mode='auth';await assert.rejects(()=>mailer.deliver({to:'test@example.com',text:'fixture'}),e=>e.code==='EAUTH'&&e.message.includes('授权码')&&!JSON.stringify(e).includes('RawSecret'));
  assert.equal(closed,2);
});
