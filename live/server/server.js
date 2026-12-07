import http from 'node:http';
import path from 'node:path';
import config from './config.js';
import { Leagues } from './leagues.js';
import siteBridge from './site-bridge.cjs';
import siteFiling from './site-filing.cjs';
import {createSiteEvents} from './site-events.js';
import {createSiteGames} from './site-games.js';
import {teamTemplateRosters} from './team-template-rosters.js';
import {hasRosterPublication,publicRosterPlayers} from './roster-publication.js';
import {createRosterPublicationRoutes} from './roster-publication-routes.js';
import {createRosterHistoryRoutes} from './roster-history.js';
import {createObsAccess} from './obs-access.js';
import { isAdmin, canIngest, adminKeyFile, prepareAdmin, adminAccess } from './auth.js';
import { serveAvatar } from './avatars.js';
import { object, eventFields, ingestFields, playersFields, fail } from './validation.js';
import { parsePlayerCSV } from '../public/csv.js';
import { catalogGames, resolveGameId, FORMAT, FINAL } from '../public/catalog.js';
import { updateGame, serveGameLogo } from './game-settings.js';
import { validateRosterChange, tournamentAction, tickTournament } from './competition.js';
import { syncConfig, receiveSync } from './mc-sync.js';
import {lookupPlayer,bindWithPlayerProfiles} from './player-profiles.js';
import { scoreboard } from '../public/tournament.js';
import { sendJson, corsHeaders, readJsonBody, clientIp, RateLimiter, serveStatic } from './utils.js';
import protection from './web-protection.cjs';
import { RulesStore } from './rules.js';
import { defaultRules } from '../public/rules.js';
import { resultState, saveManualResult } from './manual-result.js';
import {saveRoundBreakdown} from './round-breakdown.js';
import { createPlayerStreams } from './player-streams.js';
import {streamWindow} from '../public/bilibili.js';

const leagues = new Leagues();
const rulesStore = new RulesStore(leagues.storage, config.dataFile);
const siteEvents=createSiteEvents(leagues);
const siteGames=createSiteGames(leagues);
const playerStreams=createPlayerStreams(leagues);
const sitePoll=process.env.SRC_MAIN_INTERNAL_URL?siteBridge.poll(()=>siteEvents.sync()):null;
const gamePoll=process.env.SRC_MAIN_INTERNAL_URL?siteBridge.poll(()=>siteGames.sync()):null;
const streamPoll=process.env.SRC_REGISTRATION_INTERNAL_URL?siteBridge.poll(()=>playerStreams.sync(),5000):null;
const streamWindowClock=setInterval(()=>playerStreams.tick(),1000);
streamWindowClock.unref();
const siteSyncView=()=>({...siteEvents.view(),gameCatalog:siteGames.view(),playerStreams:playerStreams.view(),error:siteEvents.view().error||siteGames.view().error||playerStreams.view().error});
const limiter = new RateLimiter(config.ingestRateLimit);
const loginLimiter = new RateLimiter(20);
const loginThrottle = new protection.LoginThrottle({ stateFile: path.join(path.dirname(config.dataFile), 'login-throttle.json') });
const avatarLimiter = new RateLimiter(240);
const playerVisibilityLimiter = new RateLimiter(60);
const obsAccess=createObsAccess({accountSession:adminAccess.accountSession,sendJson});
const rosterPublicationRoutes=createRosterPublicationRoutes({leagues,bridge:siteBridge,access:adminAccess,readJsonBody,sendJson,fail,mutationAllowed:req=>limiter.check(clientIp(req))});
const rosterHistoryRoutes=createRosterHistoryRoutes({leagues,bridge:siteBridge,sendJson,fail});
const sseClients = new Set();
const startedAt = Date.now();

const server = http.createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  handle(req, res).catch(error => {
    const status = error.statusCode || (error instanceof URIError ? 400 : 500);
    if (status === 500) console.error('[http]', error);
    if (!res.headersSent) {
      if (error.retryAfter) res.setHeader('Retry-After', error.retryAfter);
      sendJson(res, status, { ok: false, error: status === 500 ? '服务暂时不可用，请重试' : error.message, ...(error.details ? { details: error.details } : {}) });
    }
    else res.end();
  });
});

function alignPlayers(store, players) {
  return players.map(p => {
    const existing = [...store.players.values()].find(old => old.name.toLowerCase() === p.name?.toLowerCase());
    if (existing && p.id && existing.id !== p.id) fail(`玩家 ${p.name} 已存在，请使用原 ID：${existing.id}`, 409);
    return existing && !p.id ? { ...p, id: existing.id } : p;
  });
}

