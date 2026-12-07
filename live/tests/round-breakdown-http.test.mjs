import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {TEAMS} from '../public/teams.js';

const adminKey = 'fixture-sub-round-admin-key', ingestKey = 'fixture-sub-round-ingest-key';
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const details = () => [1, 2].map(number => ({number, teamScores: Object.fromEntries(TEAMS.map(team => [team.name, 50]))}));

test('real sub-round admin HTTP preserves authentication, optimistic locking, privacy, SSE commit order and restart persistence under MC/result locks', {timeout: 30000}, async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'src-sub-round-http-')), root = path.resolve(import.meta.dirname, '..');
  let child, origin, eventId, feed, logs = '';
  const script = `globalThis.fetch=async()=>{process.stderr.write('UNEXPECTED_SUB_ROUND_OUTBOUND\\n');throw Error('No outbound network in sub-round fixture');};
    const {once}=await import('node:events');const {server,leagues}=await import('./server/server.js');
    const {TEAMS}=await import('./public/teams.js');const {bindSync}=await import('./server/mc-sync.js');
    const {rosterPublication,publishRosterTeams}=await import('./server/roster-publication.js');
    const {resultState,saveManualResult}=await import('./server/manual-result.js');
    let id=process.env.FIXTURE_EVENT_ID;
    if(!id){
      const event=leagues.create({name:'Sub-round HTTP',teamSize:3}),store=leagues.get(event.id,true);id=event.id;
      const members=TEAMS.flatMap((team,index)=>Array.from({length:3},(_,slot)=>({id:'00000000-0000-4000-8000-'+String(index*3+slot+1).padStart(12,'0'),name:'Fixture_'+index+'_'+slot,team:team.name})));
      store.applyIngest({players:members,replace:true});leagues.publish(id);leagues.activate(id);bindSync(store,{serverId:'fixture-mc',runId:'fixture-run'});
      publishRosterTeams(store,{revision:rosterPublication(store).revision,batchSize:1,teamIds:['red']});
      const scores=Object.fromEntries(members.map(player=>[player.id,10]));const teams=Object.fromEntries(TEAMS.map(team=>[team.name,{rawScore:30,score:100}]));
      store.event.tournament.phase='between';store.event.status='live';
      store.event.tournament.rounds=[{number:1,gameId:'bunny-party',multiplier:1.5,complete:true,startedAt:100,completedAt:200,scores,teamScores:teams},
        {number:2,gameId:'cave-quest',multiplier:1,complete:false,startedAt:300,completedAt:null,scores,teamScores:teams,subRounds:[{number:1,teamScores:Object.fromEntries(TEAMS.map(team=>[team.name,100]))}]}];
      store.applyIngest({players:[]});store.saveNow();
      saveManualResult(store,{action:'finish',confirmName:store.event.name,revision:resultState(store).revision,winner:TEAMS[0].name,reason:'Fixture result lock'});
    }
    if(!server.listening)await once(server,'listening');process.send({port:server.address().port,eventId:id});`;
  const env = {...process.env}; for (const key of Object.keys(env)) if (/^(?:SRC_|QQ_BOT_)/i.test(key)) delete env[key];
  Object.assign(env, {SRC_HOST: '127.0.0.1', SRC_PORT: '0', SRC_DATA_FILE: path.join(directory, 'leaderboard.json'), SRC_SEED: 'empty', SRC_DISABLE_AUTH: 'false',
    SRC_ADMIN_KEY: adminKey, SRC_API_KEY: ingestKey, SRC_MAIN_INTERNAL_URL: '', SRC_REGISTRATION_INTERNAL_URL: '', SRC_ACCOUNTS_INTERNAL_URL: '', SRC_ADMIN_CREDENTIALS_FILE: ''});
  async function stop() { if (child?.exitCode === null && child?.signalCode === null) { const stopped = once(child, 'exit'); child.kill(); await stopped; } }
  t.after(async () => {
    await feed?.close(); await stop(); const target = path.resolve(directory); assert.equal(path.dirname(target), path.resolve(os.tmpdir())); assert.ok(path.basename(target).startsWith('src-sub-round-http-'));
    rmSync(target, {recursive: true, force: true}); assert.ok(!logs.includes('UNEXPECTED_SUB_ROUND_OUTBOUND'));
  });
  async function start() {
    child = spawn(process.execPath, ['--input-type=module', '-e', script], {cwd: root, env: {...env, ...(eventId ? {FIXTURE_EVENT_ID: eventId} : {})}, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc']});
    child.stdout.on('data', bytes => {logs += String(bytes);}); child.stderr.on('data', bytes => {logs += String(bytes);});
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Sub-round HTTP fixture startup timed out')), 10000);
      child.once('message', value => {clearTimeout(timer); resolve(value);}); child.once('error', () => {clearTimeout(timer); reject(Error('Sub-round HTTP fixture failed to start'));});
      child.once('exit', () => {clearTimeout(timer); reject(Error('Sub-round HTTP fixture exited before readiness'));});
    });
    eventId = ready.eventId; origin = 'http://127.0.0.1:' + ready.port;
  }
  async function call(route, {method = 'GET', body, headers = {}, expected = 200, admin = true} = {}) {
    const response = await fetch(origin + route, {method, headers: {...(admin ? {Authorization: 'Bearer ' + adminKey} : {}), ...(body === undefined ? {} : {'Content-Type': 'application/json'}), ...headers}, ...(body === undefined ? {} : {body: JSON.stringify(body)}), signal: AbortSignal.timeout(6000)});
    const data = await response.json(); assert.equal(response.status, expected, method + ' ' + route); return {response, data};
  }
  await start();
  const adminPath = '/api/v1/admin/events/' + eventId, endpoint = adminPath + '/sub-rounds';
  const before = (await call(adminPath)).data;
  assert.ok(before.event.mcSync); assert.ok(before.event.tournament.manualResult);
  const input = {gameId: 'bunny-party', version: before.version, subRounds: details()};
  await call(endpoint, {method: 'PUT', body: input, admin: false, expected: 401});
  await call(endpoint, {method: 'PUT', body: input, headers: {Authorization: 'Bearer ' + ingestKey}, expected: 401});
  for (const headers of [{Origin: 'https://attacker.invalid'}, {'Sec-Fetch-Site': 'cross-site'}]) await call(endpoint, {method: 'PUT', body: input, headers, expected: 403});
  await call(endpoint, {method: 'PUT', body: input, headers: {'Content-Type': 'text/plain'}, expected: 415});
  await call(endpoint, {expected: 405});
  await call(endpoint, {method: 'PUT', body: {...input, overrideOfficialScore: true}, expected: 400});
  await call(endpoint, {method: 'PUT', body: {...input, gameId: 'cave-quest', subRounds: []}, expected: 409});
  const controller = new AbortController(), response = await fetch(origin + '/api/v1/stream?eventId=' + eventId, {signal: controller.signal});
  assert.equal(response.status, 200); const frames = [];
  const pump = (async () => {
    let buffer = ''; const decoder = new TextDecoder();
    try {for await (const bytes of response.body) {buffer += decoder.decode(bytes, {stream: true}); let at;
      while ((at = buffer.indexOf('\n\n')) >= 0) {const raw = buffer.slice(0, at); buffer = buffer.slice(at + 2); const event = raw.match(/^event: (.+)$/m)?.[1], data = raw.match(/^data: (.+)$/m)?.[1]; if (event && data) frames.push({event, data: JSON.parse(data)});}
    }} catch (error) {if (error.name !== 'AbortError') throw error;}
  })();
  feed = {async close() {controller.abort(); await pump;}};
  const saved = await call(endpoint, {method: 'PUT', body: input});
  assert.deepEqual(saved.data, {ok: true, version: before.version + 1}); assert.equal(saved.response.headers.get('cache-control'), 'private, no-store');
  await call(endpoint, {method: 'PUT', body: input, expected: 409});
  await call(endpoint, {method: 'PUT', body: {...input, version: saved.data.version, padding: 'x'.repeat(65536)}, expected: 413});
  const after = (await call(adminPath)).data;
  assert.deepEqual(after.event.tournament.rounds[0].subRounds, details());
  assert.deepEqual(after.event.tournament.rounds[0].teamScores, before.event.tournament.rounds[0].teamScores);
  assert.deepEqual(after.event.tournament.rounds[0].scores, before.event.tournament.rounds[0].scores);
  assert.deepEqual(after.event.tournament.manualResult, before.event.tournament.manualResult); assert.deepEqual(after.players, before.players);
  const deadline = Date.now() + 5000;
  while (!frames.some(frame => frame.event === 'snapshot' && frame.data.version === saved.data.version) && Date.now() < deadline) await delay(20);
  const frame = frames.find(frame => frame.event === 'snapshot' && frame.data.version === saved.data.version); assert.ok(frame);
  assert.deepEqual(frame.data.event.tournament.rounds[0].subRounds, details().map(row => ({number: row.number, teamScores: {[TEAMS[0].name]: 50}})));
  assert.equal(Object.hasOwn(frame.data.event.tournament.rounds[1], 'subRounds'), false, 'unsettled cave metadata cannot leak via SSE');
  const publicView = (await call('/api/v1/leaderboard?eventId=' + eventId, {admin: false})).data;
  assert.deepEqual(publicView.event.tournament.rounds[0].subRounds, frame.data.event.tournament.rounds[0].subRounds);
  await feed.close(); feed = null; await stop(); await start();
  const restored = (await call(adminPath)).data; assert.deepEqual(restored.event.tournament.rounds[0].subRounds, details());
  const cleared = await call(endpoint, {method: 'PUT', body: {gameId: 'bunny-party', version: restored.version, subRounds: []}, headers: {Origin: origin}});
  assert.equal(cleared.data.version, restored.version + 1); assert.deepEqual((await call(adminPath)).data.event.tournament.rounds[0].subRounds, []);
});
