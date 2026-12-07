'use strict';

const {DatabaseSync} = require('node:sqlite');
const {createHash} = require('node:crypto');
const {inflateSync} = require('node:zlib');
const {mkdirSync} = require('node:fs');
const path = require('node:path');

const TEAMS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const crcTable = Array.from({length: 256}, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
function crc32(bytes) { let crc = 0xffffffff; for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; }
function fail(statusCode, message) { throw Object.assign(new Error(message), {statusCode, teamTemplateImageSafe: true}); }
function uuidOf(value) {
  const compact = typeof value === 'string' ? value.replaceAll('-', '').toLowerCase() : '';
  if (!/^[a-f0-9]{32}$/.test(compact)) fail(400, '队伍成员必须关联有效的 Minecraft UUID');
  return compact.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}
function reference(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.sourceId !== 'string' || input.sourceId.length > 128 || !/^(?:live|registration):[A-Za-z0-9_-]+$/.test(input.sourceId)) fail(400, '请选择有效的 Live 或报名赛事名单');
  if (!['team', 'overview'].includes(input.kind)) fail(400, '请选择队伍图或八队总览图');
  const teamId = input.kind === 'overview' ? '' : input.teamId;
  if (input.kind === 'team' ? !TEAMS.includes(teamId) : input.teamId !== undefined && input.teamId !== '') fail(400, '机器人图片仅支持八支正式队伍，不能使用白队或替补');
  return {sourceId: input.sourceId, kind: input.kind, teamId};
}
function normalizeTeamTemplateImageMetadata(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['sourceId', 'kind', 'teamId', 'players', 'imageData'].includes(key))) fail(400, '队伍图片请求包含无效或未知字段');
  const result = reference(input);
  if (!Array.isArray(input.players) || (result.kind === 'team' ? ![3, 4].includes(input.players.length) : ![24, 32].includes(input.players.length))) fail(400, '队伍图需完整的 3 或 4 人名单，总览需八队共 24 或 32 人');
  const ids = new Set(), names = new Set();
  const players = input.players.map(player => {
    if (!player || typeof player !== 'object' || Array.isArray(player) || Object.keys(player).some(key => !['id', 'name', 'team'].includes(key)) || typeof player.name !== 'string' || !/^[A-Za-z0-9_]{1,16}$/.test(player.name) || !TEAMS.includes(player.team)) fail(400, '队伍成员资料格式不正确，不能包含替补或自定义队伍');
    const value = {id: uuidOf(player.id), name: player.name, team: player.team};
    if (ids.has(value.id) || names.has(value.name.toLowerCase())) fail(400, '队伍成员 UUID 或玩家名不能重复');
    ids.add(value.id); names.add(value.name.toLowerCase());
    if (result.kind === 'team' && value.team !== result.teamId) fail(400, '队伍图的全部成员必须属于所选队伍');
    return value;
  });
  if (result.kind === 'overview' && TEAMS.some(team => players.filter(player => player.team === team).length !== players.length / 8)) fail(400, '总览必须包含完整八队，且每队人数一致');
  players.sort((a, b) => TEAMS.indexOf(a.team) - TEAMS.indexOf(b.team) || a.id.localeCompare(b.id, 'en'));
  return {...result, players, rosterSha256: hash(JSON.stringify(players))};
}

function validatePng(bytes) {
  if (bytes.length < 57 || !bytes.subarray(0, 8).equals(signature)) fail(400, '请提交完整有效的 PNG 图片');
  let offset = 8, chunks = 0, header, palette = false, idatStarted = false, idatEnded = false, ended = false;
  const compressed = [];
  while (offset < bytes.length) {
    if (++chunks > 4096 || offset + 12 > bytes.length) fail(400, 'PNG 图片结构不完整或过于复杂');
    const length = bytes.readUInt32BE(offset), end = offset + 12 + length;
    if (length > MAX_IMAGE_BYTES || end > bytes.length) fail(400, 'PNG 图片已截断或损坏');
    const type = bytes.toString('latin1', offset + 4, offset + 8), data = bytes.subarray(offset + 8, offset + 8 + length);
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type) || bytes.readUInt32BE(offset + 8 + length) !== crc32(bytes.subarray(offset + 4, offset + 8 + length))) fail(400, 'PNG 图片校验失败，请重新导出');
    if (!header && type !== 'IHDR') fail(400, 'PNG 图片缺少有效尺寸信息');
    if (type === 'IHDR') {
      if (header || length !== 13) fail(400, 'PNG 图片尺寸信息不正确');
      const width = data.readUInt32BE(0), height = data.readUInt32BE(4), bitDepth = data[8], color = data[9], interlace = data[12];
      const depths = {0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16]};
      if (!width || !height || width > 8192 || height > 8192 || width * height > 20000000) fail(400, 'PNG 图片宽高需为 1–8192，且总像素不能超过 2000 万');
      if (!depths[color]?.includes(bitDepth) || data[10] !== 0 || data[11] !== 0 || ![0, 1].includes(interlace)) fail(400, 'PNG 图片编码格式不受支持');
      header = {width, height, bitDepth, color, interlace, channels: {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color]};
    } else if (type === 'PLTE') {
      if (palette || idatStarted || !length || length % 3 || length > 768 || [0, 4].includes(header.color) || (header.color === 3 && length / 3 > 2 ** header.bitDepth)) fail(400, 'PNG 图片调色板不正确');
      palette = true;
    } else if (type === 'IDAT') {
      if (idatEnded || (header.color === 3 && !palette)) fail(400, 'PNG 图片数据顺序不正确');
      idatStarted = true; compressed.push(data);
    } else if (type === 'IEND') {
      if (length || !idatStarted || end !== bytes.length) fail(400, 'PNG 图片结尾不完整或包含额外内容');
      ended = true; offset = end; break;
    } else {
      if (type[0] === type[0].toUpperCase()) fail(400, 'PNG 图片包含不支持的关键数据');
      if (idatStarted) idatEnded = true;
    }
    offset = end;
  }
  if (!ended || !header) fail(400, 'PNG 图片缺少结束标记');
  const passes = header.interlace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  const rows = [];
  let expected = 0;
  for (const [x, y, dx, dy] of passes) {
    const width = Math.max(0, Math.ceil((header.width - x) / dx)), height = Math.max(0, Math.ceil((header.height - y) / dy));
    if (!width || !height) continue;
    const size = 1 + Math.ceil(width * header.channels * header.bitDepth / 8);
    rows.push({height, size}); expected += size * height;
  }
  let decoded;
  const input = Buffer.concat(compressed);
  try { decoded = inflateSync(input, {maxOutputLength: expected + 1, info: true}); }
  catch { fail(400, 'PNG 图片像素数据损坏或解压后大小异常'); }
  if (decoded.buffer.length !== expected || decoded.engine.bytesWritten !== input.length) fail(400, 'PNG 图片像素长度不正确或包含额外压缩数据');
  let rowOffset = 0;
  for (const {height, size} of rows) for (let row = 0; row < height; row++) { if (decoded.buffer[rowOffset] > 4) fail(400, 'PNG 图片像素过滤方式不正确'); rowOffset += size; }
}

