import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('public Live attention follows only the visible live phase of the active public event and returns no event or player data', {timeout: 25000}, async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'src-live-attention-http-'));
  const serverModule = new URL('../server/server.js', import.meta.url).href;
  const script = `globalThis.fetch=async()=>{process.stderr.write('UNEXPECTED_ATTENTION_OUTBOUND\\n');throw Error('No outbound network in isolated attention fixture');};
    const {server,leagues}=await import(${JSON.stringify(serverModule)});
    const store=[...leagues.stores.values()].find(value=>value.event.tournament);
    const other=leagues.create({name:'PRIVATE_HISTORICAL_FIXTURE'}),otherStore=leagues.stores.get(other.id);
    otherStore.event.published=true;
    function setCase(name){
      const now=Date.now();leagues.activeId=store.event.id;
      Object.assign(store.event,{name:'PRIVATE_EVENT_MARKER',published:true,status:'upcoming',scheduledAt:new Date(now+10*60000).toISOString()});
      delete store.event.siteLink;delete store.event.mcSync;
      Object.assign(store.event.tournament,{phase:'setup',manualResult:null,pause:null});
      store.event.tournament.final.finishedAt=null;
      otherStore.event.status='upcoming';otherStore.event.tournament.phase='setup';otherStore.event.scheduledAt=new Date(now+600000).toISOString();
      if(name==='delayed')store.event.scheduledAt=new Date(now-45*60000).toISOString();
      if(name==='future')store.event.scheduledAt=new Date(now+60*60000).toISOString();
      if(['playing','private','missing','historical','pause-timeout','sync-timeout'].includes(name)){store.event.status='live';store.event.tournament.phase='playing';}
      if(name==='voting')store.event.tournament.phase='voting';
      if(name==='ended'||name==='archived'){store.event.status='ended';store.event.tournament.phase=name==='ended'?'finished':'archived';store.event.tournament.final.finishedAt=now-60000;}
      if(name==='private')store.event.published=false;
      if(name==='missing')store.event.siteLink={missing:true};
      if(name==='historical')leagues.activeId=other.id;
      if(name==='none')leagues.activeId=null;
      if(name==='pause-timeout')store.event.tournament.pause={id:'fixture-pause',startedAt:now-31*60000};
      if(name==='sync-timeout')store.event.mcSync={serverId:'fixture-mc',runId:'fixture-run',receivedAt:now-31*60000};
    }
    setCase('setup');
    if(!server.listening)await new Promise(resolve=>server.once('listening',resolve));
    process.send({ready:true,port:server.address().port});
    process.on('message',message=>{if(message.stop){process.emit('SIGTERM');return;}if(message.case){setCase(message.case);process.send({sequence:message.sequence});}});`;
  const env = {...process.env, SRC_HOST: '127.0.0.1', SRC_PORT: '0', SRC_SEED: 'empty', SRC_DISABLE_AUTH: 'false',
    SRC_ADMIN_KEY: 'fixture-live-attention-admin-key', SRC_API_KEY: 'fixture-live-attention-ingest-key', SRC_DATA_FILE: path.join(directory, 'leaderboard.json'),
    SRC_ADMIN_CREDENTIALS_FILE: '', SRC_ACCOUNTS_INTERNAL_URL: '', SRC_ACCOUNTS_BRIDGE_KEY: '', SRC_MAIN_INTERNAL_URL: '', SRC_MAIN_ORIGIN: '',
    SRC_REGISTRATION_INTERNAL_URL: '', SRC_SITE_BRIDGE_KEY: '', SRC_LIVE_PUBLIC_ORIGIN: ''};
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc']});
  let logs = '';
  child.stdout.on('data', bytes => { logs += String(bytes); }); child.stderr.on('data', bytes => { logs += String(bytes); });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { const stopped = once(child, 'exit'); child.send({stop: true}); await stopped; }
    const target = path.resolve(directory); assert.equal(path.dirname(target), path.resolve(os.tmpdir())); assert.ok(path.basename(target).startsWith('src-live-attention-http-'));
    rmSync(target, {recursive: true, force: true}); assert.ok(!logs.includes('UNEXPECTED_ATTENTION_OUTBOUND'));
  });
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Isolated attention server did not start')), 10000);
    child.once('message', value => { clearTimeout(timer); resolve(value); });
    child.once('error', () => { clearTimeout(timer); reject(Error('Could not start isolated attention server')); });
    child.once('exit', () => { clearTimeout(timer); reject(Error('Isolated attention server exited')); });
  });
  const origin = 'http://127.0.0.1:' + ready.port;
  let sequence = 0;
  async function setCase(name) {
    const id = ++sequence;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.off('message', receive); reject(Error('Attention scenario update timed out')); }, 3000);
      function receive(value) { if (value.sequence === id) { clearTimeout(timer); child.off('message', receive); resolve(); } }
      child.on('message', receive); child.send({case: name, sequence: id});
    });
  }
  for (const [name, running] of [['setup', false], ['future', false], ['delayed', false], ['playing', true], ['voting', true], ['ended', false], ['archived', false], ['private', false], ['missing', false], ['historical', false], ['none', false], ['pause-timeout', false], ['sync-timeout', false]]) {
    await setCase(name);
    for (const route of ['/api/live-status', '/api/v1/live-status']) {
      const response = await fetch(origin + route); assert.equal(response.status, 200, name + route);
      assert.deepEqual(await response.json(), {ok: true, running}, name + route);
      assert.equal(response.headers.get('cache-control'), 'no-store'); assert.equal(response.headers.get('set-cookie'), null);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    }
  }
  for (const route of ['/api/live-status', '/api/v1/live-status']) for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const response = await fetch(origin + route, {method}); assert.equal(response.status, 405); assert.equal(response.headers.get('allow'), 'GET');
  }
  await setCase('playing');
  const withFakeAccount = await fetch(origin + '/api/live-status?eventId=private-or-historical', {headers: {Cookie: 'src_player=not-a-real-session', Authorization: 'Bearer invalid', Host: 'untrusted.example.invalid'}});
  assert.deepEqual(await withFakeAccount.json(), {ok: true, running: true});
});