async function handle(req, res) {
  let url;
  try { url = new URL(req.url.replace(/^\/+/, '/'), 'http://localhost'); }
  catch { fail('请求地址不正确', 400); }
  const pathname = url.pathname;
  const method = req.method || 'GET';
  if(['/api/live-status','/api/v1/live-status'].includes(pathname)){
    res.setHeader('Cache-Control','no-store');
    if(method!=='GET')return sendJson(res,405,{ok:false,error:'请使用 GET 请求'},{Allow:'GET'});
    const store=leagues.isPublic(leagues.activeId)?leagues.stores.get(leagues.activeId):null;
    const window=store?streamWindow(store.event,Date.now(),leagues.activeId):null;
    return sendJson(res,200,{ok:true,running:window?.visible===true&&window.phase==='live'});
  }
  if (['/obs', '/obs/', '/obs.html', '/obs/scenes', '/obs/scenes/', '/obs-scenes.html', '/obs/transition', '/obs/transition/', '/obs-transition.html', '/obs/scoreboard', '/obs/scoreboard/', '/obs-scoreboard.html'].includes(pathname)) {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
  }
  if (config.mainOrigin && pathname === '/') {
    res.removeHeader('X-Frame-Options');
    res.setHeader('Content-Security-Policy', `frame-ancestors 'self' ${config.mainOrigin}`);
  }
  if(await obsAccess(req,res,url))return;
  if(await rosterPublicationRoutes(req,res,url))return;
  if(await rosterHistoryRoutes(req,res,url))return;
  if(pathname==='/api/account/avatar'&&method==='GET'){
    const image=await adminAccess.accountAvatar(req);
    if(!image)return sendJson(res,401,{error:'请先登录'},{'Cache-Control':'private, no-store','Vary':'Cookie'});
    const avatarHeaders={'Cache-Control':image.cacheControl,'Vary':'Cookie','X-Avatar-Source':image.fallback?'fallback':image.format==='skin'?'minecraft':'player','X-Avatar-Format':image.format,'X-Avatar-Version':image.version,'X-Avatar-State':image.state};
    if(image.etag)avatarHeaders.ETag=image.etag;
    if(image.notModified)return res.writeHead(304,avatarHeaders).end();
    res.writeHead(200,{'Content-Type':'image/png',...avatarHeaders});return res.end(image.bytes);
  }
  if(pathname==='/api/account/session'&&method==='GET'){
    await prepareAdmin(req);return sendJson(res,200,{player:await adminAccess.accountSession(req),admin:isAdmin(req)},{'Cache-Control':'private, no-store','Vary':'Cookie'});
  }
  if(pathname==='/api/account/logout'&&method==='POST'){
    if(!adminAccess.sameOrigin(req))fail('请求来源不正确',403);
    await adminAccess.logoutAccount(req);
    return sendJson(res,200,{ok:true},{'Set-Cookie':[adminAccess.playerCookie(),adminAccess.cookie('live','',0)]});
  }
  if(pathname==='/api/site-footer'&&method==='GET')return sendJson(res,200,{filing:await siteFiling.read()});
   
  if(pathname==='/api/internal/site-team-template-rosters'){
    if(!siteBridge.authorized(req))fail('无权访问',403);
    if(method!=='GET')fail('请使用 GET 请求',405);
    return sendJson(res,200,teamTemplateRosters(leagues.stores),{'Cache-Control':'private, no-store'});
  }
  for (const store of leagues.stores.values()) tickTournament(store);
  if (method === 'OPTIONS') { res.writeHead(204, corsHeaders()); return res.end(); }
  const assetPath=path.posix.normalize(decodeURIComponent(pathname).replaceAll('\\','/')).toLowerCase().replace(/[. ]+$/,'');
  if (/(^|\/)debug[^/]*(?:\/|$)/.test(assetPath)) fail('页面不存在',404);
  if (['/api-docs','/api-docs/','/api-docs.html','/api-docs.js','/api/v1/schema'].includes(assetPath)) {
    await prepareAdmin(req); if(!isAdmin(req)) fail('请先登录管理后台',401);
    res.setHeader('Cache-Control','no-store');
  }
  if (!pathname.startsWith('/api/')) {
    if (!['GET', 'HEAD'].includes(method)) fail('不支持的请求方法', 405);
    if (!await serveStatic(req, res)) { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<h1>页面不存在</h1><a href="/">返回 SRC Live</a>'); }
    return;
  }
  if(pathname==='/api/internal/site-status'&&method==='GET'){if(!siteBridge.authorized(req))fail('无权访问',403);return sendJson(res,200,siteSyncView());}
  const avatarMatch = pathname.match(/^\/api\/v1\/avatar\/([^/]+)$/);
  if (avatarMatch && method === 'GET') {
    if (!avatarLimiter.check(clientIp(req))) { res.writeHead(302, { Location: '/black-avatar.svg' }); return res.end(); }
    return serveAvatar(decodeURIComponent(avatarMatch[1]), res);
  }
  if (pathname === '/api/v1/viewer' && method === 'GET') {
    await prepareAdmin(req);
    return sendJson(res,200,{admin:isAdmin(req)},{'Cache-Control':'private, no-store','Vary':'Cookie'});
  }
  if (pathname === '/api/v1/health' && method === 'GET') return sendJson(res, 200, { ok: true, service: 'src-live-web', version: 3, uptimeMs: Date.now() - startedAt, sseClients: sseClients.size, authRequired: true });
  if (pathname === '/api/v1/player/stream-visibility') {
    res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('Vary', 'Cookie');
    const account = await adminAccess.accountSession(req);
    if (!account) fail('请先登录玩家账号', 401);
    const identity = playerStreams.playerVisibility(account).player;
    if (method === 'GET') {
      if ([...url.searchParams.keys()].some(key => key !== 'eventId') || url.searchParams.getAll('eventId').length > 1) fail('直播展示设置包含未知参数');
      return sendJson(res, 200, playerStreams.playerVisibility(account, url.searchParams.has('eventId') ? url.searchParams.get('eventId') : undefined), { 'Cache-Control': 'private, no-store', Vary: 'Cookie' });
    }
    if (method === 'PATCH') {
      if (!req.headers.origin || !adminAccess.sameOrigin(req)) fail('请求来源不正确', 403);
      if (!playerVisibilityLimiter.check(`${clientIp(req)}:${identity.uuid}`)) fail('操作过于频繁，请稍后再试', 429);
      if (url.searchParams.size) fail('请在请求内容中选择赛事');
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) fail('请使用 JSON 操作', 415);
      return sendJson(res, 200, playerStreams.setPlayerVisibility(account, await readJsonBody(req, 4096)), { 'Cache-Control': 'private, no-store', Vary: 'Cookie' });
    }
    fail('不支持的请求方法', 405);
  }
  if (pathname === '/api/v1/rules' && method === 'GET') return sendJson(res, 200, { ok: true, ...rulesStore.read() }, { 'Cache-Control': 'no-store' });
  if (pathname.startsWith('/api/v1/game-logos/') && method === 'GET') return serveGameLogo(pathname.slice('/api/v1/game-logos/'.length), res);
  if (pathname === '/api/v1/games' && method === 'GET') {
    const store = leagues.get(url.searchParams.get('eventId') || leagues.activeId);
    return sendJson(res, 200, { ok: true, eventId: store.event.id, games: catalogGames(store.event.tournament) });
  }
  if (pathname === '/api/v1/schema' && method === 'GET') return sendJson(res, 200, schema());

  if (pathname === '/api/v2/sync' || pathname === '/api/v2/sync/config') {
    if (!canIngest(req)) fail('上报密钥无效',401);
    if (!limiter.check(clientIp(req))) fail('请求过于频繁',429);
    if (pathname.endsWith('/config') && method === 'GET') {
      const store=leagues.get(url.searchParams.get('eventId'),true);
      return sendJson(res,200,{ok:true,...syncConfig(store,url.searchParams.get('serverId'),url.searchParams.get('runId'))});
    }
    if (pathname === '/api/v2/sync' && method === 'POST') {
      const body=object(await readJsonBody(req));
      if (!body.eventId) fail('缺少 eventId');
      const result=receiveSync(leagues.get(body.eventId,true),body);
      return sendJson(res,200,{ok:true,...result});
    }
    fail('不支持的请求方法',405);
  }
  if(pathname.startsWith('/api/v1/admin/') && !adminAccess.sameOrigin(req))fail('请求来源不正确',403);
  if(pathname==='/api/v1/admin/login'&&method==='POST'){
    if(!loginLimiter.check(clientIp(req)))fail('尝试次数过多，请稍后再试',429);
    const attempt = loginThrottle.begin(clientIp(req), 'live-admin');
    const input=await readJsonBody(req,4096);
    if(!adminAccess.validPassword('live',input.password))fail('密码不正确',401);
    attempt.success();
    return sendJson(res,200,{ok:true},{'Set-Cookie':adminAccess.sign('live')});
  }
  if(pathname==='/api/v1/admin/logout'&&method==='POST'){await adminAccess.logoutAccount(req);return sendJson(res,200,{ok:true},{'Set-Cookie':[adminAccess.cookie('live','',0),adminAccess.playerCookie('',0)]});}
  if (pathname.startsWith('/api/v1/admin/')) {
    await prepareAdmin(req);
    if (!isAdmin(req)) {
      const allowed = loginLimiter.check(clientIp(req));
      fail(allowed ? '管理密钥无效，请重新登录' : '尝试次数过多，请稍后再试', allowed ? 401 : 429);
    }
    if (method !== 'GET' && !limiter.check(clientIp(req))) fail('操作过于频繁，请稍后再试', 429);
    if (pathname === '/api/v1/admin/session' && method === 'GET') return sendJson(res, 200, { ok: true });
    if (pathname === '/api/v1/admin/rules') {
      if (method === 'GET') return sendJson(res, 200, { ok: true, ...rulesStore.read(), defaults: defaultRules }, { 'Cache-Control': 'no-store' });
      if (method === 'PATCH') {
        const saved = rulesStore.save(await readJsonBody(req, 100 * 1024));
        for (const client of sseClients) {
          if (client.res.writableLength > 1024 * 1024) { client.res.end(); continue; }
          frame(client.res, 'rules', saved);
        }
        return sendJson(res, 200, { ok: true, ...saved }, { 'Cache-Control': 'no-store' });
      }
      fail('不支持的请求方法', 405);
    }
    if(pathname==='/api/v1/admin/site-sync'&&method==='GET')return sendJson(res,200,siteSyncView());
    if(pathname==='/api/v1/admin/site-sync'&&method==='POST'){await siteEvents.sync();if(siteGames.view().enabled)await siteGames.sync();return sendJson(res,200,siteSyncView());}
    if(pathname==='/api/v1/admin/registration-rounds'&&method==='GET')return sendJson(res,200,await siteEvents.registrationRounds(),{'Cache-Control':'no-store'});
    if(pathname==='/api/v1/admin/registration-roster'&&method==='GET')return sendJson(res,200,await siteEvents.registrationPreview(url.searchParams.get('roundId'),url.searchParams.get('eventId')),{'Cache-Control':'no-store'});
    if(pathname==='/api/v1/admin/player-profile'&&method==='POST')return sendJson(res,200,{ok:true,player:await lookupPlayer(object(await readJsonBody(req)).name)},{'Cache-Control':'no-store'});
    if (pathname === '/api/v1/admin/events') {
      if (method === 'GET') return sendJson(res, 200, { ok: true, activeEventId: leagues.activeId, events: leagues.list(true) });
      if (method === 'POST') return sendJson(res, 201, { ok: true, event: await siteEvents.createShared(await readJsonBody(req)) });
    }
    const match = pathname.match(/^\/api\/v1\/admin\/events\/([^/]+)(?:\/(import|publish|activate|players|tournament|games|mc-sync|mc-config|roster-source|registration-import|result|streams|stream-games|sub-rounds)(?:\/([^/]+))?)?$/);
    if (match) {
      const id = decodeURIComponent(match[1]);
      const store = leagues.get(id, true);
      const action = match[2];
      if(action==='sub-rounds'&&!match[3]){
        if(method!=='PUT')return sendJson(res,405,{ok:false,error:'请使用 PUT 请求'},{Allow:'PUT'});
        if(!adminAccess.sameOrigin(req))fail('请求来源不正确',403);
        if(url.searchParams.size)fail('小回合接口不接受查询参数');
        if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))fail('请使用 JSON 提交小回合成绩',415);
        return sendJson(res,200,{ok:true,...saveRoundBreakdown(store,await readJsonBody(req,64*1024))},{'Cache-Control':'private, no-store'});
      }
      if (action === 'stream-games' && !match[3]) {
        if (method === 'GET') return sendJson(res, 200, { ok: true, ...playerStreams.adminList(store) }, { 'Cache-Control': 'private, no-store' });
        if (method === 'PATCH') return sendJson(res, 200, { ok: true, ...playerStreams.setGameRules(store, await readJsonBody(req, 16 * 1024)) }, { 'Cache-Control': 'private, no-store' });
        fail('不支持的请求方法', 405);
      }
      if (action === 'streams' && !match[3]) {
        if (method === 'GET') {
          if (playerStreams.view().enabled && !playerStreams.view().lastSuccess) await playerStreams.sync().catch(() => {});
          return sendJson(res, 200, { ok: true, ...playerStreams.adminList(store) }, { 'Cache-Control': 'private, no-store' });
        }
        if (method === 'PATCH') return sendJson(res, 200, { ok: true, ...playerStreams.setVisibility(store, await readJsonBody(req, 4096)) }, { 'Cache-Control': 'private, no-store' });
        fail('不支持的请求方法', 405);
      }
      if (action === 'result' && !match[3]) {
        if (method === 'GET') return sendJson(res, 200, { ok: true, ...resultState(store) }, { 'Cache-Control': 'no-store' });
        if (method === 'PATCH') {
          const account = await adminAccess.accountSession(req);
          const actor = account ? { type: 'signup', uuid: account.uuid, name: account.name } : { type: 'independent-admin' };
          const event = saveManualResult(store, await readJsonBody(req, 8192), actor); leagues.emit('events');
          return sendJson(res, 200, { ok: true, event }, { 'Cache-Control': 'no-store' });
        }
        fail('不支持的请求方法', 405);
      }
      if(action==='mc-config'&&method==='GET'){
        const binding=store.event.mcSync;if(!binding)fail('请先绑定 MC 服务器',409);
        if(config.apiKey.length<32)fail('请先在 live/.env 设置至少 32 位 SRC_API_KEY，再重启网站',409);
        const values={enabled:true,url:config.syncPublicOrigin || 'http://127.0.0.1:'+server.address().port,apiKey:config.apiKey,eventId:store.event.id,serverId:binding.serverId,runId:binding.runId};
        const yaml='websync:\n'+Object.entries(values).map(([k,v])=>'  '+k+': '+JSON.stringify(v)).join('\n')+'\n';
        return sendJson(res,200,{ok:true,yaml},{'Cache-Control':'no-store'});
      }
      if(action==='registration-import'&&method==='POST')return sendJson(res,200,{ok:true,event:await siteEvents.importRegistration(id,object(await readJsonBody(req)))});
      if(action==='roster-source'&&method==='POST')return sendJson(res,200,{ok:true,event:await siteEvents.mode(id,await readJsonBody(req))});
      if(['import','players'].includes(action)&&method!=='GET')siteEvents.guardRoster(store);
      if (action === 'mc-sync' && method === 'POST') return sendJson(res,200,{ok:true,binding:await bindWithPlayerProfiles(leagues,id,object(await readJsonBody(req)))});
      if (store.event.mcSync && ['import','players','tournament','games'].includes(action) && method !== 'GET') fail('此赛事已绑定 MC，请在游戏服务器操作',409);
      if (action === 'games' && method === 'PATCH' && match[3]) {
        const game = updateGame(store, decodeURIComponent(match[3]), await readJsonBody(req)); leagues.emit('events');
        return sendJson(res, 200, { ok: true, game, event: store.event });
      }
      if (action === 'tournament' && method === 'POST') {
        const event = tournamentAction(store, object(await readJsonBody(req))); leagues.emit('events');
        return sendJson(res, 200, { ok: true, event });
      }
      if (!action && method === 'DELETE') { const body=object(await readJsonBody(req)); leagues.remove(id,body.confirmName,body.confirmInProgress); return sendJson(res,200,{ok:true,activeEventId:leagues.activeId}); }
      if (!action && method === 'GET') return sendJson(res, 200, { ok: true, ...store.snapshot({ limit: store.players.size || 1, admin: true }) });
      if (!action && method === 'PATCH'){const input=await readJsonBody(req);siteEvents.guardSchedule(store,input);return sendJson(res,200,{ok:true,event:await siteEvents.updateShared(id,input)});}
      if (action === 'publish' && method === 'POST') return sendJson(res, 200, { ok: true, event: leagues.publish(id) });
      if (action === 'activate' && method === 'POST') { leagues.activate(id); return sendJson(res, 200, { ok: true, activeEventId: id }); }
      if (action === 'import' && method === 'POST') {
        const body = object(await readJsonBody(req));
        if (body.mode !== undefined && !['merge', 'replace'].includes(body.mode)) fail('导入 mode 须为 merge 或 replace');
        let raw = body.players;
        if (body.csv !== undefined) { try { raw = parsePlayerCSV(body.csv); } catch (err) { fail(err.message); } }
        const players = alignPlayers(store, playersFields(raw, { importing: true }));
        validateRosterChange(store, players, body.mode === 'replace');
        if (body.dryRun === true) return sendJson(res, 200, { ok: true, count: players.length, players });
        const result = store.applyIngest({ mode: 'set', replace: body.mode === 'replace', players });
        store.saveNow(); leagues.emit('events');
        return sendJson(res, 200, { ok: true, ...result });
      }
      if (action === 'players' && match[3]) {
        const playerId = decodeURIComponent(match[3]);
        const player = store.players.get(playerId);
        if (!player) fail('玩家不存在', 404);
        if (method === 'PATCH') {
          const body = object(await readJsonBody(req));
          const entries = alignPlayers(store, playersFields([{ ...body, id: playerId, name: body.name || player.name }]));
          validateRosterChange(store, entries);
          const result = store.applyIngest({ mode: 'set', players: entries }); store.saveNow();
          return sendJson(res, 200, { ok: true, ...result });
        }
        if (method === 'DELETE') {
          if (store.event.format === FORMAT && !['setup', 'archived'].includes(store.event.tournament.phase)) fail('开赛后不能移除参赛选手');
          const remaining = [...store.players.values()].filter(p => p.id !== playerId).map(p => ({ id: p.id }));
          const result = store.applyIngest({ replace: true, players: remaining }); store.saveNow(); leagues.emit('events');
          return sendJson(res, 200, { ok: true, ...result });
        }
      }
    }
    fail('管理接口不存在', 404);
  }

  if (pathname === '/api/v1/events' && method === 'GET') {
    if(process.env.SRC_MAIN_INTERNAL_URL&&!siteEvents.view().lastSuccess)await siteEvents.sync().catch(()=>{});
    return sendJson(res, 200, { ok: true, activeEventId: leagues.activeId, events: leagues.list() });
  }
  if (method === 'GET') {
    const store = leagues.get(url.searchParams.get('eventId') || leagues.activeId);
    if (pathname === '/api/v1/stream') return openStream(req, res, url, store);
    if (pathname === '/api/v1/streams') {
      if(playerStreams.view().enabled&&!playerStreams.view().lastSuccess)await playerStreams.sync().catch(()=>{});
      return sendJson(res,200,{ok:true,...playerStreams.list(store)});
    }
    if (pathname === '/api/v1/leaderboard') {
      const q = url.searchParams;
      return sendJson(res, 200, { ok: true, ...store.snapshot({ limit: clamp(q.get('limit'), 1, config.maxLimit, config.maxLimit), offset: clamp(q.get('offset'), 0, 1e9, 0), q: q.get('q') || '', team: q.get('team') || '', sort: q.get('sort') || 'rank', order: q.get('order') || null, onlineOnly: q.get('onlineOnly') === '1', history: q.get('history') !== '0' }) });
    }
    const match = pathname.match(/^\/api\/v1\/players\/(.+)$/);
    if (match) { const player = store.getPlayer(decodeURIComponent(match[1])); if (!player) fail('玩家不存在', 404); return sendJson(res, 200, { ok: true, player }); }
    if (pathname === '/api/v1/teams') {
      if (store.event.format === FORMAT) {
        const teams = scoreboard(store.event.tournament, publicRosterPlayers(store)).teams.map(({ members, ...team }) => ({ ...team, players: members.length, online: members.filter(p => p.online).length, averagePersonalScore: members.length ? Math.round(members.reduce((sum, p) => sum + p.score, 0) / members.length) : 0 }));
        return sendJson(res, 200, { ok: true, eventId: store.event.id, teams });
      }
      const groups = new Map();
      for (const p of publicRosterPlayers(store)) {
        const name = p.team || '未分队';
        const t = groups.get(name) || { name, players: 0, score: 0, online: 0 };
        t.players++; t.score += p.score; if (p.online) t.online++; groups.set(name, t);
      }
      const teams = [...groups.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).map((t, i) => ({ ...t, rank: i + 1, avgScore: Math.round(t.score / t.players) }));
      return sendJson(res, 200, { ok: true, eventId: store.event.id, teams });
    }
    if (pathname === '/api/v1/export') return sendJson(res, 200, { ok: true, ...store.snapshot({ limit: store.players.size || 1 }) }, { 'Content-Disposition': 'attachment; filename="src-league.json"' });
  }

  if (method === 'POST') {
    const ingest = ['/api/v1/ingest', '/api/v1/ingest/batch', '/api/v1/vote/start', '/api/v1/vote/result', '/api/v1/round/complete', '/api/v1/final/start', '/api/v1/final/goal', '/api/v1/match/pause', '/api/v1/match/resume'].includes(pathname);
    if(!ingest){if(!adminAccess.sameOrigin(req))fail('请求来源不正确',403);await prepareAdmin(req);}
    if (!(ingest ? canIngest(req) : isAdmin(req))) fail('接口密钥无效', 401);
    if (!limiter.check(clientIp(req))) fail('上报频率过高', 429);
    const body = object(await readJsonBody(req));
    const store = leagues.get(body.eventId || url.searchParams.get('eventId') || leagues.activeId, true);
    if (store.event.tournament?.manualResult) fail('本届已由管理员结束，结果已锁定；请通过后台修改冠军', 409);
    if(ingest && store.event.siteLink?.rosterMode==='registration')fail('自动名单赛事请绑定 MC 同步或先切换手动名单',409);
    if(!ingest)siteEvents.guardSchedule(store,body.event||body);
    if (store.event.mcSync) fail('此赛事只接收带版本的 /api/v2/sync 快照',409);
    if (pathname === '/api/v1/match/pause' || pathname === '/api/v1/match/resume') {
      if (!body.eventId) fail('暂停与恢复同步须明确指定 eventId');
      const event = tournamentAction(store, { type: pathname.endsWith('/pause') ? 'pause' : 'resume', pauseId: body.pauseId, reason: body.reason });
      return sendJson(res, 200, { ok: true, event });
    }
    if (pathname === '/api/v1/vote/start' || pathname === '/api/v1/vote/result') {
      if (!body.eventId) fail('投票同步须明确指定 eventId');
      if (!Number.isInteger(body.round)) fail('须指定投票轮次 round');
      const event = tournamentAction(store, { ...body, type: pathname.endsWith('/start') ? 'open-vote' : 'close-vote' });
      return sendJson(res, 200, { ok: true, event });
    }
    if (pathname === '/api/v1/final/goal') {
      if (!body.eventId) fail('决赛上报须明确指定 eventId');
      if (body.gameId && resolveGameId(body.gameId, store.event.tournament) !== FINAL.id) fail('决赛 gameId 不匹配');
      const event = tournamentAction(store, { type: 'final-goal', team: body.team, goalId: body.goalId });
      return sendJson(res, 200, { ok: true, event });
    }
    if (pathname === '/api/v1/round/complete' || pathname === '/api/v1/final/start') {
      if (!body.eventId) fail('须明确指定 eventId');
      if (pathname.endsWith('/start') && body.gameId && resolveGameId(body.gameId, store.event.tournament) !== FINAL.id) fail('决赛 gameId 不匹配');
      if (pathname.endsWith('/complete') && resolveGameId(body.gameId, store.event.tournament) !== store.event.tournament?.rounds.at(-1)?.gameId) fail('结算游戏不匹配');
      const event = tournamentAction(store, { type: pathname.endsWith('/complete') ? 'complete-round' : 'start-final', gameId: body.gameId, restSeconds: body.restSeconds });
      return sendJson(res, 200, { ok: true, event });
    }
    if (body.event?.id && body.event.id !== store.event.id) fail('event.id 不能修改联赛归属，请使用 eventId 指定目标联赛');
    if (ingest) {
      if (store.event.tournament?.phase === 'archived') fail('往届联赛请通过后台管理接口导入或编辑最终积分');
      const payload = ingestFields(body);
      payload.players = alignPlayers(store, payload.players);
      if (store.event.format === FORMAT) {
        if (payload.event && Object.keys(payload.event).length) fail('赛事状态由控制台推进，计分上报只需填写 eventId、gameId 和 players');
        if (body.gameId) {
          if (!body.eventId) fail('单局计分须明确指定 eventId');
          if (body.mode !== undefined && body.mode !== 'set') fail('单局计分只支持 mode: set');
          const entries = payload.players.map(p => ({ ...p, id: p.id || p.name.toLowerCase() }));
          if (entries.some(p => p.delta !== undefined) || body.replace) fail('单局计分不支持 delta 或 replace');
          const event = tournamentAction(store, { type: 'score', gameId: body.gameId, players: entries.map(p => ({ id: p.id, score: p.score })), teams: body.teams });
          return sendJson(res, 200, { ok: true, version: store.version, event });
        }
        validateRosterChange(store, payload.players, payload.replace);
      }
      if ((payload.event?.round ?? store.event.round ?? 0) > (payload.event?.totalRounds ?? store.event.totalRounds ?? 100)) fail('当前局数不能超过总局数');
      const result = store.applyIngest(payload); store.saveNow();
      if (payload.event) leagues.emit('events');
      return sendJson(res, 200, { ok: true, eventId: store.event.id, ...result });
    }
    if (pathname === '/api/v1/event') return sendJson(res, 200, { ok: true, event: await siteEvents.updateShared(store.event.id, eventFields(body.event || body)) });
    if (pathname === '/api/v1/reset') { if (store.event.format === FORMAT) fail('SRC 联赛请新建赛事'); const result = store.reset({ keepEvent: body.keepEvent !== false }); store.saveNow(); leagues.emit('events'); return sendJson(res, 200, result); }
  }
  fail('接口不存在', 404);
}

