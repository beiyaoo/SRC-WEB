import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import {createManualResultHttpFixture} from './manual-result-http-fixture.mjs';

test('real admin HTTP corrections update public SSE chart policy, persist after process restart and keep game writes locked',{timeout:30000},async t=>{
  const fixture=await createManualResultHttpFixture();t.after(()=>fixture.dispose());
  const resultPath='/api/v1/admin/events/'+fixture.info.eventId+'/result';
  async function request(route,{method='GET',body,admin=false,ingest=false,status=200}={}){
    const response=await fetch(fixture.origin+route,{method,headers:{...(admin?{Authorization:'Bearer '+fixture.adminKey}:ingest?{Authorization:'Bearer '+fixture.apiKey}:{}),...(body?{'Content-Type':'application/json',Origin:fixture.origin}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(5000)});
    const value=await response.json();assert.equal(response.status,status,JSON.stringify(value));return value;
  }
  await request(resultPath,{status:401});
  await request(resultPath,{method:'PATCH',body:{},status:401});
  const baseline=await request('/api/v1/leaderboard?eventId='+fixture.info.eventId+'&limit=100');
  const initialState=await request(resultPath,{admin:true}),finishedAt=fixture.info.finishedAt;
  const teams=initialState.teams,frames=[],controller=new AbortController();
  const response=await fetch(fixture.origin+'/api/v1/stream?eventId='+fixture.info.eventId,{signal:controller.signal}),reader=response.body.getReader();
  t.after(()=>controller.abort());
  let text='';const decoder=new TextDecoder();
  const reading=(async()=>{try{while(true){const part=await reader.read();if(part.done)break;text+=decoder.decode(part.value,{stream:true});let end;while((end=text.indexOf('\n\n'))!==-1){const frame=text.slice(0,end);text=text.slice(end+2);const raw=/^data: (.+)$/m.exec(frame);if(raw)frames.push({type:/^event: (.+)$/m.exec(frame)?.[1],data:JSON.parse(raw[1])});}}}catch{}finally{reader.releaseLock();}})();
  async function broadcast(revision){const expires=Date.now()+3000;while(Date.now()<expires){const frame=frames.find(item=>item.data.event?.tournament?.manualResult?.revision===revision);if(frame)return frame;await new Promise(resolve=>setTimeout(resolve,10));}assert.fail('No committed SSE result broadcast');}
  let state=initialState;
  for(const [index,reasonType]of ['normal','custom','system-fault','normal'].entries()){
    const previous=state,winner=index<2?teams[0]:teams[1],reason='Private HTTP result correction '+index;
    const payload={action:'champion',confirmName:state.name,revision:state.revision,winner,reason,endReasonType:reasonType};
    const saved=await request(resultPath,{method:'PATCH',admin:true,body:payload}),frame=await broadcast(saved.event.tournament.manualResult.revision);
    assert.equal(frame.data.event.tournament.manualResult.reasonType,reasonType);assert.equal(frame.data.event.tournament.manualResult.hideScoreHistory,reasonType!=='normal');assert.equal(JSON.stringify(frame).includes(reason),false);
    state=await request(resultPath,{admin:true});assert.equal(state.reasonType,reasonType);assert.equal(state.winner,winner);
    const publicView=await request('/api/v1/leaderboard?eventId='+fixture.info.eventId+'&limit=100');
    assert.deepEqual(publicView.players,baseline.players);assert.deepEqual(publicView.teamScores,baseline.teamScores);
    assert.deepEqual(publicView.event.tournament.rounds,baseline.event.tournament.rounds);assert.deepEqual(publicView.event.tournament.final.goals,baseline.event.tournament.final.goals);
    assert.equal(publicView.event.tournament.final.finishedAt,finishedAt);assert.equal(publicView.event.status,'ended');assert.equal(JSON.stringify(publicView).includes(reason),false);
    await request(resultPath,{method:'PATCH',admin:true,body:{...payload,revision:previous.revision},status:409});
    await request('/api/v2/sync',{method:'POST',ingest:true,body:{eventId:fixture.info.eventId,serverId:'result-fixture-mc',runId:'result-fixture-run',schemaVersion:1,sequence:index+1,resetGeneration:1,resetReason:'hc-reset-total-all',phase:'setup',rounds:[],clockRunning:false,remainingSeconds:0},status:409});
  }
  controller.abort();await reading;
  await fixture.restart();
  const persisted=await request(resultPath,{admin:true});assert.equal(persisted.reasonType,'normal');assert.equal(persisted.winner,teams[1]);assert.equal(persisted.hideScoreHistory,false);
  const publicView=await request('/api/v1/leaderboard?eventId='+fixture.info.eventId+'&limit=100');assert.equal(publicView.event.tournament.final.finishedAt,finishedAt);
  const db=new DatabaseSync(path.join(fixture.directory,'live.sqlite'),{readOnly:true});
  try{
    const records=db.prepare("SELECT payload FROM documents WHERE key LIKE 'manual-results/%'").all().map(row=>JSON.parse(row.payload));
    assert.equal(records.length,5);assert.equal(records.filter(record=>record.reason.startsWith('Private HTTP result correction')).length,4);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM sync_receipts').get().n,0);
  }finally{db.close();}
});
