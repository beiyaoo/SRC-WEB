import {createHash} from 'node:crypto';
import {HttpError} from './validation.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value);
const invalidCode = () => new HttpError(400, '绑定验证码无效、已使用或已过期，请在我的账号中重新获取');

export function createQqBindings(db, {clock = Date.now, appId = 'default'} = {}) {
  if (!identifier(appId)) throw new HttpError(503, 'QQ 机器人应用配置无效');
  db.exec(`
    CREATE TABLE IF NOT EXISTS qq_bindings (
      app_id TEXT NOT NULL, player_uuid TEXT NOT NULL REFERENCES players(uuid) ON DELETE CASCADE,
      group_id TEXT NOT NULL, openid TEXT NOT NULL, bound_at INTEGER NOT NULL,
      PRIMARY KEY(app_id,player_uuid,group_id), UNIQUE(app_id,group_id,openid)
    );
    CREATE TABLE IF NOT EXISTS qq_binding_codes (
      app_id TEXT NOT NULL, player_uuid TEXT NOT NULL REFERENCES players(uuid) ON DELETE CASCADE,
      code_hash TEXT NOT NULL, issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER,
      PRIMARY KEY(app_id,player_uuid), UNIQUE(app_id,code_hash)
    );
    CREATE TABLE IF NOT EXISTS qq_binding_limits (
      app_id TEXT NOT NULL, subject TEXT NOT NULL, attempts INTEGER NOT NULL, until_at INTEGER NOT NULL,
      PRIMARY KEY(app_id,subject)
    );
    CREATE INDEX IF NOT EXISTS idx_qq_binding_limits_until ON qq_binding_limits(until_at);
  `);

  function player(uuid) {
    if (typeof uuid !== 'string' || !uuid || uuid.length > 100) throw new HttpError(401, '请先登录玩家账号');
    const row = db.prepare('SELECT uuid,name FROM players WHERE uuid=?').get(uuid);
    if (!row) throw new HttpError(401, '请先登录玩家账号');
    return row;
  }

  function status(playerUuid) {
    player(playerUuid);
    const binding = db.prepare('SELECT MIN(bound_at) bound_at,COUNT(*) n FROM qq_bindings WHERE app_id=? AND player_uuid=?').get(appId, playerUuid);
    return binding.n ? {bound: true, boundAt: binding.bound_at, groupCount: binding.n} : {bound: false, groupCount: 0};
  }

  function issue(playerUuid, input = {}) {
    player(playerUuid);
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => key !== 'codeHash')) throw new HttpError(400, '绑定验证码接口仅接收安全摘要');
    let {codeHash} = input;
    if (typeof codeHash !== 'string' || !/^[a-f0-9]{64}$/i.test(codeHash)) throw new HttpError(400, '请在账号页面安全生成绑定验证码');
    codeHash = codeHash.toLowerCase();
    const now = clock();
    const previous = db.prepare('SELECT issued_at FROM qq_binding_codes WHERE app_id=? AND player_uuid=?').get(appId, playerUuid);
    if (previous && previous.issued_at + 60000 > now) throw new HttpError(429, '请在上次获取绑定验证码 60 秒后重试');
    if (db.prepare('SELECT 1 FROM qq_binding_codes WHERE app_id=? AND code_hash=?').get(appId, codeHash)) throw new HttpError(409, '绑定验证码生成冲突，请重新获取');
    const expiresAt = now + 600000;
    db.prepare(`INSERT INTO qq_binding_codes(app_id,player_uuid,code_hash,issued_at,expires_at,used_at) VALUES(?,?,?,?,?,NULL)
      ON CONFLICT(app_id,player_uuid) DO UPDATE SET code_hash=excluded.code_hash,issued_at=excluded.issued_at,expires_at=excluded.expires_at,used_at=NULL`)
      .run(appId, playerUuid, codeHash, now, expiresAt);
    return {expiresAt};
  }

  function unbind(playerUuid) {
    player(playerUuid);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM qq_bindings WHERE app_id=? AND player_uuid=?').run(appId, playerUuid);
      db.prepare('UPDATE qq_binding_codes SET expires_at=0 WHERE app_id=? AND player_uuid=?').run(appId, playerUuid);
      db.exec('COMMIT');
    } catch { db.exec('ROLLBACK'); throw new HttpError(503, '暂时无法解除 QQ 绑定，请稍后重试'); }
    return {ok: true};
  }

  function consume(input, {openid, groupId} = {}) {
    if (!identifier(openid) || !identifier(groupId)) throw new HttpError(400, 'QQ 群成员身份无效');
    const now = clock();
    db.prepare('DELETE FROM qq_binding_limits WHERE until_at<=?').run(now);
    // QQ member_openid belongs to one application and one group.
    const limits = [[hash('member:' + groupId + ':' + openid), 5], [hash('group:' + groupId), 100]];
    for (const [subject, limit] of limits) {
      if ((db.prepare('SELECT attempts FROM qq_binding_limits WHERE app_id=? AND subject=?').get(appId, subject)?.attempts || 0) >= limit) {
        throw new HttpError(429, '绑定尝试过于频繁，请在 15 分钟后重试');
      }
    }
    function failure(error) {
      if (db.prepare('SELECT COUNT(*) n FROM qq_binding_limits WHERE app_id=?').get(appId).n >= 10000) throw new HttpError(429, '绑定服务繁忙，请稍后重试');
      for (const [subject] of limits) db.prepare(`INSERT INTO qq_binding_limits VALUES(?,?,1,?)
        ON CONFLICT(app_id,subject) DO UPDATE SET attempts=attempts+1`).run(appId, subject, now + 900000);
      throw error;
    }
    const code = typeof input === 'string' ? input.trim().toUpperCase() : '';
    if (!/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10}$/.test(code)) return failure(invalidCode());
    const codeHash = hash(code);
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare(`SELECT c.player_uuid,p.name FROM qq_binding_codes c JOIN players p ON p.uuid=c.player_uuid
        WHERE c.app_id=? AND c.code_hash=? AND c.expires_at>? AND c.used_at IS NULL`).get(appId, codeHash, now);
      if (!row) throw invalidCode();
      const existingPlayer = db.prepare('SELECT openid FROM qq_bindings WHERE app_id=? AND player_uuid=? AND group_id=?').get(appId, row.player_uuid, groupId);
      const existingQq = db.prepare('SELECT player_uuid FROM qq_bindings WHERE app_id=? AND group_id=? AND openid=?').get(appId, groupId, openid);
      if ((existingPlayer && existingPlayer.openid !== openid) || (existingQq && existingQq.player_uuid !== row.player_uuid)) {
        throw new HttpError(409, '该 QQ 或玩家账号在本群已有绑定，请先在原玩家账号中解绑');
      }
      const used = db.prepare('UPDATE qq_binding_codes SET used_at=? WHERE app_id=? AND code_hash=? AND expires_at>? AND used_at IS NULL').run(now, appId, codeHash, now);
      if (used.changes !== 1) throw invalidCode();
      db.prepare('INSERT OR IGNORE INTO qq_bindings VALUES(?,?,?,?,?)').run(appId, row.player_uuid, groupId, openid, now);
      db.exec('COMMIT');
      return {playerUuid: row.player_uuid, playerName: row.name};
    } catch (error) {
      db.exec('ROLLBACK');
      if (error instanceof HttpError) return failure(error);
      throw new HttpError(503, '暂时无法完成 QQ 绑定，请稍后重试');
    }
  }

  function lookup(playerUuid, groupId) {
    if (typeof playerUuid !== 'string' || !identifier(groupId)) return null;
    const normalized = playerUuid.replaceAll('-', '').toLowerCase();
    const rows = /^[a-f0-9]{32}$/.test(normalized)
      ? db.prepare("SELECT openid FROM qq_bindings WHERE app_id=? AND replace(lower(player_uuid),'-','')=? AND group_id=?").all(appId, normalized, groupId)
      : db.prepare('SELECT openid FROM qq_bindings WHERE app_id=? AND player_uuid=? AND group_id=?').all(appId, playerUuid, groupId);
    return rows.length === 1 ? rows[0].openid : null;
  }

  function playerForOpenid(openid, groupId) {
    if (!identifier(openid) || !identifier(groupId)) return null;
    const row = db.prepare(`SELECT p.uuid,p.name FROM players p JOIN qq_bindings b ON b.player_uuid=p.uuid
      WHERE b.app_id=? AND b.group_id=? AND b.openid=?`).get(appId, groupId, openid);
    return row ? {uuid: row.uuid, name: row.name} : null;
  }

  return {status, issue, unbind, consume, lookup, playerForOpenid};
}
