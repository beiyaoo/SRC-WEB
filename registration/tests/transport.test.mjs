import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';

function submitWithHeaders(origin,headers){
  return new Promise((resolve,reject)=>{
    const request=http.request(origin+'/api/player/login',{method:'POST',headers:{...headers,'Content-Length':'2'}},response=>{
      response.resume();resolve({status:response.statusCode,headers:new Headers(response.headers)});
    });
    request.once('error',reject);request.end('{}');
  });
}

test('HTTPS account mode rejects insecure requests and only trusts the configured proxy',async()=>{
  for(const proxy of ['', '127.0.0.1']){
    const dir=mkdtempSync(path.join(os.tmpdir(),'src-account-transport-'));
    const child=spawn(process.execPath,['server.mjs'],{cwd:path.resolve(import.meta.dirname,'..'),windowsHide:true,env:{...process.env,DATA_DIR:dir,PORT:'0',HOST:'127.0.0.1',ADMIN_PASSWORD:'',SRC_ADMIN_CREDENTIALS_FILE:'',SRC_MAIN_INTERNAL_URL:'',COOKIE_SECURE:'true',SRC_PLAYER_COOKIE_DOMAIN:'',SRC_REGISTRATION_PUBLIC_URL:'https://signup.example.com',TRUSTED_PROXY_IPS:proxy},stdio:['ignore','pipe','pipe']});
    try{
      const origin=await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Startup timeout')),15000);
        child.once('error',error=>{clearTimeout(timer);reject(error);});
        child.once('exit',()=>{clearTimeout(timer);reject(Error('Startup failed'));});
        child.stdout.on('data',data=>{const match=data.toString().match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearTimeout(timer);resolve(match[0]);}});
      });
      const login=await fetch(origin+'/login?mode=code',{redirect:'manual'});
      assert.equal(login.status,200);assert.equal(login.headers.get('location'),null);
      assert.equal(login.headers.get('set-cookie'),null);
      assert.equal(login.headers.get('strict-transport-security'),'max-age=31536000');
      for(const forwarded of [undefined,'http','https']){
        const response=await fetch(origin+'/api/player/login',{method:'POST',headers:{'Content-Type':'application/json',...(forwarded?{'X-Forwarded-Proto':forwarded}:{})},body:'{}'});
        assert.equal(response.status,proxy&&forwarded==='https'?400:403);assert.equal(response.headers.get('set-cookie'),null);
      }
      for(const forwarded of [undefined,'http','https, http',' HTTPS ']){
        const headers={'Content-Type':'application/json',Host:'signup.example.com',Origin:'https://signup.example.com',...(forwarded?{'X-Forwarded-Proto':forwarded}:{})};
        const response=await submitWithHeaders(origin,headers);
        assert.equal(response.status,proxy?400:403);assert.equal(response.headers.get('set-cookie'),null);
      }
      for(const browserOrigin of ['http://signup.example.com','https://attacker.example','null']){
        const response=await submitWithHeaders(origin,{'Content-Type':'application/json',Host:'signup.example.com',Origin:browserOrigin});
        assert.equal(response.status,403);assert.equal(response.headers.get('set-cookie'),null);
      }
      for(const headers of [
        {'X-Forwarded-Proto':'https',Host:'signup.example.com',Origin:'http://signup.example.com'},
        {Host:'other.example',Origin:'https://signup.example.com'}
      ]){
        const response=await submitWithHeaders(origin,{'Content-Type':'application/json',...headers});
        assert.equal(response.status,403);assert.equal(response.headers.get('set-cookie'),null);
      }
      for(const endpoint of ['/api/player/code','/api/player/register','/api/player/reset','/api/auth/login','/api/auth/setup','/api/admin/password']){
        const response=await fetch(origin+endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
        assert.equal(response.status,403);assert.equal(response.headers.get('set-cookie'),null);
      }
      assert.equal((await fetch(origin+'/api/health')).status,200);
    }finally{
      if(child.exitCode===null){child.kill();await once(child,'exit');}
      assert.ok(dir.startsWith(path.join(os.tmpdir(),'src-account-transport-')));rmSync(dir,{recursive:true,force:true});
    }
  }
});
