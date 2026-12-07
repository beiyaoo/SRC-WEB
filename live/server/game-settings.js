import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import config from './config.js';
import { FORMAT, catalogGames } from '../public/catalog.js';
import { commitTournament } from './competition.js';
import { object, fail } from './validation.js';

const logoDir = () => path.join(path.dirname(config.dataFile), 'game-logos');
function logoAddress(value, game) {
  if (typeof value !== 'string' || value.length > 500) fail('logo 地址须为不超过 500 字符的文本');
  if (game.siteSource && value === game.logo) return value;
  if (/^\/assets\/games\/[a-z0-9-]+\.png$/.test(value) || /^\/api\/v1\/game-logos\/[a-f0-9]{64}\.(png|jpg|webp)$/.test(value)) return value;
  try { const url = new URL(value); if (url.protocol === 'https:' && !url.username && !url.password) return value; } catch {}
  fail('logo 须为本站游戏图片路径或不含账号密码的 HTTPS 图片地址');
}
function uploadedLogo(value) {
  if (typeof value !== 'string') fail('上传图片格式无效');
  const match = value.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) fail('请上传 PNG、JPEG 或 WebP 图片');
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > 1024 * 1024) fail('图片不能超过 1 MB');
  const type = match[1];
  const valid = type === 'png' ? bytes.length >= 33 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && bytes.toString('ascii', 12, 16) === 'IHDR' && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(16) <= 8192 && bytes.readUInt32BE(20) > 0 && bytes.readUInt32BE(20) <= 8192
    : type === 'jpeg' ? bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 && bytes.at(-2) === 255 && bytes.at(-1) === 217
    : bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (!valid) fail('图片内容与文件格式不符，或图片尺寸过大');
  const filename = `${createHash('sha256').update(bytes).digest('hex')}.${type === 'jpeg' ? 'jpg' : type}`;
  return { bytes, filename, url: `/api/v1/game-logos/${filename}` };
}
export function updateGame(store, id, body) {
  object(body);
  if (store.event.format !== FORMAT) fail('旧版存档不支持游戏配置');
  const tournament = structuredClone(store.event.tournament);
  tournament.games = catalogGames(tournament).map(game => ({ ...game }));
  const game = tournament.games.find(g => g.id === id);
  if (!game) fail('游戏不存在', 404);
  if (!['name', 'logo', 'logoData', 'gameId'].some(key => Object.hasOwn(body, key))) fail('请提供要修改的游戏配置');
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 80 || /[\u0000-\u001f]/.test(body.name)) fail('游戏名称须为 1–80 个字符');
    game.name = body.name.trim();
  }
  if (body.gameId !== undefined) {
    if (typeof body.gameId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(body.gameId)) fail('gameId 须为 1–64 位字母、数字、横线或下划线，以字母或数字开头');
    const lower = body.gameId.toLowerCase();
    if (tournament.games.some(g => g.id !== id && [g.id, g.gameId, ...(g.aliases || [])].some(alias => alias.toLowerCase() === lower))) fail('该 gameId 已被其他游戏使用', 409);
    if (game.gameId !== body.gameId) {
      const aliases = [...new Set([...(game.aliases || []), game.gameId])];
      if (aliases.length > 100) fail('本游戏历史 gameId 已达到上限');
      game.aliases = aliases;
    }
    game.gameId = body.gameId;
  }
  let upload;
  if (body.logoData !== undefined) { upload = uploadedLogo(body.logoData); game.logo = upload.url; }
  else if (body.logo !== undefined) game.logo = logoAddress(body.logo, game);
  if (upload || body.logo !== undefined) game.logoUpdatedAt = Date.now();
  game.siteOverrides = [...new Set([...(game.siteOverrides || []), ...['name', 'logo'].filter(key => Object.hasOwn(body, key) || (key === 'logo' && upload))])];
  if (upload) { fs.mkdirSync(logoDir(), { recursive: true }); fs.writeFileSync(path.join(logoDir(), upload.filename), upload.bytes); }
  commitTournament(store, tournament);
  return game;
}
export function serveGameLogo(filename, res) {
  if (!/^[a-f0-9]{64}\.(png|jpg|webp)$/.test(filename)) fail('图片不存在', 404);
  const file = path.join(logoDir(), filename);
  if (!fs.existsSync(file)) fail('图片不存在', 404);
  const bytes = fs.readFileSync(file), extension = filename.split('.').at(-1);
  res.writeHead(200, { 'Content-Type': `image/${extension === 'jpg' ? 'jpeg' : extension}`, 'Content-Length': bytes.length, 'Cache-Control': 'public, max-age=31536000, immutable' });
  res.end(bytes);
}
