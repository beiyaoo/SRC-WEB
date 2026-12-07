import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {buildAssets} from './build-assets.mjs';

test('CSS builds retain mobile rules for browsers without nesting and replace older cached output',()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'src-mobile-css-'));
  try{
    fs.mkdirSync(path.join(directory,'launcher'));fs.copyFileSync(path.join(import.meta.dirname,'web-protection.cjs'),path.join(directory,'launcher/web-protection.cjs'));
    for(const [site,helper] of [['main','lib'],['live','server'],['registration','lib']]){
      fs.mkdirSync(path.join(directory,site,helper),{recursive:true});fs.mkdirSync(path.join(directory,site,'public'));
      fs.writeFileSync(path.join(directory,site,'public/mobile.css'),'html[data-theme] { .hero { display:grid; grid-template-columns:1fr 1fr; } @media (max-width:600px) { .hero { grid-template-columns:1fr; } } }');
    }
    const first=buildAssets(directory);assert.equal(first.reduce((n,item)=>n+item.compiled,0),3);
    const output=path.join(directory,'main/.protected-assets/mobile.css'),manifestFile=path.join(directory,'main/.protected-assets/manifest.json');
    let css=fs.readFileSync(output,'utf8');assert.ok(css.includes('@media'));assert.ok(css.includes('html[data-theme] .hero'));assert.ok(!css.includes('html[data-theme]{'));
    const manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));manifest.signature='esbuild-0.28.2-minify-v1';
    const stale='html[data-theme]{.hero{display:block}}';fs.writeFileSync(output,stale);manifest.files['mobile.css'].outputHash=createHash('sha256').update(stale).digest('hex');fs.writeFileSync(manifestFile,JSON.stringify(manifest));
    assert.equal(buildAssets(directory).find(item=>item.site==='main').compiled,1);
    css=fs.readFileSync(output,'utf8');assert.ok(css.includes('grid-template-columns:1fr'));assert.ok(!css.includes('html[data-theme]{'));
    assert.ok(buildAssets(directory).every(item=>item.compiled===0));
  }finally{assert.ok(directory.startsWith(path.join(os.tmpdir(),'src-mobile-css-')));fs.rmSync(directory,{recursive:true,force:true});}
});
