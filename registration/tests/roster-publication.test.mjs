import test from 'node:test';
import assert from 'node:assert/strict';
import {createRosterPublication} from '../lib/roster-publication.mjs';

const revision='a'.repeat(64);
function fixture(options={}) {
  const calls=[];
  const service=createRosterPublication({get(id){if(!['one','two'].includes(id))throw Object.assign(Error('届次不存在'),{status:404});return {id};}}, {
    getLink:id=>id==='one'?{source_id:'shared-event'}:null,
    env:{SRC_LIVE_INTERNAL_URL:'http://127.0.0.1:8787',SRC_SITE_BRIDGE_KEY:'test-only'},
    request:async(base,route,body)=>{calls.push({base,route,body});return {ok:true,eventId:'linked-live',revision,teams:[]};},
    ...options,
  });
  return {service,calls};
}

test('signup controls the same Live publication state using the trusted selected round reference',async()=>{
  const {service,calls}=fixture();
  assert.equal((await service.read('one')).eventId,'linked-live');
  assert.equal(calls[0].route,'/api/internal/site-roster-publication?sourceId=shared-event');
  await service.read('two');assert.equal(calls[1].route,'/api/internal/site-roster-publication?roundId=two');
  const input={revision,batchSize:4,teamIds:['red','orange','yellow','green']};
  await service.publish('one',input);
  assert.deepEqual(calls[2],{base:'http://127.0.0.1:8787',route:'/api/internal/site-roster-publication',body:{sourceId:'shared-event',...input}});
  await assert.rejects(service.publish('one',{...input,sourceId:'other-event'}),/未知字段/);
});

test('publication forwarding refuses stale shape, invalid batch sizes, duplicates and cross-round overrides',async()=>{
  const {service,calls}=fixture();
  for(const input of [null,[],{}, {revision,batchSize:2},{revision:'old',batchSize:1},{revision,batchSize:4,teamIds:['red']},{revision,batchSize:4,teamIds:['red','red','red','red']},{revision,batchSize:1,teamIds:['white']},{revision,batchSize:1,roundId:'two'}]) await assert.rejects(service.publish('one',input));
  await assert.rejects(service.read('missing'),/届次不存在/);assert.equal(calls.length,0);
  for(const batchSize of [1,4,8])await service.publish('one',{revision,batchSize});
  assert.equal(calls.length,3);
});

test('unlinked or unavailable services never publish elsewhere and preserve Live conflicts',async()=>{
  const removed=fixture({getLink:()=>({missing:1,source_id:'old'})});await assert.rejects(removed.service.read('one'),/已移除/);assert.equal(removed.calls.length,0);
  for(const url of ['', 'https://remote.example', 'http://user:password@127.0.0.1:8787']) {
    const f=fixture({env:{SRC_LIVE_INTERNAL_URL:url,SRC_SITE_BRIDGE_KEY:'test-only'}});
    await assert.rejects(f.service.publish('one',{revision,batchSize:1}));assert.equal(f.calls.length,0);
  }
  const conflict=fixture({request:async()=>{throw Object.assign(Error('分队已变化，请刷新'),{status:409});}});
  await assert.rejects(conflict.service.publish('one',{revision,batchSize:1}),error=>error.status===409);
});