function clamp(raw, min, max, fallback) { const n = Number.parseInt(raw, 10); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback; }
function snapshot(store) { return { ok: true, serverTime: Date.now(), ...store.snapshot({ limit: store.players.size || 1 }) }; }
function frame(res, event, data) { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }
function openStream(req, res, url, store) {
  if (sseClients.size >= 1000) fail('实时连接数已满，请稍后重试', 503);
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', ...corsHeaders() });
  res.write(`retry: ${config.retryMs}\n\n`);
  const client = { res, eventId: store.event.id, followsActive: !url.searchParams.has('eventId') };
  sseClients.add(client);
  frame(res, 'hello', { serverTime: Date.now() }); frame(res, 'snapshot', snapshot(store));
  frame(res, 'streams', playerStreams.list(store));
  const heartbeat = setInterval(() => res.write(`: ping ${Date.now()}\n\n`), config.heartbeatMs);
  heartbeat.unref();
  const cleanup = () => { clearInterval(heartbeat); sseClients.delete(client); };
  req.on('close', cleanup); res.on('error', cleanup);
}
leagues.on('streams', value => {
  if(!leagues.isPublic(value.eventId))return;
  for(const client of sseClients) {
    if(client.eventId!==value.eventId)continue;
    if(client.res.writableLength>1024*1024){client.res.end();sseClients.delete(client);continue;}
    frame(client.res,'streams',value);
  }
});
leagues.on('update', patch => {
  if(!leagues.isPublic(patch.eventId))return;
  for (const client of sseClients) {
    if (client.eventId !== patch.eventId) continue;
    if (client.res.writableLength > 1024 * 1024) { client.res.end(); sseClients.delete(client); continue; }
    const store=leagues.stores.get(patch.eventId);
    if(store&&hasRosterPublication(store))frame(client.res,'snapshot',snapshot(store));
    else frame(client.res, 'update', patch);
  }
});
leagues.on('events', () => {
  const data = { activeEventId: leagues.activeId, events: leagues.list() };
  for (const client of sseClients) {
    frame(client.res, 'events', data);
    if (!leagues.isPublic(client.eventId) && !client.followsActive) { client.res.end(); continue; }
    if (client.followsActive && client.eventId !== leagues.activeId) {
      client.eventId = leagues.activeId;
      if (leagues.activeId) { frame(client.res, 'snapshot', snapshot(leagues.get())); frame(client.res,'streams',playerStreams.list(leagues.get())); }
      else client.res.end();
    }
  }
});
function schema() {
  return {
    name: 'SRC Live API', version: 'v1', documentation: '/api-docs',
    auth: { header: 'Authorization: Bearer <KEY>', ingest: 'SRC_API_KEY', administration: 'SRC_ADMIN_KEY 或服务器 data/admin-key.txt 中的自动生成密钥', queryKeysAccepted: false },
    scope: '读接口使用 ?eventId=<id>；省略则为当前主联赛。上报推荐在 JSON 中显式指定 eventId。',
    endpoints: [
      ['GET', '/api/v1/events', '已发布联赛'], ['GET', '/api/v1/leaderboard', '积分榜；支持分页、搜索和排序'],
      ['GET', '/api/v1/teams', '队伍积分榜'], ['GET', '/api/v1/players/:id', '玩家详情'], ['GET', '/api/v1/stream', 'SSE：hello、snapshot、update、events'],
      ['GET', '/api/v1/export', '导出所选联赛'], ['GET', '/api/v1/avatar/:identity', '原始皮肤；失败返回纯黑 SVG'],
      ['POST', '/api/v1/ingest', '玩家数据上报（上报密钥）'], ['GET', '/api/v1/admin/events', '全部联赛（管理密钥）'],
      ['GET', '/api/v1/games', '本届游戏目录与决赛图标，包含主站已发布游戏'], ['POST', '/api/v1/vote/start', '同步投票倒计时'], ['POST', '/api/v1/vote/result', '投票结束后推送 gameId、logo 与 round'],
      ['POST', '/api/v1/final/goal', '决赛进球，须携带唯一 goalId'], ['POST', '/api/v1/admin/events/:id/tournament', '推进投票、结算、晋级与五分钟决赛'],
      ['POST', '/api/v1/round/complete', '本届全部参赛选手与队伍计分完成后结算；restSeconds 指定休息，第 4 局固定 300 秒'], ['POST', '/api/v1/final/start', '开始五分钟决赛'],
      ['POST', '/api/v1/match/pause', '服务器暂停指令同步；eventId、pauseId、可选 reason'], ['POST', '/api/v1/match/resume', '服务器恢复指令同步；eventId、同一次暂停的 pauseId'],
      ['POST', '/api/v1/admin/events', '新建草稿'], ['GET', '/api/v1/admin/events/:id', '联赛与完整名单'], ['PATCH', '/api/v1/admin/events/:id', '修改信息'],
      ['POST', '/api/v1/admin/events/:id/import', '导入 CSV 或 JSON；支持 dryRun、merge、replace'], ['POST', '/api/v1/admin/events/:id/publish', '发布联赛'],
      ['POST', '/api/v1/admin/events/:id/activate', '设为主联赛'], ['PATCH', '/api/v1/admin/events/:id/players/:playerId', '修改选手'], ['DELETE', '/api/v1/admin/events/:id/players/:playerId', '移除选手'],
      ['POST', '/api/v1/event', '管理密钥；更新联赛元数据'],
      ['PATCH', '/api/v1/admin/events/:id/games/:gameId', '修改游戏名称、logo、上报 gameId；:gameId 为固定游戏 id'],
    ].map(([method, path, description]) => ({ method, path, description })),
    example: { eventId: '<联赛 ID>', gameId: 'bunny-party', mode: 'set', players: [{ id: '<参赛选手 ID>', score: 100 }], teams: [{ name: '红色杀手兔', rawScore: 303 }] },
  };
}
const sweeper = setInterval(() => { for (const store of leagues.stores.values()) { try { store.sweepOffline(); } catch (error) { console.error('[offline-sweep]', error.message); } } limiter.sweep(); loginLimiter.sweep(); avatarLimiter.sweep(); playerVisibilityLimiter.sweep(); }, 30000);
sweeper.unref();
const finalClock = setInterval(() => { for (const store of leagues.stores.values()) { try { tickTournament(store); } catch (error) { console.error('[final-clock]', error.message); } } }, 500);
finalClock.unref();
function shutdown() {
  sitePoll?.stop();siteEvents.stop();
  gamePoll?.stop();siteGames.stop();
  streamPoll?.stop();playerStreams.stop();
  clearInterval(streamWindowClock);
  clearInterval(sweeper);
  clearInterval(finalClock);
  for (const client of sseClients) client.res.end();
  leagues.saveAll();
  leagues.storage.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
server.listen(config.port, config.host, () => {
  console.log(`SRC Live http://127.0.0.1:${server.address().port}/`);
  console.log(`管理后台 http://127.0.0.1:${server.address().port}/admin`);
  console.log(process.env.SRC_ADMIN_KEY ? '管理密钥：使用 SRC_ADMIN_KEY 环境变量' : `管理密钥保存在 ${adminKeyFile}`);
});
export { server, leagues };
