import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {diagnoseSmtp,safeFailure} from '../../deploy/check-smtp.mjs';

const secret='Fixture-Authorization-Code';
function fixture(t,config={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'src-mail-diagnostic-'));
  fs.mkdirSync(path.join(root,'data','registration'),{recursive:true});
  fs.writeFileSync(path.join(root,'data','registration','smtp.json'),JSON.stringify({password:secret,...config}));
  t.after(()=>{assert.equal(path.dirname(root),os.tmpdir());assert.ok(path.basename(root).startsWith('src-mail-diagnostic-'));fs.rmSync(root,{recursive:true,force:true});});
  return root;
}

test('SMTP error report allows fixed codes only and never emits provider replies or auth data',()=>{
  const error={code:'EAUTH',responseCode:535,command:'AUTH PLAIN',message:secret,response:secret,stack:secret};
  const result=safeFailure(error);assert.equal(result.code,'EAUTH');assert.equal(result.responseCode,535);assert.equal(result.command,'AUTH PLAIN');assert.ok(!JSON.stringify(result).includes(secret));
  const unknown=safeFailure({code:secret,responseCode:secret,command:'AUTH '+secret,cause:{code:secret}});
  assert.equal(unknown.code,'UNKNOWN');assert.ok(!JSON.stringify(unknown).includes(secret));
  assert.equal(safeFailure({code:'ESOCKET',cause:{code:'ECONNREFUSED'}}).cause,'ECONNREFUSED');
});

test('diagnostic verifies encrypted SMTP without sending mail or changing saved credentials',async t=>{
  const root=fixture(t),file=path.join(root,'data','registration','smtp.json'),before=fs.readFileSync(file),output=[];
  let verified=0,closed=0;
  const status=await diagnoseSmtp(root,{write:value=>output.push(value),loadTransport:()=>({createTransport(options){assert.equal(options.secure,true);assert.equal(options.auth.pass,secret);assert.equal(options.logger,false);assert.equal(options.debug,false);assert.notEqual(options.tls?.rejectUnauthorized,false);return {async verify(){verified++;},sendMail(){assert.fail('diagnostic must not send mail');},close(){closed++;}};}})});
  assert.equal(status,0);assert.equal(verified,1);assert.equal(closed,1);assert.equal(output.at(-1).code,'SMTP_VERIFY_OK');assert.ok(!JSON.stringify(output).includes(secret));assert.deepEqual(fs.readFileSync(file),before);
});

test('diagnostic preserves mandatory STARTTLS and closes transport after failed authentication',async t=>{
  const root=fixture(t,{port:587,secure:false}),output=[];let closed=false;
  const status=await diagnoseSmtp(root,{write:value=>output.push(value),loadTransport:()=>({createTransport(options){assert.equal(options.requireTLS,true);return {async verify(){throw Object.assign(Error(secret),{code:'EAUTH',responseCode:535,response:secret});},close(){closed=true;}};}})});
  assert.equal(status,1);assert.equal(closed,true);assert.equal(output.at(-1).code,'EAUTH');assert.ok(!JSON.stringify(output).includes(secret));
});

test('diagnostic catches 465 encryption mismatch before attempting a connection',async t=>{
  const root=fixture(t,{secure:false}),output=[];
  assert.equal(await diagnoseSmtp(root,{write:value=>output.push(value),loadTransport:()=>assert.fail('mismatched TLS settings must not connect')}),1);
  assert.equal(output.at(-1).code,'TLS_MODE_MISMATCH');
});
