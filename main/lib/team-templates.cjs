'use strict';

const path = require('node:path');
const {TEAMS: officialTeams} = require('../../live/public/teams.js');
const {normalizeTeamTemplateImageMetadata} = require('./team-template-images.cjs');

const PALETTE = {
  red: ['#dd3e4b', '#741323'], orange: ['#e88136', '#7c381a'],
  yellow: ['#e7bd37', '#765616'], green: ['#50a45c', '#20542a'],
  cyan: ['#3db9bd', '#17575d'], blue: ['#3e6cd0', '#10276b'],
  purple: ['#9260c8', '#45226d'], pink: ['#d77bb4', '#74345e'],
};
const TEAMS = [
  ...officialTeams.filter(team => Object.hasOwn(PALETTE, team.id)).map(team => [team.id, team.name, team.color, ...PALETTE[team.id], team.aliases]),
  ['white', '白色模板', '#e5e9ef', '#eef1f6', '#4a5262', ['白队']],
];

function templates() {
  return TEAMS.map(([id, name, color, titleColor, strokeColor]) => ({id, name, color, titleColor, strokeColor, image: `/team-templates/templates/${id}.png`}));
}

function uuidOf(value) {
  const compact = typeof value === 'string' ? value.replaceAll('-', '').toLowerCase() : '';
  return /^[a-f0-9]{32}$/.test(compact) ? compact.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : '';
}

