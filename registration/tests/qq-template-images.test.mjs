import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createQqTemplateImages} from '../lib/qq-template-images.mjs';
import {renderRosterPoster} from '../lib/qq-poster.mjs';
import {HttpError} from '../lib/validation.mjs';

const ids=['red','orange','yellow','green','cyan','blue','purple','pink'];
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const env={SRC_MAIN_INTERNAL_URL:'http://127.0.0.1:5173',SRC_SITE_BRIDGE_KEY:'fixture-bridge-key'};
const teams=(count=4,size=3)=>ids.slice(0,count).map((id,index)=>({id,players:Array.from({length:size},(_,slot)=>({id:(index*4+slot+1).toString(16).padStart(32,'0'),name:`Player_${index}_${slot}`}))}));
const png=renderRosterPoster({teams:teams(1)}),sha256=digest(png);
const input=(count=4)=>({roundId:'ROUND-signup',eventId:'live-event',teams:teams(count)});
const json=value=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
const image=bytes=>new Response(bytes,{headers:{'Content-Type':'image/png'}});
function fixture({environment=env,metadata,respond}={}){
  const calls=[];
  const fetchImpl=async(url,options)=>{
    url=new URL(url);calls.push({url,options});
    if(respond){const response=await respond(url,options);if(response)return response;}
    if(url.pathname.endsWith('/file'))return image(png);
    const kind=url.searchParams.get('kind'),teamId=url.searchParams.get('teamId');
    const selected=kind==='overview'?teams(8):teams(8).filter(team=>team.id===teamId);
    const value={ok:true,sourceId:url.searchParams.get('sourceId'),kind,...(teamId?{teamId}:{}),sha256,rosterSha256:'a'.repeat(64),players:selected.flatMap(team=>team.players.map(player=>({...player,team:team.id}))),savedAt:1800000000000};
    return json(metadata?metadata(value,url):value);
  };
  return {calls,service:createQqTemplateImages({env:environment,fetchImpl})};
}
const safeRejection=async(promise,status)=>{await assert.rejects(promise,error=>{assert.ok(error instanceof HttpError);if(status)assert.equal(error.status,status);assert.doesNotMatch(error.message,/fixture-bridge-key|cookie-secret|qq-token|UPSTREAM_SECRET|sensitive/i);return true;});};

test('one and four selected teams download their own pictures; eight teams use only the overview',async()=>{
  for(const count of [1,4,8]){
    const f=fixture(),pictures=await f.service.prepare(input(count));
    assert.deepEqual(pictures.map(item=>item.key),count===8?['overview']:ids.slice(0,count));
    for(const picture of pictures){assert.ok(Buffer.isBuffer(picture.bytes));assert.deepEqual(picture.bytes,png);assert.equal(picture.sha256,sha256);}
    assert.equal(f.calls.length,(count===8?1:count)*2);
    assert.ok(f.calls.every(call=>call.url.searchParams.get('sourceId')==='live:live-event'));
    if(count===4)assert.ok(f.calls.every(call=>call.url.searchParams.get('kind')==='team'&&call.url.searchParams.has('teamId')),'four-team publication must never read an eight-team overview');
    if(count===8)assert.ok(f.calls.every(call=>call.url.searchParams.get('kind')==='overview'&&!call.url.searchParams.has('teamId')));
  }
  const emptyOverview=fixture({metadata:value=>({...value,teamId:''})});assert.equal((await emptyOverview.service.prepare(input(8)))[0].key,'overview');
});

test('only a missing Live metadata image falls back to the exact registration round',async()=>{
  const f=fixture({respond:url=>!url.pathname.endsWith('/file')&&url.searchParams.get('sourceId').startsWith('live:')?new Response('UPSTREAM_SECRET',{status:404}):null});
  assert.equal((await f.service.prepare(input(1)))[0].key,'red');
  assert.deepEqual(f.calls.map(call=>call.url.searchParams.get('sourceId')),['live:live-event','registration:ROUND-signup','registration:ROUND-signup']);
  for(const status of [301,401,403,409,429,500,503]){
    const failed=fixture({respond:()=>new Response('UPSTREAM_SECRET',{status})});
    await safeRejection(failed.service.prepare(input(1)));
    assert.equal(failed.calls.length,1,'non-404 errors must not select an older registration image');
  }
  const missingFile=fixture({respond:url=>url.pathname.endsWith('/file')?new Response('UPSTREAM_SECRET',{status:404}):null});
  await safeRejection(missingFile.service.prepare(input(1)),404);assert.equal(missingFile.calls.length,2,'missing binary data must not fall back');
});