function decodeImage(imageData) {
  if (typeof imageData !== 'string' || !imageData || imageData.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) fail(typeof imageData === 'string' && imageData.length ? 413 : 400, '队伍图片必须是 5MB 以内的 PNG');
  if (imageData.length % 4 || /[^A-Za-z0-9+/=]/.test(imageData)) fail(400, 'PNG 图片需使用原始 Base64 数据');
  const bytes = Buffer.from(imageData, 'base64');
  if (bytes.length > MAX_IMAGE_BYTES) fail(413, '队伍图片不能超过 5MB');
  if (bytes.toString('base64') !== imageData) fail(400, 'PNG 图片 Base64 编码不正确');
  validatePng(bytes); return bytes;
}

function createTeamTemplateImages({file = ':memory:', clock = Date.now} = {}) {
  let db;
  try {
    if (typeof file !== 'string' || !file) fail(503, '队伍图片存储路径配置不正确');
    if (file !== ':memory:') mkdirSync(path.dirname(path.resolve(file)), {recursive: true});
    db = new DatabaseSync(file);
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS team_template_images(source_id TEXT NOT NULL,kind TEXT NOT NULL,team_id TEXT NOT NULL,
        players TEXT NOT NULL,roster_sha256 TEXT NOT NULL,image_sha256 TEXT NOT NULL,image_png BLOB NOT NULL,saved_at INTEGER NOT NULL,
        PRIMARY KEY(source_id,kind,team_id));`);
  } catch (error) { try { db?.close(); } catch {} if (error.teamTemplateImageSafe) throw error; fail(503, '队伍图片存储暂时不可用'); }
  let closed = false;
  function open() { if (closed) fail(503, '队伍图片存储已关闭'); }
  function save(input) {
    open(); const metadata = normalizeTeamTemplateImageMetadata(input), bytes = decodeImage(input.imageData), sha256 = hash(bytes), savedAt = clock();
    if (!Number.isSafeInteger(savedAt)) fail(503, '队伍图片保存时间无效');
    try {
      db.prepare(`INSERT INTO team_template_images VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(source_id,kind,team_id)
        DO UPDATE SET players=excluded.players,roster_sha256=excluded.roster_sha256,image_sha256=excluded.image_sha256,image_png=excluded.image_png,saved_at=excluded.saved_at`)
        .run(metadata.sourceId, metadata.kind, metadata.teamId, JSON.stringify(metadata.players), metadata.rosterSha256, sha256, bytes, savedAt);
    } catch { fail(503, '队伍图片暂时无法保存，请稍后重试'); }
    return {...metadata, sha256, savedAt};
  }
  function read(input) {
    open();
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['sourceId', 'kind', 'teamId'].includes(key))) fail(400, '队伍图片查询参数不正确');
    const selected = reference(input); let row;
    try { row = db.prepare('SELECT * FROM team_template_images WHERE source_id=? AND kind=? AND team_id=?').get(selected.sourceId, selected.kind, selected.teamId); }
    catch { fail(503, '队伍图片暂时无法读取'); }
    if (!row) fail(404, '尚未在队伍模板工坊保存对应赛事图片');
    try {
      const metadata = normalizeTeamTemplateImageMetadata({...selected, players: JSON.parse(row.players)}), bytes = Buffer.from(row.image_png);
      if (metadata.rosterSha256 !== row.roster_sha256 || hash(bytes) !== row.image_sha256) throw Error();
      return {...metadata, bytes, sha256: row.image_sha256, savedAt: row.saved_at};
    } catch { fail(503, '保存的队伍图片校验失败，请在工坊重新保存'); }
  }
  function close() { if (!closed) { closed = true; db.close(); } }
  return {save, read, close};
}

module.exports = {createTeamTemplateImages, normalizeTeamTemplateImageMetadata};
