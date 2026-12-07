import test from 'node:test';
import assert from 'node:assert/strict';
import {suggestBalancedRoster,validateSuggestion,assignmentConflicts,rosterStrengthSummary} from '../public/roster-balance.js';
const member=(id,team='',extra={})=>({id,player:id,role:'member',team,...extra});
const input=extra=>({items:['A','B','C','D'].map(id=>member(id)),teams:['红队','蓝队'],teamSize:2,scores:{A:100,B:80,C:20,D:0},groups:[],...extra});
test('balances strength, preserves real zero and returns deterministic full-capacity teams',()=>{
  const data=input(),a=suggestBalancedRoster(data),b=suggestBalancedRoster(data);
  assert.equal(a.ok,true);assert.deepEqual(a,b);assert.deepEqual(a.teams.map(team=>team.count),[2,2]);
  assert.deepEqual(a.teams.map(team=>team.knownTotal),[100,100]);assert.equal(a.newPlayerCount,0);assert.equal(a.teams.reduce((sum,team)=>sum+team.newPlayerCount,0),0);
  assert.equal(validateSuggestion(a,data),null);
});
test('missing history only marks new players while a real zero remains a known score',()=>{
  const plan=suggestBalancedRoster(input({scores:{A:100,B:0}}));
  assert.equal(plan.hasHistory,true);assert.equal(plan.newPlayerCount,2);assert.equal(plan.teams.reduce((sum,team)=>sum+team.knownCount,0),2);
  assert.deepEqual(plan.teams.map(team=>team.newPlayerCount),[1,1]);assert.equal(plan.teams.reduce((sum,team)=>sum+team.knownTotal,0),100);
  assert.ok(Object.keys(plan).every(key=>!/estimat/i.test(key)));assert.ok(plan.teams.every(team=>Object.keys(team).sort().join(',')==='count,knownCount,knownTotal,name,newPlayerCount,players'));
  assert.match(plan.warnings.join(''),/不计入已知历史合计/);assert.match(plan.warnings.join(''),/不代表其历史得分为 0/);assert.match(plan.warnings.join(''),/不使用自评分换算成绩/);
});
test('all unknown history produces only a headcount/constraint suggestion, never fake scores',()=>{
  const plan=suggestBalancedRoster(input({scores:{},items:['A','B','C','D'].map(id=>member(id,'',{selfRating:10}))}));assert.equal(plan.ok,true);assert.equal(plan.hasHistory,false);assert.equal(plan.newPlayerCount,4);
  assert.ok(plan.teams.every(team=>team.knownTotal===0&&team.knownCount===0&&team.newPlayerCount===2));assert.match(plan.warnings[0],/不代表实力已平衡/);
});
test('headcounts and new-player distribution take priority over known-score balance',()=>{
  const data=input({items:['A','B','C','D','E','F'].map(id=>member(id)),teamSize:3,scores:{A:50,B:30,C:10,D:10}});
  const plan=suggestBalancedRoster(data);assert.equal(plan.ok,true);assert.deepEqual(plan.teams.map(team=>team.count),[3,3]);
  assert.deepEqual(plan.teams.map(team=>team.newPlayerCount),[1,1]);assert.deepEqual(plan.teams.map(team=>team.knownTotal).sort((a,b)=>a-b),[40,60]);
  assert.equal(validateSuggestion(plan,data),null);
});
test('large-roster greedy placement also spreads new players without creating scores',()=>{
  const items=Array.from({length:113},(_,i)=>member('P'+String(i).padStart(3,'0'))),teams=Array.from({length:6},(_,i)=>'队伍'+i);
  const scores=Object.fromEntries(items.slice(0,60).map((row,i)=>[row.id,100+i]));
  const data=input({items,teams,teamSize:20,scores}),plan=suggestBalancedRoster(data);assert.equal(plan.ok,true);assert.deepEqual(plan,suggestBalancedRoster(data));
  const counts=plan.teams.map(team=>team.count),newCounts=plan.teams.map(team=>team.newPlayerCount);
  assert.equal(Math.max(...counts)-Math.min(...counts),1);assert.equal(Math.max(...newCounts)-Math.min(...newCounts),1);
  assert.equal(plan.newPlayerCount,53);assert.equal(plan.teams.reduce((sum,team)=>sum+team.knownTotal,0),Object.values(scores).reduce((sum,value)=>sum+value,0));
  assert.equal(validateSuggestion(plan,data),null);
});
test('mutual graph components remain indivisible, including overlapping edges',()=>{
  const data=input({items:['A','B','C','D','E','F'].map(id=>member(id)),teamSize:3,groups:[{submissionIds:['A','B']},{submissionIds:['B','C']}]});
  const plan=suggestBalancedRoster(data);assert.equal(plan.ok,true);const map=new Map(plan.items.map(row=>[row.id,row.team]));assert.equal(map.get('A'),map.get('B'));assert.equal(map.get('B'),map.get('C'));
});
test('does not silently add substitutes or split an excluded teammate',()=>{
  const data=input({items:[member('A'),member('B'),member('C'),member('D','',{role:'substitute'})],groups:[{submissionIds:['A','D']}]});
  const plan=suggestBalancedRoster(data);assert.equal(plan.ok,false);assert.match(plan.errors.join(''),/未全部纳入/);
});
test('pending players require explicit inclusion',()=>{
  const data=input({items:[member('A'),member('B'),member('C','',{role:'pending'}),member('D','',{role:'pending'})]});
  assert.equal(suggestBalancedRoster(data).items.length,2);assert.equal(suggestBalancedRoster({...data,includePending:true}).items.length,4);
});
test('all offered members stay in their current teams and a group can follow the fixed player',()=>{
  const data=input({items:[member('A','红队',{offer:{kind:'invite',state:'sent'}}),member('B','蓝队'),member('C','蓝队',{offer:{kind:'direct',state:'confirmed'}}),member('D','红队')],scores:{A:100,C:20},groups:[{submissionIds:['A','B']}]});
  const plan=suggestBalancedRoster(data);assert.equal(plan.ok,true);assert.equal(plan.items.find(row=>row.id==='A').team,'红队');assert.equal(plan.items.find(row=>row.id==='B').team,'红队');assert.equal(plan.items.find(row=>row.id==='C').team,'蓝队');
  assert.deepEqual(plan.teams.map(team=>team.newPlayerCount),[1,1]);assert.equal(validateSuggestion(plan,data),null);
});
test('reports oversized groups, fixed group conflicts and full capacity conflicts without partial plans',()=>{
  assert.match(suggestBalancedRoster(input({teamSize:1,groups:[{submissionIds:['A','B']}]})).errors.join(''),/超过/);
  const plan=suggestBalancedRoster(input({items:[member('A','红队',{offer:{}}),member('B','蓝队',{offer:{}})],groups:[{submissionIds:['A','B']}]}));assert.equal(plan.ok,false);assert.match(plan.errors.join(''),/分属不同队伍/);
  assert.equal(suggestBalancedRoster(input({teamSize:1})).ok,false);
});
test('rejects stale or tampered imports, including dropped, duplicate, unknown and moved fixed players',()=>{
  const data=input({items:[member('A','红队',{offer:{}}),member('B'),member('C'),member('D')]});const plan=suggestBalancedRoster(data);
  assert.match(validateSuggestion(plan,{...data,items:data.items.map(row=>row.id==='B'?{...row,team:'蓝队'}:row)}),/已变化/);
  assert.ok(validateSuggestion({...plan,items:plan.items.slice(1)},data));
  assert.ok(validateSuggestion({...plan,items:plan.items.map((row,i)=>i===0?{...row,team:'不存在'}:row)},data));
  assert.ok(validateSuggestion({...plan,items:plan.items.map(row=>row.id==='A'?{...row,team:'蓝队'}:row)},data));
});
test('manual team conflicts are visible without prohibiting manual assignment',()=>{
  const groups=[{id:'g',submissionIds:['A','B']}];assert.equal(assignmentConflicts([member('A','红队'),member('B','红队')],groups).length,0);
  assert.match(assignmentConflicts([member('A','红队'),member('B','蓝队')],groups)[0].message,/不同队伍/);
  assert.match(assignmentConflicts([member('A','红队'),member('B','',{role:'pending'})],groups)[0].message,/尚未全部/);
});