test('roster matching ignores UUID dashes, UUID case and member order but preserves exact player names',async()=>{
  const f=fixture({metadata:value=>({...value,players:value.players.reverse().map(player=>({...player,id:player.id.toUpperCase().replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5')}))})});
  await f.service.prepare(input(4));
  for(const mutate of [value=>{value.players[0].name='Changed_Player';},value=>{value.players[0].name=value.players[0].name.toLowerCase();},value=>{value.players[0].id='f'.repeat(32);},value=>{value.players[0].team='orange';},value=>{value.players.pop();},value=>{value.players.push({id:'f'.repeat(32),name:'Extra_Player',team:'white'});},value=>{value.players.push({...value.players[0]});}]){
    const changed=fixture({metadata:value=>{mutate(value);return value;}});
    await safeRejection(changed.service.prepare(input(1)),409);
    assert.equal(changed.calls.length,1,'stale metadata must fail before binary download');
  }
});

test('wrong source, kind, team, image hash and roster-hash metadata cannot be used',async()=>{
  for(const patch of [{ok:false},{sourceId:'live:another-event'},{kind:'overview'},{teamId:'orange'},{sha256:'invalid'},{rosterSha256:'invalid'},{players:[]},{players:null}]){
    const f=fixture({metadata:value=>({...value,...patch})});await safeRejection(f.service.prepare(input(1)),409);assert.equal(f.calls.length,1);
  }
  const extraWhite=fixture({metadata:value=>({...value,players:[...value.players,{id:'e'.repeat(32),name:'Private_Sub',team:'white'}]})});await safeRejection(extraWhite.service.prepare(input(8)),409);
});

test('valid requests send only a local bridge key and never cookies, player sessions or QQ tokens',async()=>{
  const f=fixture({environment:{...env,COOKIE:'cookie-secret',QQ_BOT_SECRET:'qq-token',SRC_MAIN_ORIGIN:'https://evil.example'}});
  await f.service.prepare(input(1));
  for(const {url,options}of f.calls){
    assert.equal(url.origin,'http://127.0.0.1:5173');assert.equal(options.method,'GET');assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(Object.keys(options.headers).sort(),['Accept','x-src-site-bridge'].sort());assert.equal(options.headers['x-src-site-bridge'],env.SRC_SITE_BRIDGE_KEY);
    assert.doesNotMatch(JSON.stringify(options),/cookie-secret|qq-token/);assert.equal(url.searchParams.has('key'),false);
  }
});

test('configuration rejects missing credentials, foreign hosts, userinfo, non-root URLs and unsupported schemes before fetching',async()=>{
  const bad=[{}, {...env,SRC_SITE_BRIDGE_KEY:''}, {...env,SRC_SITE_BRIDGE_KEY:'secret\nvalue'}, ...['https://evil.example','http://127.0.0.1.evil.example','file:///tmp/main','ftp://localhost','http://user:password@127.0.0.1','http://127.0.0.1/path','http://127.0.0.1/?secret=key','http://127.0.0.1/#fragment'].map(SRC_MAIN_INTERNAL_URL=>({...env,SRC_MAIN_INTERNAL_URL}))];
  for(const environment of bad){const f=fixture({environment});await safeRejection(f.service.prepare(input(1)),503);assert.equal(f.calls.length,0);}
  for(const base of ['http://localhost:5173','http://[::1]:5173','https://127.0.0.1:5173']){const f=fixture({environment:{...env,SRC_MAIN_INTERNAL_URL:base}});await f.service.prepare(input(1));}
});

test('malformed selection, duplicate identities and inconsistent team sizes fail without fetching',async()=>{
  const bad=[{}, {...input(1),roundId:''},{...input(1),eventId:'bad\nevent'},{...input(1),teams:[]},{...input(1),teams:teams(2)},{...input(1),teams:[{id:'white',players:teams(1)[0].players}]}];
  const duplicate=input(4);duplicate.teams[1].id='red';bad.push(duplicate);
  const extra=input(1);extra.teams[0].players.push({id:'f'.repeat(32),name:'Extra_One'},{id:'e'.repeat(32),name:'Extra_Two'});bad.push(extra);
  const shared=input(4);shared.teams[1].players[0].id=shared.teams[0].players[0].id;bad.push(shared);
  const uneven=input(4);uneven.teams[0].players.push({id:'f'.repeat(32),name:'Fourth_Player'});bad.push(uneven);
  const invalidUuid=input(1);invalidUuid.teams[0].players[0].id='not-a-uuid';bad.push(invalidUuid);
  for(const value of bad){const f=fixture();await safeRejection(f.service.prepare(value),400);assert.equal(f.calls.length,0);}
});

test('metadata body, image content type, PNG bytes, dimensions and downloaded hashes are checked',async()=>{
  const brokenPng=Buffer.from(png);brokenPng[0]=0;
  const enormousPng=Buffer.from(png);enormousPng.writeUInt32BE(8193,16);
  for(const bytes of [brokenPng,enormousPng,Buffer.from('not a png'),png.subarray(0,png.length-12)]){
    const f=fixture({metadata:value=>({...value,sha256:digest(bytes)}),respond:url=>url.pathname.endsWith('/file')?image(bytes):null});await safeRejection(f.service.prepare(input(1)),502);
  }
  const differentPng=renderRosterPoster({teams:[{id:'red',players:teams(1)[0].players.map(player=>({...player,name:player.name+'X'}))}]});
  const changed=fixture({respond:url=>url.pathname.endsWith('/file')?image(differentPng):null});await safeRejection(changed.service.prepare(input(1)),409);
  const wrongType=fixture({respond:url=>url.pathname.endsWith('/file')?new Response(png,{headers:{'Content-Type':'text/html'}}):null});await safeRejection(wrongType.service.prepare(input(1)),502);
  for(const value of ['{broken json}',JSON.stringify([])]){const f=fixture({respond:()=>new Response(value,{headers:{'Content-Type':'application/json'}})});await safeRejection(f.service.prepare(input(1)),502);}
});

test('declared and streamed response sizes remain bounded; raw platform and transport errors are sanitized',async()=>{
  for(const header of [false,true]){
    const huge=fixture({respond:()=>new Response('x'.repeat(32769),{headers:{'Content-Type':'application/json',...(header?{'Content-Length':'32769'}:{})}})});await safeRejection(huge.service.prepare(input(1)),502);
    const hugePng=fixture({respond:url=>url.pathname.endsWith('/file')?new Response(Buffer.alloc(5*1024*1024+1),{headers:{'Content-Type':'image/png',...(header?{'Content-Length':String(5*1024*1024+1)}:{})}}):null});await safeRejection(hugePng.service.prepare(input(1)),502);
  }
  for(const error of [Error('UPSTREAM_SECRET cookie-secret'),new HttpError(403,'UPSTREAM_SECRET fixture-bridge-key')]){
    const f=fixture({respond:()=>{throw error;}});await safeRejection(f.service.prepare(input(1)),502);assert.equal(f.calls.length,1);
  }
});

test('a binary revision conflict fails the task without retry or fallback',async()=>{
  const f=fixture({respond:url=>url.pathname.endsWith('/file')?new Response('UPSTREAM_SECRET',{status:409}):null});
  await safeRejection(f.service.prepare(input(1)),409);assert.equal(f.calls.length,2);assert.equal(f.calls[1].url.searchParams.get('sha256'),sha256);
});

test('a hung transport times out in eight seconds without exposing configuration',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let signal;
  const service=createQqTemplateImages({env,fetchImpl:(url,options)=>{signal=options.signal;return new Promise(()=>{});}});
  const result=safeRejection(service.prepare(input(1)),504);
  t.mock.timers.tick(8000);await result;assert.equal(signal.aborted,true);
});
