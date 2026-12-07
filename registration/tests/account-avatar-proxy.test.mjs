import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const paths=['../../main/lib/admin-access.cjs','../../live/server/admin-access.cjs','../lib/admin-access.cjs'];
const uuid='00000000-0000-4000-8000-000000000001';
const cookie='src_player='+'b'.repeat(64);
function png(height=64){const data=Buffer.alloc(24);Buffer.from('89504e470d0a1a0a','hex').copy(data);data.writeUInt32BE(64,16);data.writeUInt32BE(height,20);return data;}

test('all account proxies keep UUID skin versions, forward only the authenticated player cookie and avoid name-based image lookups',async t=>{
 const oldUrl=process.env.SRC_ACCOUNTS_INTERNAL_URL,oldKey=process.env.SRC_ACCOUNTS_BRIDGE_KEY;
 process.env.SRC_ACCOUNTS_INTERNAL_URL='http://127.0.0.1:5000';process.env.SRC_ACCOUNTS_BRIDGE_KEY='fixture-bridge';
 t.after(()=>{if(oldUrl===undefined)delete process.env.SRC_ACCOUNTS_INTERNAL_URL;else process.env.SRC_ACCOUNTS_INTERNAL_URL=oldUrl;if(oldKey===undefined)delete process.env.SRC_ACCOUNTS_BRIDGE_KEY;else process.env.SRC_ACCOUNTS_BRIDGE_KEY=oldKey;});
 let version='a'.repeat(64),name='Old_Name',height=64;
 const calls=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  calls.push(String(url));
  assert.equal(options.redirect,'error');
  if(new URL(url).pathname==='/api/internal/player-session'){
   assert.equal(options.headers.cookie,cookie);assert.equal(options.headers['x-src-bridge'],'fixture-bridge');
   return Response.json({player:{uuid,name,admin:true,owner:false,avatarVersion:version,avatarFormat:'skin'}});
  }
  assert.equal(new URL(url).pathname,'/api/account/avatar');assert.equal(options.headers.cookie,cookie);
  assert.equal(options.cache,'no-store');assert.equal(Object.keys(options.headers).length,1);
  return new Response(png(height),{headers:{'Content-Type':'image/png','X-Avatar-Format':'skin','X-Avatar-Version':version,'X-Avatar-Source':'minecraft'}});
 });
 for(const path of paths){
  const service=require(path),request=()=>({headers:{cookie:cookie+'; src_main_access=never-forward-this'}});
  let req=request(),player=await service.accountSession(req),image=await service.accountAvatar(req);
  assert.equal(player.uuid,uuid);assert.equal(player.avatarVersion,version);assert.equal(image.format,'skin');assert.equal(image.version,version);assert.equal(image.fallback,false);
  version='c'.repeat(64);height=32;name='New_Name';req=request();
  player=await service.accountSession(req);image=await service.accountAvatar(req);
  assert.equal(player.name,'New_Name');assert.equal(player.uuid,uuid);assert.equal(player.avatarVersion,version);assert.equal(image.bytes.readUInt32BE(20),32);
  const prior=calls.length;assert.equal(await service.accountAvatar({headers:{}}),null);assert.equal(calls.length,prior);
 }
 assert.ok(calls.every(url=>!url.includes('Old_Name')&&!url.includes('New_Name')));
});

test('proxy metadata rejects malformed versions and raw-skin dimensions while preserving legacy face responses',async t=>{
 const oldUrl=process.env.SRC_ACCOUNTS_INTERNAL_URL,oldKey=process.env.SRC_ACCOUNTS_BRIDGE_KEY;
 process.env.SRC_ACCOUNTS_INTERNAL_URL='http://127.0.0.1:5000';process.env.SRC_ACCOUNTS_BRIDGE_KEY='fixture-bridge';
 t.after(()=>{if(oldUrl===undefined)delete process.env.SRC_ACCOUNTS_INTERNAL_URL;else process.env.SRC_ACCOUNTS_INTERNAL_URL=oldUrl;if(oldKey===undefined)delete process.env.SRC_ACCOUNTS_BRIDGE_KEY;else process.env.SRC_ACCOUNTS_BRIDGE_KEY=oldKey;});
 let format='skin',height=12;
 t.mock.method(globalThis,'fetch',async url=>new URL(url).pathname.includes('player-session')
  ? Response.json({player:{uuid,name:'Valid_Name',avatarVersion:'invalid-version',avatarFormat:'unsafe-format'}})
  : new Response(png(height),{headers:{'Content-Type':'image/png','X-Avatar-Format':format,'X-Avatar-Version':'not-a-hash','X-Avatar-Source':'fallback'}}));
 for(const path of paths){
  const service=require(path),request=()=>({headers:{cookie}});
  assert.equal((await service.accountSession(request())).avatarVersion,undefined);
  await assert.rejects(service.accountAvatar(request()),/尺寸/);
  format='image';height=64;const image=await service.accountAvatar(request());
  assert.equal(image.format,'image');assert.equal(image.version,'');assert.equal(image.fallback,true);
  format='skin';height=12;
 }
});

test('conditional account avatars preserve state and ETag through all proxies without downloading a 304 body',async t=>{
 const oldUrl=process.env.SRC_ACCOUNTS_INTERNAL_URL,oldKey=process.env.SRC_ACCOUNTS_BRIDGE_KEY;
 process.env.SRC_ACCOUNTS_INTERNAL_URL='http://127.0.0.1:5000';process.env.SRC_ACCOUNTS_BRIDGE_KEY='fixture-bridge';
 t.after(()=>{if(oldUrl===undefined)delete process.env.SRC_ACCOUNTS_INTERNAL_URL;else process.env.SRC_ACCOUNTS_INTERNAL_URL=oldUrl;if(oldKey===undefined)delete process.env.SRC_ACCOUNTS_BRIDGE_KEY;else process.env.SRC_ACCOUNTS_BRIDGE_KEY=oldKey;});
 const etag='"uuid-a-ready-0123456789abcdef"';let conditional=0;
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  if(new URL(url).pathname.includes('player-session'))return Response.json({player:{uuid,name:'Valid_Name',avatarVersion:'a'.repeat(64),avatarFormat:'skin',avatarState:'ready',avatarCheckedAt:100}});
  assert.equal(options.headers.cookie,cookie);assert.equal(options.headers['if-none-match'],etag);conditional++;
  return new Response(null,{status:304,headers:{ETag:etag,'X-Avatar-Format':'skin','X-Avatar-Version':'a'.repeat(64),'X-Avatar-State':'ready','X-Avatar-Source':'minecraft'}});
 });
 for(const path of paths){
  const service=require(path),req={headers:{cookie,'if-none-match':etag}};
  assert.equal((await service.accountSession(req)).avatarState,'ready');
  const response=await service.accountAvatar(req);assert.equal(response.notModified,true);assert.equal(response.bytes,undefined);
  assert.equal(response.state,'ready');assert.equal(response.etag,etag);assert.match(response.cacheControl,/private.*max-age/);
  const before=conditional;assert.equal(await service.accountAvatar({headers:{'if-none-match':etag}}),null);assert.equal(conditional,before,'Unauthenticated 304 cannot bypass player authorization');
 }
});
