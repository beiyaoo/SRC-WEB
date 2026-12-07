'use strict';




const http = require('http');
const adminAccess = require('./lib/admin-access.cjs');
const siteBridge = require('./lib/site-bridge.cjs');
const siteFiling = require('./lib/site-filing.cjs');
const liveAttention = require('./lib/live-attention.cjs').createLiveAttention();
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { ProtectedAssets, blockedAsset, LoginThrottle, varyHeader, etagMatches } = require('./lib/web-protection.cjs');
const { licenseAssets } = require('./lib/third-party-licenses');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const STATE_DIR = process.env.SRC_STATE_DIR ? path.resolve(process.env.SRC_STATE_DIR) : fs.existsSync(path.join(ROOT,'../data/storage-layout.json')) ? path.resolve(ROOT,'../data/main') : ROOT;
const CONFIG_DIR = path.join(STATE_DIR, 'config');
const CONFIG_FILE = path.join(CONFIG_DIR, 'site.json');
const ADMIN_FILE = path.join(CONFIG_DIR, 'admin.json');
const DATA_DIR = path.join(STATE_DIR, 'data');
const protectedAssets = new ProtectedAssets(PUBLIC_DIR);
const loginThrottle = new LoginThrottle({ stateFile: path.join(DATA_DIR, 'login-throttle.json'), ipLimit: 8, windowMs: 15 * 60 * 1000 });
const REGISTRATION_FILE = path.join(DATA_DIR, 'registrations.json');
const DEFAULT_EVENT_FLOW = require('./public/data/event-flow.json');
const {migrateChampions} = require('./lib/champions');
const {normalizeContent,sanitizeContent}=require('./lib/content');
require('./lib/game-catalog-migration.cjs').migrateGameCatalog(CONFIG_FILE);
const {renderPages}=require('./tools/build-pages');
const embedStatus=require('./lib/embed-status').createEmbedStatus();
const playerSkins = require('./lib/player-skins').createPlayerSkins(path.join(DATA_DIR, 'skins'));
const media = require('./lib/media').createMedia(path.join(DATA_DIR, 'media'));
let savedTemplateImages;
const imageStore={
  save(input){savedTemplateImages ||= require('./lib/team-template-images.cjs').createTeamTemplateImages({file:path.join(DATA_DIR,'team-template-images.sqlite')});return savedTemplateImages.save(input);},
  read(input){savedTemplateImages ||= require('./lib/team-template-images.cjs').createTeamTemplateImages({file:path.join(DATA_DIR,'team-template-images.sqlite')});return savedTemplateImages.read(input);},
};
process.once('exit',()=>savedTemplateImages?.close());
const templateImageRoutes=require('./lib/team-template-image-routes.cjs').createTeamTemplateImageRoutes({store:imageStore,authorized:siteBridge.authorized,sendJson});
const teamTemplates = require('./lib/team-templates.cjs').createTeamTemplates({
  accountSession: adminAccess.accountSession, loadConfig, readRegistrations,
  bridgeRequest: siteBridge.request, lookup: playerSkins.lookup, readJsonBody,
  sendJson, serveStatic, sameOrigin: adminAccess.sameOrigin, imageStore,
});

const PORT = Number(process.env.PORT || 5173);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BODY = 1024 * 1024;
const SESSION_COOKIE = 'src_admin';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;  

 
 
 

let adminCache = null;

async function loadAdmin() {
  if (adminCache) return adminCache;
  try {
    const raw = (await fsp.readFile(ADMIN_FILE, 'utf8')).replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.password && parsed.secret) {
      adminCache = parsed;
      return adminCache;
    }
  } catch {   }

  const generated = {
    password: process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString('base64url'),
    secret: crypto.randomBytes(32).toString('hex'),
    createdAt: new Date().toISOString(),
  };
  await fsp.mkdir(CONFIG_DIR, { recursive: true });
  await fsp.writeFile(ADMIN_FILE, JSON.stringify(generated, null, 2) + '\n', {encoding:'utf8',mode:0o600});
  adminCache = generated;
  console.log('---------------------------------------------------------------');
  console.log('后台配置已生成，请在服务器私有配置文件中查看密码，或使用 ADMIN_PASSWORD 配置。');
  console.log('  后台地址: /admin');
  console.log('  后台配置: ' + ADMIN_FILE);
  console.log('---------------------------------------------------------------');
  return adminCache;
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function signSession(secret) {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + SESSION_TTL_MS })).toString('base64url');
  const mac = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${mac}`;
}

function verifySession(token, secret) {
  if (typeof token !== 'string' || token.indexOf('.') < 0) return false;
  const [payload, mac] = token.split('.');
  const expect = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (!safeEqual(mac, expect)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof data.exp === 'number' && data.exp > Date.now();
  } catch {
    return false;
  }
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

async function isAdmin(req) {
  if(await adminAccess.accountAdmin(req))return true;
  if(adminAccess.configured())return adminAccess.authorized(req,'main');
  const admin = await loadAdmin();
  return verifySession(readCookie(req, SESSION_COOKIE), admin.secret);
}

 
 
 

let configCache = { mtimeMs: 0, data: null };

async function loadConfig() {
  const stat = await fsp.stat(CONFIG_FILE);
  if (configCache.data && configCache.mtimeMs === stat.mtimeMs) return configCache.data;
   
  const raw = (await fsp.readFile(CONFIG_FILE, 'utf8')).replace(/^\uFEFF/, '');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed.eventFlow)) parsed.eventFlow = DEFAULT_EVENT_FLOW;
  parsed.champions = migrateChampions(parsed.champions);
  parsed.content=normalizeContent(parsed.content);
  configCache = { mtimeMs: stat.mtimeMs, data: parsed };
  return parsed;
}

 
async function saveConfig(next) {
  const tmp = `${CONFIG_FILE}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
  await fsp.rename(tmp, CONFIG_FILE);
  configCache = { mtimeMs: 0, data: null };
}

