import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createRosterHistory} from '../lib/roster-history.mjs';

const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const env={SRC_LIVE_INTERNAL_URL:'http://127.0.0.1:8787',SRC_SITE_BRIDGE_KEY:'synthetic-test-key'};
function fixture(){
  const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE submissions(id TEXT,round_id TEXT,player TEXT,player_uuid TEXT,is_debug INTEGER);CREATE TABLE players(uuid TEXT,name TEXT);');
  const add=(id,name,uuid=A,round='round',debug=0)=>db.prepare('INSERT INTO submissions VALUES(?,?,?,?,?)').run(id,round,name,uuid,debug);
  const rounds={get:id=>{assert.equal(id,'round');return{id};},form:()=>({settings:{events:[{date:'2030-05-01T19:30'}]}})};
  return{db,add,rounds};
}
const reply=query=>({available:true,metric:'average-event-personal-total',unit:'分/届',teamSize:4,linkedEventId:'live',bySubmissionId:Object.fromEntries(JSON.parse(query.searchParams.get('players')).map(row=>[row.key,{average:30,eventCount:1,gameCount:8,totalScore:30,partialEventCount:0,events:[],match:'uuid'}]))});

test('history bridge constructs identity from formal submissions, trusted aliases and linked round, with Beijing cutoff',async()=>{
  const f=fixture();try{
    f.add('current','New_A');f.add('old','Former_A',A,'old-round');f.add('debug','Debug_Player',A,'round',1);f.db.prepare('INSERT INTO players VALUES(?,?)').run(A,'New_A');
    const before=f.db.prepare('SELECT * FROM submissions').all();let called;
    const service=createRosterHistory(f.db,f.rounds,{env,getLink:()=>({source_id:'source'}),clock:()=>Date.parse('2031-01-01'),request:async(base,route,body)=>{assert.equal(body,undefined);assert.equal(base,env.SRC_LIVE_INTERNAL_URL);called=new URL(route,base);return reply(called);}});
    const result=await service.read('round'),identities=JSON.parse(called.searchParams.get('players'));
    assert.equal(called.pathname,'/api/internal/site-roster-history');assert.equal(called.searchParams.get('sourceId'),'source');assert.equal(called.searchParams.get('roundId'),null);
    assert.equal(Number(called.searchParams.get('before')),Date.parse('2030-05-01T11:30Z'));
    assert.deepEqual(identities,[{key:'current',uuid:A.replaceAll('-',''),name:'New_A',aliases:['Former_A']}]);assert.equal(result.bySubmissionId.current.average,30);
    assert.deepEqual(f.db.prepare('SELECT * FROM submissions').all(),before);assert.ok(!routeSensitive(called.href));
  }finally{f.db.close();}
});
function routeSensitive(value){return /email|password|answers|token_hash/.test(value);}

test('same-name UUID conflicts never become aliases and unknown name-only players remain unbound',async()=>{
  const f=fixture();try{
    f.add('current','Current_A');f.add('old-a','Taken_Name',A,'past-a');f.add('old-b','Taken_Name',B,'past-b');f.add('unknown','Unregistered',null);
    let rows;const service=createRosterHistory(f.db,f.rounds,{env,request:async(base,route)=>{const query=new URL(route,base);rows=JSON.parse(query.searchParams.get('players'));return reply(query);}});
    await service.read('round');assert.deepEqual(rows.find(row=>row.key==='current').aliases,[]);assert.equal(rows.find(row=>row.key==='unknown').uuid,null);
  }finally{f.db.close();}
});

test('bridge batches identity queries rather than truncating larger rosters',async()=>{
  const f=fixture();try{
    for(let i=0;i<65;i++)f.add('submission-'+String(i).padStart(2,'0'),'Player_'+i,A);
    const lengths=[];const service=createRosterHistory(f.db,f.rounds,{env,request:async(base,route)=>{const query=new URL(route,base);lengths.push(JSON.parse(query.searchParams.get('players')).length);return reply(query);}});
    const result=await service.read('round');assert.ok(lengths.length>1);assert.ok(lengths.every(length=>length>0&&length<=32));assert.equal(lengths.reduce((sum,length)=>sum+length,0),65);assert.equal(Object.keys(result.bySubmissionId).length,65);
  }finally{f.db.close();}
});

test('trusted alias lists are transported in bounded URLs rather than exceeding HTTP header limits',async()=>{
  const f=fixture();try{
    for(let i=0;i<32;i++){
      const id=String(i).padStart(32,'0');f.add('current-'+i,'Current_'+i,id);
      for(let n=0;n<8;n++)f.add('old-'+i+'-'+n,`Historical_${i}_${n}`,id,'older-round');
    }
    const sizes=[];const service=createRosterHistory(f.db,f.rounds,{env,request:async(base,route)=>{sizes.push(route.length);return reply(new URL(route,base));}});
    const result=await service.read('round');assert.equal(Object.keys(result.bySubmissionId).length,32);assert.ok(sizes.length>1);assert.ok(sizes.every(size=>size<7100));
  }finally{f.db.close();}
});

test('unconfigured/external links and malformed remote histories fail explicitly rather than fabricating zero',async()=>{
  const f=fixture();try{
    f.add('current','Player_A');
    await assert.rejects(createRosterHistory(f.db,f.rounds,{env:{}}).read('round'),{status:503});
    await assert.rejects(createRosterHistory(f.db,f.rounds,{env:{...env,SRC_LIVE_INTERNAL_URL:'https://remote.example'}}).read('round'),{status:503});
    await assert.rejects(createRosterHistory(f.db,f.rounds,{env,request:async()=>({available:true,metric:'average-event-personal-total',teamSize:4,bySubmissionId:{}})}).read('round'),{status:503});
    await assert.rejects(createRosterHistory(f.db,f.rounds,{env,getLink:()=>({missing:true})}).read('round'),{status:409});
  }finally{f.db.close();}
});

test('empty rosters still retrieve only real linked capacity without inventing players',async()=>{
  const f=fixture();try{
    const service=createRosterHistory(f.db,f.rounds,{env,request:async(base,route)=>reply(new URL(route,base))});
    const result=await service.read('round');assert.equal(result.teamSize,4);assert.deepEqual(result.bySubmissionId,{});
  }finally{f.db.close();}
});
