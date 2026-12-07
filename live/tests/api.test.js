import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { LeagueDatabase } from '../server/database.js';
import { randomUUID } from 'node:crypto';
import http from 'node:http';

const adminKey = 'integration-test-admin-key-only';
const ingestKey = 'integration-test-ingest-key-only-32-plus';
const root = path.resolve(import.meta.dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'src-live-test-'));
const accountToken = 'a'.repeat(64), accountBridgeKey = 'integration-account-bridge-fixture';
let processHandle, origin, accountServer;
async function start() {
  accountServer = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const valid = req.url === '/api/internal/player-session' && req.headers['x-src-bridge'] === accountBridgeKey && req.headers.cookie === 'src_player=' + accountToken;
    res.end(JSON.stringify({player: valid ? {uuid: '12345678-1234-4234-8234-123456789abc', name: 'FixtureAdmin', admin: true} : null}));
  });
  await new Promise(resolve => accountServer.listen(0, '127.0.0.1', resolve));
  const accountOrigin = 'http://127.0.0.1:' + accountServer.address().port;
  processHandle = spawn(process.execPath, ['server/server.js'], { cwd: root, env: { ...process.env, SRC_HOST: '127.0.0.1', SRC_PORT: '0', SRC_SEED: 'empty', SRC_ADMIN_KEY: adminKey, SRC_API_KEY: ingestKey, SRC_DATA_FILE: path.join(dataDir, 'leaderboard.json'), SRC_ACCOUNTS_INTERNAL_URL: accountOrigin, SRC_ACCOUNTS_BRIDGE_KEY: accountBridgeKey }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server did not start: ' + output)), 8000);
    processHandle.stdout.on('data', chunk => { output += chunk; const match = output.match(/SRC Live (http:\/\/127\.0\.0\.1:\d+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
    processHandle.stderr.on('data', chunk => { output += chunk; });
    processHandle.on('error', error => { clearTimeout(timer); reject(error); });
    processHandle.on('exit', code => { clearTimeout(timer); if (!output.includes('SRC Live http')) reject(new Error(`Server exited ${code}: ${output}`)); });
  });
}
async function stop() {
  if (processHandle && processHandle.exitCode === null) { const done = once(processHandle, 'exit'); processHandle.kill(); await done; }
  if (accountServer) {const current = accountServer; accountServer = null; await new Promise(resolve => {current.closeAllConnections(); current.close(resolve);});}
}
async function request(route, { method = 'GET', body, key, account = false, expected = 200, raw } = {}) {
  const response = await fetch(origin + '/api/v1' + route, { method, headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(account ? {Cookie: 'src_player=' + accountToken, Origin: origin} : {}), ...(body || raw ? { 'Content-Type': 'application/json' } : {}) }, ...(body || raw ? { body: raw || JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000) });
  const data = await response.json(); assert.equal(response.status, expected, JSON.stringify(data)); return data;
}
const write = (route, body, method = 'POST', expected = 200) => request(route, { method, body, key: adminKey, expected });
async function releaseRoster(id) {
  const route = `/admin/events/${id}/roster-publication`;
  await request(route, {key: adminKey, expected: 401});
  const current = await request(route, {account: true});
  await request(route, {method: 'POST', account: true, body: {revision: current.revision, batchSize: 8}});
}
async function stream(route) {
  const controller = new AbortController();
  const response = await fetch(origin + '/api/v1' + route, { signal: controller.signal });
  assert.equal(response.status, 200);
  const frames = []; let buffer = '';
  const work = (async () => { const decoder = new TextDecoder(); try { for await (const chunk of response.body) { buffer += decoder.decode(chunk, { stream: true }); let at; while ((at = buffer.indexOf('\n\n')) !== -1) { const raw = buffer.slice(0, at); buffer = buffer.slice(at + 2); const event = raw.match(/^event: (.+)$/m)?.[1]; const data = raw.match(/^data: (.+)$/m)?.[1]; if (event && data) frames.push({ event, data: JSON.parse(data) }); } } } catch (error) { if (error.name !== 'AbortError') throw error; } })();
  return { frames, async waitFor(predicate) { const end = Date.now() + 4000; while (Date.now() < end) { const found = frames.find(predicate); if (found) return found.data; await new Promise(resolve => setTimeout(resolve, 15)); } throw new Error('SSE event not received: ' + JSON.stringify(frames)); }, async close() { controller.abort(); await work; } };
}

import { TEAMS } from '../public/catalog.js';
const roster = Array.from({length:24}, (_, i) => ({name:`Player${i}`, team:TEAMS[Math.floor(i/3)].name, avatar:'black'}));
test('event deletion requires admin and confirmation, broadcasts fallback and remains deleted after restart',async t=>{
 await start();t.after(stop);const fallback=(await request('/events')).activeEventId;
 const event=(await write('/admin/events',{name:'Delete HTTP archive',status:'ended'},'POST',201)).event;
 await write(`/admin/events/${event.id}/import`,{players:[roster[0]]});await write(`/admin/events/${event.id}/publish`,{});await write(`/admin/events/${event.id}/activate`,{});
 const feed=await stream('/stream');t.after(()=>feed.close());
 await request(`/admin/events/${event.id}`,{method:'DELETE',body:{confirmName:event.name},expected:401});
 await write(`/admin/events/${event.id}`,{confirmName:'wrong'},'DELETE',409);
 await write(`/admin/events/${event.id}`,{confirmName:event.name},'DELETE');
 await feed.waitFor(frame=>frame.event==='events'&&!frame.data.events.some(e=>e.id===event.id));
 assert.equal((await request('/events')).activeEventId,fallback);await feed.close();
 await request(`/admin/events/${event.id}`,{key:adminKey,expected:404});await stop();await start();await request(`/leaderboard?eventId=${event.id}`,{expected:404});
});
test('MC v2 HTTP binding, protocol, authorization and locked manual controls',async t=>{
  await start();t.after(stop);
  const id=(await write('/admin/events',{name:'MC 同步联赛',teamSize:3},'POST',201)).event.id;
  const players=roster.map(p=>({...p,id:randomUUID()}));
  await write(`/admin/events/${id}/import`,{players});
  await write(`/admin/events/${id}/mc-sync`,{serverId:'mc-main',runId:'test-run'});
  await write(`/admin/events/${id}/publish`,{});
  await releaseRoster(id);
  const exported=await request(`/admin/events/${id}/mc-config`,{key:adminKey});
  assert.ok(exported.yaml.includes('apiKey: '+JSON.stringify(ingestKey)));
  assert.ok(exported.yaml.includes('eventId: '+JSON.stringify(id)));
  assert.ok(exported.yaml.includes('url: '+JSON.stringify(origin)));
  assert.ok(exported.yaml.includes('runId: "test-run"'));
  await request(`/admin/events/${id}/mc-config`,{expected:401});
  await request(`/admin/events/${id}/mc-config`,{key:ingestKey,expected:401});
  const body={schemaVersion:1,eventId:id,serverId:'mc-main',runId:'test-run',sequence:1,phase:'playing',remainingSeconds:10,players:players.map(p=>({id:p.id,online:true})),rounds:[{number:1,gameId:'bunny-party',multiplier:1.5,complete:false,startedAt:Date.now(),players:players.map(p=>({id:p.id,rawScore:101})),teams:['red','orange','yellow','green','cyan','blue','purple','pink'].map(id=>({id,rawScore:303,score:455}))}]};
  const config=await fetch(origin+`/api/v2/sync/config?eventId=${id}&serverId=mc-main&runId=test-run`,{headers:{Authorization:`Bearer ${ingestKey}`}});
  assert.equal(config.status,200);assert.equal((await config.json()).players.length,24);
  assert.equal((await fetch(origin+'/api/v2/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})).status,401);
  for(let i=0;i<2;i++) {
    const response=await fetch(origin+'/api/v2/sync',{method:'POST',headers:{Authorization:`Bearer ${ingestKey}`,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(response.status,200,await response.text());
  }
  const snapshot=await request(`/leaderboard?eventId=${id}`);assert.equal(snapshot.players[0].score,101);assert.equal(snapshot.teamScores[0].score,455);assert.equal(snapshot.event.mcSync.sequence,1);
  await write(`/admin/events/${id}/tournament`,{type:'open-vote'},'POST',409);
  await write(`/admin/events/${id}/players/${players[0].id}`,{score:999},'PATCH',409);
  await request('/ingest',{method:'POST',key:ingestKey,body:{eventId:id,players:[]},expected:409});
  await request(`/admin/events/${id}`,{method:'DELETE',body:{confirmName:'MC 同步联赛',confirmInProgress:true},expected:401});
  await write(`/admin/events/${id}`,{confirmName:'MC 同步联赛'},'DELETE',409);
  await write(`/admin/events/${id}`,{confirmName:'MC 同步联赛',confirmInProgress:'true'},'DELETE',409);
  await write(`/admin/events/${id}`,{confirmName:'wrong',confirmInProgress:true},'DELETE',409);
  await write(`/admin/events/${id}`,{confirmName:'MC 同步联赛',confirmInProgress:true},'DELETE');
  assert.equal((await fetch(origin+'/api/v2/sync',{method:'POST',headers:{Authorization:`Bearer ${ingestKey}`,'Content-Type':'application/json'},body:JSON.stringify({...body,sequence:2})})).status,404);
  assert.equal((await fetch(origin+`/api/v2/sync/config?eventId=${id}&serverId=mc-main&runId=test-run`,{headers:{Authorization:`Bearer ${ingestKey}`}})).status,404);
  await stop();await start();await request(`/leaderboard?eventId=${id}`,{expected:404});
});
test('League import, external voting, score sync, auth, SSE isolation and restart persistence', {timeout:40000}, async t => {
  await start(); t.after(stop);
  assert.equal((await request('/leaderboard')).total,0);
  await request('/admin/events',{expected:401}); await request('/admin/events',{key:ingestKey,expected:401});
  await request('/admin/events?key='+adminKey,{expected:401});
  await write('/admin/events',{name:'Invalid initial status',status:'invalid'},'POST',400);
  const initialA=(await write('/admin/events',{name:'SRC A',teamSize:3},'POST',201)).event;
  const initialB=(await write('/admin/events',{name:'SRC B',status:'live',teamSize:3},'POST',201)).event;
  const a=initialA.id, b=initialB.id;
  for (const extension of ['csv','json']) {
    const response=await fetch(origin+`/players-template.${extension}`);
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-disposition'),/attachment; filename="SRC-players-template/);
    const content=await response.text();
    const preview=await write(`/admin/events/${a}/import`,{...(extension==='csv'?{csv:content}:{players:JSON.parse(content)}),dryRun:true});
    assert.equal(preview.count,24,'downloaded template is ready to import');
    assert.equal(new Set(preview.players.map(p=>p.team)).size,8);
    assert.ok(preview.players.every(p=>p.score===0));
  }
  assert.equal(initialA.status,'upcoming','initial status defaults to upcoming');
  assert.equal(initialB.status,'live','selected initial status is saved');
  assert.equal(initialB.published,false,'live selection still creates a private draft');
  assert.equal(initialB.tournament.phase,'setup','live selection allows roster preparation');
  await write(`/admin/events/${b}/games/bunny-party`,{logo:'/assets/games/bunny-party.png'},'PATCH');
  assert.equal((await request(`/admin/events/${b}`,{key:adminKey})).event.status,'live','game config edits retain initial status');
  await write('/vote/start',{eventId:b,round:1,durationSeconds:1},'POST',400);
  const settingPath=`/admin/events/${a}/games/bunny-party`;
  await write(`/admin/events/${a}/games/mirror-maze`,{name:'镜像像镜'},'PATCH',404);
  await request(settingPath,{method:'PATCH',key:ingestKey,body:{name:'Unauthorized'},expected:401});
  const png=fs.readFileSync(path.join(root,'public/assets/games/frost-hunt.png'));
  const configured=await write(settingPath,{name:'派对冠军赛',gameId:'party_live',logoData:'data:image/png;base64,'+png.toString('base64')},'PATCH');
  const customLogo=configured.game.logo;
  assert.deepEqual(Buffer.from(await (await fetch(origin+customLogo)).arrayBuffer()),png,'uploaded logo is served exactly');
  await write(settingPath,{gameId:'frost-hunt'},'PATCH',409);
  await write(settingPath,{gameId:'bad/path'},'PATCH',400);
  await write(settingPath,{logo:'javascript:alert(1)'},'PATCH',400);
  await write(settingPath,{name:'partial write',logoData:'data:image/png;base64,SGVsbG8='},'PATCH',400);
  assert.equal((await request(`/admin/events/${a}`,{key:adminKey})).event.tournament.games[0].name,'派对冠军赛','invalid upload is atomic');
  await request(`/leaderboard?eventId=${a}`,{expected:404});
  await write(`/admin/events/${a}/publish`,{},'POST',400);
  assert.equal((await write(`/admin/events/${a}/import`,{players:roster,dryRun:true})).count,24);
  assert.equal((await request(`/admin/events/${a}`,{key:adminKey})).total,0);
  await write(`/admin/events/${a}/import`,{players:roster});
  await write(`/admin/events/${a}/import`,{players:[{name:'TooMany',team:roster[0].team}]},'POST',400);
  await write(`/admin/events/${a}/import`,{players:[{name:'Player0',score:999}]},'POST',400);
  await write(`/admin/events/${b}/import`,{players:roster});
  await write(`/admin/events/${a}/publish`,{}); await write(`/admin/events/${b}/publish`,{}); await write(`/admin/events/${a}/activate`,{});
  assert.equal((await request(`/leaderboard?eventId=${a}`)).total,0,'event publication does not announce confirmed rosters');
  await releaseRoster(a); await releaseRoster(b);
  const catalog=(await request(`/games?eventId=${a}`)).games;
  assert.equal(catalog.length,13,'twelve regular games plus the final');
  assert.ok(!catalog.some(game=>game.id==='mirror-maze'));
  assert.equal(catalog[0].gameId,'party_live');
  assert.equal((await request(`/games?eventId=${b}`)).games[0].name,'兔叽轰趴','game settings isolated by league');
  const pinned=await stream(`/stream?eventId=${a}`), following=await stream('/stream'); t.after(()=>pinned.close());t.after(()=>following.close());
  await pinned.waitFor(x=>x.event==='snapshot'); await following.waitFor(x=>x.event==='snapshot');
  const ingest=(route,body,expected=200)=>request(route,{method:'POST',key:ingestKey,body,expected});
  await ingest('/vote/start',{eventId:a,round:1,durationSeconds:1});
  await ingest('/vote/start',{eventId:a,round:1,durationSeconds:1});
  assert.equal((await request(`/leaderboard?eventId=${a}`)).event.status,'live','voting automatically changes upcoming to live');
  const result={eventId:a,round:1,gameId:'party_live',multiplier:1.5};
  await ingest('/vote/result',result,409);
  await write(`/admin/events/${a}/players/player0`,{team:roster[3].team},'PATCH',400);
  await new Promise(resolve=>setTimeout(resolve,1100));
  assert.equal((await request(`/leaderboard?eventId=${a}`)).event.tournament.phase,'voting');
  await ingest('/vote/result',result); await ingest('/vote/result',result);
  assert.equal((await request(`/leaderboard?eventId=${a}`)).event.currentGame,'派对冠军赛');
  assert.equal((await request(`/leaderboard?eventId=${a}`)).event.tournament.rounds[0].logo,customLogo);
  await pinned.waitFor(x=>x.event==='snapshot' && x.data.event?.tournament?.phase==='playing');
  await ingest('/ingest',{eventId:a,gameId:'party_live',mode:'set',players:roster.map((p,i)=>({name:p.name,score:100+i})),teams:TEAMS.map((team,i)=>({name:team.name,rawScore:303+i*9}))});
  assert.equal((await request(`/players/player0?eventId=${a}`)).player.score,100);
  const scored=await request(`/leaderboard?eventId=${a}`);
  const exported=await request(`/export?eventId=${a}`);
  assert.equal(scored.summary.totalScore,2676,'summary contains raw personal points');
  assert.deepEqual(exported.teamScores,scored.teamScores,'export uses the same independent team totals');
  assert.equal(scored.teamScores.find(team=>team.name===TEAMS[0].name).score,455,'303 raw team points round once at 1.5x');
  assert.equal(exported.players.find(player=>player.id==='player0').score,100);
  assert.equal((await request(`/players/player0?eventId=${b}`)).player.score,0);
  const pauseCommand={eventId:a,pauseId:'player-reconnect-1',reason:'等待选手重新连接'};
  await request('/match/pause',{method:'POST',body:pauseCommand,expected:401});
  await ingest('/match/pause',{pauseId:'missing-event'},400);
  await ingest('/match/pause',pauseCommand);
  const pausedUpdate=await pinned.waitFor(x=>x.event==='snapshot'&&x.data.event?.tournament.pause?.id===pauseCommand.pauseId);
  const pausedAt=pausedUpdate.event.tournament.pause.startedAt;
  await ingest('/match/pause',pauseCommand);
  assert.equal((await request(`/leaderboard?eventId=${a}`)).event.tournament.pause.startedAt,pausedAt);
  await ingest('/ingest',{eventId:a,gameId:'party_live',mode:'set',players:[{name:'Player0',score:999}]},409);
  assert.equal((await request(`/players/player0?eventId=${a}`)).player.score,100);
  await ingest('/match/resume',{eventId:a,pauseId:'wrong-pause'},409);
  await ingest('/match/resume',{eventId:a,pauseId:pauseCommand.pauseId});
  await ingest('/ingest',{eventId:a,gameId:'bunny-party',mode:'add',players:[{name:'Player0',score:10}]},400);
  await write(settingPath,{name:'派对赛新版',gameId:'party_live_v2',logo:'/assets/games/carrot-clash.png'},'PATCH');
  assert.equal((await request(`/players/player0?eventId=${a}`)).player.score,100,'renaming preserves score');
  await ingest('/round/complete',{eventId:a,gameId:'party_live_v2'},400);
  await ingest('/round/complete',{eventId:a,gameId:'party_live_v2',restSeconds:60});
  const restDeadline=(await request(`/leaderboard?eventId=${a}`)).event.tournament.rest.endsAt;
  await ingest('/round/complete',{eventId:a,gameId:'party_live_v2',restSeconds:60});
  assert.equal((await request(`/leaderboard?eventId=${a}`)).event.tournament.rest.endsAt,restDeadline);
  await ingest('/vote/start',{eventId:a,round:2,durationSeconds:1},409);
  await ingest('/vote/result',result);
  await write(`/admin/events/${a}/games/frost-hunt`,{gameId:'party_live'},'PATCH',409);
  assert.equal((await request(`/leaderboard?eventId=${a}`)).event.tournament.rounds.length,1);
  await ingest('/match/pause',{eventId:a,pauseId:'pause-rest-before-restart'});
  await write(`/admin/events/${b}/activate`,{}); await following.waitFor(x=>x.event==='snapshot'&&x.data.event.id===b);
  assert.ok(!pinned.frames.some(x=>x.event==='snapshot'&&x.data.event.id===b));
  await pinned.close();await following.close();await stop();
  const savedFile=path.join(dataDir,'leagues',`${a}.json`);
  const database=new LeagueDatabase(path.join(dataDir,'leaderboard.json'));
  const oldCatalog=database.read(savedFile);
  oldCatalog.event.tournament.games.push({id:'mirror-maze',gameId:'mirror_live',name:'镜像像镜'});
  database.write(savedFile,oldCatalog); database.close();
  await start();
  assert.equal((await request('/events')).activeEventId,b);
  const savedB=(await request(`/leaderboard?eventId=${b}`)).event;
  assert.equal(savedB.status,'live','initial status survives imports, publishing and restart');
  assert.equal(savedB.tournament.phase,'setup');
  const saved=await request(`/leaderboard?eventId=${a}`); assert.equal(saved.event.tournament.phase,'between'); assert.equal(saved.total,24);
  assert.equal(saved.event.tournament.pause.id,'pause-rest-before-restart');
  assert.equal(saved.event.tournament.rest.endsAt,restDeadline,'paused rest is preserved across restart');
  const resumed=(await ingest('/match/resume',{eventId:a,pauseId:'pause-rest-before-restart'})).event.tournament;
  assert.equal(resumed.rest.endsAt,restDeadline+resumed.pauseHistory.at(-1).resumedAt-saved.event.tournament.pause.startedAt);
  assert.equal(resumed.pause,null);
  assert.equal(saved.event.tournament.games.length,13,'old catalogs are migrated without resetting the event');
  assert.ok(!saved.event.tournament.games.some(game=>game.id==='mirror-maze')); 
  assert.equal((await request(`/players/player0?eventId=${a}`)).player.score,100);
  assert.equal((await request(`/games?eventId=${a}`)).games[0].gameId,'party_live_v2','game settings survive restart');
  assert.deepEqual(Buffer.from(await (await fetch(origin+customLogo)).arrayBuffer()),png,'uploaded logo survives restart');
  await write('/reset',{eventId:a},'POST',400);
  assert.match(await (await fetch(origin+'/api/v1/avatar/not%20valid')).text(),/fill="#000"/);
  for(const route of ['/','/admin','/app.js','/admin.js','/assets/games/bunny-party.png']) assert.equal((await fetch(origin+route)).status,200,route);
  for(const route of ['/api-docs','/api-docs.html','//api-docs.html','/API-DOCS.HTML','/api/v1/schema']) {
    assert.equal((await fetch(origin+route)).status,401,route);
    if(!route.includes('API-DOCS')) assert.equal((await fetch(origin+route,{headers:{Authorization:'Bearer '+adminKey}})).status,200,route);
  }
  for(const route of ['/debug.js','/debug','/DEBUG.JS','//debug.js','/%64ebug.js']) assert.equal((await fetch(origin+route)).status,404,route);
  assert.equal((await fetch(origin+'/data/admin-key.txt')).status,404);
});

test('only administrators can configure official streams, and viewers receive changes immediately', async t => {
  await start(); t.after(stop);
  const event = (await write('/admin/events', { name: '官方视角权限测试', status: 'live' }, 'POST', 201)).event;
  const id = event.id, route = `/admin/events/${id}`;
  await write(route + '/import', { players: [roster[0]] });
  await write(route + '/publish', {}); await write(route + '/activate', {});
  const streamUrl = 'https://live.bilibili.com/1234567';
  await request(route, { method: 'PATCH', body: { streamUrl }, expected: 401 });
  await request(route, { method: 'PATCH', key: ingestKey, body: { streamUrl }, expected: 401 });
  await request('/event', { method: 'POST', key: ingestKey, body: { eventId: id, streamUrl }, expected: 401 });
  await write(route, { streamUrl: streamUrl + '?from=share' }, 'PATCH');
  assert.deepEqual((await request(`/streams?eventId=${id}`)).players, [{
    id: 'official', kind: 'official', name: '官方视角', team: '', roomId: '1234567', streamUrl,
  }]);
  const feed = await stream(`/stream?eventId=${id}`); t.after(() => feed.close());
  await feed.waitFor(frame => frame.event === 'streams' && frame.data.players[0]?.roomId === '1234567');
  await request('/ingest', { method: 'POST', key: ingestKey, body: { eventId: id, event: { streamUrl: '' }, players: [] }, expected: 403 });
  assert.equal((await request(`/leaderboard?eventId=${id}`)).event.streamUrl, streamUrl);
  await write(route, { streamUrl: 'https://live.bilibili.com/7654321' }, 'PATCH');
  await feed.waitFor(frame => frame.event === 'streams' && frame.data.players[0]?.roomId === '7654321');
  await write('/event', { eventId: id, streamUrl: '' });
  await feed.waitFor(frame => frame.event === 'streams' && frame.data.players.length === 0);
  assert.deepEqual((await request(`/streams?eventId=${id}`)).players, []);
  await feed.close();
});

test('stream moderation requires admin and same origin, separates current and future scopes and survives restart', async t => {
  await start(); t.after(stop);
  const playerId = 'abcdef01-2345-6789-abcd-ef0123456789';
  const create = async (name, status) => {
    const id = (await write('/admin/events', { name, status }, 'POST', 201)).event.id;
    await write(`/admin/events/${id}/import`, { players: [{ ...roster[0], id: playerId }] });
    await write(`/admin/events/${id}/publish`, {});
    return id;
  };
  const id = await create('直播展示管理当前届', 'live'), futureId = await create('直播展示管理未来届', 'upcoming');
  const route = `/admin/events/${id}/streams`, futureRoute = `/admin/events/${futureId}/streams`;
  await request(route, { expected: 401 });
  await request(route, { key: ingestKey, expected: 401 });
  await request(route, { method: 'PATCH', body: { playerId, eventVisible: false }, expected: 401 });
  await request(route, { method: 'PATCH', key: ingestKey, body: { playerId, eventVisible: false }, expected: 401 });
  const crossSite = await fetch(origin + '/api/v1' + route, { method: 'PATCH', headers: {
    Authorization: `Bearer ${adminKey}`, Origin: 'https://other.example', 'Content-Type': 'application/json',
  }, body: JSON.stringify({ playerId, eventVisible: false }) });
  assert.equal(crossSite.status, 403);
  for (const body of [{ playerId, eventVisible: 'false' }, { playerId, futureVisible: 1 }, { playerId, eventVisible: false, streamUrl: '' }]) {
    await write(route, body, 'PATCH', 400);
  }
  await write(route, { playerId: 'unknown', eventVisible: false }, 'PATCH', 404);
  const before = await request(`/leaderboard?eventId=${id}`);
  const initial = await request(route, { key: adminKey });
  assert.equal(initial.players[0].id, playerId);
  assert.equal(initial.players[0].inRoster, true);
  assert.equal(initial.players[0].streamUrl, '');
  assert.equal(initial.players[0].eventVisible, true);
  assert.equal(initial.players[0].futureVisible, true);
  const futureHidden = await write(route, { playerId: playerId.replaceAll('-', '').toUpperCase(), futureVisible: false }, 'PATCH');
  assert.equal(futureHidden.players[0].eventVisible, true, 'future-only edits preserve the selected edition');
  assert.equal(futureHidden.players[0].futureVisible, false);
  assert.equal((await request(futureRoute, { key: adminKey })).players[0].eventVisible, false);
  const newId = await create('直播展示管理新届', 'upcoming');
  assert.equal((await request(`/admin/events/${newId}/streams`, { key: adminKey })).players[0].eventVisible, false);
  await write(route, { playerId, eventVisible: false, futureVisible: true }, 'PATCH');
  assert.deepEqual(await request(`/leaderboard?eventId=${id}`), before, 'moderation does not alter roster, scores, timestamps or public snapshots');
  assert.equal((await request(futureRoute, { key: adminKey })).players[0].eventVisible, true);
  await stop(); await start();
  const restored = await request(route, { key: adminKey });
  assert.equal(restored.players[0].eventVisible, false);
  assert.equal(restored.players[0].futureVisible, true);
  await write(`/admin/events/${id}/players/${playerId}`, {}, 'DELETE');
  const absent = (await request(route, { key: adminKey })).players.find(player => player.id === playerId);
  assert.equal(absent.inRoster, false);
  assert.equal(absent.eventVisible, false);
  const unhidden = await write(route, { playerId, eventVisible: true }, 'PATCH');
  assert.equal(unhidden.players.find(player => player.id === playerId).eventVisible, true);
});

test('Past leagues import final scores, publish rankings and stay archived across edits and restart', {timeout:20000}, async t => {
  await start(); t.after(stop);
  const event=(await write('/admin/events',{name:'SRC 往届联赛',status:'ended'},'POST',201)).event;
  const id=event.id;
  assert.equal(event.status,'ended'); assert.equal(event.tournament.phase,'archived');
  assert.equal(event.published,false); assert.equal(event.tournament.final.winner,null);
  await request(`/leaderboard?eventId=${id}`,{expected:404});
  await write(`/admin/events/${id}/publish`,{},'POST',400);
  const csv='name,team,score,avatar\n'+roster.map((p,i)=>`${p.name},${p.team},${1000+i*10},black`).join('\n');
  assert.equal((await write(`/admin/events/${id}/import`,{csv,dryRun:true})).count,24);
  assert.equal((await request(`/admin/events/${id}`,{key:adminKey})).total,0);
  await write(`/admin/events/${id}/import`,{csv});
  for (const score of [-1,1.5,1e12+1]) await write(`/admin/events/${id}/players/player0`,{score},'PATCH',400);
  await write(`/admin/events/${id}/players/player0`,{score:2000},'PATCH');
  await write(`/admin/events/${id}/games/bunny-party`,{name:'往届游戏名'},'PATCH');
  await write(`/admin/events/${id}`,{description:'往届最终积分榜'},'PATCH');
  await write(`/admin/events/${id}`,{streamUrl:'https://live.bilibili.com/blanc/1234567?from=share'},'PATCH');
  assert.equal((await request(`/admin/events/${id}`,{key:adminKey})).event.streamUrl,'https://live.bilibili.com/1234567','完整的 B站直播地址去除分享参数并保存');
  for (const bad of ['live.bilibili.com/1234567','https://b23.tv/room','https://www.bilibili.com/video/BV123','http://live.bilibili.com/1','https://user:pass@live.bilibili.com/1',42]) await write(`/admin/events/${id}`,{streamUrl:bad},'PATCH',400);
  await write(`/admin/events/${id}`,{streamUrl:'   '},'PATCH');
  assert.equal((await request(`/admin/events/${id}`,{key:adminKey})).event.streamUrl,'','空白直播地址可清除');
  await write(`/admin/events/${id}`,{streamUrl:'https://live.bilibili.com/1234567'},'PATCH');
  await write(`/admin/events/${id}/publish`,{});

  assert.ok((await request('/events')).events.some(e=>e.id===id&&e.status==='ended'));
  let snapshot=await request(`/leaderboard?eventId=${id}`);
  assert.equal(snapshot.players[0].id,'player0'); assert.equal(snapshot.players[0].score,2000);
  assert.equal(snapshot.event.streamUrl,'https://live.bilibili.com/1234567','直播地址随排行榜快照下发到前台');
  assert.equal((await request(`/teams?eventId=${id}`)).teams[0].score,null);
  await write(`/admin/events/${id}/tournament`,{type:'archive-scores',teams:TEAMS.map((team,i)=>({name:team.name,score:4030-i*100}))});
  assert.equal((await request(`/teams?eventId=${id}`)).teams[0].score,4030);
  assert.equal(snapshot.event.status,'ended'); assert.deepEqual(snapshot.event.tournament.rounds,[]);
  const {scoreboard}=await import('../public/tournament.js');
  assert.equal(scoreboard((await request(`/leaderboard?eventId=${id}`)).event.tournament,snapshot.players).teams[0].score,4030,'browser scoreboard uses imported totals');
  for (const route of ['/vote/start','/vote/result','/final/start']) {
    await request(route,{method:'POST',key:ingestKey,body:{eventId:id,round:1,durationSeconds:1,gameId:'bunny-party'},expected:400});
  }
  for (const gameId of [undefined,'bunny-party']) await request('/ingest',{method:'POST',key:ingestKey,body:{eventId:id,gameId,mode:'set',players:[{id:'player0',score:1}]},expected:400});
  await write(`/admin/events/${id}/tournament`,{type:'open-vote'},'POST',400);
  await write(`/admin/events/${id}/tournament`,{type:'final-tick'},'POST',400);
  await write(`/admin/events/${id}`,{status:'live'},'PATCH',400);
  await stop(); await start();
  snapshot=await request(`/leaderboard?eventId=${id}`);
  assert.equal(snapshot.event.tournament.phase,'archived'); assert.equal(snapshot.event.status,'ended');
  assert.equal(snapshot.players[0].score,2000); assert.equal(snapshot.event.tournament.final.winner,null);
});
