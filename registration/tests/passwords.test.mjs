import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scryptSync} from 'node:crypto';
import {passwordHash,checkPassword,passwordNeedsUpgrade} from '../lib/passwords.mjs';

test('new passwords use independent salts and the stronger scrypt profile',async()=>{
  const password='Synthetic 密码 123',first=await passwordHash(password),second=await passwordHash(password);
  assert.notEqual(first,second);assert.ok(first.startsWith('scrypt$32768$8$3$'));
  const fields=first.split('$');
  assert.equal(scryptSync(password,fields[4],64,{N:32768,r:8,p:3,maxmem:64*1024*1024}).toString('hex'),fields[5]);
  assert.equal(await checkPassword(password,first),true);
  assert.equal(await checkPassword('wrong password',first),false);
  assert.equal(passwordNeedsUpgrade(first),false);
});

test('legacy hashes remain usable and malformed hashes cannot authenticate',async()=>{
  const salt='legacy-test-salt',password='SyntheticPassword123',old=salt+':'+scryptSync(password,salt,64).toString('hex');
  assert.equal(await checkPassword(password,old),true);assert.equal(passwordNeedsUpgrade(old),true);
  assert.equal(await checkPassword('wrong password',old),false);
  for(const invalid of [undefined,'not-a-hash','scrypt$1073741824$8$3$bad$bad'])assert.equal(await checkPassword(password,invalid),false);
});

test('excess concurrent password work is rejected instead of allocating more memory',async()=>{
  const results=await Promise.allSettled(Array.from({length:17},()=>passwordHash('SyntheticPassword123')));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,16);
  const denied=results.filter(r=>r.status==='rejected');assert.equal(denied.length,1);assert.equal(denied[0].reason.status,503);
});
