'use strict';
const assert = require('assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const http = require('http');
const {createPlayerSkins} = require('../lib/player-skins');

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'src-skin-check-'));
  const uuid = '069a79f444e94726a5befca90e38aaf5';
  const textureUrl = 'http://textures.minecraft.net/texture/'+'a'.repeat(64);
   
  const png = Buffer.alloc(33);Buffer.from('89504e470d0a1a0a','hex').copy(png);
  png.write('IHDR',12);png.writeUInt32BE(64,16);png.writeUInt32BE(64,20);
  let calls = [], mode = 'success';
  const fetchImpl = async (url,options) => {
    calls.push(url);assert.equal(options.redirect,'error');
    if(mode==='missing')return new Response(null,{status:404});
    if(mode==='limited')return new Response(null,{status:429});
    if(mode==='network')throw new Error('offline');
    if(url.includes('lookup/name'))return Response.json({id:uuid,name:'Notch'});
    if(url.includes('session/minecraft'))return Response.json({id:uuid,name:'Notch',properties:[{name:'textures',value:Buffer.from(JSON.stringify({textures:mode==='no-skin'?{}:{SKIN:{url:mode==='unsafe'?'https://example.com/file':textureUrl}}})).toString('base64')}]});
    assert.ok(url.startsWith('https://textures.minecraft.net/'));
    return new Response(mode==='bad-png'?Buffer.from('bad'):mode==='large'?Buffer.alloc(300000):png);
  };
  const skins = createPlayerSkins(directory,{fetchImpl});
  let server;
  try {
    const [result,duplicate] = await Promise.all([skins.lookup('Notch'),skins.lookup('notch')]);
    assert.deepEqual(result,duplicate);assert.equal(calls.length,3);
    assert.equal((await skins.lookup('NOTCH')).skin,result.skin);assert.equal(calls.length,3);
    calls=[];assert.equal((await skins.lookup('069a79f4-44e9-4726-a5be-fca90e38aaf5')).name,'Notch');assert.equal(calls.length,2);
    assert.equal((await fs.readdir(directory)).length,1);
    for(const [testMode,code] of [['missing',404],['limited',429],['network',502],['no-skin',404],['unsafe',502],['bad-png',502],['large',502]]) {
      mode=testMode;
      await assert.rejects(createPlayerSkins(directory,{fetchImpl}).lookup('Notch'),error=>error.statusCode===code);
    }
    for(const input of ['',null,'../../file','玩家名字','a'.repeat(17),'https://localhost'])await assert.rejects(skins.lookup(input),error=>error.statusCode===400);
    const slow=createPlayerSkins(directory,{timeoutMs:20,fetchImpl:(_,options)=>new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('aborted'))))});
    await assert.rejects(slow.lookup('Notch'),error=>error.statusCode===504);
    server=http.createServer(async(req,res)=>{const privateCache=req.url.startsWith('/private/'),route=privateCache?req.url.slice('/private'.length):req.url;if(!await skins.serve(req,res,route,{privateCache})){res.writeHead(404);res.end();}});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base='http://127.0.0.1:'+server.address().port;
    const response=await fetch(base+result.skin);
    assert.equal(response.headers.get('content-type'),'image/png');assert.deepEqual(Buffer.from(await response.arrayBuffer()),png);
    assert.match(response.headers.get('cache-control'),/public/);
    assert.equal((await fetch(base+'/private'+result.skin)).headers.get('cache-control'),'private, no-store');
    const avatar=await fetch(base+result.avatar);const svg=await avatar.text();
    assert.equal(avatar.headers.get('content-type'),'image/svg+xml');assert.ok(svg.includes('x="-8"')&&svg.includes('x="-40"')&&svg.includes('height="64"'));
    assert.equal((await fetch(base+result.avatar,{method:'HEAD'})).status,200);
    assert.equal((await fetch(base+'/api/player-skins/not-a-hash.png')).status,404);
    mode='success';png.writeUInt32BE(32,20);
    const legacy=await createPlayerSkins(directory,{fetchImpl}).lookup('Notch');
    assert.ok((await (await fetch(base+legacy.avatar)).text()).includes('height="32"'));
    console.log('皮肤查询测试通过：玩家名/UUID、缓存、去重、错误恢复、超时、地址校验、皮肤和头像路由。');
    if(process.argv.includes('--live')) {
      const real=await createPlayerSkins(directory).lookup('Notch');
      const downloaded=await fetch(base+real.skin);assert.equal(downloaded.status,200);
      const bytes=Buffer.from(await downloaded.arrayBuffer());assert.ok(bytes.length>100);
      console.log('真实官方接口通过：'+real.name+'，皮肤 '+bytes.length+' 字节，已生成本站头像地址。');
    }
  } finally {
    if(server)await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(path.resolve(directory)),path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('src-skin-check-'));
    await fs.rm(directory,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
