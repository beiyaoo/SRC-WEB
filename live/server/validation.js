import { normalizeTeam } from '../public/teams.js';
import { bilibiliRoom } from '../public/bilibili.js';
export function fail(message, statusCode = 400, details) {
  throw Object.assign(new Error(message), { statusCode, details });
}

export function object(value, name = '请求内容') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${name}必须是对象`);
  return value;
}

function text(value, name, max, required = false) {
  if (typeof value !== 'string') fail(`${name}必须是文本`);
  const result = value.trim();
  if ((required && !result) || result.length > max || /[\u0000-\u001f]/.test(result)) fail(`${name}长度应为 ${required ? 1 : 0}–${max} 个字符，不能含控制字符`);
  return result;
}

function streamUrl(value, name) {
  const raw = text(value, name, 500);
  if (!raw) return '';
  const room = bilibiliRoom(raw);
  if (!room) fail(`${name}须为完整的 https://live.bilibili.com/房间号 地址，不支持短链接`);
  return room.streamUrl;
}

export function eventFields(value, creating = false) {
  object(value);
  const out = {};
  for (const [key, max] of Object.entries({ name: 100, game: 60, description: 500, currentGame: 80 })) {
    if (value[key] !== undefined) out[key] = text(value[key], key, max, key === 'name');
  }
  if (creating && !out.name) fail('请输入联赛名称');
  if (value.teamSize !== undefined) {
    if (value.teamSize !== 3 && value.teamSize !== 4) fail('每队人数只能选择 3 人或 4 人');
    out.teamSize = value.teamSize;
  }
  if (value.status !== undefined) {
    if (!['upcoming', 'live', 'ended'].includes(value.status)) fail('赛事状态须为 upcoming、live 或 ended');
    out.status = value.status;
  }
  if (value.scheduledAt !== undefined) {
    if (value.scheduledAt === null || value.scheduledAt === '') out.scheduledAt = null;
    else {
      const date = new Date(value.scheduledAt);
      if (!Number.isFinite(date.getTime())) fail('比赛时间格式无效');
      out.scheduledAt = date.toISOString();
    }
  }
  for (const key of ['round', 'totalRounds']) {
    if (value[key] !== undefined) {
      if (!Number.isSafeInteger(value[key]) || value[key] < 0 || value[key] > 100) fail(`${key}须为 0–100 的整数`);
      out[key] = value[key];
    }
  }
  if (value.streamUrl !== undefined) out.streamUrl = streamUrl(value.streamUrl, '官方直播地址');
  return out;
}

function number(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e12) fail(`${name}须为有限数字（绝对值不超过 10¹²）`);
  return value;
}

export function playersFields(entries, { importing = false } = {}) {
  if (!Array.isArray(entries) || entries.length > 2000 || (importing && !entries.length)) fail('players 须为数组，每批最多 2000 人；导入名单不能为空');
  const seen = new Set();
  const names = new Set();
  return entries.map((raw, index) => {
    try {
      object(raw, '玩家');
      const out = {};
      if (raw.name !== undefined) out.name = text(raw.name, '玩家名', 32, true);
      if (raw.id !== undefined && raw.id !== '') out.id = text(raw.id, '玩家 ID', 80, true).toLowerCase();
      if (!out.name && !out.id) fail('玩家名或 ID 至少填写一项');
      if (importing && !out.name) fail('导入时必须填写玩家名');
      const id = out.id || out.name.toLowerCase();
      if (seen.has(id) || (importing && names.has(out.name.toLowerCase()))) fail('本批名单中玩家重复');
      seen.add(id);
      if (out.name) names.add(out.name.toLowerCase());
      if (raw.team !== undefined) out.team = raw.team === null ? null : normalizeTeam(text(raw.team, '队伍', 60));
      for (const key of ['score', 'delta', 'ts']) if (raw[key] !== undefined) out[key] = number(raw[key], key);
      for (const key of ['stats', 'statsDelta']) {
        if (raw[key] !== undefined) {
          object(raw[key], key);
          out[key] = {};
          for (const [name, value] of Object.entries(raw[key])) {
            if (!/^[a-z][a-z0-9_]{0,31}$/i.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name)) fail('统计字段名无效');
            out[key][name] = number(value, `${key}.${name}`);
          }
        }
      }
      if (raw.online !== undefined) {
        if (typeof raw.online !== 'boolean') fail('online 须为布尔值');
        out.online = raw.online;
      } else if (importing) out.online = false;
      if (raw.avatar !== undefined) {
        if (![null, '', 'auto', 'black'].includes(raw.avatar)) fail('avatar 须为 auto 或 black');
        out.avatar = raw.avatar === 'black' ? 'black' : null;
      }
      if (raw.streamUrl !== undefined) out.streamUrl = streamUrl(raw.streamUrl, '直播链接');
      return out;
    } catch (error) {
      if (error.statusCode) fail(`第 ${index + 1} 名玩家：${error.message}`, 400, { row: index + 1 });
      throw error;
    }
  });
}

export function ingestFields(payload) {
  object(payload);
  if (payload.mode !== undefined && !['add', 'set', 'max'].includes(payload.mode)) fail('mode 须为 add、set 或 max');
  if (payload.replace !== undefined && typeof payload.replace !== 'boolean') fail('replace 须为布尔值');
  if (payload.event && Object.hasOwn(object(payload.event), 'streamUrl')) fail('官方直播地址只能由站点管理员在 Live 后台设置', 403);
  return {
    mode: payload.mode || 'add', replace: payload.replace === true,
    ...(payload.event ? { event: eventFields(payload.event) } : {}),
    players: playersFields(payload.players ?? []),
  };
}