test('current-team strength sums only known history and labels missing members as new, including empty teams',()=>{
  const items=[member('A','绿队'),member('B','绿队'),member('C','绿队'),member('D','红队'),member('E','红队')];
  const summary=rosterStrengthSummary(items,['绿队','红队','蓝队'],{A:1200,D:1500,E:1800});
  assert.equal(summary.hasHistory,true);assert.equal(summary.count,5);
  assert.deepEqual(summary.teams,[
    {name:'绿队',count:3,knownCount:1,newPlayerCount:2,knownTotal:1200},
    {name:'红队',count:2,knownCount:2,newPlayerCount:0,knownTotal:3300},
    {name:'蓝队',count:0,knownCount:0,newPlayerCount:0,knownTotal:0}
  ]);
  assert.equal(summary.spread,3300);assert.deepEqual(Object.keys(summary).sort(),['count','hasHistory','spread','teams']);
});

test('current-team strength keeps true zero, excludes invalid scores and nonparticipants, and never invents all-unknown totals',()=>{
  const included=['zero','missing','nan','infinity','negative','text','null'];
  const items=[...included.map(id=>member(id,'绿队')),member('debug','绿队',{isDebug:true}),member('sub','绿队',{role:'substitute'}),member('pending','绿队',{role:'pending'}),member('rejected','绿队',{role:'rejected'}),member('unassigned'),member('other','不存在')];
  const scores={zero:0,nan:NaN,infinity:Infinity,negative:-10,text:'1500',null:null,debug:9999,sub:9999,pending:9999,rejected:9999,unassigned:9999,other:9999};
  const summary=rosterStrengthSummary(items,['绿队','蓝队'],scores);
  assert.equal(summary.count,7);assert.equal(summary.hasHistory,true);
  assert.deepEqual(summary.teams[0],{name:'绿队',count:7,knownCount:1,newPlayerCount:6,knownTotal:0});
  assert.equal(summary.spread,0);
  const unknown=rosterStrengthSummary(items,['绿队','蓝队'],{...scores,zero:undefined});
  assert.equal(unknown.hasHistory,false);assert.equal(unknown.spread,null);
  assert.deepEqual(unknown.teams[0],{name:'绿队',count:7,knownCount:0,newPlayerCount:7,knownTotal:0});
  assert.deepEqual(unknown.teams[1],{name:'蓝队',count:0,knownCount:0,newPlayerCount:0,knownTotal:0});
});