function configRevision(config) {
  const serialized = JSON.stringify(config, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return crypto.createHash('sha256').update(serialized).digest('hex');
}
let configSaveQueue = Promise.resolve();
function saveConfigVersion(next, revision, internal = false) {
  const operation = configSaveQueue.then(async () => {
    const current=await loadConfig();
    if (revision && revision !== configRevision(current)) return false;
    if(!internal && current.siteEventRegistry)next.siteEventRegistry=structuredClone(current.siteEventRegistry);
    if(internal && !current.siteEventRegistry)await fsp.copyFile(CONFIG_FILE,CONFIG_FILE+'.before-event-sync-v319.bak',fs.constants.COPYFILE_EXCL).catch(error=>{if(error.code!=='EEXIST')throw error;});
    await saveConfig(next);
    return true;
  });
  configSaveQueue = operation.catch(() => {});
  return operation;
}

const eventCatalog=require('./lib/event-catalog.cjs')({load:loadConfig,save:saveConfigVersion,revision:configRevision});

function isSafeUrl(value) {
  if (!value) return true;
  if (/^\/(?!\/)/.test(value) && !/[\\\s]/.test(value)) return true;
  try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; }
}

function isExternalLinkUrl(value) {
  if (value == null || value === '') return true;
  if (typeof value !== 'string' || value.length > 500 || /[\u0000-\u001f\u007f\\]/.test(value)) return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (!/^https?:\/\/[^/]/i.test(trimmed) || /\s/.test(trimmed)) return false;
  try {
    const url = new URL(trimmed);
    return ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}

function str(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';
}

function dateStr(value) {
  const s = str(value, 40);
  if (!s) return '';
  return Number.isNaN(Date.parse(s)) ? null : s;
}

 
function sanitizeConfig(input) {
  if (!input || typeof input !== 'object') return { error: '配置格式不正确' };
  const contentResult=sanitizeContent(input.content);
  if(contentResult.error)return contentResult;
  const site = input.site || {};
  const links = input.links || {};
  for (const [key, label] of [['github', 'GitHub'], ['resourcePack', '资源包公示']]) {
    if (!isExternalLinkUrl(links[key]?.url)) return { error: `${label} 链接请填写不含账号密码的完整 http(s) 地址（最多 500 字），或留空` };
  }
  if(links.resourcePack?.url){
    try{if(new URL(links.resourcePack.url).origin!==new URL(process.env.SRC_FORGE_PUBLIC_ORIGIN).origin)return {error:'资源包请填写本项目开源社区内的发布地址，以确保下载必须登录'};}
    catch{return {error:'请先启用开源社区，再填写其资源包发布地址'};}
  }
  if (links.resourcePack?.archiveName != null && (typeof links.resourcePack.archiveName !== 'string' || links.resourcePack.archiveName.length > 80)) return { error: '当前存档资源包名称最多 80 字，请填写文字或留空' };
  const countdown = input.countdown || {};
  const messages = input.messages || {};
  const leagues = Array.isArray(input.leagues) ? input.leagues : null;
  if (!leagues) return { error: 'leagues 必须是数组' };
  if (leagues.length > 50) return { error: '联赛数量过多' };

  const out = {
    content:contentResult.content,
    site: {
      title: str(site.title, 60),
      logo: str(site.logo, 300),
      logoAlt: str(site.logoAlt, 60),
      tagline: str(site.tagline, 120),
      background: str(site.background, 300),
    },
    links: {
      github: { label: str(links.github && links.github.label, 40) || 'GitHub', url: (links.github?.url || '').trim() },
      resourcePack: { label: str(links.resourcePack && links.resourcePack.label, 40) || '资源包公示', url: (links.resourcePack?.url || '').trim(), archiveName: str(links.resourcePack?.archiveName, 80) },
      bilibili: { label: str(links.bilibili && links.bilibili.label, 40), url: str(links.bilibili && links.bilibili.url, 500) },
      live: { label: str(links.live && links.live.label, 40), url: str(links.live && links.live.url, 500) },
      qqGroup: {
        label: str(links.qqGroup && links.qqGroup.label, 40),
        url: str(links.qqGroup && links.qqGroup.url, 500),
        number: str(links.qqGroup && links.qqGroup.number, 20),
      },
       
      register: {
        label: str(links.register && links.register.label, 40) || '立即报名',
        url: str(links.register && links.register.url, 500),
      },
    },
    countdown: {
      prefix: str(countdown.prefix, 60),
      unit: str(countdown.unit, 6),
      startedText: str(countdown.startedText, 60),
    },
    leagues: [],
    eventFlow: [],
    champions: {main:[],fun:[]},
    messages: {
      registrationClosed: str(messages.registrationClosed, 120),
      registrationNotOpenYet: str(messages.registrationNotOpenYet, 120),
      registrationEnded: str(messages.registrationEnded, 120),
      registrationOpen: str(messages.registrationOpen, 120),
      registerLinkMissing: str(messages.registerLinkMissing, 120),
      noLeague: str(messages.noLeague, 120),
      serverError: str(messages.serverError, 120),
    },
  };

  for (const raw of leagues) {
    if (!raw || typeof raw !== 'object') return { error: '联赛数据格式不正确' };
    const id = str(raw.id, 60) || 'league-' + crypto.randomBytes(3).toString('hex');
    const name = str(raw.name, 80);
    if (!name) return { error: '联赛名称不能为空' };
    const startsAt = dateStr(raw.startsAt);
    if (startsAt===null) return { error: `请填写「${name}」的有效开始时间` };
    const reg = raw.registration || {};
    const opensAt = dateStr(reg.opensAt);
    const closesAt = dateStr(reg.closesAt);
    if (opensAt === null || closesAt === null) return { error: `「${name}」的报名时间格式不对` };
    if (opensAt && closesAt && Date.parse(opensAt) >= Date.parse(closesAt)) return { error: `「${name}」的报名截止必须晚于报名开始` };
    if (out.leagues.some(league => league.id === id)) return { error: '联赛编号不能重复' };
    out.leagues.push({ id, name, startsAt, syncSites:true, registration: { opensAt, closesAt, control:['schedule','paused','closed'].includes(reg.control)?reg.control:'schedule' } });
  }

  const flow = input.eventFlow === undefined ? DEFAULT_EVENT_FLOW : input.eventFlow;
  if (!Array.isArray(flow) || !flow.length || flow.length > 6) return { error: '开赛准备需要 1 至 6 条说明' };
  for (const [index, slide] of flow.entries()) {
    if (!slide || typeof slide !== 'object') return { error: '参赛说明格式不正确' };
    const title = str(slide.title, 61);
    const body = typeof slide.body === 'string' ? slide.body.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim() : '';
    const image = str(slide.image, 501);
    const icon = str(slide.icon, 501);
    const url = str(slide.url, 501);
    if (!title || title.length > 60) return { error: `参赛说明第 ${index + 1} 条标题需要 1 至 60 字` };
    if (!body || body.length > 600) return { error: `参赛说明第 ${index + 1} 条正文需要 1 至 600 字` };
    if (image.length > 500 || !isSafeUrl(image)) return { error: `参赛说明第 ${index + 1} 条图片地址无效` };
    if (icon.length > 500 || !isSafeUrl(icon)) return { error: `参赛说明第 ${index + 1} 条图标地址无效` };
    if (url.length > 500 || !isSafeUrl(url)) return { error: `参赛说明第 ${index + 1} 条链接地址无效` };
    const media = {};
    for (const field of ['loopVideo', 'transitionNext', 'transitionPrev']) {
      media[field] = str(slide[field], 501);
      if (media[field].length > 500 || !isSafeUrl(media[field])) return { error: `参赛说明第 ${index + 1} 条视频地址无效` };
    }
    out.eventFlow.push({ title, body, image, icon, url, ...media });
  }
  const champions = input.champions === undefined ? {main:[],fun:[]} : input.champions;
  if (!champions || Array.isArray(champions) || typeof champions!=='object') return {error:'请刷新后台，分别填写正赛与 B 系列赛资料'};
  for (const type of ['main','fun']) {
    const title=type==='main'?'正赛':'B 系列赛';
    if(!Array.isArray(champions[type]) || champions[type].length>12) return {error:`${title}往届冠军最多可配置 12 届`};
    for (const record of champions[type]) {
    if (!record || typeof record !== 'object') return { error: '冠军资料格式不正确' };
    const season = str(record.season,61);
    if (!season || season.length > 60) return { error: '请填写冠军届次（最多 60 字）' };
    if (!Array.isArray(record.players) || (type==='main' ? ![3,4].includes(record.players.length) : record.players.length>6)) return {error:`「${season}」${type==='main'?'正赛须保留三至四名队员':'B 系列赛最多可填写六名队员'}`};
    const next = {season,players:[]};
    for (const player of record.players) {
      if (!player || typeof player !== 'object') return { error:'冠军队员格式不正确' };
      const id = str(player.id,61);
      const imageKey = type === 'main' ? 'skin' : 'avatar';
      const image = str(player[imageKey],501);
      if (id.length > 60 || image.length > 500 || !isSafeUrl(image)) return { error:`「${season}」的队员 ID 或图片地址无效` };
      if (type === 'main' && !['fold','wave','idle','cheer','salute','run','hero','point'].includes(player.pose)) return { error:'请选择有效的角色动作' };
      next.players.push(type === 'main' ? {id,skin:image,pose:player.pose} : {id,avatar:image});
    }
    out.champions[type].push(next);
    }
  }
  for (const [name, value] of [['Logo',out.site.logo],['背景图',out.site.background],...Object.entries(out.links).map(([name,item])=>[name,item.url])]) {
    if (!isSafeUrl(value)) return { error: `${name} 地址请使用 http(s) 链接或以 / 开头的站内路径` };
  }

  return { config: out };
}


 
 
 

function toMs(value) {
  if (value === undefined || value === null || value === '') return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

 
function sortedLeagues(leagues) {
  return (leagues || [])
    .map((l) => ({ ...l, startsAtMs: toMs(l.startsAt) }))
    .filter((l) => l.startsAtMs !== null)
    .sort((a, b) => a.startsAtMs - b.startsAtMs);
}

function registrationState(league, now, messages) {
  if (!league) {
    return { open: false, state: 'no_league', message: messages.noLeague || '当前暂没有可报名的联赛' };
  }
  const reg = league.registration || {};
  if(reg.control==='paused'||reg.control==='closed')return {open:false,state:reg.control==='paused'?'paused':'closed',message:reg.control==='paused'?'本届报名已暂停':'本届报名已截止'};
  const opensAtMs = toMs(reg.opensAt);
  const closesAtMs = toMs(reg.closesAt);

  if (opensAtMs !== null && now < opensAtMs) {
    return {
      open: false,
      state: 'not_open_yet',
      message: messages.registrationNotOpenYet || '报名通道尚未开启，请留意后续公告',
      opensAt: reg.opensAt,
    };
  }
  if (closesAtMs !== null && now > closesAtMs) {
    return {
      open: false,
      state: 'closed',
      message: messages.registrationEnded || '本期联赛报名已截止',
      closesAt: reg.closesAt,
    };
  }
   
  return {
    open: true,
    state: 'open',
    message: messages.registrationOpen || '报名通道已开启，填写信息即可加入',
    opensAt: reg.opensAt || null,
    closesAt: reg.closesAt || null,
  };
}

function buildStatus(config, now) {
  const messages = config.messages || {};
  const list = sortedLeagues(config.leagues);
  const league = list.find((l) => l.startsAtMs > now) || null;
  const countdown = config.countdown || {};

  let days = null;
  let started = true;
  let targetMs = null;
  if (league) {
    targetMs = league.startsAtMs;
    const diff = targetMs - now;
    if (diff > 0) {
      started = false;
      days = Math.floor(diff / 86400000);
    }
  }

   
  const upcoming = list
    .filter((l) => l.startsAtMs > now)
    .slice(0, 6)
    .map((l) => ({
      id: l.id,
      name: l.name,
      startsAt: l.startsAt,
      startsAtMs: l.startsAtMs,
      isNext: league ? l.id === league.id : false,
    }));

  return {
    serverTime: new Date(now).toISOString(),
    league: league
      ? {
          id: league.id,
          name: league.name,
          startsAt: league.startsAt,
          startsAtMs: league.startsAtMs,
          registration: league.registration || {},
        }
      : null,
    upcoming,
    totalLeagues: list.length,
    countdown: {
      prefix: countdown.prefix || '距离下次SRC联赛开始还有',
      unit: countdown.unit || '天',
      startedText: countdown.startedText || '联赛已经开始啦！',
      waiting: !league,
      started,
      targetMs,
      days,
      ms: targetMs === null ? null : Math.max(0, targetMs - now),
    },
    registration: registrationState(league, now, messages),
  };
}

 
 
 

async function readRegistrations() {
  try {
    const raw = await fsp.readFile(REGISTRATION_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

async function writeRegistrations(list) {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${REGISTRATION_FILE}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(list, null, 2), 'utf8');
  await fsp.rename(tmp, REGISTRATION_FILE);
}

// Signup owns counts for linked events; keep legacy-only events and never write signup data.
let signupCountSnapshot = null, signupCountRequest = null, signupCountCheckedAt = 0, signupCountsReady = true;
async function readRegistrationCounts(registrations) {
  const counts = Object.create(null);
  for (const record of registrations) counts[record.leagueId] = (counts[record.leagueId] || 0) + 1;
  if (process.env.SRC_REGISTRATION_INTERNAL_URL) {
    if (!signupCountRequest && Date.now() - signupCountCheckedAt >= 1000) {
      signupCountCheckedAt = Date.now();
      signupCountRequest = siteBridge.request(process.env.SRC_REGISTRATION_INTERNAL_URL, '/api/internal/site-status').then(state => {
        if (!Array.isArray(state.items)) throw Error('Invalid registration count response');
        const linked = Object.create(null);
        for (const item of state.items) {
          if (item.missing) continue;
          if (typeof item.source_id !== 'string' || !item.source_id || !Number.isSafeInteger(item.registration_count) || item.registration_count < 0) throw Error('Invalid registration count');
          linked[item.source_id] = item.registration_count;
        }
        signupCountSnapshot = linked; signupCountsReady = true;
      }).catch(() => { signupCountsReady = false; }).finally(() => { signupCountRequest = null; });
    }
    if (signupCountRequest) await signupCountRequest;
    Object.assign(counts, signupCountSnapshot || {});
  }
  return {total:Object.values(counts).reduce((sum, count) => sum + count, 0), counts, ready:signupCountsReady};
}

function makeTicket(leagueId) {
  const tail = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${String(leagueId || 'SRC').toUpperCase()}-${tail}`;
}

function clean(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

 
 
 

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        reject(Object.assign(new Error('payload too large'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(Object.assign(new Error('invalid json'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

async function serveStatic(req, res, urlPath, options = {}) {
  const rel = decodeURIComponent(urlPath);
  const cacheControl = options.private ? 'private, no-store' : 'no-cache';
  if (blockedAsset(rel)) { res.writeHead(404); res.end(); return; }
  const isLicenseAsset=licenseAssets.has(rel);
  if(!options.private&&!isLicenseAsset&&(!path.extname(rel)||rel.endsWith('/index.html'))) {
    const config=await loadConfig();
    if(renderCache.config!==config)renderCache={config,pages:renderPages(config.content,config.eventFlow)};
    const route=rel.replace(/index\.html$/,'').replace(/\/$/,'')+'/';
    if(!route.startsWith('/admin/')) {
      const html=renderCache.pages.get(route)||renderCache.pages.get('/404/');
      const isConstruction=html===renderCache.pages.get('/404/');
      res.writeHead(isConstruction?404:200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
      res.end(req.method==='HEAD'?undefined:html);return;
    }
  }
  const target = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!target.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden');
    return;
  }

  let filePath = target;
  let stat;
  try {
    stat = await fsp.stat(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      stat = await fsp.stat(filePath);
    }
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    const config=await loadConfig();
    res.end(req.method==='HEAD'?undefined:renderPages(config.content).get('/404/'));
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const representation=protectedAssets.representation(filePath,req.headers['accept-encoding']);
  filePath = representation.file;
  if (!filePath) { res.writeHead(404); res.end(); return; }
  stat = await fsp.stat(filePath);

   
  const etag = representation.etag || `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const variantHeaders={...representation.headers,...(representation.headers.Vary?{Vary:varyHeader(res.getHeader('Vary'),representation.headers.Vary)}:{})};
  if (!options.private && etagMatches(req.headers['if-none-match'],etag)) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl, ...variantHeaders });
    res.end();
    return;
  }

  const data = await fsp.readFile(filePath);
  res.writeHead(200, {
    'Content-Type': isLicenseAsset?'text/plain; charset=utf-8':MIME[ext] || 'application/octet-stream',
    'Content-Length': data.length,
    ETag: etag,
    'Cache-Control': cacheControl,
    'Last-Modified': stat.mtime.toUTCString(),
    ...variantHeaders,
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

 
 
 

let renderCache={config:null,pages:null};
const resourcePhrase='我已知晓本项目资源包非个人使用需获得授权';
const resourceConfirmations=new Map();
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const now = Date.now();

  try {
    if(await templateImageRoutes(req,res,url))return;
    if (await teamTemplates(req, res, pathname)) return;
    if(pathname==='/api/live-status'){
      res.setHeader('Cache-Control','no-store');
      if(req.method!=='GET'){res.setHeader('Allow','GET');return sendJson(res,405,{ok:false,message:'请使用 GET 请求'});}
      return sendJson(res,200,await liveAttention());
    }
    const sourcePath=path.posix.normalize(decodeURIComponent(pathname).replaceAll('\\','/'));
    if(sourcePath==='/open-source'||sourcePath.startsWith('/open-source/')||sourcePath==='/api/open-source'||sourcePath.startsWith('/api/open-source/')){
      res.setHeader('Cache-Control','private, no-store');res.setHeader('Vary','Cookie');
      const confirmation=sourcePath==='/api/open-source/confirm';
      if(confirmation?req.method!=='POST':!['GET','HEAD'].includes(req.method))return sendJson(res,405,{ok:false,message:'请求方式不支持'});
      const player=await adminAccess.accountSession(req);
      const login=new URL('/login',process.env.SRC_REGISTRATION_PUBLIC_URL||'http://127.0.0.1:5175');
      login.searchParams.set('returnSite','main');login.searchParams.set('next','/open-source/');
      if(!player){
        if(sourcePath.startsWith('/api/'))return sendJson(res,401,{ok:false,message:'请先登录',loginUrl:login.href});
        login.searchParams.set('next',pathname+url.search);
        res.writeHead(302,{Location:login.href});return res.end();
      }
      const forgeOrigin=process.env.SRC_FORGE_PUBLIC_ORIGIN;
      if(pathname==='/open-source/code'){
        if(!forgeOrigin)return sendJson(res,503,{ok:false,message:'开源社区尚未启用'});
        res.writeHead(302,{Location:forgeOrigin+'/'});return res.end();
      }
      if(sourcePath==='/api/open-source'||sourcePath==='/open-source/resource'||confirmation){
        const config=await loadConfig(),pack=config.links.resourcePack||{};
        let target='';try{const resource=new URL(pack.url);if(forgeOrigin&&resource.origin===new URL(forgeOrigin).origin&&!resource.username&&!resource.password)target=resource.href;}catch{}
        if(sourcePath==='/api/open-source')return sendJson(res,200,{links:{resourcePack:{label:pack.label||'资源包公示',archiveName:pack.archiveName||'',url:target?'/open-source/resource':''}}});
        if(!target)return sendJson(res,404,{ok:false,message:'资源包尚未发布，请在后台填写开源社区内的资源包发布地址'});
        if(confirmation){
          if(!adminAccess.sameOrigin(req)||req.headers['sec-fetch-site']==='cross-site')return sendJson(res,403,{ok:false,message:'请求来源不正确'});
          const body=await readJsonBody(req,2048);
          if(body.acknowledgement!==resourcePhrase)return sendJson(res,400,{ok:false,message:'请完整输入确认文字'});
          for(const [uuid,value] of resourceConfirmations)if(value.expires<=now)resourceConfirmations.delete(uuid);
          if(!resourceConfirmations.has(player.uuid)&&resourceConfirmations.size>=4096)return sendJson(res,503,{ok:false,message:'确认请求繁忙，请稍后重试'});
          const ticket=crypto.randomBytes(32).toString('hex');
          resourceConfirmations.set(player.uuid,{hash:crypto.createHash('sha256').update(ticket).digest('hex'),target,expires:now+300000});
          return sendJson(res,200,{ok:true,url:'/open-source/resource?ticket='+ticket});
        }
        const ticket=url.searchParams.get('ticket')||'',record=resourceConfirmations.get(player.uuid);
        if(!/^[a-f0-9]{64}$/.test(ticket)||!record||record.expires<=now||record.target!==target||record.hash!==crypto.createHash('sha256').update(ticket).digest('hex')){
          res.writeHead(302,{Location:'/open-source/'});return res.end();
        }
        if(req.method==='GET')resourceConfirmations.delete(player.uuid);
        res.writeHead(302,{Location:target});return res.end();
      }
    }
    if(pathname==='/api/account/avatar'&&req.method==='GET'){
      res.setHeader('Vary','Cookie');res.setHeader('Cache-Control','private, no-store');
      const image=await adminAccess.accountAvatar(req);
      if(!image)return sendJson(res,401,{error:'请先登录'});
      const avatarHeaders={'Cache-Control':image.cacheControl,'X-Avatar-Source':image.fallback?'fallback':image.format==='skin'?'minecraft':'player','X-Avatar-Format':image.format,'X-Avatar-Version':image.version,'X-Avatar-State':image.state};
      if(image.etag)avatarHeaders.ETag=image.etag;
      if(image.notModified){res.writeHead(304,avatarHeaders);return res.end();}
      res.writeHead(200,{'Content-Type':'image/png',...avatarHeaders});return res.end(image.bytes);
    }
    if(pathname==='/api/account/session'&&req.method==='GET'){
      res.setHeader('Vary','Cookie');res.setHeader('Cache-Control','private, no-store');
      return sendJson(res,200,{player:await adminAccess.accountSession(req),admin:await isAdmin(req)});
    }
    if(pathname==='/api/account/logout'&&req.method==='POST'){
      if(!adminAccess.sameOrigin(req))return sendJson(res,403,{ok:false,message:'请求来源不正确'});
      await adminAccess.logoutAccount(req);
      res.setHeader('Set-Cookie',[adminAccess.playerCookie(),adminAccess.cookie('main','',0)]);
      return sendJson(res,200,{ok:true});
    }
    if (pathname === '/api/viewer' && req.method === 'GET') {
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('Vary','Cookie');
      return sendJson(res,200,{admin:await isAdmin(req)});
    }
    if (pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, serverTime: new Date(now).toISOString() });
    }

    if (await playerSkins.serve(req, res, pathname, {privateCache:req.srcTeamTemplateHost===true})) return;
    if (await media.serve(req, res, pathname)) return;

    if(pathname==='/api/embed-status'&&req.method==='GET') {
      const config=await loadConfig(),key=url.searchParams.get('key');
      const settings=key==='live'?config.content.live:config.content.pages.find(p=>'page:'+p.slug===key&&p.type==='embed'&&p.published);
      const parent=(req.headers['x-forwarded-proto']==='https'?'https:':'http:')+'//'+req.headers.host;
      return sendJson(res,200,await embedStatus(settings,parent));
    }


    if(pathname==='/api/internal/site-games' && req.method==='GET'){
      if(!siteBridge.authorized(req))return sendJson(res,403,{ok:false,message:'无权访问'});
      const config=await loadConfig();
      return sendJson(res,200,{games:config.content.games.filter(game=>game.published!==false).map(({slug,name,category,color,logo})=>({slug,name,category,color,logo}))});
    }
    if(pathname==='/api/internal/site-events'){
      if(!siteBridge.authorized(req))return sendJson(res,403,{ok:false,message:'无权访问'});
      try {
        if(req.method==='GET')return sendJson(res,200,await eventCatalog.snapshot());
        if(req.method==='POST')return sendJson(res,200,await eventCatalog.publish(await readJsonBody(req)));
      }catch(error){return sendJson(res,error.statusCode||500,{ok:false,message:error.message});}
    }
    if (pathname === '/api/site-footer' && req.method === 'GET') return sendJson(res,200,{filing:siteFiling.normalize((await loadConfig()).content.filing)});
    if (pathname === '/api/site' && req.method === 'GET') {
      const config = await loadConfig();
      const {github,resourcePack,...publicLinks}=config.links||{};
      const registrations = await readRegistrations();
      const status = buildStatus(config, now);
      const registrationSummary = await readRegistrationCounts(registrations);
      const count = status.league ? (registrationSummary.counts[status.league.id] || 0) : 0;
      return sendJson(res, 200, {
        site: config.site || {},
        links: publicLinks,
        eventFlow: config.eventFlow,
        preparation: config.content.preparation,
        openSourceVisible: config.content.pageSettings.openSource!==false,
        champions: config.champions,
        members:config.content.members.filter(member=>member.published),
        live:config.content.live,
        unavailable:config.content.unavailable,
        status,
        registeredCount: count,
        registrationCountsReady: registrationSummary.ready,
      });
    }

    if (pathname === '/api/league/status' && req.method === 'GET') {
      const config = await loadConfig();
      return sendJson(res, 200, buildStatus(config, now));
    }

    if (pathname === '/api/registration/count' && req.method === 'GET') {
      const registrations = await readRegistrations();
      return sendJson(res, 200, await readRegistrationCounts(registrations));
    }

    if (pathname === '/api/registration' && req.method === 'POST') {
      const config = await loadConfig();
      const status = buildStatus(config, now);

       
      if (!status.registration.open) {
        return sendJson(res, 403, {
          ok: false,
          code: status.registration.state.toUpperCase(),
          message: status.registration.message,
          qqGroup: config.links && config.links.qqGroup ? config.links.qqGroup : null,
        });
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, {
          ok: false,
          code: 'BAD_REQUEST',
          message: '提交的数据格式不正确',
        });
      }

      const name = clean(body.name, 24);
      const mcId = clean(body.mcId, 32);
      const qq = clean(body.qq, 20);
      const note = clean(body.note, 120);

      const errors = {};
      if (!name) errors.name = '请填写称呼';
      if (!/^\d{5,12}$/.test(qq)) errors.qq = '请填写有效的 QQ 号';
      if (!mcId) errors.mcId = '请填写 Minecraft ID';

      if (Object.keys(errors).length) {
        return sendJson(res, 400, { ok: false, code: 'VALIDATION_ERROR', errors, message: '请检查填写内容' });
      }

       
      const fresh = buildStatus(await loadConfig(), Date.now());
      if (!fresh.registration.open || !fresh.league) {
        return sendJson(res, 403, {
          ok: false,
          code: 'REGISTRATION_CLOSED',
          message: fresh.registration.message,
        });
      }

      const registrations = await readRegistrations();
      const duplicated = registrations.find(
        (r) => r.leagueId === fresh.league.id && r.mcId.toLowerCase() === mcId.toLowerCase()
      );
      if (duplicated) {
        return sendJson(res, 409, {
          ok: false,
          code: 'DUPLICATE',
          message: '这个 Minecraft ID 已经报名过本场联赛了',
          ticket: duplicated.ticket,
        });
      }

      const record = {
        ticket: makeTicket(fresh.league.id),
        leagueId: fresh.league.id,
        leagueName: fresh.league.name,
        name,
        mcId,
        qq,
        note,
        createdAt: new Date().toISOString(),
        ip: (req.socket.remoteAddress || '').replace('::ffff:', ''),
      };
      registrations.push(record);
      await writeRegistrations(registrations);

      return sendJson(res, 201, {
        ok: true,
        ticket: record.ticket,
        league: { id: fresh.league.id, name: fresh.league.name, startsAt: fresh.league.startsAt },
        message: '报名成功！请加入 QQ 群等待赛程通知',
      });
    }

     

    if(pathname.startsWith('/api/admin/') && !adminAccess.sameOrigin(req))return sendJson(res,403,{ok:false,message:'请求来源不正确'});
    if (pathname === '/api/admin/login' && req.method === 'POST') {
      const ip = (req.socket.remoteAddress || '').replace('::ffff:', '');
      let attempt;
      try { attempt = loginThrottle.begin(ip, 'main-admin'); }
      catch (error) {
        if (error.statusCode !== 429) throw error;
        res.setHeader('Retry-After', error.retryAfter);
        return sendJson(res, 429, { ok: false, message: error.message });
      }
      const body = await readJsonBody(req, 4096).catch(() => ({}));
      if(adminAccess.configured()){
        if(!adminAccess.validPassword('main',body.password))return sendJson(res,401,{ok:false,message:'密码不正确'});
        attempt.success(); res.setHeader('Set-Cookie',adminAccess.sign('main'));return sendJson(res,200,{ok:true,message:'登录成功'});
      }
      const admin = await loadAdmin();
      if (!safeEqual(str(body.password, 200), admin.password)) {
        return sendJson(res, 401, { ok: false, message: '密码不正确' });
      }
      const token = signSession(admin.secret);
      attempt.success();
      res.setHeader('Set-Cookie',
        `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`);
      return sendJson(res, 200, { ok: true, message: '登录成功' });
    }

    if (pathname === '/api/admin/logout' && req.method === 'POST') {
      await adminAccess.logoutAccount(req);
      res.setHeader('Set-Cookie', [`${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`,adminAccess.cookie('main','',0),adminAccess.playerCookie('',0)]);
      return sendJson(res, 200, { ok: true });
    }

     
    if (pathname.startsWith('/api/admin/') && !(await isAdmin(req))) {
      return sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', message: '请先登录后台' });
    }

    if (pathname === '/api/admin/media' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req, 12 * 1024 * 1024);
        return sendJson(res, 200, {ok:true, ...await media.upload(body)});
      } catch (error) {
        return sendJson(res, error.statusCode || 500, {ok:false, message:error.statusCode===413?'图片不能超过 8 MB':error.statusCode===400?error.message:'图片上传失败，请稍后重试'});
      }
    }

    if(pathname==='/api/admin/site-sync' && req.method==='GET'){
      const targets=[['registration',process.env.SRC_REGISTRATION_INTERNAL_URL,'/api/internal/site-status'],['live',process.env.SRC_LIVE_INTERNAL_URL,'/api/internal/site-status']];
      const states=await Promise.all(targets.map(async([site,url,route])=>{try{return {site,ok:true,...await siteBridge.request(url,route)};}catch(e){return {site,ok:false,error:e.message};}}));return sendJson(res,200,{ok:true,states});
    }
    if (pathname === '/api/admin/skin/lookup' && req.method === 'POST') {
      const body = await readJsonBody(req).catch(() => null);
      if (!body) return sendJson(res, 400, {ok:false, message:'提交的数据格式不正确'});
      try { return sendJson(res, 200, {ok:true, ...await playerSkins.lookup(body.player)}); }
      catch(error) { return sendJson(res, error.statusCode || 502, {ok:false, message:error.message}); }
    }

    if (pathname === '/api/admin/overview' && req.method === 'GET') {
      const config = await loadConfig();
      const registrations = await readRegistrations();
      const registrationSummary = await readRegistrationCounts(registrations);
      return sendJson(res, 200, {
        ok: true,
        config,
        revision: configRevision(config),
        status: buildStatus(config, now),
        counts: registrationSummary.counts,
        registrationTotal: registrationSummary.total,
        registrationCountsReady: registrationSummary.ready,
        registrations: registrations.slice().reverse(),
        serverTime: new Date(now).toISOString(),
      });
    }

    if (pathname === '/api/admin/config' && req.method === 'PUT') {
      const body = await readJsonBody(req).catch(() => null);
      if (!body) return sendJson(res, 400, { ok: false, message: '提交的数据格式不正确' });
      const result = sanitizeConfig(body.config || body);
      if (result.error) return sendJson(res, 400, { ok: false, message: result.error });
      if (!(await saveConfigVersion(result.config, body.revision))) return sendJson(res, 409, { ok: false, message: '配置已被其他窗口修改。请先复制当前修改，再重新载入后保存。' });
      return sendJson(res, 200, {
        ok: true,
        message: '已保存，官网立即生效',
        config: result.config,
        revision: configRevision(result.config),
        status: buildStatus(result.config, Date.now()),
      });
    }

    if (pathname === '/api/admin/password' && req.method === 'POST') {
      if(adminAccess.configured())return sendJson(res,400,{ok:false,message:'请在服务器 管理员密码.txt 中修改 main 一行，保存后生效'});
      const body = await readJsonBody(req).catch(() => ({}));
      const admin = await loadAdmin();
      if (!safeEqual(str(body.current, 200), admin.password)) {
        return sendJson(res, 401, { ok: false, message: '当前密码不正确' });
      }
      const next = str(body.next, 200);
      if (next.length < 6) return sendJson(res, 400, { ok: false, message: '新密码至少 6 位' });
      adminCache = { ...admin, password: next };
      await fsp.writeFile(ADMIN_FILE, JSON.stringify(adminCache, null, 2) + '\n', 'utf8');
      return sendJson(res, 200, { ok: true, message: '密码已更新' });
    }

    if (pathname === '/api/admin/registrations.csv' && req.method === 'GET') {
      const keyword = (url.searchParams.get('q') || '').trim().toLowerCase();
      const leagueId = url.searchParams.get('league') || '';
      const registrations = (await readRegistrations()).filter(r => (!leagueId || r.leagueId === leagueId) && (!keyword || [r.ticket,r.name,r.mcId,r.qq,r.leagueName,r.note].join(' ').toLowerCase().includes(keyword)));
      const esc = (v) => {
        const value = String(v == null ? '' : v);
        return `"${(/^[\s]*[=+@-]/.test(value) ? "'" + value : value).replace(/"/g, '""')}"`;
      };
      const header = ['报名号', '联赛', '称呼', 'Minecraft ID', 'QQ', '备注', '报名时间'];
      const rows = registrations.map((r) => [
        r.ticket, r.leagueName, r.name, r.mcId, r.qq, r.note, r.createdAt,
      ].map(esc).join(','));
       
      const csv = '\uFEFF' + [header.map(esc).join(','), ...rows].join('\r\n') + '\r\n';
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="src-registrations-${new Date(now).toISOString().slice(0, 10)}.csv"`,
        'Content-Length': Buffer.byteLength(csv),
        'Cache-Control': 'no-store',
      });
      return res.end(csv);
    }

    const deleteReg = pathname.match(/^\/api\/admin\/registration\/([^/]+)$/);
    if (deleteReg && req.method === 'DELETE') {
      const ticket = decodeURIComponent(deleteReg[1]);
      const registrations = await readRegistrations();
      const next = registrations.filter((r) => r.ticket !== ticket);
      if (next.length === registrations.length) {
        return sendJson(res, 404, { ok: false, message: '找不到这条报名记录' });
      }
      await writeRegistrations(next);
      return sendJson(res, 200, { ok: true, message: '已删除' });
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: '接口不存在' });
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      return await serveStatic(req, res, pathname);
    }

    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('405 Method Not Allowed');
  } catch (err) {
    const status = err.statusCode || (err instanceof URIError ? 400 : 500);
    if (status === 500) console.error('[error]', err);
    if (!res.headersSent) {
      sendJson(res, status, { ok: false, code: 'SERVER_ERROR', message: status === 500 ? '服务器开小差了，请稍后再试' : err.message });
    } else {
      res.end();
    }
  }
});

require('./lib/migrate-domain.cjs').migrateDomain(CONFIG_FILE);
require('./lib/migrate-rules-copy.cjs').migrateRulesCopy(CONFIG_FILE);
require('./lib/migrate-home-copy.cjs').migrateHomeCopy(CONFIG_FILE);
require('./lib/copy-migration.cjs').migrateCopy(CONFIG_FILE);

server.listen(PORT, HOST, () => {
  console.log(`SRC 联赛官网已启动: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`静态目录: ${PUBLIC_DIR}`);
  console.log(`站点配置: ${CONFIG_FILE}（修改后无需重启）`);
});
