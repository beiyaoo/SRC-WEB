import { HttpError } from './validation.mjs';

export function normalizeStreamUrl(value) {
  if (typeof value !== 'string' || value.length > 500) throw new HttpError(400, 'B站直播链接须为不超过 500 字符的文本');
  const input = value.trim();
  if (!input) return '';
  if (/[\s\\\u0000-\u001f\u007f]/.test(input)) throw new HttpError(400, '请填写有效的 B站直播间链接');
  let url;
  try { url = new URL(input); } catch { throw new HttpError(400, '请填写完整的 HTTPS B站直播间链接'); }
  const room = url.pathname.match(/^\/(?:blanc\/)?([1-9]\d{0,19})\/?$/)?.[1];
  if (url.protocol !== 'https:' || url.hostname !== 'live.bilibili.com' || url.port || url.username || url.password || !room) throw new HttpError(400, '仅支持 https://live.bilibili.com/房间号 格式的 B站直播链接');
  return `https://live.bilibili.com/${room}`;
}

export function streamPlayerIds(value) {
  if (!Array.isArray(value) || value.length > 64) throw new HttpError(400, '请选择最多 64 位名单选手');
  const ids = value.map(id => {
    if (typeof id !== 'string') throw new HttpError(400, '选手标识格式无效');
    if (/^[A-Za-z0-9_]{3,16}$/.test(id)) return id.toLowerCase();
    if (!/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(id)) throw new HttpError(400, '选手 UUID 格式无效');
    const compact = id.replaceAll('-', '').toLowerCase();
    return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
  });
  return [...new Set(ids)];
}
