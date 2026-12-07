import {test} from 'node:test';
import assert from 'node:assert/strict';
import {votingStageTitle,remoteSeconds,scheduledStart} from '../public/mc-stage.js';
test('Decision Dome renders the actual MC stage during preparation, introduction, voting and transfer',()=>{
  for(const label of ['准备投票','游戏介绍','游戏投票','即将传送至游戏'])
    assert.equal(votingStageTitle({authority:'minecraft',phase:'voting',remoteClock:{label}}),label);
  assert.equal(votingStageTitle({phase:'voting'}),'游戏投票');
  assert.equal(votingStageTitle({authority:'minecraft',remoteClock:{label:''}}),'游戏投票');
  assert.equal(votingStageTitle({authority:'manual',remoteClock:{label:'ignored'}}),'游戏投票');
});
test('MC clock counts between packets, freezes on pause and stops extrapolating after disconnect',()=>{
  const t={remoteClock:{seconds:30,receivedAt:10000,running:true}};
  assert.equal(remoteSeconds(t,10000),30);assert.equal(remoteSeconds(t,11000),29);assert.equal(remoteSeconds(t,12000),28);
  assert.equal(remoteSeconds(t,50000),20);
  assert.equal(remoteSeconds({...t,pause:{}},12000),30);
  assert.equal(remoteSeconds({remoteClock:{...t.remoteClock,running:false}},12000),30);
  assert.equal(remoteSeconds({remoteClock:{...t.remoteClock,seconds:1}},12000),0);
  assert.equal(remoteSeconds(t,9000),30);
});
test('Scheduled start counts to zero, waits indefinitely, and yields only to actual competition progress',()=>{
  const at=Date.parse('2026-09-29T02:00:00+08:00');
  const event={scheduledAt:new Date(at).toISOString(),status:'upcoming',tournament:{phase:'setup',rounds:[]}};
  const before=structuredClone(event);
  assert.equal(scheduledStart(event,at-3661000).text,'00:01:01:01');
  assert.equal(scheduledStart(event,at-90061000).text,'01:01:01:01');
  assert.equal(scheduledStart(event,at-1).text,'00:00:00:01');
  assert.equal(scheduledStart(event,at).text,'等待开始');
  assert.equal(scheduledStart(event,at+86400000).text,'等待开始');
  assert.equal(scheduledStart({...event,scheduledAt:null},at).text,'等待开始');
  assert.equal(scheduledStart({...event,scheduledAt:'invalid'},at).text,'等待开始');
  for(const phase of ['voting','playing','between','final','finished','archived'])
    assert.equal(scheduledStart({...event,tournament:{phase,rounds:[]}},at-10000),null);
  assert.deepEqual(event,before,'clock never starts a game or changes event state');
});
