import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const adminKey = 'fixture-public-end-note-admin', privateReason = 'PRIVATE_OPERATOR_NOTE_KEPT_IN_AUDIT';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('real result HTTP separates public custom text from operation reasons across leaderboard, export, event list, SSE and restart', {timeout: 30000}, async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'src-public-end-note-http-')), root = path.resolve(import.meta.dirname, '..');
  let child, origin, eventId, feed, logs = '';
  const script = `globalThis.fetch=async()=>{process.stderr.write('UNEXPECTED_PUBLIC_NOTE_OUTBOUND\\n');throw Error('No outbound requests in public-note fixture');};
    const {once}=await import('node:events');const {server,leagues}=await import('./server/server.js');
    let id=process.env.FIXTURE_EVENT_ID;
    if(!id){const event=leagues.create({name:'Public note HTTP',teamSize:3}),store=leagues.get(event.id,true);id=event.id;
      store.applyIngest({players:Array.from({length:3},(_,i)=>({id:'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),name:'NoteFixture_'+i,team:'红色杀手兔'}))});
      leagues.publish(id);leagues.activate(id);store.event.status='ended';store.event.tournament.phase='finished';store.event.tournament.final.finishedAt=1000;
      store.event.tournament.manualResult={revision:'legacy',updatedAt:1000,reasonType:'custom',hideScoreHistory:true,rosterStarted:false,
        reason:'LEGACY_PRIVATE_REASON',actor:{name:'LEGACY_PRIVATE_ACTOR'},previous:{sensitive:'LEGACY_PRIVATE_SNAPSHOT'}};
      store.applyIngest({players:[]});store.saveNow();}
    if(!server.listening)await once(server,'listening');process.send({port:server.address().port,eventId:id});`;
  const env = {...process.env}; for (const key of Object.keys(env)) if (/^(?:SRC_|QQ_BOT_)/i.test(key)) delete env[key];
  Object.assign(env, {SRC_HOST: '127.0.0.1', SRC_PORT: '0', SRC_DATA_FILE: path.join(directory, 'leaderboard.json'), SRC_SEED: 'empty', SRC_DISABLE_AUTH: 'false',
    SRC_ADMIN_KEY: adminKey, SRC_API_KEY: 'fixture-public-note-ingest', SRC_MAIN_INTERNAL_URL: '', SRC_REGISTRATION_INTERNAL_URL: '', SRC_ACCOUNTS_INTERNAL_URL: '', SRC_ADMIN_CREDENTIALS_FILE: ''});
  async function stop() {if (child?.exitCode === null && child?.signalCode === null) {const stopped = once(child, 'exit'); child.kill(); await stopped;}}
  t.after(async () => {
    await feed?.close(); await stop();
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir())); assert.ok(path.basename(directory).startsWith('src-public-end-note-http-'));
    rmSync(directory, {recursive: true, force: true}); assert.equal(logs.includes('UNEXPECTED_PUBLIC_NOTE_OUTBOUND'), false);
  });
  async function start() {
    child = spawn(process.execPath, ['--input-type=module', '-e', script], {cwd: root, env: {...env, ...(eventId ? {FIXTURE_EVENT_ID: eventId} : {})}, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc']});
    child.stdout.on('data', bytes => {logs += bytes;}); child.stderr.on('data', bytes => {logs += bytes;});
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Public-note fixture startup timed out')), 10000);
      child.once('message', value => {clearTimeout(timer); resolve(value);});
      child.once('error', () => {clearTimeout(timer); reject(Error('Public-note fixture failed to start'));});
      child.once('exit', () => {clearTimeout(timer); reject(Error('Public-note fixture exited before readiness'));});
    });
    eventId = ready.eventId; origin = 'http://127.0.0.1:' + ready.port;
  }
  async function call(route, {method = 'GET', body, headers = {}, admin = false, expected = 200} = {}) {
    const response = await fetch(origin + route, {method, headers: {...(admin ? {Authorization: 'Bearer ' + adminKey} : {}), ...(body === undefined ? {} : {'Content-Type': 'application/json'}), ...headers},
      ...(body === undefined ? {} : {body: JSON.stringify(body)}), signal: AbortSignal.timeout(6000)});
    const data = await response.json(); assert.equal(response.status, expected, method + ' ' + route); return {data, response};
  }
  function privateSafe(value) {const json = JSON.stringify(value); assert.equal(json.includes(privateReason), false); assert.equal(json.includes('LEGACY_PRIVATE_'), false);}
  async function publicViews(note, type) {
    for (const route of ['/api/v1/leaderboard?eventId=' + eventId, '/api/v1/export?eventId=' + eventId, '/api/v1/events']) {
      const {data} = await call(route); privateSafe(data);
      const result = (data.event || data.events.find(event => event.id === eventId)).tournament.manualResult;
      assert.equal(result.reasonType, type); assert.equal(result.publicEndNote || '', note); assert.equal(Object.hasOwn(result, 'reason'), false); assert.equal(Object.hasOwn(result, 'rosterStarted'), false);
    }
  }
  await start();
  const endpoint = '/api/v1/admin/events/' + eventId + '/result';
  await call(endpoint, {expected: 401});
  const initial = (await call(endpoint, {admin: true})).data;
  assert.equal(initial.publicEndNote, ''); privateSafe(initial);
  await publicViews('', 'custom');
  const input = {action: 'champion', confirmName: initial.name, revision: initial.revision, winner: null, reason: privateReason, endReasonType: 'custom', publicEndNote: '本届赛程因场地安排提前结束'};
  await call(endpoint, {method: 'PATCH', body: input, expected: 401});
  await call(endpoint, {method: 'PATCH', body: input, admin: true, headers: {Origin: 'https://attacker.invalid'}, expected: 403});
  await call(endpoint, {method: 'PATCH', body: {...input, publicEndNote: '<b>不能发标签</b>'}, admin: true, expected: 400});
  const controller = new AbortController(), response = await fetch(origin + '/api/v1/stream?eventId=' + eventId, {signal: controller.signal});
  assert.equal(response.status, 200); const frames = [];
  const pump = (async () => {let buffer = ''; const decoder = new TextDecoder();
    try {for await (const bytes of response.body) {buffer += decoder.decode(bytes, {stream: true}); let at;
      while ((at = buffer.indexOf('\n\n')) >= 0) {const raw = buffer.slice(0, at); buffer = buffer.slice(at + 2); const event = raw.match(/^event: (.+)$/m)?.[1], data = raw.match(/^data: (.+)$/m)?.[1]; if (event && data) frames.push({event, data: JSON.parse(data)});}
    }} catch (error) {if (error.name !== 'AbortError') throw error;}
  })();
  feed = {async close() {controller.abort(); await pump;}};
  const saved = await call(endpoint, {method: 'PATCH', body: input, admin: true, headers: {Origin: origin}});
  assert.equal(saved.response.headers.get('cache-control'), 'no-store'); privateSafe(saved.data);
  assert.equal(saved.data.event.tournament.manualResult.publicEndNote, input.publicEndNote);
  assert.match(saved.data.event.tournament.log[0].message, /自定义结束$/);
  await call(endpoint, {method: 'PATCH', body: {...input, publicEndNote: '陈旧覆盖'}, admin: true, expected: 409});
  const deadline = Date.now() + 5000;
  while (!frames.some(frame => frame.data.event?.tournament?.manualResult?.publicEndNote === input.publicEndNote) && Date.now() < deadline) await delay(20);
  assert.ok(frames.some(frame => frame.event === 'snapshot' && frame.data.event?.tournament?.manualResult?.publicEndNote === input.publicEndNote));
  frames.forEach(privateSafe); await publicViews(input.publicEndNote, 'custom');
  await feed.close(); feed = null; await stop(); await start();
  const restored = (await call(endpoint, {admin: true})).data;
  assert.equal(restored.publicEndNote, input.publicEndNote);
  await publicViews(input.publicEndNote, 'custom');
  await call(endpoint, {method: 'PATCH', body: {...input, revision: restored.revision, endReasonType: 'system-fault'}, admin: true, expected: 400});
  const {publicEndNote, ...withoutNote} = input;
  await call(endpoint, {method: 'PATCH', body: {...withoutNote, revision: restored.revision, endReasonType: 'system-fault'}, admin: true});
  assert.equal((await call(endpoint, {admin: true})).data.publicEndNote, '');
  await publicViews('', 'system-fault');
});
