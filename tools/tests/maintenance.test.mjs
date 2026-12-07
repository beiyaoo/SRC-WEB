import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {brotliDecompressSync,gunzipSync} from 'node:zlib';
import {syncShared} from '../sync-shared.mjs';
import {buildAssets} from '../../launcher/build-assets.mjs';
const require=createRequire(import.meta.url),protection=require('../../shared/server/web-protection.cjs');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'src-maintenance-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('src-maintenance-'));fs.rmSync(root,{recursive:true,force:true});});return root;}
test('shared synchronization validates the whole plan and check mode never rewrites drift',t=>{
  const root=fixture(t);fs.mkdirSync(path.join(root,'shared/server'),{recursive:true});fs.mkdirSync(path.join(root,'main/lib'),{recursive:true});
  fs.writeFileSync(path.join(root,'shared/server/helper.cjs'),'module.exports=1;');const manifest={version:1,files:[{source:'shared/server/helper.cjs',targets:['main/lib/helper.cjs']}]};
  const file=path.join(root,'shared/manifest.json');fs.writeFileSync(file,JSON.stringify(manifest));assert.equal(syncShared(root).updated.length,1);assert.equal(syncShared(root,{check:true}).updated.length,0);
  fs.writeFileSync(path.join(root,'main/lib/helper.cjs'),'custom');assert.throws(()=>syncShared(root,{check:true}),/已过期/);assert.equal(fs.readFileSync(path.join(root,'main/lib/helper.cjs'),'utf8'),'custom');
  manifest.files.push({source:'shared/server/helper.cjs',targets:['data/settings.js']});fs.writeFileSync(file,JSON.stringify(manifest));assert.throws(()=>syncShared(root),/批准/);assert.equal(fs.readFileSync(path.join(root,'main/lib/helper.cjs'),'utf8'),'custom');
});
test('build emits verified negotiated compressed representations and removes retired generated assets',t=>{
  const root=fixture(t);fs.mkdirSync(path.join(root,'launcher'));fs.copyFileSync(path.resolve(import.meta.dirname,'../../shared/server/web-protection.cjs'),path.join(root,'launcher/web-protection.cjs'));
  for(const[site,helper]of[['main','lib'],['live','server'],['registration','lib']]){fs.mkdirSync(path.join(root,site,helper),{recursive:true});fs.mkdirSync(path.join(root,site,'public'));fs.writeFileSync(path.join(root,site,'public/example.css'),Array.from({length:200},(_,i)=>'.card-'+i+'{color:#123456;padding:16px;background:#fefefe}').join('\n'));}
  const first=buildAssets(root);assert.ok(first.every(site=>site.brotliBytes<site.after));
  const source=path.join(root,'main/public/example.css'),assets=new protection.ProtectedAssets(path.dirname(source));
  const plain=assets.representation(source,''),br=assets.representation(source,'gzip;q=0.8, br;q=1'),gzip=assets.representation(source,'br;q=0, gzip');
  assert.equal(br.headers['Content-Encoding'],'br');assert.equal(gzip.headers['Content-Encoding'],'gzip');assert.equal(assets.representation(source,'br;q=0, gzip;q=0').file,plain.file);
  assert.deepEqual(brotliDecompressSync(fs.readFileSync(br.file)),fs.readFileSync(plain.file));assert.deepEqual(gunzipSync(fs.readFileSync(gzip.file)),fs.readFileSync(plain.file));assert.notEqual(br.etag,plain.etag);
  assert.equal(protection.varyHeader('Cookie','Accept-Encoding'),'Cookie, Accept-Encoding');assert.equal(protection.etagMatches('W/'+br.etag,br.etag),true);
  fs.writeFileSync(br.file,'tampered');assert.throws(()=>assets.representation(source,'br'),error=>error.statusCode===503);
  assert.ok(buildAssets(root).every(site=>site.compiled===0));fs.unlinkSync(source);const result=buildAssets(root);assert.equal(result[0].removed,3);assert.equal(fs.existsSync(plain.file),false);assert.equal(fs.existsSync(br.file),false);
});
