import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import {passwordHash,checkPassword,passwordNeedsUpgrade} from './lib/passwords.mjs';
import { questions as seedQuestions, settings as seedSettings, sections } from './lib/seed.mjs';
import { HttpError, validateAnswers, validateSchema } from './lib/validation.mjs';
import { resolveQuestions } from './public/question-flow.js';
import {comparisonColumns,comparisonValue,sortComparisonRows} from './public/comparison-data.js';
import { registrationState } from './public/registration-time.js';
import { initializeDatabase } from './lib/database.mjs';
import { createIdentityService, clientIp, normalizeIp } from './lib/submission-identity.mjs';
import { createRounds, roundInfo } from './lib/editions.mjs';
import { createMailer } from './lib/mail.mjs';
import { mailFailureCode, mailFailureInfo } from './public/mail-failures.js';
import { createOffers } from './lib/offers.mjs';
import { createRosterCarryover } from './lib/roster-carryover.mjs';
import { createSubmissionWithdrawals } from './lib/submission-withdrawals.mjs';
import {createRosterHistory} from './lib/roster-history.mjs';
import {createTeammatePreferences} from './lib/teammate-preferences.mjs';
import {createRosterInsights} from './lib/roster-insights.mjs';
import { createDirectConfirmations } from './lib/direct-confirmations.mjs';
import { createAvatars } from './lib/avatars.mjs';
import { createPlayers } from './lib/players.mjs';
import { createUuidProfileLookup } from './lib/player-minecraft.mjs';
import adminAccess from './lib/admin-access.cjs';
import siteBridge from './lib/site-bridge.cjs';
import siteFiling from './lib/site-filing.cjs';
import liveAttentionApi from './lib/live-attention.cjs';
import {createSiteEvents} from './lib/site-events.mjs';
import {teamTemplateLoginReturn} from './lib/login-return.mjs';
import {createRosterPublication} from './lib/roster-publication.mjs';
import protection from './lib/web-protection.cjs';
import {createQqBindings} from './lib/qq-bindings.mjs';
import {readQqBotConfig, createQqApi, createQqWebhookSecurity} from './lib/qq-api.mjs';
import {createQqBot} from './lib/qq-bot.mjs';
import {createQqRegistrationSource} from './lib/qq-registration-source.mjs';
import {createQqTemplateImages} from './lib/qq-template-images.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(process.env.DATA_DIR || (existsSync(path.join(root,'../data/storage-layout.json')) ? path.join(root,'../data/registration') : path.join(root,'data')));
const protectedAssets = new protection.ProtectedAssets(path.join(root, 'public'));
const liveAttention = liveAttentionApi.createLiveAttention();
const loginThrottle = new protection.LoginThrottle({ stateFile: path.join(dataDir, 'login-throttle-admin.json') });
mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, 'registration.sqlite'));
initializeDatabase(db, dataDir);
const identities = createIdentityService(db, process.env.COOKIE_SECURE === 'true');
const trustedProxies = new Set((process.env.TRUSTED_PROXY_IPS || '').split(',').map(normalizeIp).filter(Boolean));
if (!db.prepare('SELECT id FROM schema_config WHERE id=1').get()) db.prepare('INSERT INTO schema_config VALUES(1,1,?)').run(JSON.stringify({ settings: seedSettings, questions: seedQuestions }));
const rounds = createRounds(db, dataDir);
if(db.prepare("SELECT name FROM sqlite_master WHERE name='players'").get() && !db.prepare("SELECT name FROM sqlite_master WHERE name='account_settings'").get())db.prepare('VACUUM INTO ?').run(path.join(dataDir,'backup-before-email-accounts-'+Date.now()+'.sqlite'));
const mailer = createMailer(dataDir);
const uuidProfileLookup=createUuidProfileLookup();
const players = createPlayers(db, process.env.COOKIE_SECURE === 'true', undefined, mailer, { lookupUuid:uuidProfileLookup,stateFile: path.join(dataDir, 'login-throttle-player.json'), clientIp: req => clientIp(req, trustedProxies) });
const offers = createOffers(db, rounds, mailer);
const rosterCarryover = createRosterCarryover(db, rounds, offers);
const withdrawals = createSubmissionWithdrawals(db, rounds);
const directConfirmations = createDirectConfirmations(db, rounds, offers, mailer);
const siteEvents=createSiteEvents(db,rounds,{dataDir});
const rosterInsights=createRosterInsights(db,rounds,{history:createRosterHistory(db,rounds,{getLink:siteEvents.get}),preferences:createTeammatePreferences(db,rounds)});
const rosterPublication=createRosterPublication(rounds,{getLink:siteEvents.get});
const qqConfig=readQqBotConfig();
const qqBindings=createQqBindings(db,{appId:qqConfig?.appId||'disabled'});
const qqSecurity=qqConfig?createQqWebhookSecurity(qqConfig):null;
const qqBot=qqConfig?createQqBot({db,config:qqConfig,api:createQqApi(qqConfig),bindings:qqBindings,publication:rosterPublication,registration:createQqRegistrationSource(rounds,{getLink:siteEvents.get}),images:createQqTemplateImages(),isAdmin:uuid=>players.admins().some(player=>player.uuid===uuid)}):null;
const sitePoll=process.env.SRC_MAIN_INTERNAL_URL?siteBridge.poll(()=>siteEvents.sync()):null;
const avatars = createAvatars(readFileSync(path.join(root, 'public/assets/src-main-logo.png')),undefined,{lookupUuid:uuidProfileLookup});
function sendAccountAvatar(req,res,image,uuid){
  const cacheable=['ready','default'].includes(image.state);
  const headers={'Content-Type':'image/png','Cache-Control':cacheable?'private, max-age=86400':'private, no-store','X-Avatar-Format':image.format,'X-Avatar-Version':image.version,'X-Avatar-State':image.state,'X-Avatar-Source':image.fallback?'fallback':'minecraft'};
  if(cacheable){headers.ETag='"'+createHash('sha256').update(uuid.toLowerCase()+':'+image.state+':'+image.format+':').update(image.bytes).digest('hex')+'"';if(req.headers['if-none-match']===headers.ETag){res.writeHead(304,headers);return res.end();}}
  else headers['Retry-After']='60';
  res.writeHead(200,headers);res.end(image.bytes);
}
const hash = value => createHash('sha256').update(value).digest('hex');
const adminExists = () => adminAccess.configured() || !!db.prepare('SELECT id FROM admin WHERE id=1').get();
if (!adminExists() && process.env.ADMIN_PASSWORD) {
  if (process.env.ADMIN_PASSWORD.length < 12) throw new Error('ADMIN_PASSWORD 至少需要 12 个字符');
  db.prepare('INSERT INTO admin VALUES(1,?)').run(await passwordHash(process.env.ADMIN_PASSWORD));
}
const visibleRounds=()=>rounds.list().filter(round=>!siteEvents.get(round.id)?.missing);
function rosterView(id){const data=offers.list(id),mail=directConfirmations.listForRound(id),approval=rosterCarryover.approvalInfo(id);return {...data,items:data.items.map(row=>({...row,directMail:mail[row.id]||null,carryoverApproval:approval[row.id]||null}))};}
const defaultRoundId=()=>visibleRounds()[0]?.id||rounds.list()[0]?.id;
function schema(id) {
  const data=rounds.form(id||defaultRoundId()), settings={registrationDeadline:'',registrationStart:'',debugMode:false,qqGroupUrl:'',confirmHours:24,...data.settings};
  const contact=data.questions.find(q=>q.id==='contact_email');
  if(contact?.description==='请填写 QQ 邮箱，我们会在报名成功的时候发邮件通知各位玩家。')contact.description='默认填入账号邮箱，可自行修改。建议使用 QQ 邮箱，我们会在报名成功时发送邮件通知。';
  if(process.env.SRC_MAIN_ORIGIN)settings.homeUrl=new URL(process.env.SRC_MAIN_ORIGIN).origin+'/';
  return {...data,settings,sections,confirmWindowLocked:offers.confirmWindowLocked(data.round.id),siteLink:siteEvents.get(data.round.id)||null,serverNow:Date.now()};
}
function send(res, status, value, headers = {}) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers }); res.end(JSON.stringify(value)); }
async function body(req) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, '请使用 JSON 请求');
  let raw = ''; for await (const chunk of req) { raw += chunk; if (Buffer.byteLength(raw) > 256 * 1024) throw new HttpError(413, '请求内容过大'); }
  try { const value = JSON.parse(raw); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(); return value; } catch { throw new HttpError(400, '请求格式不正确'); }
}
function session(req) {
  if (players.current(req)?.admin) return true;
  if (adminAccess.configured()) return adminAccess.authorized(req,'registration');
  const token = (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith('src_session='))?.slice(12);
  if (!token) return false;
  return !!db.prepare('SELECT token FROM sessions WHERE token=? AND expires>?').get(hash(token), Date.now());
}
function cookie(token, seconds = 28800) { return `src_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${process.env.COOKIE_SECURE === 'true' ? '; Secure' : ''}`; }
const attempts = new Map();
function rate(req, scope, limit, windowMs) {
  const key = `${scope}:${clientIp(req, trustedProxies)}`; const now = Date.now();
  if (attempts.size > 5000) for (const [key, value] of attempts) if (value.until < now) attempts.delete(key);
  const item = attempts.get(key); if (!item || item.until < now) { attempts.set(key, { count: 1, until: now + windowMs }); return; }
  if (++item.count > limit) throw new HttpError(429, '操作过于频繁，请稍后再试');
}
const localRequest = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
const rowData = row => ({ id: row.id, player: row.player, status: row.status, notes: row.notes, answers: JSON.parse(row.answers), questions: JSON.parse(row.snapshot), revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at, isDebug: !!row.is_debug, roundId: row.round_id, archived: false, ...offers.result(row) });
const ownedBy = (req, row, device) => session(req) || (row.player_uuid ? players.current(req)?.uuid === row.player_uuid : !!row.device_hash && row.device_hash === device.hash);
const nextTimestamp = previous => new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString();
function filters(url) {
  const status = url.searchParams.get('status') || ''; const search = (url.searchParams.get('search') || '').trim().slice(0, 100); const event = (url.searchParams.get('event') || '').slice(0, 500);
  const round = url.searchParams.get('round') || defaultRoundId();
  const where = ['round_id=?'], args = [round];
  if (status) { if (!['pending', 'approved', 'rejected', 'waitlist'].includes(status)) throw new HttpError(400, '无效的报名状态'); where.push('status=?'); args.push(status); }
  if (search) { where.push("player LIKE ? ESCAPE '\\'"); args.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`); }
  if (event) { where.push("EXISTS (SELECT 1 FROM json_each(submissions.answers, '$.events') WHERE value=?)"); args.push(event); }
  return { sql: where.length ? ` WHERE ${where.join(' AND ')}` : '', args };
}
function csvCell(value) { let text = Array.isArray(value) ? value.join('；') : String(value ?? ''); if (/^[\s]*[=+@\-\t\r]/.test(text)) text = `'${text}`; return `"${text.replaceAll('"', '""')}"`; }
const statuses = { pending: '待审核', approved: '已通过', rejected: '未通过', waitlist: '候补' };

function comparison(url,roundId){
  const filter=filters(url), form=schema(roundId);
  const snapshots=db.prepare('SELECT snapshot FROM submissions WHERE round_id=? ORDER BY created_at DESC').all(roundId).map(r=>JSON.parse(r.snapshot));
  const columns=comparisonColumns(form.questions,snapshots);
  const roster=new Map(db.prepare('SELECT r.* FROM roster r JOIN submissions s ON s.id=r.submission_id WHERE s.round_id=?').all(roundId).map(r=>[r.submission_id,r]));
  const rows=db.prepare(`SELECT * FROM submissions${filter.sql}`).all(...filter.args).map(raw=>({...rowData(raw),rosterRole:roster.get(raw.id)?.role||'pending',team:roster.get(raw.id)?.team||''}));
  const sort=columns.some(c=>c.id===url.searchParams.get('sort'))?url.searchParams.get('sort'):'createdAt',direction=url.searchParams.get('direction')==='asc'?'asc':'desc';
  return {columns,items:sortComparisonRows(rows,columns,sort,direction),sort,direction};
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  if(process.env.COOKIE_SECURE==='true')res.setHeader('Strict-Transport-Security','max-age=31536000');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'");
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); const route = url.pathname; const method = req.method;
    if(route==='/api/qq/webhook'){
      res.setHeader('Cache-Control','no-store');
      if(!qqBot)throw new HttpError(503,'QQ 机器人尚未启用');
      if(method!=='POST')return send(res,405,{error:'请使用 POST 请求'},{Allow:'POST'});
      if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))throw new HttpError(415,'请使用 JSON 请求');
      rate(req,'qq-webhook',600,60000);
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>256*1024)throw new HttpError(413,'回调内容过大');chunks.push(chunk);}
      const raw=Buffer.concat(chunks);let payload;
      try{payload=JSON.parse(raw.toString('utf8'));}catch{throw new HttpError(400,'回调格式不正确');}
      if(payload?.op===13)return send(res,200,qqSecurity.challenge(payload,req.headers));
      if(!qqSecurity.verify(raw,req.headers))throw new HttpError(403,'回调签名无效');
      qqBot.enqueue(payload);
      return send(res,200,{op:12});
    }
    const trustedProxy=trustedProxies.has(normalizeIp(req.socket.remoteAddress));
    let browserHttps=false;
    if(trustedProxy){
      try{
        const publicUrl=new URL(process.env.SRC_REGISTRATION_PUBLIC_URL||'https://signup.mcsrc.cn');
        // Browser HTTPS origin can survive TLS termination across several local proxies.
        browserHttps=publicUrl.protocol==='https:'&&req.headers.origin===publicUrl.origin&&req.headers.host?.toLowerCase()===publicUrl.host.toLowerCase();
      }catch{}
    }
    const encrypted=req.socket.encrypted===true||(trustedProxy&&(String(req.headers['x-forwarded-proto']||'').trim().toLowerCase()==='https'||browserHttps));
    if(process.env.COOKIE_SECURE==='true'&&!['GET','HEAD'].includes(method)&&(route.startsWith('/api/player/')||route.startsWith('/api/auth/')||route==='/api/account/logout'||route==='/api/admin/password')){
      if(!encrypted||req.headers.origin?.startsWith('http:'))throw new HttpError(403,'请通过 HTTPS 安全连接访问账号系统');
    }
    if (route.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
      if(route==='/api/live-status'){
        if(method!=='GET')return send(res,405,{ok:false,error:'请使用 GET 请求'},{Allow:'GET'});
        return send(res,200,await liveAttention());
      }
      if(route==='/api/account/avatar'&&method==='GET'){
        res.setHeader('Vary','Cookie');
        const player=players.current(req);
        if(!player)return send(res,401,{error:'请先登录'},{'Cache-Control':'private, no-store'});
        rate(req,'account-avatar',120,60000);
        const knownHash=player.avatarVersion||(player.avatarState==='default'?'':undefined);
        const image=await avatars.loadUuid(player.uuid,{knownHash});
        if(image.profile&&['ready','default'].includes(image.state))players.recordSkin(req,image,{version:player.avatarVersion,checkedAt:player.avatarCheckedAt});
        return sendAccountAvatar(req,res,image,player.uuid);
      }
      if(route==='/api/account/session'&&method==='GET')return send(res,200,{player:players.current(req),admin:!!session(req)},{'Cache-Control':'private, no-store','Vary':'Cookie'});
      if(route==='/api/site-footer'&&method==='GET')return send(res,200,{filing:await siteFiling.read()});
      offers.expire();
      if (!['GET', 'HEAD'].includes(method)) {
        if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, '不允许跨站请求');
        if (req.headers.origin) { let host; try { host = new URL(req.headers.origin).host; } catch {} if (host !== req.headers.host) throw new HttpError(403, '请求来源不正确'); }
      }
      if(route==='/api/account/logout'&&method==='POST')return send(res,200,{ok:true},{'Set-Cookie':[players.logout(req),adminAccess.cookie('registration','',0)]});
      if(route==='/api/internal/player-streams'&&method==='POST'){
        if(!siteBridge.authorized(req))throw new HttpError(403,'无权访问');
        return send(res,200,{players:players.streams((await body(req)).ids)});
      }
      if ((['/api/internal/admin-session','/api/internal/player-session','/api/internal/forge-account'].includes(route) && method === 'GET') || (route === '/api/internal/player-logout' && method === 'POST')) {
        if (!localRequest(req) || !process.env.SRC_ACCOUNTS_BRIDGE_KEY || !adminAccess.equal(req.headers['x-src-bridge']||'',process.env.SRC_ACCOUNTS_BRIDGE_KEY)) throw new HttpError(403,'无权访问');
        if(method==='POST'){players.logout(req);return send(res,200,{ok:true});}
        if(route==='/api/internal/forge-account')return send(res,200,{player:players.forgeAccount(url.searchParams.get('uuid'))});
        if(route==='/api/internal/player-session')return send(res,200,{player:players.current(req)});
        return send(res,200,{admin:players.current(req)?.admin===true});
      }
      if (route === '/api/player/code' && method === 'POST') {
        rate(req,'email-code',10,3600000); return send(res,200,await players.sendCode(await body(req)));
      }
      if (['/api/player/register','/api/player/reset'].includes(route) && method === 'POST') {
        rate(req,'player-auth',20,900000);
        const input=await body(req),result=await players[route.endsWith('register')?'register':'reset'](req,input);
        return send(res,200,{player:result.player},{'Set-Cookie':result.cookie});
      }
      if(route==='/api/internal/site-team-template-rosters'){
        if(!siteBridge.authorized(req))throw new HttpError(403,'无权访问');
        if(method!=='GET')return send(res,405,{error:'请使用 GET 请求'},{Allow:'GET','Cache-Control':'private, no-store'});
        return send(res,200,siteEvents.teamTemplateRosters(),{'Cache-Control':'private, no-store'});
      }
      if(route.startsWith('/api/internal/site-') && method==='GET'){
        if(!siteBridge.authorized(req))throw new HttpError(403,'无权访问');
        if(route==='/api/internal/site-status')return send(res,200,siteEvents.view());
        if(route==='/api/internal/site-stream-roster'){
          const params=[...url.searchParams];
          if(params.length!==1)throw new HttpError(400,'请选择唯一的本届活动编号或报名届次');
          return send(res,200,siteEvents.streamRoster(Object.fromEntries(params)));
        }
        if(route==='/api/internal/site-rounds')return send(res,200,siteEvents.registrationRounds());
        if(route==='/api/internal/site-finalized-roster')return send(res,200,siteEvents.finalizedRoster(url.searchParams.get('roundId')));
        if(route==='/api/internal/site-roster')return send(res,200,siteEvents.roster(url.searchParams.get('sourceId')));
      }
      if(route==='/api/player/login-return'&&method==='GET'){
        const player=players.current(req);
        if(!player)throw new HttpError(401,'请先登录');
        if(player.admin!==true)throw new HttpError(403,'队伍模板仅供具有管理员权限的玩家账号使用');
        if([...url.searchParams.keys()].some(key=>!['site','next'].includes(key))||url.searchParams.getAll('site').length!==1||url.searchParams.getAll('next').length>1)throw new HttpError(400,'登录返回参数不正确');
        return send(res,200,{url:teamTemplateLoginReturn(Object.fromEntries(url.searchParams))},{'Cache-Control':'private, no-store',Vary:'Cookie'});
      }
      if (route === '/api/player/session' && method === 'GET') return send(res, 200, { player: players.current(req) });
      if(['/api/player/qq-binding','/api/player/qq-binding/code'].includes(route)){
        res.setHeader('Cache-Control','private, no-store');res.setHeader('Vary','Cookie');
        const player=players.current(req);if(!player)throw new HttpError(401,'请先登录');
        if(route==='/api/player/qq-binding'&&method==='GET')return send(res,200,{enabled:!!qqBot,...qqBindings.status(player.uuid)});
        if(!qqBot)throw new HttpError(503,'QQ 机器人尚未启用，请联系管理员配置');
        if(!req.headers.origin)throw new HttpError(403,'请从账号页面操作 QQ 绑定');
        if(route==='/api/player/qq-binding/code'&&method==='POST'){
          rate(req,'qq-binding-code',10,600000);
          const input=await body(req);if(Object.keys(input).length!==1||!Object.hasOwn(input,'codeHash'))throw new HttpError(400,'请提交绑定码摘要');
          return send(res,200,qqBindings.issue(player.uuid,input));
        }
        if(route==='/api/player/qq-binding'&&method==='DELETE'){
          rate(req,'qq-binding-remove',10,600000);return send(res,200,qqBindings.unbind(player.uuid));
        }
        return send(res,405,{error:'请求方法不支持'},{Allow:route.endsWith('/code')?'POST':'GET, DELETE'});
      }
      if (route === '/api/player/profile' && method === 'PATCH') {
        rate(req,'player-profile',30,60000);
        return send(res,200,{player:players.updateProfile(req,await body(req))});
      }
      if (route === '/api/player/minecraft' && method === 'PATCH') {
        rate(req,'player-minecraft-settings',30,60000);
        return send(res,200,{player:players.updateMinecraft(req,await body(req))});
      }
      if (route === '/api/player/minecraft/sync' && method === 'POST') {
        rate(req,'player-minecraft-sync',10,60000);
        return send(res,200,{player:await players.syncMinecraft(req,await body(req))});
      }
      if(route==='/api/player/skin/refresh'&&method==='POST'){
        if(!req.headers.origin)throw new HttpError(403,'请求来源不正确');
        rate(req,'player-skin-refresh',10,60000);
        return send(res,200,await players.refreshSkin(req,await body(req),uuid=>avatars.loadUuid(uuid,{force:true,strict:true})));
      }
      if (route === '/api/player/lookup' && method === 'POST') {
        rate(req, 'player-lookup', 60, 60000);
        const input=await body(req);
        return send(res, 200, await players.preview(input.name,input.purpose));
      }
      if (route === '/api/player/availability' && method === 'POST') {
        rate(req, 'player-lookup', 60, 60000);
        return send(res, 200, players.checkRegistration(await body(req)));
      }
      if (route === '/api/player/login' && method === 'POST') {
        rate(req, 'player-auth', 20, 900000);
        const result = await players.login(req, await body(req));
        return send(res, 200, { player: result.player }, { 'Set-Cookie': result.cookie });
      }
      if (route === '/api/player/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': players.logout(req) });
      const uuidAvatar=route.match(/^\/api\/player\/avatar\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.png$/i);
      if(uuidAvatar&&method==='GET'){
        rate(req,'player-avatar',120,60000);
        const account=db.prepare("SELECT minecraft_skin_hash,minecraft_skin_checked_at FROM players WHERE replace(lower(uuid),'-','')=? AND verification='email'").get(uuidAvatar[1].replaceAll('-','').toLowerCase());
        const knownHash=account?.minecraft_skin_hash||(account?.minecraft_skin_checked_at!=null?'':undefined);
        const image=await avatars.loadUuid(uuidAvatar[1],{knownHash});
        return sendAccountAvatar(req,res,image,uuidAvatar[1]);
      }
      const playerAvatar = route.match(/^\/api\/player\/avatar\/([A-Za-z0-9_]{3,16})\.png$/);
      if (playerAvatar && method === 'GET') {
        rate(req, 'player-avatar', 120, 60000);
        const result = await avatars.load(playerAvatar[1]);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': `public, max-age=${result.fallback ? 30 : 3600}`, 'X-Avatar-Source': result.fallback ? 'fallback' : 'minotar' });
        return res.end(result.bytes);
      }
      if (route === '/api/health' && method === 'GET') return send(res, 200, { ok: true });
      if (route === '/api/rounds' && method === 'GET') return send(res,200,{items:visibleRounds().map(r=>({id:r.id,title:r.title,status:r.status,total:r.total,description:r.settings.description,events:r.settings.events,start:r.settings.registrationStart,deadline:r.settings.registrationDeadline})),serverNow:Date.now()});
      if (route === '/api/player/submissions' && method === 'GET') {
        const player=players.current(req); if(!player)throw new HttpError(401,'请先登录');
        const device=identities.device(req,res);
        const rows=db.prepare('SELECT * FROM submissions WHERE player_uuid=? OR (player_uuid IS NULL AND device_hash=?) ORDER BY created_at DESC').all(player.uuid,device.hash);
        return send(res,200,{items:rows.map(r=>({id:r.id,player:r.player,roundId:r.round_id,title:rounds.get(r.round_id).title,roundStatus:rounds.state(rounds.get(r.round_id)),createdAt:r.created_at,...offers.result(r),...withdrawals.describe(r,player.uuid)})),serverNow:Date.now()});
      }
      if (route === '/api/player/withdraw-submission') {
        if (method !== 'POST') return send(res,405,{error:'请使用 POST 请求'},{Allow:'POST'});
        const player = players.current(req);
        if (!player) throw new HttpError(401,'请先登录报名时的玩家账号');
        if (!req.headers.origin || !adminAccess.sameOrigin(req)) throw new HttpError(403,'请从本网站的报名页面撤回');
        rate(req,'withdraw-submission',30,600000);
        const input = await body(req);
        return send(res,200,withdrawals.withdraw(player.uuid,input));
      }
      if (route === '/api/offer' && method === 'POST') {rate(req,'offer-view',120,60000);const {token}=await body(req);return send(res,200,directConfirmations.tokenView(token)??offers.tokenView(token));}
      if (route === '/api/offer/confirm' && method === 'POST') {rate(req,'offer-confirm',30,60000);const {token}=await body(req);return send(res,200,directConfirmations.confirmToken(token)??offers.confirmToken(token));}
      if (route === '/api/player/confirm-offer' && method === 'POST') {const player=players.current(req);if(!player)throw new HttpError(401,'请先登录');return send(res,200,offers.confirmPlayer((await body(req)).submissionId,player.uuid));}
      if (route === '/api/form' && method === 'GET') { const form = schema(url.searchParams.get('round')); form.questions = form.questions.filter(q => q.enabled); form.deviceToken = identities.device(req, res).token; return send(res, 200, form); }
      if (route === '/api/auth/session' && method === 'GET') return send(res, 200, { authenticated: session(req), setupRequired: !adminExists(), setupAllowed: localRequest(req) });
      if (['/api/auth/setup', '/api/auth/login'].includes(route) && method === 'POST') {
        rate(req, 'auth', 10, 15 * 60 * 1000); const value = await body(req);
        if (typeof value.password !== 'string' || value.password.length > 256) throw new HttpError(400, '请输入有效密码');
        if (route.endsWith('setup')) {
          if (adminExists()) throw new HttpError(409, '管理员已初始化，请登录');
          if (!localRequest(req)) throw new HttpError(403, '请在服务器本机初始化管理员');
          if (value.password.length < 12) throw new HttpError(400, '密码至少需要 12 个字符');
          db.prepare('INSERT INTO admin VALUES(1,?)').run(await passwordHash(value.password));
        } else {
          const attempt = loginThrottle.begin(clientIp(req, trustedProxies), 'registration-admin');
          if(adminAccess.configured()){
            if(!adminAccess.validPassword('registration',value.password))throw new HttpError(401,'密码不正确');
            attempt.success();
            return send(res,200,{ok:true},{'Set-Cookie':adminAccess.sign('registration')});
          }
          const admin = db.prepare('SELECT password FROM admin WHERE id=1').get();
          if (!await checkPassword(value.password, admin?.password)||!admin) throw new HttpError(401, '密码不正确');
          if(passwordNeedsUpgrade(admin.password)){
            const upgraded=await passwordHash(value.password);
            if(!db.prepare('UPDATE admin SET password=? WHERE id=1 AND password=?').run(upgraded,admin.password).changes)throw new HttpError(401,'账号信息已更新，请重新登录');
          }
          attempt.success();
        }
        db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());
        const token = randomBytes(32).toString('hex'); db.prepare('INSERT INTO sessions VALUES(?,?)').run(hash(token), Date.now() + 28800000);
        return send(res, 200, { ok: true }, { 'Set-Cookie': cookie(token) });
      }
      if (route === '/api/auth/logout' && method === 'POST') {
        const token = (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith('src_session='))?.slice(12);
        if (token) db.prepare('DELETE FROM sessions WHERE token=?').run(hash(token));
        return send(res, 200, { ok: true }, { 'Set-Cookie': [cookie('', 0),adminAccess.cookie('registration','',0),players.logout(req)] });
      }
      if (route === '/api/submissions/lookup' && method === 'GET') {
        rate(req, 'lookup', 120, 60000);
        const player = (url.searchParams.get('player') || '').trim();
        if (!/^[A-Za-z0-9_]{3,16}$/.test(player)) throw new HttpError(400, '请输入有效的 MC ID');
        const device = identities.device(req, res), form = schema(url.searchParams.get('round'));
        const account = players.current(req);
        const accountUuid = account?.name.toLowerCase() === player.toLowerCase() ? account.uuid : '';
        const row = db.prepare('SELECT * FROM submissions WHERE round_id=? AND (player=? OR player_uuid=?) ORDER BY (player_uuid=?) DESC,(device_hash=?) DESC,created_at DESC LIMIT 1').get(form.round.id, player, accountUuid, accountUuid, device.hash);
        const owner = row && ownedBy(req, row, device);
        const open = !form.round.archived && registrationState(form.settings).open;
        const canEdit = !!owner && open && !offers.active(row.id);
        const withdrawal = row ? withdrawals.describe(row,accountUuid) : accountUuid ? withdrawals.status(form.round.id,accountUuid) : {};
        return send(res, 200, { exists: !!row, canEdit, roundId: form.round.id, submissionId: canEdit || withdrawal.canWithdraw ? row.id : undefined, reason: !row ? '' : !open ? '本届报名已结束，无法自行修改。' : !owner ? '请先登录报名时的玩家账号；旧报名请在原设备打开，或联系管理组。' : !canEdit ? '已发出邀请，请联系管理组修改。' : '', ...withdrawal });
      }
      const playerSubmission = route.match(/^\/api\/submissions\/(SRC-[A-F0-9]+)$/);
      if (playerSubmission && ['GET', 'PATCH'].includes(method)) {
        let input;
        if (method === 'PATCH') { rate(req, 'edit', 30, 600000); input = await body(req); }
        const row = db.prepare('SELECT * FROM submissions WHERE id=?').get(playerSubmission[1]);
        const device = identities.device(req, res);
        if (!row || !ownedBy(req, row, device)) throw new HttpError(403, '请登录报名时的玩家账号；旧报名请使用原设备，或联系管理组');
        const form = schema(row.round_id);
        if (row.round_id !== form.round.id || form.round.archived) throw new HttpError(409, '该报名已归档，无法修改');
        if (method === 'GET') {
          return send(res, 200, { id: row.id, player: row.player, answers: JSON.parse(row.answers), questions:JSON.parse(row.snapshot), updatedAt: row.updated_at, roundId: row.round_id, ...offers.result(row), ...withdrawals.describe(row,players.current(req)?.uuid) });
        }
        if (typeof input.requestKey !== 'string' || !/^[a-zA-Z0-9-]{20,64}$/.test(input.requestKey)) throw new HttpError(400, '提交标识无效');
        const retry = db.prepare('SELECT * FROM submission_edits WHERE request_key=?').get(input.requestKey);
        if (retry) {
          if (retry.submission_id !== row.id || retry.device_hash !== device.hash) throw new HttpError(409, '提交标识已被使用');
          return send(res, 200, { id: row.id, updated: true, ...withdrawals.describe(row,players.current(req)?.uuid) });
        }
        offers.editable(row.id);
        if (!registrationState(form.settings).open) throw new HttpError(403, '报名已结束，无法自行修改');
        if (input.roundId !== form.round.id || input.revision !== form.revision) throw new HttpError(409, '本届问卷已更新，请刷新后核对');
        if (input.updatedAt !== row.updated_at) throw new HttpError(409, '这份报名已被修改或审核，请重新载入最新问卷');
        const answers = validateAnswers(form.questions, input.answers);
        if (answers.mc_username.toLowerCase() !== row.player.toLowerCase()) throw new HttpError(400, '修改问卷时不能更换 MC ID');
        if (db.prepare('SELECT id FROM submissions WHERE request_key=?').get(input.requestKey)) throw new HttpError(409, '提交标识已被使用');
        answers.mc_username = row.player;
        db.exec('BEGIN IMMEDIATE');
        try {
          const now = nextTimestamp(row.updated_at);
          db.prepare('INSERT INTO submission_edits VALUES(?,?,?,?,?)').run(input.requestKey, row.id, device.hash, JSON.stringify(rowData(row)), now);
          const updated = db.prepare("UPDATE submissions SET answers=?,snapshot=?,revision=?,status='pending',updated_at=? WHERE id=? AND updated_at=?").run(JSON.stringify(answers), JSON.stringify(resolveQuestions(form.questions,answers).questions), form.revision, now, row.id, input.updatedAt);
          if (!updated.changes) throw new HttpError(409, '报名记录已变更，请重新打开');
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        return send(res, 200, { id: row.id, updated: true, ...withdrawals.describe(row,players.current(req)?.uuid) });
      }
      if (route === '/api/submissions' && method === 'POST') {
        rate(req, 'submit', 30, 600000); const input = await body(req);
        if (typeof input.requestKey !== 'string' || !/^[a-zA-Z0-9-]{20,64}$/.test(input.requestKey)) throw new HttpError(400, '提交标识无效，请刷新页面');
        const account = players.current(req);
        if (!account) throw new HttpError(401, '请先登录玩家账号');
        const device = identities.device(req, res);
        const ipHash = identities.hash('ip', clientIp(req, trustedProxies));
        const previous = db.prepare('SELECT * FROM submissions WHERE request_key=?').get(input.requestKey);
        if (previous) {
          if (previous.player_uuid ? previous.player_uuid !== account.uuid : previous.device_hash && previous.device_hash !== device.hash) throw new HttpError(409, '提交标识已被使用，请刷新页面');
          return send(res, 200, { id: previous.id, createdAt: previous.created_at, ...withdrawals.describe(previous,account.uuid) });
        }
        const form = schema(input.roundId); const state = registrationState(form.settings);
        if (form.round.archived) throw new HttpError(403, '本届报名已经归档');
        if (!state.open) throw new HttpError(403, state.expired ? '报名已截止，无法继续提交' : '当前报名已关闭');
        if (input.revision !== form.revision || input.roundId && input.roundId !== form.round.id) throw new HttpError(409, '问卷已更新。请刷新页面检查新题目，你的草稿会保留。');
        const answers = validateAnswers(form.questions, input.answers);
        if (answers.mc_username.toLowerCase() !== account.name.toLowerCase()) throw new HttpError(400, '报名 MC ID 必须与当前登录玩家一致');
        answers.mc_username = account.name;
        const id = `SRC-${randomBytes(6).toString('hex').toUpperCase()}`; const now = new Date().toISOString();
        db.exec('BEGIN IMMEDIATE');
        try {
          withdrawals.assertCanSubmit(form.round.id,account.uuid,input.requestKey);
          if (!form.settings.debugMode) {
            if (db.prepare('SELECT id FROM submissions WHERE round_id=? AND (player=? OR player_uuid=?) LIMIT 1').get(form.round.id, answers.mc_username, account.uuid)) throw new HttpError(409, '这个 MC 账号已经报名本届联赛，可返回账号题选择修改问卷。');
          }
          db.prepare('INSERT INTO submissions(id,player,answers,snapshot,revision,created_at,updated_at,request_key,device_hash,ip_hash,is_debug,round_id,player_uuid) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, answers.mc_username, JSON.stringify(answers), JSON.stringify(resolveQuestions(form.questions,answers).questions), form.revision, now, now, input.requestKey, device.hash, ipHash, form.settings.debugMode ? 1 : 0, form.round.id, account.uuid);
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        return send(res, 201, { id, createdAt: now, ...withdrawals.describe({id,round_id:form.round.id,player_uuid:account.uuid,is_debug:form.settings.debugMode},account.uuid) });
      }
      if (route.startsWith('/api/admin/')) {
        if (!session(req)) throw new HttpError(401, '请先登录管理后台');
        if(route==='/api/admin/site-sync' && method==='GET')return send(res,200,siteEvents.view());
        if(route==='/api/admin/site-sync' && method==='POST')return send(res,200,await siteEvents.sync());
        if(route==='/api/admin/accounts' && method==='GET')return send(res,200,{items:players.admins(),passwordFile:adminAccess.configured(),owner:'forever_ning'});
        if(route==='/api/admin/accounts' && method==='POST')return send(res,200,players.setAdmin(await body(req)));
        if(route==='/api/admin/accounts' && method==='DELETE')return send(res,200,players.setAdmin({...await body(req),remove:true}));
        const avatar = route.match(/^\/api\/admin\/avatars\/([A-Za-z0-9_]{3,16})\.png$/);
        if (avatar && method === 'GET') {
          const result = await avatars.load(avatar[1]);
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': `private, max-age=${result.fallback ? 30 : 3600}`, 'X-Avatar-Source': result.fallback ? 'fallback' : 'minotar' });
          return res.end(result.bytes);
        }
        if (route === '/api/admin/rounds' && method === 'GET') {const id=url.searchParams.get('round')||defaultRoundId();return send(res,200,{current:id?roundInfo(rounds.get(id)):null,items:rounds.list()});}
        if (route === '/api/admin/rounds' && method === 'POST') {
          const input=await body(req);if(typeof input.title!=='string'||!input.title.trim()||input.title.length>120)throw new HttpError(400,'请填写活动名称（最多120字）');
          const id=await siteEvents.createShared(input.title.trim(),input.sourceRoundId);return send(res,201,schema(id));
        }
        const selectedRound=url.searchParams.get('round')||defaultRoundId();
        if (route === '/api/admin/roster/publication') {
          const account=players.current(req);
          if(!account)throw new HttpError(401,'请登录具有管理员权限的玩家账号后公布分队');
          if(account.admin!==true)throw new HttpError(403,'仅管理员玩家账号可查看或公布分队');
          res.setHeader('Cache-Control','private, no-store');res.setHeader('Vary','Cookie');
          if([...url.searchParams.keys()].some(key=>key!=='round')||url.searchParams.getAll('round').length>1)throw new HttpError(400,'请选择唯一的报名届次');
          if(method==='GET')return send(res,200,await rosterPublication.read(selectedRound));
          if(method==='POST') {
            if(!req.headers.origin||!adminAccess.sameOrigin(req))throw new HttpError(403,'请从本网站的管理页面公布分队');
            rate(req,'roster-publication',30,60000);
            return send(res,200,await rosterPublication.publish(selectedRound,await body(req)));
          }
          return send(res,405,{error:'请使用 GET 或 POST 请求'},{Allow:'GET, POST'});
        }
        if (route === '/api/admin/round-control' && method === 'POST') { await siteEvents.controlShared(selectedRound,await body(req)); return send(res,200,schema(selectedRound)); }
        if (route === '/api/admin/rounds' && method === 'DELETE') { if(!url.searchParams.get('round'))throw new HttpError(400,'请选择要删除的届次');return send(res,200,await siteEvents.removeLocal(selectedRound,await body(req))); }
        if (route === '/api/admin/form' && method === 'GET') return send(res,200,schema(selectedRound));
        if (route === '/api/admin/form' && method === 'PUT') {
          const input=await body(req);
          if(db.prepare("SELECT 1 FROM offers o JOIN submissions s ON s.id=o.submission_id WHERE s.round_id=? AND o.active=1 AND o.kind!='direct' LIMIT 1").get(selectedRound)){
            const old=rounds.form(selectedRound);
            if(JSON.stringify(input.settings.events)!==JSON.stringify(old.settings.events)||input.settings.open)throw new HttpError(409,'已发邀请后不能更改比赛时间或重新开放报名，以免与邀请邮件冲突');
          }
          const previous=rounds.form(selectedRound);if(input.settings.open!==previous.settings.open && input.settings.registrationControl===previous.settings.registrationControl)input.settings.registrationControl=input.settings.open?'schedule':'paused';
          offers.assertConfirmWindow(selectedRound,input.settings.confirmHours);
          await siteEvents.saveShared(selectedRound,input);return send(res,200,schema(selectedRound));
        }
        if (route === '/api/admin/stats' && method === 'GET') {
          const counts={total:0,pending:0,approved:0,rejected:0,waitlist:0};
          for(const row of db.prepare('SELECT status,COUNT(*) n FROM submissions WHERE round_id=? GROUP BY status').all(selectedRound)){counts[row.status]=row.n;counts.total+=row.n;}
          return send(res,200,{...counts,round:roundInfo(rounds.get(selectedRound))});
        }
        if (route === '/api/admin/roster/insights') {
          res.setHeader('Cache-Control','private, no-store');res.setHeader('Vary','Cookie');
          if(method!=='GET')return send(res,405,{error:'请使用 GET 请求'},{Allow:'GET'});
          if([...url.searchParams.keys()].some(key=>key!=='round')||url.searchParams.getAll('round').length>1)throw new HttpError(400,'请选择唯一的报名届次');
          rate(req,'roster-insights',60,60000);
          return send(res,200,await rosterInsights.view(selectedRound));
        }
        if (route === '/api/admin/roster' && method === 'GET') return send(res,200,rosterView(selectedRound));
        if (route === '/api/admin/roster/carryover') {
          if(method!=='GET')return send(res,405,{error:'请使用 GET 请求'},{Allow:'GET'});
          if(siteEvents.get(selectedRound)?.missing)throw new HttpError(409,'本届关联赛事已移除，请先核对活动');
          return send(res,200,rosterCarryover.list(selectedRound,url.searchParams.get('sourceRoundId')||undefined));
        }
        if (['/api/admin/roster/carryover-preview','/api/admin/roster/carryover-import'].includes(route)) {
          if(method!=='POST')return send(res,405,{error:'请使用 POST 请求'},{Allow:'POST'});
          if(!req.headers.origin)throw new HttpError(403,'请求来源不正确');
          if(siteEvents.get(selectedRound)?.missing)throw new HttpError(409,'本届关联赛事已移除，请先核对活动');
          rate(req,'roster-carryover',30,60000);
          const input=await body(req),owner=hash(req.headers.cookie||'');
          return send(res,200,route.endsWith('preview')?rosterCarryover.preview(selectedRound,input,owner):rosterCarryover.importDraft(selectedRound,input,owner));
        }
        if (['/api/admin/roster/carryover-approve-preview','/api/admin/roster/carryover-approve'].includes(route)) {
          if(method!=='POST')return send(res,405,{error:'请使用 POST 请求'},{Allow:'POST'});
          if(!req.headers.origin)throw new HttpError(403,'请求来源不正确');
          if(siteEvents.get(selectedRound)?.missing)throw new HttpError(409,'本届关联赛事已移除，请先核对活动');
          rate(req,'carryover-approve',30,60000);
          const input=await body(req),owner=hash(req.headers.cookie||'');
          return send(res,200,route.endsWith('preview')?rosterCarryover.approvePreview(selectedRound,input,owner):rosterCarryover.approve(selectedRound,input,owner));
        }
        if (['/api/admin/roster/direct-preview','/api/admin/roster/direct-add'].includes(route)) {
          if(method!=='POST')return send(res,405,{error:'请使用 POST 请求'},{Allow:'POST'});
          if(!req.headers.origin)throw new HttpError(403,'请求来源不正确');
          rate(req,route.endsWith('preview')?'direct-preview':'direct-add',30,60000);
          const input=await body(req),owner=hash(req.headers.cookie||'');
          return send(res,200,route.endsWith('preview')?await offers.directPreview(selectedRound,input,owner):offers.directAdd(selectedRound,input,owner));
        }
        if (route === '/api/admin/roster' && method === 'PUT') return send(res,200,offers.saveRoster(selectedRound,await body(req)));
        if (route === '/api/admin/roster/finalize' && method === 'POST') return send(res,200,offers.finalize(selectedRound,(await body(req)).version));
        if (route === '/api/admin/invitations/preview' && method === 'POST') {rate(req,'invitation-preview',30,60000);const input=await body(req),owner=hash(req.headers.cookie||'');if(input.kind==='direct-confirmation'&&!req.headers.origin)throw new HttpError(403,'请求来源不正确');return send(res,200,input.kind==='direct-confirmation'?directConfirmations.preview(selectedRound,input,owner):offers.preview(selectedRound,input.kind,input,owner));}
        if (route === '/api/admin/invitations/send' && method === 'POST') {rate(req,'invitation-send',30,60000);const input=await body(req),owner=hash(req.headers.cookie||'');const result=directConfirmations.sendPreview(input.token,input.phrase,owner)??offers.sendPreview(input.token,input.phrase,owner);void offers.tick().catch(()=>console.error('邀请队列处理失败','QUEUE_ERROR'));void directConfirmations.tick().catch(()=>console.error('确认邮件队列处理失败','QUEUE_ERROR'));return send(res,200,result);}
        if (route === '/api/admin/offers/force-confirm' && method === 'POST') {const input=await body(req);return send(res,200,offers.forceConfirm(input.submissionId,input.reason));}
        if (route === '/api/admin/offers/clear-expired' && method === 'POST') {const input=await body(req);if(input.confirm!==true)throw new HttpError(400,'请确认清理过期名额');return send(res,200,offers.clearExpired(selectedRound));}
        if (route === '/api/admin/offers/retry' && method === 'POST') {const {submissionId}=await body(req);return send(res,200,offers.active(submissionId)?.kind==='direct'?directConfirmations.retry(submissionId):offers.retry(submissionId));}
        if (route === '/api/admin/mail' && method === 'GET') return send(res,200,mailer.view());
        if (route === '/api/admin/mail' && method === 'PUT') return send(res,200,mailer.save(await body(req)));
        if (route === '/api/admin/mail/test' && method === 'POST') {rate(req,'mail-test',5,60000);try{return send(res,200,await mailer.test((await body(req)).to));}catch(e){if(e instanceof HttpError)throw e;const info=mailFailureInfo(mailFailureCode(e));throw new HttpError(502,info.reason+' '+info.action);}}
        if (route === '/api/admin/audit' && method === 'GET') return send(res,200,{items:db.prepare('SELECT action,detail,created_at FROM offer_audit WHERE round_id=? ORDER BY id DESC LIMIT 200').all(selectedRound)});
        if (route === '/api/admin/comparison' && method === 'GET') {
          const data=comparison(url,selectedRound),total=data.items.length;
          const size=Number(url.searchParams.get('pageSize')),pageSize=[15,50,100].includes(size)?size:50;
          const pages=Math.max(1,Math.ceil(total/pageSize)),page=Math.max(1,Math.min(pages,parseInt(url.searchParams.get('page'))||1));
          return send(res,200,{...data,items:data.items.slice((page-1)*pageSize,page*pageSize),total,page,pages,pageSize});
        }
        if (route === '/api/admin/submissions' && method === 'GET') {
          const filter = filters(url); const page = Math.max(1, Math.min(1000000, parseInt(url.searchParams.get('page')) || 1)); const limit = 15;
          const total = db.prepare(`SELECT COUNT(*) AS count FROM submissions${filter.sql}`).get(...filter.args).count;
          const rows = db.prepare(`SELECT * FROM submissions${filter.sql} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(...filter.args, limit, (page - 1) * limit).map(rowData);
          return send(res, 200, { items: rows, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
        }
        if (route === '/api/admin/export' && method === 'GET') {
          if(url.searchParams.get('view')==='comparison'){
            const data=comparison(url,selectedRound),requested=url.searchParams.getAll('column');
            if(requested.some(id=>!data.columns.some(c=>c.id===id)))throw new HttpError(400,'导出列已变更，请刷新表格后重试');
            const columns=data.columns.filter(c=>!requested.length||c.id==='player'||requested.includes(c.id));
            const lines=[columns.map(c=>c.title+(c.historical?'（历史题）':'')),...data.items.map(row=>columns.map(c=>comparisonValue(row,c)))];
            res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="src-registration-comparison.csv"'});
            return res.end('\uFEFF'+lines.map(line=>line.map(csvCell).join(',')).join('\r\n'));
          }
          const filter = filters(url); const rows = db.prepare(`SELECT * FROM submissions${filter.sql} ORDER BY created_at DESC`).all(...filter.args).map(rowData);
          const exportForm = schema(selectedRound);
          const columns = new Map(); for (const q of exportForm.questions) columns.set(q.id, q.title);
          for (const row of rows) for (const q of row.questions) if (!columns.has(q.id)) columns.set(q.id, q.title);
          const lines = [['报名编号', 'MC 账号', '审核状态', '提交时间', '管理备注', ...columns.values()], ...rows.map(r => [r.id, r.player, statuses[r.status], r.createdAt, r.notes, ...[...columns.keys()].map(id => r.answers[id])])];
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="src-registration.csv"' });
          return res.end('\uFEFF' + lines.map(line => line.map(csvCell).join(',')).join('\r\n'));
        }
        const match = route.match(/^\/api\/admin\/submissions\/(SRC-[A-F0-9]+)$/);
        if (match) {
          const input = method === 'PATCH' ? await body(req) : null;
          const row = db.prepare('SELECT * FROM submissions WHERE id=?').get(match[1]); if (!row) throw new HttpError(404, '报名记录不存在');
          if (method === 'GET') return send(res, 200, rowData(row));
          if (['PATCH','DELETE'].includes(method)) offers.editable(row.id);
          if (method === 'PATCH' && input.answers) { offers.editAnswers(row.id,input); return send(res,200,rowData(db.prepare('SELECT * FROM submissions WHERE id=?').get(row.id))); }
          if (method === 'PATCH') {
            if (!Object.hasOwn(statuses, input.status) || typeof input.notes !== 'string' || input.notes.length > 4000) throw new HttpError(400, '审核状态或备注不正确');
            const updated = db.prepare('UPDATE submissions SET status=?,notes=?,updated_at=? WHERE id=? AND updated_at=?').run(input.status, input.notes, nextTimestamp(row.updated_at), row.id, input.updatedAt || '');
            if (!updated.changes) throw new HttpError(409, '该报名记录已被修改，请重新打开后审核');
            return send(res, 200, rowData(db.prepare('SELECT * FROM submissions WHERE id=?').get(row.id)));
          }
          if (method === 'DELETE') { db.prepare('DELETE FROM submissions WHERE id=?').run(row.id); db.prepare('DELETE FROM submission_edits WHERE submission_id=?').run(row.id); return send(res, 200, { ok: true }); }
        }
        if (route === '/api/admin/password' && method === 'PUT') {
          if(adminAccess.configured())throw new HttpError(400,'请在服务器的 管理员密码.txt 中修改 registration 一行，保存后生效');
          rate(req, 'password', 10, 900000); const input = await body(req);
          if (typeof input.currentPassword !== 'string' || input.currentPassword.length > 256 || typeof input.password !== 'string' || input.password.length < 12 || input.password.length > 256) throw new HttpError(400, '新密码至少 12 个字符');
          const previous=db.prepare('SELECT password FROM admin WHERE id=1').get().password;
          if (!await checkPassword(input.currentPassword, previous)) throw new HttpError(400, '当前密码不正确');
          const replacement=await passwordHash(input.password);
          if(!db.prepare('UPDATE admin SET password=? WHERE id=1 AND password=?').run(replacement,previous).changes)throw new HttpError(409,'密码已更新，请重新登录');
          db.exec('DELETE FROM sessions');
          return send(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
        }
      }
      throw new HttpError(404, '接口不存在');
    }
    if (!['GET', 'HEAD'].includes(method)) throw new HttpError(405, '不支持此请求方法');
    const publicDir = path.join(root, 'public');
    const requested = route === '/offer' ? 'offer.html' : route === '/apply' ? 'index.html' : route === '/' ? 'portal.html' : route === '/login' || route === '/login/' ? 'login.html' : ['/admin', '/admin/'].includes(route) ? 'admin.html' : decodeURIComponent(route).replace(/^\/+/, '');
    if (protection.blockedAsset(requested)) throw new HttpError(404, '页面不存在');
    let target = path.resolve(publicDir, requested);
    if (!target.startsWith(publicDir + path.sep) || !existsSync(target) || !statSync(target).isFile()) throw new HttpError(404, '页面不存在');
    const extension=path.extname(target);
    const representation=protectedAssets.representation(target,req.headers['accept-encoding']);
    target = representation.file;
    if (!target) throw new HttpError(404, '页面不存在');
    const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
    const headers={...representation.headers,...(representation.headers.Vary?{Vary:protection.varyHeader(res.getHeader('Vary'),representation.headers.Vary)}:{}),...(representation.etag?{ETag:representation.etag}:{})};
    if(protection.etagMatches(req.headers['if-none-match'],representation.etag)){res.writeHead(304,{'Cache-Control':'no-cache',...headers});res.end();return;}
    const data = readFileSync(target);
    res.writeHead(200, { 'Content-Type': mime[extension] || 'application/octet-stream', 'Content-Length': data.length, 'Cache-Control': 'no-cache',...headers }); res.end(method === 'HEAD' ? undefined : data);
  } catch (error) {
    if (res.headersSent) { res.end(); return; }
    if (!error.status) console.error(error);
    if (error.retryAfter) res.setHeader('Retry-After', error.retryAfter);
    if(error.skin)res.setHeader('Retry-After','60');
    send(res, error.status || 500, { error: error.status ? error.message : '服务暂时不可用，请稍后重试', fields: error.fields, ...(error.skin?{skin:error.skin}:{}) });
  }
});
const port = Number(process.env.PORT || 5175); const host = process.env.HOST || '127.0.0.1';
const archiveTimer = setInterval(() => { void offers.tick().catch(()=>console.error('邀请队列处理失败','QUEUE_ERROR'));void directConfirmations.tick().catch(()=>console.error('确认邮件队列处理失败','QUEUE_ERROR')); }, 2000);
archiveTimer.unref();
server.listen(port, host, () => { console.log(`SRC 报名系统：http://${host}:${server.address().port}/\n管理后台：http://${host}:${server.address().port}/admin\n${adminExists() ? '管理员已配置' : '首次使用：在本机管理后台设置管理员密码'}`); });
server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已被占用，请在 .env 中修改 PORT。` : error); process.exit(1); });
function stop() { sitePoll?.stop(); siteEvents.stop(); clearInterval(archiveTimer); server.close(async () => { await Promise.all([offers.stop(),directConfirmations.stop(),qqBot?.stop()]); db.close(); process.exit(0); }); }
process.on('SIGINT', stop); process.on('SIGTERM', stop);
