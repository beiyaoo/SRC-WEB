import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {buildRosterSelfRatings,createRosterSelfRatings} from '../lib/roster-self-ratings.mjs';
import {createRosterInsights} from '../lib/roster-insights.mjs';

const question=(id,extra={})=>({id,type:'rating',section:'skills',enabled:true,...extra});
const form=()=>['pvp','parkour','strategy'].map(id=>question(id));
const row=(id='a',answers={pvp:0,parkour:7,strategy:8},snapshot=form(),extra={})=>({id,round_id:'current',is_debug:0,answers,snapshot,...extra});
const view=submissions=>buildRosterSelfRatings({roundId:'current',submissions}).bySubmissionId;
const absent={pvp:null,parkour:null,strategy:null};

test('self ratings project only the current nondebug submission and preserve real zero',()=>{
  const result=view([row(),row('other',undefined,undefined,{round_id:'past'}),row('debug',undefined,undefined,{is_debug:1})]);
  assert.deepEqual(result,{a:{pvp:0,parkour:7,strategy:8}});
  assert.deepEqual(view([row('saved',JSON.stringify({pvp:10,parkour:0,strategy:4}),JSON.stringify(form()))]),{saved:{pvp:10,parkour:0,strategy:4}});
});

test('hidden, disabled and jumped-over ratings cannot revive stale saved answers',()=>{
  const gate={id:'gate',section:'basic',type:'radio',enabled:true,options:['include','skip']};
  const hidden=[gate,...form().map(q=>({...q,showWhen:{questionId:'gate',operator:'equals',value:'include'}}))];
  const disabled=form().map(q=>({...q,enabled:false}));
  const skipped=[{...gate,jumps:[{value:'skip',targetId:'__submit__'}]},...form()];
  const jumped=[{...gate,jumps:[{value:'skip',targetId:'agreement'}]},...form(),{id:'agreement',type:'text',section:'confirm',enabled:true}];
  for(const snapshot of [hidden,disabled,skipped,jumped])assert.deepEqual(view([row('a',{gate:'skip',pvp:1,parkour:2,strategy:3},snapshot)]).a,absent);
  assert.deepEqual(view([row('a',{gate:'include',pvp:0,parkour:7,strategy:8},hidden)]).a,{pvp:0,parkour:7,strategy:8});
});

test('old and malformed snapshots do not fall back to a newer questionnaire or similarly named fields',()=>{
  for(const snapshot of [null,undefined,{},'{bad json}',[],[null],form().map(q=>({...q,type:'text'}))]){
    assert.deepEqual(view([row('a',{pvp:9,parkour:9,strategy:9},undefined,{snapshot})]).a,absent);
  }
  const renamed=[question('other_pvp'),question('parkour'),question('strategy')];
  assert.deepEqual(view([row('a',{pvp:9,other_pvp:10,parkour:7,strategy:8},renamed)]).a,{pvp:null,parkour:7,strategy:8});
  assert.deepEqual(view([row('a',{pvp:9,parkour:7,strategy:8},[...form(),question('pvp')])]).a,{pvp:null,parkour:7,strategy:8});
});

test('only integer self-reported values from zero through ten are displayed; missing is not zero',()=>{
  for(const value of [-1,11,3.5,'0','7',null,NaN,Infinity,true,[],{}])assert.deepEqual(view([row('a',{pvp:value,parkour:value,strategy:value})]).a,absent);
  for(const answers of [null,undefined,[],{},'{invalid json}'])assert.deepEqual(view([row('a',undefined,undefined,{answers})]).a,absent);
  assert.deepEqual(view([row('a',{pvp:0})]).a,{pvp:0,parkour:null,strategy:null});
});

test('the projection contains only ratings and safely keys submission IDs without leaking questionnaire text',()=>{
  const result=view([row('__proto__',{pvp:0,parkour:7,strategy:8,contact_email:'private@example.com',message:'private note'})]);
  assert.deepEqual(Object.keys(result),['__proto__']);
  assert.deepEqual(result.__proto__,{pvp:0,parkour:7,strategy:8});
  assert.equal(Object.getPrototypeOf(result),Object.prototype);
  assert.ok(!JSON.stringify(result).includes('private'));
});

function database(){
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE submissions(id TEXT,round_id TEXT,is_debug INTEGER,answers TEXT,snapshot TEXT);CREATE TABLE round_rosters(round_id TEXT,version INTEGER);');
  db.prepare('INSERT INTO submissions VALUES(?,?,?,?,?)').run('a','current',0,JSON.stringify({pvp:0,parkour:7,strategy:8}),JSON.stringify(form()));
  db.prepare('INSERT INTO submissions VALUES(?,?,?,?,?)').run('past','past',0,JSON.stringify({pvp:10}),JSON.stringify(form()));
  db.prepare('INSERT INTO submissions VALUES(?,?,?,?,?)').run('debug','current',1,JSON.stringify({pvp:10}),JSON.stringify(form()));
  db.prepare('INSERT INTO round_rosters VALUES(?,?)').run('current',5);
  const rounds={get:id=>{if(id!=='current')throw Object.assign(Error('round missing'),{status:404});return {id};}};
  return {db,rounds};
}

test('the database service scopes its SELECT to this round and works under query-only enforcement',t=>{
  const {db,rounds}=database();t.after(()=>db.close());
  const service=createRosterSelfRatings(db,rounds),before=db.prepare('SELECT total_changes() AS value').get().value;
  db.exec('PRAGMA query_only=ON');
  assert.deepEqual(service.view('current'),{bySubmissionId:{a:{pvp:0,parkour:7,strategy:8}}});
  assert.deepEqual(service.view('current'),{bySubmissionId:{a:{pvp:0,parkour:7,strategy:8}}});
  assert.equal(db.prepare('SELECT total_changes() AS value').get().value,before);
  assert.throws(()=>service.view('past'),{status:404});
});

test('private roster insights retain self ratings when history is unavailable and allow service injection',async t=>{
  const {db,rounds}=database();t.after(()=>db.close());db.exec('PRAGMA query_only=ON');
  const history={read:async()=>{throw Error('private transport details');}},preferences={view:()=>({mutualGroups:[]})};
  const service=createRosterInsights(db,rounds,{history,preferences,clock:()=>123});
  const result=await service.view('current');
  assert.equal(result.history.available,false);assert.equal(result.rosterVersion,5);assert.equal(result.generatedAt,123);
  assert.deepEqual(result.selfRatings,{bySubmissionId:{a:{pvp:0,parkour:7,strategy:8}}});
  assert.ok(!JSON.stringify(result).includes('private transport details'));
  const injected=createRosterInsights(db,rounds,{history,preferences,selfRatings:{view:roundId=>({bySubmissionId:{[roundId]:absent}})}});
  assert.deepEqual((await injected.view('current')).selfRatings,{bySubmissionId:{current:absent}});
});
