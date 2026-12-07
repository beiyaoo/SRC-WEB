import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rosterScoreHistory,createRosterHistoryRoutes} from '../server/roster-history.js';
import {FORMAT,FINAL} from '../public/catalog.js';

const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const now=Date.parse('2030-06-01T00:00Z'),before=Date.parse('2030-05-01T00:00Z');
const player=(id=A,name='Player_A',score=999999)=>({id,name,score,team:'红色杀手兔'});
function store(id,{at='2029-01-01T00:00Z',players=[player()],scores=[10,20],event={},tournament={}}={}){
  return {event:{id,name:id,format:FORMAT,published:true,status:'ended',scheduledAt:at,totalRounds:2,...event,tournament:{phase:'finished',rounds:scores.map((value,index)=>({gameId:['bunny-run','rail-race'][index],number:index+1,complete:true,completedAt:Date.parse(at)+1000,multiplier:3,scores:value===null?{}:{[players[0]?.id||A]:value},teamScores:{'红色杀手兔':{rawScore:900000,score:2700000}}})),...tournament}},players:new Map(players.map(row=>[row.id,row]))};
}
const current=()=>store('current',{at:'2030-05-01T00:00Z',event:{siteLink:{sourceId:'source',registrationRoundId:'round'}},tournament:{phase:'setup',teamSize:4,rounds:[]}});
function read(stores,input=[{key:'submission',uuid:A,name:'Renamed_A',aliases:[]}],reference={sourceId:'source'}){return rosterScoreHistory(new Map([current(),...stores].map(row=>[row.event.id,row])),reference,input,{before,clock:()=>now});}

test('history averages complete event raw personal totals, excluding team multipliers and final scores',()=>{
  const first=store('first'),second=store('second',{scores:[40,50]});
  second.event.tournament.rounds.push({gameId:FINAL.id,complete:true,scores:{[A]:987654321}});
  const original=structuredClone([first,second]);
  const result=read([first,second]),row=result.bySubmissionId.submission;
  assert.equal(row.average,60);assert.equal(row.eventCount,2);assert.equal(row.totalScore,120);assert.equal(row.gameCount,4);assert.equal(row.match,'uuid');assert.equal(result.teamSize,4);
  assert.deepEqual([first,second],original);assert.ok(!JSON.stringify(result).includes('999999'));
});

test('missing scores are not zero while recorded zero remains a real history sample',()=>{
  const row=read([store('missing',{scores:[10,null]}),store('zero',{scores:[0,0]})]).bySubmissionId.submission;
  assert.equal(row.average,0);assert.equal(row.eventCount,1);assert.equal(row.partialEventCount,1);
  const unknown=read([store('missing',{scores:[10,null]})]).bySubmissionId.submission;
  assert.equal(unknown.average,null);assert.equal(unknown.totalScore,null);assert.equal(unknown.eventCount,0);
});

test('future/current/draft/debug/fault/custom/deleted and undated events never enter averages',()=>{
  const excluded=[store('future',{at:'2031-01-01'}),store('draft',{event:{published:false}}),store('debug',{event:{isDebug:true}}),store('live',{event:{status:'live'},tournament:{phase:'playing'}}),store('fault',{tournament:{manualResult:{reasonType:'system-fault'}}}),store('custom',{tournament:{manualResult:{reasonType:'custom'}}}),store('hidden',{tournament:{manualResult:{hideScoreHistory:true}}}),store('deleted',{event:{siteLink:{missing:true}}}),store('undated',{at:'invalid'})];
  assert.equal(read([store('valid'),...excluded]).bySubmissionId.submission.eventCount,1);
});

test('unfinished regular games and hidden game scores are excluded even if the event is ended',()=>{
  const short=store('short',{scores:[10]}),hidden=store('hidden'),unfinished=store('unfinished');
  hidden.event.tournament.rounds[0].scoresHidden=true;
  unfinished.event.tournament.rounds[1].complete=false;
  const result=read([short,hidden,unfinished]).bySubmissionId.submission;
  assert.equal(result.average,null);assert.equal(result.partialEventCount,3);
});

test('an event that started earlier but finished after the selected edition cutoff is not historical',()=>{
  const final=store('late-final'),game=store('late-game');
  final.event.tournament.final={finishedAt:before+1};game.event.tournament.rounds[1].completedAt=before+1;
  assert.equal(read([final,game]).bySubmissionId.submission.average,null);
});

test('UUID follows rename and a different valid UUID cannot claim a same-name history',()=>{
  const good=store('renamed',{players:[player(A,'Former_Name')]}),wrong=store('reused',{players:[player(B,'Renamed_A')],scores:[900,900]});
  const result=read([good,wrong]).bySubmissionId.submission;
  assert.equal(result.average,30);assert.equal(result.eventCount,1);assert.equal(result.match,'uuid');
});

test('departed players with UUID scores still retain history without a current roster row',()=>{
  const old=store('departed');old.players.clear();
  assert.equal(read([old]).bySubmissionId.submission.average,30);
});

