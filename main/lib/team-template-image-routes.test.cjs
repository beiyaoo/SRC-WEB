'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {createHash}=require('node:crypto');
const {createTeamTemplateImageRoutes}=require('./team-template-image-routes.cjs');

async function fixture(t){
  const bytes=Buffer.from('private-fixture-png'),sha256=createHash('sha256').update(bytes).digest('hex');
  const data={bytes,sha256,sourceId:'live:event',kind:'team',teamId:'red',players:[{id:'uuid',name:'Player',team:'red'}],savedAt:1,rosterSha256:'a'.repeat(64)};
  let reads=0;
  const handle=createTeamTemplateImageRoutes({store:{read(query){reads++;if(query.sourceId==='live:missing')throw Object.assign(Error('private path never shown'),{statusCode:404});return{...data};}},authorized:req=>req.headers['x-src-site-bridge']==='fixture-key'&&req.socket.remoteAddress==='127.0.0.1',sendJson(res,status,payload){res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(payload));}});
  const server=http.createServer(async(req,res)=>{if(!await handle(req,res,new URL(req.url,'http://localhost'))){res.writeHead(404);res.end();}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  return{data,get reads(){return reads;},call:(path,headers={'x-src-site-bridge':'fixture-key'},method='GET')=>fetch('http://127.0.0.1:'+server.address().port+path,{method,headers})};
}
const base='/api/internal/site-team-template-images',query='?sourceId=live%3Aevent&kind=team&teamId=red';

test('internal artwork routes require the bridge before looking up images and expose no public PNG path',async t=>{
  const f=await fixture(t);
  assert.equal((await f.call(base+query,{})).status,403);assert.equal(f.reads,0);
  const method=await f.call(base+query,undefined,'POST');assert.equal(method.status,405);assert.equal(method.headers.get('allow'),'GET');assert.equal(f.reads,0);
  for(const bad of ['?sourceId=live:event&sourceId=live:other&kind=team&teamId=red',query+'&unknown=x','?sourceId=live:event&kind=overview&teamId=red'])assert.equal((await f.call(base+bad)).status,400);
});

test('private metadata excludes image bytes while binary reads require the pinned content hash',async t=>{
  const f=await fixture(t),response=await f.call(base+query),metadata=await response.json();
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.equal(metadata.bytes,undefined);assert.equal(metadata.sha256,f.data.sha256);
  const file=await f.call(base+'/file'+query+'&sha256='+f.data.sha256);
  assert.equal(file.status,200);assert.equal(file.headers.get('content-type'),'image/png');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()),f.data.bytes);
  assert.equal((await f.call(base+'/file'+query+'&sha256='+'b'.repeat(64))).status,409);
  assert.equal((await f.call(base+'/file'+query)).status,400);
  const missing=await f.call(base+'?sourceId=live:missing&kind=team&teamId=red');
  assert.equal(missing.status,404);assert.doesNotMatch(await missing.text(),/private path/);
});