function localAsset(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || /[\\\x00-\x20?#]/.test(value)) return '';
  if (value.split('/').some(part => part === '.' || part === '..')) return '';
  return /^\/api\/player-(?:skins\/[a-f0-9]{64}\.png|avatars\/[a-f0-9]{64}\.svg)$/i.test(value) || /^\/assets\/[a-z0-9_./-]+\.(?:png|jpg|jpeg|webp|svg)$/i.test(value) ? value : '';
}

function playerOf(value) {
  if (!value || typeof value !== 'object') return null;
  const name = value.name || value.mcId || value.id;
  if (typeof name !== 'string' || !/^[A-Za-z0-9_]{1,16}$/.test(name)) return null;
  const uuid = uuidOf(value.uuid || value.id);
  const skin = localAsset(value.skin);
  const avatar = localAsset(value.avatar);
  const proxy = `/api/admin/team-templates/avatar/${encodeURIComponent(uuid || name)}.png`;
  return {name, ...(uuid ? {uuid} : {}), ...(skin ? {skin} : uuid ? {skin: proxy} : {}), avatar: avatar || proxy, ...(skin || uuid ? {avatarFormat: 'skin'} : {avatarFormat: 'image'})};
}

function groupedRoster(id, name, rows) {
  const teams = new Map();
  for (const row of rows.slice(0, 512)) {
    const player = playerOf(row);
    if (!player || typeof row.team !== 'string' || !row.team.trim()) continue;
    const teamName = row.team.trim().slice(0, 80);
    const canonical = TEAMS.find(([teamId, title, , , , aliases]) => teamId === teamName.toLowerCase() || title === teamName || aliases.includes(teamName));
    const teamId = canonical?.[0] || teamName;
    if (!teams.has(teamId)) teams.set(teamId, {id: teamId, name: canonical?.[1] || teamName, players: []});
    const members = teams.get(teamId).players;
    if (!members.some(item => (item.uuid && item.uuid === player.uuid) || item.name.toLowerCase() === player.name.toLowerCase())) members.push(player);
  }
  return {id, name, teams: [...teams.values()]};
}

function createTeamTemplates({accountSession, loadConfig, readRegistrations, bridgeRequest, lookup, readJsonBody, sendJson, serveStatic, sameOrigin, imageStore, env = process.env, fetchImpl = globalThis.fetch}) {
  async function catalog(player) {
    const config = await loadConfig();
    const rosters = [];
    let rosterWarning = '';
    if (env.SRC_REGISTRATION_INTERNAL_URL && env.SRC_SITE_BRIDGE_KEY) {
      try {
        let saved = null;
        try {
          const snapshot = await bridgeRequest(env.SRC_REGISTRATION_INTERNAL_URL, '/api/internal/site-team-template-rosters');
          if (Array.isArray(snapshot.rounds) && snapshot.rounds.every(round => round && Array.isArray(round.players))) saved = snapshot.rounds;
        } catch { /* Older signup services still support the finalized-roster feed. */ }
        if (saved) {
          for (const round of saved.slice(0, 50)) {
            if (typeof round.id !== 'string' || !round.id || round.id.length > 100) continue;
            const status = round.status === 'confirmed' ? 'confirmed' : 'draft';
            const label = status === 'confirmed' ? '已确认分队' : '分队草稿';
            const roster = groupedRoster('registration:' + round.id, String(round.name || '报名名单').slice(0, 120) + ' · ' + label, round.players.filter(row => ['member','substitute'].includes(row?.role)).map(row => row.role === 'substitute' ? {...row, team: '白队'} : row));
            if (round.players.some(row => row?.role === 'substitute')) { const white = roster.teams.find(team => team.id === 'white'); if (white) white.name = '替补'; }
            if (roster.teams.length) rosters.push({...roster, name: '报名 · ' + roster.name, status, source: 'registration'});
          }
        } else {
        const listing = await bridgeRequest(env.SRC_REGISTRATION_INTERNAL_URL, '/api/internal/site-rounds');
        if (!Array.isArray(listing.rounds)) throw Error('Invalid roster listing');
        const ready = listing.rounds.filter(round => round && round.ready === true && Number(round.players) > 0 && typeof round.id === 'string' && round.id.length <= 100).slice(0, 50);
        // Keep the bridge connection count bounded even with many historical seasons.
        for (let index = 0; index < ready.length; index += 4) {
          const batch = await Promise.allSettled(ready.slice(index, index + 4).map(async round => {
            const roster = await bridgeRequest(env.SRC_REGISTRATION_INTERNAL_URL, '/api/internal/site-finalized-roster?roundId=' + encodeURIComponent(round.id));
            if (roster.ready !== true || !Array.isArray(roster.players)) return null;
            return {...groupedRoster('registration:' + round.id, '报名 · ' + String(round.title || roster.title || '报名名单').slice(0, 120) + ' · 已确认分队', roster.players), status: 'confirmed', source: 'registration'};
          }));
          for (const result of batch) {
            if (result.status === 'fulfilled' && result.value?.teams.length) rosters.push(result.value);
            else if (result.status === 'rejected') rosterWarning = '部分报名名单暂时无法读取，可手动填写玩家 ID。';
          }
        }
        rosterWarning ||= '报名站暂未提供分队草稿，当前显示已确认分队；仍可逐个修改海报玩家。';
        }
      } catch { rosterWarning = '报名名单服务暂时不可用，可继续使用官网玩家或手动填写 ID。'; }
    } else rosterWarning = '报名名单联动尚未启用，可使用官网玩家或手动填写 ID。';

    if (env.SRC_LIVE_INTERNAL_URL && env.SRC_SITE_BRIDGE_KEY) {
      try {
        let saved = null;
        try {
          const snapshot = await bridgeRequest(env.SRC_LIVE_INTERNAL_URL, '/api/internal/site-team-template-rosters');
          if (Array.isArray(snapshot.rounds) && snapshot.rounds.every(round => round && Array.isArray(round.players))) saved = snapshot.rounds;
        } catch { /* Earlier Live builds expose published rosters through the public API. */ }
        if (saved) {
          for (const round of saved.slice(0, 50)) {
            if (typeof round.id !== 'string' || !round.id || round.id.length > 100) continue;
            const status = round.status === 'published' ? 'published' : 'draft';
            const rows = round.players.map(row => ({name: row.name, uuid: row.uuid, team: ['替补','替补队','白队'].includes(row.team) ? '白队' : row.team}));
            const roster = groupedRoster('live:' + round.id, 'Live · ' + String(round.name || '赛事名单').slice(0, 120) + (status === 'draft' ? ' · 未发布草稿' : ''), rows);
            if (roster.teams.length) rosters.push({...roster, status, source: 'live'});
          }
        } else {
        const listing = await bridgeRequest(env.SRC_LIVE_INTERNAL_URL, '/api/v1/events');
        if (!Array.isArray(listing.events)) throw Error('Invalid Live event listing');
        const events = listing.events.filter(event => event && typeof event.id === 'string' && event.id.length <= 100).slice(0, 50);
        for (let index = 0; index < events.length; index += 4) {
          const batch = await Promise.allSettled(events.slice(index, index + 4).map(async event => {
            const data = await bridgeRequest(env.SRC_LIVE_INTERNAL_URL, '/api/v1/leaderboard?eventId=' + encodeURIComponent(event.id) + '&limit=500&history=0');
            if (!Array.isArray(data.players)) throw Error('Invalid Live player listing');
            const rows = data.players.map(row => ({name: row.name, uuid: row.id, team: ['替补','替补队','白队'].includes(row.team) ? '白队' : row.team}));
            return {...groupedRoster('live:' + event.id, 'Live · ' + String(event.name || data.event?.name || '赛事名单').slice(0, 120), rows), source: 'live'};
          }));
          for (const result of batch) {
            if (result.status === 'fulfilled' && result.value.teams.length) rosters.push(result.value);
            else if (result.status === 'rejected') rosterWarning = [rosterWarning, '部分 Live 名单暂时无法读取，可从报名名单导入或手动填写 ID。'].filter(Boolean).join(' ');
          }
        }
        }
      } catch { rosterWarning = [rosterWarning, 'Live 名单暂时无法读取，可从报名名单导入或手动填写 ID。'].filter(Boolean).join(' '); }
    }

    const players = new Map();
    const add = value => {
      const entry = playerOf(value);
      if (!entry) return;
      const key = entry.name.toLowerCase(), prior = players.get(key);
      if (!prior) players.set(key, entry);
      else if (entry.skin && !prior.skin) players.set(key, {...entry, ...prior, skin: entry.skin});
    };
    for (const roster of rosters) for (const team of roster.teams) for (const member of team.players) add(member);
    for (const member of config.content?.members || []) add(member);
    const champions = Array.isArray(config.champions) ? config.champions : Object.values(config.champions || {}).flat();
    for (const record of champions) {
      for (const member of record.players || record.main || []) add(member);
      for (const member of record.fun || []) add(member);
    }
    for (const registration of (await readRegistrations()).slice(-5000)) add({name: registration.mcId});
    let mainOrigin = 'http://127.0.0.1:5173';
    try { const origin = new URL(env.SRC_MAIN_PUBLIC_ORIGIN); if (['http:', 'https:'].includes(origin.protocol) && !origin.username && !origin.password && origin.pathname === '/' && !origin.search && !origin.hash) mainOrigin = origin.origin; } catch {}
    return {ok: true, viewer: {name: player.name, uuid: player.uuid}, mainOrigin, templates: templates(), players: [...players.values()].sort((a, b) => a.name.localeCompare(b.name, 'en')), rosters, ...(rosterWarning ? {rosterWarning} : {})};
  }

  function internalAddress(value) {
    try {
      const address = new URL(value);
      if (!['http:', 'https:'].includes(address.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname) || address.username || address.password) throw Error();
      return address;
    } catch { return null; }
  }

  async function readAvatar(address, route, live, signal) {
    if (!address) return null;
    const response = await fetchImpl(new URL(route, address), {signal, redirect: 'error'});
    if (!response.ok || !/^image\/png(?:;|$)/i.test(response.headers.get('content-type') || '') || Number(response.headers.get('content-length')) > 262144) {
      await response.body?.cancel(); return null;
    }
    const reader = response.body.getReader(), chunks = []; let size = 0;
    try {
      while (true) {
        const {done, value} = await reader.read(); if (done) break;
        size += value.length;
        if (size > 262144) { await reader.cancel(); return null; }
        chunks.push(Buffer.from(value));
      }
    } finally { reader.releaseLock(); }
    const bytes = Buffer.concat(chunks);
    if (bytes.length < 33 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
    const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
    if (!width || !height || width > 1024 || height > 1024) return null;
    const skin = width === 64 && [32, 64].includes(height);
    // Live returns a raw skin without format headers; its black SVG is rejected above.
    if (live && !skin) return null;
    const upstreamFallback = response.headers.get('x-avatar-source') === 'fallback';
    const upstreamState = response.headers.get('x-avatar-state');
    const state = ['ready', 'default', 'unavailable', 'stale'].includes(upstreamState) ? upstreamState : upstreamFallback ? 'unavailable' : 'ready';
    const fallback = upstreamFallback || ['default', 'unavailable'].includes(state);
    if (live && fallback) return null;
    return {bytes, state, fallback, format: (live || response.headers.get('x-avatar-format') === 'skin') && skin ? 'skin' : 'image'};
  }

  async function avatar(identity, req, res) {
    const uuid = uuidOf(identity);
    if (!uuid && !/^[A-Za-z0-9_]{1,16}$/.test(identity)) return sendJson(res, 400, {ok: false, message: '玩家 ID 格式不正确'});
    const live = internalAddress(env.SRC_LIVE_INTERNAL_URL), signup = internalAddress(env.SRC_REGISTRATION_INTERNAL_URL);
    if (!live && !signup) return sendJson(res, 503, {ok: false, message: '头像服务尚未连接，请使用查询皮肤或上传头像'});
    const player = encodeURIComponent(uuid || identity), controller = new AbortController();
    // Start both bounded reads together so an unavailable source cannot exhaust the browser deadline.
    // No browser cookies, bridge keys or other credentials are forwarded to these public image APIs.
    const signupRequest = readAvatar(signup, '/api/player/avatar/' + player + '.png', false, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])).catch(() => null);
    let image;
    try {
      image = await readAvatar(live, '/api/v1/avatar/' + player, true, AbortSignal.timeout(7500)).catch(() => null) || await signupRequest;
    } finally { controller.abort(); }
    if (!image) return sendJson(res, 502, {ok: false, message: '头像服务暂时不可用，请重试或上传头像'});
    const {bytes, format, fallback, state} = image;
    res.writeHead(200, {'Content-Type': 'image/png', 'Content-Length': bytes.length, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'X-Avatar-Format': format, 'X-Avatar-Source': fallback ? 'fallback' : 'player', 'X-Avatar-State': state});
    res.end(req.method === 'HEAD' ? undefined : bytes);
  }

  return async function handle(req, res, pathname) {
    const normalized = path.posix.normalize(decodeURIComponent(pathname).replaceAll('\\', '/'));
    const route = normalized.toLowerCase();
    let tmlst = null;
    try {
      const configured = new URL(env.SRC_TMLST_PUBLIC_ORIGIN);
      if (configured.protocol === 'https:' && !configured.port && !configured.username && !configured.password && configured.pathname === '/' && !configured.search && !configured.hash && req.headers.host?.toLowerCase() === configured.host.toLowerCase()) tmlst = configured;
    } catch {}
    const document = route === '/team-templates' || route.startsWith('/team-templates/') || (tmlst && route === '/');
    const api = route === '/api/admin/team-templates' || route.startsWith('/api/admin/team-templates/');
    const sharedApi = /^\/api\/(?:account\/(?:session|avatar|logout)|player-skins\/[a-f0-9]{64}\.png|player-avatars\/[a-f0-9]{64}\.svg)$/.test(route);
    const sharedAsset = /^\/assets\/(?:src-main-logo\.png|default-player-(?:skin\.png|avatar\.svg)|fonts\/[a-z0-9_-]+\.(?:ttf|otf|woff2)|stadium\/(?:red|orange|yellow|green|cyan|blue|purple|pink)\.png)$/.test(route);
    if (!document && !api && !tmlst) return false;
    if (tmlst && !document && !api && !sharedApi && !sharedAsset) { sendJson(res, 404, {ok: false, message: '页面不存在'}); return true; }
    res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('Vary', 'Cookie');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const player = await accountSession(req);
    const login = new URL('/login', env.SRC_REGISTRATION_PUBLIC_URL || 'http://127.0.0.1:5175');
    login.searchParams.set('returnSite', tmlst ? 'tmlst' : 'main'); login.searchParams.set('next', tmlst ? '/' : '/team-templates/');
    if (!player) {
      if (api || sharedApi) sendJson(res, 401, {ok: false, code: 'UNAUTHORIZED', message: '请先登录具有管理员权限的玩家账号', loginUrl: login.href});
      else { res.writeHead(302, {Location: login.href}); res.end(); }
      return true;
    }
    if (player.admin !== true) {
      if (api || sharedApi) sendJson(res, 403, {ok: false, code: 'ADMIN_REQUIRED', message: '队伍模板仅供具有管理员权限的玩家账号使用'});
      else {
        res.writeHead(403, {'Content-Type': 'text/html; charset=utf-8'});
        res.end(req.method === 'HEAD' ? undefined : '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>需要管理员权限 · SRC</title><body style="margin:0;background:#f4f8f8;color:#25484a;font:16px/1.8 system-ui"><main style="max-width:560px;margin:15vh auto;padding:32px"><p>SRC / TEAM STUDIO</p><h1>需要管理员权限</h1><p>队伍模板仅供已获管理员授权的玩家账号使用。请联系账号管理员授权后重新登录。</p><a href="/">返回官网</a> · <a href="/admin/">账号与后台</a></main></body></html>');
      }
      return true;
    }
    if (!sameOrigin(req)) { sendJson(res, 403, {ok: false, message: '请求来源不正确'}); return true; }
    if (tmlst && sharedApi) { req.srcTeamTemplateHost = true; return false; }
    if (tmlst && sharedAsset) { await serveStatic(req, res, normalized, {private: true}); return true; }
    if (document) {
      if (!['GET', 'HEAD'].includes(req.method)) sendJson(res, 405, {ok: false, message: '请求方式不支持'});
      else if (route === '/team-templates') { res.writeHead(302, {Location: '/team-templates/'}); res.end(); }
      else await serveStatic(req, res, tmlst && route === '/' ? '/team-templates/index.html' : normalized, {private: true});
      return true;
    }
    if (route === '/api/admin/team-templates/images') {
      if (req.method !== 'POST') sendJson(res, 405, {ok: false, message: '请使用 POST 保存工坊图片'});
      else if (!req.headers.origin || req.headers['sec-fetch-site'] === 'cross-site') sendJson(res, 403, {ok: false, message: '请从队伍模板工坊页面保存图片'});
      else if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) sendJson(res, 415, {ok: false, message: '请使用 JSON 提交队伍图片'});
      else if (!imageStore?.save) sendJson(res, 503, {ok: false, message: '队伍图片存储尚未启用'});
      else {
        try {
          const input = await readJsonBody(req, 8 * 1024 * 1024), selected = normalizeTeamTemplateImageMetadata(input);
          const sources = (await catalog(player)).rosters.filter(roster => roster.id === selected.sourceId);
          const invalid = message => { throw Object.assign(new Error(message), {statusCode: 409, teamTemplateImageSafe: true}); };
          if (sources.length !== 1) invalid('当前赛事名单已改变或暂不可用，请重新选择 Live 或报名名单');
          const roster = sources[0];
          const expectedPlayers = roster.teams.filter(team => selected.kind === 'team' ? team.id === selected.teamId : Object.hasOwn(PALETTE, team.id))
            .flatMap(team => team.players.map(member => ({id: member.uuid, name: member.name, team: team.id})));
          if (!expectedPlayers.length || expectedPlayers.some(member => !uuidOf(member.id))) invalid('请选择已关联完整 UUID 的 Live 或报名名单，再保存供机器人使用的图片');
          const expected = normalizeTeamTemplateImageMetadata({sourceId: selected.sourceId, kind: selected.kind, teamId: selected.teamId, players: expectedPlayers});
          if (selected.rosterSha256 !== expected.rosterSha256) invalid('图片成员与当前正式分队名单不一致，请重新导入名单后保存');
          const result = imageStore.save({...input, players: expected.players});
          sendJson(res, 200, {ok: true, sha256: result.sha256, savedAt: result.savedAt});
        } catch (error) {
          sendJson(res, error.teamTemplateImageSafe ? error.statusCode : error.statusCode === 413 ? 413 : 400,
            {ok: false, message: error.teamTemplateImageSafe ? error.message : error.statusCode === 413 ? '图片提交内容过大，请缩小导出尺寸' : '队伍图片提交失败，请检查格式并重新保存'});
        }
      }
    } else if (route === '/api/admin/team-templates' && req.method === 'GET') sendJson(res, 200, await catalog(player));
    else if (route === '/api/admin/team-templates/lookup' && req.method === 'POST') {
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) sendJson(res, 415, {ok: false, message: '请使用 JSON 提交玩家 ID'});
      else {
        try { const body = await readJsonBody(req, 4096); sendJson(res, 200, {ok: true, ...await lookup(body.player)}); }
        catch (error) { sendJson(res, error.statusCode || 502, {ok: false, message: error.statusCode === 400 ? '请输入有效的 Java 版玩家名或 UUID' : error.statusCode === 413 ? '提交的数据过大' : error.message}); }
      }
    } else {
      const match = /^\/api\/admin\/team-templates\/avatar\/([^/]+)\.png$/i.exec(normalized);
      if (match && ['GET', 'HEAD'].includes(req.method)) await avatar(match[1], req, res);
      else sendJson(res, route === '/api/admin/team-templates' || route === '/api/admin/team-templates/lookup' || match ? 405 : 404, {ok: false, message: '接口或请求方式不支持'});
    }
    return true;
  };
}

module.exports = {createTeamTemplates, templates, playerOf, groupedRoster};
