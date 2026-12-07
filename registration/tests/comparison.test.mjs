import {test} from 'node:test';
import assert from 'node:assert/strict';
import {comparisonColumns,comparisonValue,sortComparisonRows} from '../public/comparison-data.js';
const questions=[{id:'mc_username',title:'账号',type:'text',section:'basic',enabled:true},{id:'pvp',title:'PVP',type:'rating',section:'skills',enabled:true},{id:'off',title:'已停用题',type:'text',section:'skills',enabled:false}];
const old={id:'past',title:'过去的题目',type:'checkbox'};
const columns=comparisonColumns(questions,[[old,questions[1],questions[2]]]);
const row=(id,value)=>({id,player:id,answers:value==null?{}:{pvp:value},createdAt:'2026-09-28T00:00:00Z',rosterRole:'member',team:'红队'});
test('comparison columns preserve historical questions while keeping player identity only once',()=>{
  assert.equal(columns.filter(c=>c.id==='player').length,1);assert.ok(!columns.some(c=>c.id==='q:mc_username'));
  assert.equal(columns.find(c=>c.id==='q:past').historical,true);assert.equal(columns.find(c=>c.id==='q:off').historical,true);
  assert.equal(columns.filter(c=>c.id==='q:pvp').length,1);
});
test('comparison sorts numeric ratings globally, retains zero and always places absent answers last',()=>{
  const rows=[row('B',10),row('C',null),row('A',2),row('D',0)];
  assert.deepEqual(sortComparisonRows(rows,columns,'q:pvp','asc').map(r=>r.id),['D','A','B','C']);
  assert.deepEqual(sortComparisonRows(rows,columns,'q:pvp','desc').map(r=>r.id),['B','A','D','C']);
  assert.deepEqual(rows.map(r=>r.id),['B','C','A','D']);
});
test('comparison values expose draft teams and show Beijing timestamps without losing multiline answers',()=>{
  const r={...row('Player_A',0),notes:'第一行\n第二行',answers:{pvp:0,past:['A','B']}};
  assert.equal(comparisonValue(r,columns.find(c=>c.id==='role')),'参赛成员');
  assert.equal(comparisonValue(r,columns.find(c=>c.id==='team')),'红队');
  assert.equal(comparisonValue(r,columns.find(c=>c.id==='createdAt')),'2026-09-28 08:00:00');
  assert.deepEqual(comparisonValue(r,columns.find(c=>c.id==='q:past')),['A','B']);
  assert.equal(comparisonValue(r,columns.find(c=>c.id==='notes')),'第一行\n第二行');
});