test('legacy name matching uses trusted aliases and rejects ambiguous or UUID-conflicted names',()=>{
  const old=store('legacy',{players:[player('legacy-slot','Former_A')]});
  const candidate=[{key:'submission',uuid:A,name:'Current_A',aliases:['Former_A']}];
  assert.equal(read([old],candidate).bySubmissionId.submission.average,30);
  const reused=store('reused',{players:[player(B,'Former_A')]});
  assert.equal(read([old,reused],candidate).bySubmissionId.submission.average,null);
  old.players.set('second',{id:'second',name:'former_a',score:999999});
  assert.equal(read([old],candidate).bySubmissionId.submission.average,null);
});

test('archived official individual totals are a separate supported provenance and absent totals stay unknown',()=>{
  const archived=store('archived',{players:[player(A,'Old_Name',120)],tournament:{phase:'archived',rounds:[]}});
  const row=read([archived]).bySubmissionId.submission;
  assert.equal(row.average,120);assert.equal(row.events[0].source,'archived-personal-total');assert.equal(row.events[0].games,null);
  delete archived.players.get(A).score;assert.equal(read([archived]).bySubmissionId.submission.average,null);
});

test('unreviewed migrated personal totals remain unknown until the raw-score review marker is cleared',()=>{
  const archived=store('needs-raw-review',{players:[player(A,'Old_Name',120)],tournament:{phase:'archived',rounds:[],personalScoresNeedReview:true}});
  const unknown=read([archived]).bySubmissionId.submission;
  assert.equal(unknown.average,null);assert.equal(unknown.totalScore,null);assert.equal(unknown.eventCount,0);assert.equal(unknown.partialEventCount,1);assert.deepEqual(unknown.events,[]);
  const mixed=read([store('verified-rounds'),archived]).bySubmissionId.submission;
  assert.equal(mixed.average,30);assert.equal(mixed.eventCount,1);assert.equal(mixed.partialEventCount,1);
  assert.equal(archived.event.tournament.personalScoresNeedReview,true);
  archived.event.tournament.personalScoresNeedReview=false;
  const confirmed=read([store('verified-rounds'),archived]).bySubmissionId.submission;
  assert.equal(confirmed.average,75);assert.equal(confirmed.eventCount,2);assert.equal(confirmed.partialEventCount,0);
  assert.equal(confirmed.events.find(event=>event.id==='needs-raw-review').source,'archived-personal-total');
});

test('the migration review marker also excludes flagged events that retain round details',()=>{
  const flagged=store('flagged-round-detail',{tournament:{personalScoresNeedReview:true}});
  const result=read([flagged]).bySubmissionId.submission;
  assert.equal(result.average,null);assert.equal(result.eventCount,0);assert.equal(result.partialEventCount,1);
});

test('duplicate UUID score keys and duplicate round games cannot silently double-count a player',()=>{
  const duplicate=store('duplicate');duplicate.event.tournament.rounds[0].scores[A.replaceAll('-','')]=10;
  const games=store('duplicate-games');games.event.tournament.rounds[1].gameId='bunny-run';
  assert.equal(read([duplicate,games]).bySubmissionId.submission.average,null);
});

test('unlinked rounds retain historical reference scores but never guess team capacity',()=>{
  const result=read([store('old')],undefined,{roundId:'not-linked'});
  assert.equal(result.teamSize,null);assert.equal(result.linkedEventId,null);assert.equal(result.bySubmissionId.submission.average,30);
});

test('internal history route requires bridge authorization and GET, validates strict references and keeps response private',async()=>{
  let authorized=false,response,headers={};const map=new Map([current(),store('old')].map(row=>[row.event.id,row]));
  const handler=createRosterHistoryRoutes({leagues:{stores:map},bridge:{authorized:()=>authorized},clock:()=>now,sendJson:(res,status,data,extra)=>{response={status,data,extra};},fail:(message,statusCode=400)=>{throw Object.assign(Error(message),{statusCode});}});
  const res={setHeader:(key,value)=>{headers[key]=value;}},query=new URLSearchParams({sourceId:'source',before:String(before),players:JSON.stringify([{key:'submission',uuid:A,name:'Player_A'}])});
  await assert.rejects(handler({method:'GET'},res,new URL('http://local/api/internal/site-roster-history?'+query)),{statusCode:403});
  authorized=true;await handler({method:'POST'},res,new URL('http://local/api/internal/site-roster-history?'+query));assert.equal(response.status,405);
  await handler({method:'GET'},res,new URL('http://local/api/internal/site-roster-history?'+query));assert.equal(response.status,200);assert.equal(headers['Cache-Control'],'private, no-store');assert.equal(response.data.bySubmissionId.submission.average,30);
  await assert.rejects(handler({method:'GET'},res,new URL('http://local/api/internal/site-roster-history?'+query+'&roundId=other')),{statusCode:400});
  await assert.rejects(handler({method:'GET'},res,new URL('http://local/api/internal/site-roster-history?'+query+'&email=private')),{statusCode:400});
});
