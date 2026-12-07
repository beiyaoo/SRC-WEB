import {randomBytes} from 'node:crypto';
import {HttpError} from './validation.mjs';

const ownError = Symbol('registration reminder error');
const text = value => typeof value === 'string';
const phaseNames = {awaiting: '等待确认', sending: '发送结果待核对', sent: '已发送', failed: '发送失败，需核对', unknown: '发送结果未确认', cancelled: '已取消', expired: '已过期', superseded: '已被新草稿替代', stale: '报名信息已改变'};
const usage = '用法：/报名提醒；/报名提醒 比赛名称；/报名提醒 比赛名称 https://报名链接；或 /报名提醒 自定义 活动名 | https://报名链接';
const chinaDay = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'});

function fail(status, message) { const error = new HttpError(status, message); error[ownError] = true; throw error; }
function cleanTitle(value) {
  if (!text(value) || !value.trim() || [...value.trim()].length > 120 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value)) fail(400, '比赛名称需为 1–120 个字符，不能包含换行或控制字符');
  return value.trim();
}
function cleanUrl(value) {
  if (!text(value) || value.length > 2048 || !/^https:\/\//i.test(value) || /[\s\u0000-\u001f\u007f-\u009f]/.test(value)) fail(400, '报名链接必须是完整的 HTTPS 地址，不能包含空白、控制字符或超过 2048 个字符');
  let parsed;
  try { parsed = new URL(value); } catch { fail(400, '报名链接格式无效，请填写完整的 HTTPS 地址'); }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password || parsed.href.length > 2048) fail(400, '报名链接需使用 HTTPS，且不能包含账号密码');
  return parsed.href;
}
function safePlain(value) { return value.replace(/[<>@]/g, character => ({'<': '＜', '>': '＞', '@': '＠'})[character]); }
function markdownTitle(value) {
  return value.replace(/[<>&@]/g, character => ({'<': '＜', '>': '＞', '&': '＆', '@': '＠'})[character]).replace(/[\\`*_{}\[\]()#+.!|~\-]/g, '\\$&');
}
function markdownUrl(value) { return value.replace(/[()\[\]<>\\`"'*_|@]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase()); }
function bodyOf(job, atAll) {
  const url = markdownUrl(job.url);
  return (atAll ? '<qqbot-at-everyone />\n' : '') + markdownTitle(job.title) + '现已开启报名\n报名填写链接：[' + url + '](' + url + ')';
}
function dayAt(now) {
  const parts = Object.fromEntries(chinaDay.formatToParts(new Date(now)).map(part => [part.type, part.value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
}
function sendFailure(error) {
  const code = Number.isSafeInteger(error?.code) ? error.code : null;
  if (code !== null) {
    const messages = {
      304003: '报名链接被 QQ 平台拒绝，请检查链接安全及平台允许的域名。',
      40054010: '报名链接被 QQ 平台拒绝，请检查链接安全及平台允许的域名。',
      304019: '目标群今天的 @全体额度已耗尽，请改用不 @全体提醒。',
      11282: '请先将机器人设置为目标比赛群管理员，再发起提醒。',
      40034105: '机器人缺少群主动消息权限，请在 QQ 官方平台确认权限。',
      22009: 'QQ 消息发送受频率限制，请稍后核对比赛群中的发送结果。',
      40034100: 'QQ 消息发送受频率限制，请稍后核对比赛群中的发送结果。',
    };
    return (messages[code] || 'QQ 平台拒绝或未确认报名提醒，请核对机器人权限与链接限制。') + `（错误码 ${code}）请先核对比赛群，本任务不会自动重发。`;
  }
  if (error?.status === 504) return '发送超时，结果未确认。请先核对比赛群；本任务不会自动重发。';
  return '发送失败或结果未确认。请核对比赛群，并检查机器人在目标群的管理员、主动消息与 Markdown 权限，以及报名链接是否符合 QQ 平台域名限制。本任务不会自动重发。';
}

export function createQqRegistrationReminders({db, config, api, registration, clock = Date.now}) {
  db.exec(`CREATE TABLE IF NOT EXISTS qq_registration_reminders (
      id TEXT PRIMARY KEY, app_id TEXT NOT NULL, target_group TEXT NOT NULL, admin_group TEXT NOT NULL, round_id TEXT NOT NULL,
      requester_openid TEXT NOT NULL, requester_uuid TEXT NOT NULL, source_kind TEXT NOT NULL,
      title TEXT NOT NULL, url TEXT NOT NULL, revision TEXT NOT NULL, source_snapshot TEXT NOT NULL,
      phase TEXT NOT NULL, at_all INTEGER, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_qq_registration_reminder_scope ON qq_registration_reminders(app_id,target_group,admin_group,round_id,requester_openid,requester_uuid,created_at);
    CREATE TABLE IF NOT EXISTS qq_registration_reminder_quota (
      app_id TEXT NOT NULL, target_group TEXT NOT NULL, day TEXT NOT NULL, reminder_id TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY(app_id,target_group,day)
    );`);
  const scope = [config.appId, config.targetGroupId, config.adminGroupId, config.roundId];
  const byId = id => db.prepare('SELECT * FROM qq_registration_reminders WHERE id=? AND app_id=? AND target_group=? AND admin_group=? AND round_id=?').get(id, ...scope);
  function latest(event, actor) {
    return db.prepare(`SELECT * FROM qq_registration_reminders WHERE app_id=? AND target_group=? AND admin_group=? AND round_id=?
      AND requester_openid=? AND requester_uuid=? ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(...scope, event.openid, actor.uuid);
  }
  function owned(id, event, actor) {
    const job = byId(id);
    if (!job) fail(404, '未找到当前目标群及届次的报名提醒任务');
    if (job.requester_openid !== event.openid || job.requester_uuid !== actor.uuid || job.admin_group !== event.groupId) fail(403, '仅创建该提醒的同一管理员 QQ 与玩家账号可以操作');
    return expire(job);
  }
  function expire(job) {
    if (job.phase === 'awaiting' && job.expires_at <= clock()) {
      db.prepare("UPDATE qq_registration_reminders SET phase='expired',updated_at=? WHERE id=? AND phase='awaiting'").run(clock(), job.id);
      return byId(job.id);
    }
    return job;
  }
  async function official() {
    let value;
    try { value = await registration(config.roundId); }
    catch (error) {
      if (error instanceof HttpError && error.status === 409) fail(409, '本届官方报名已归档、移除或不可用，请先核对网站并重新创建提醒');
      fail(503, '暂时无法核对本届官方报名状态，请稍后再试');
    }
    if (!value || value.id !== config.roundId || typeof value.open !== 'boolean' || !text(value.revision) || !value.revision || value.revision.length > 512) fail(503, '本届官方报名信息不完整，请先核对网站配置');
    const result = {id: value.id, title: cleanTitle(value.title), officialUrl: cleanUrl(value.officialUrl), open: value.open, revision: value.revision};
    if (!result.open) fail(409, '本届官方报名尚未开放或已结束，请先核对网站；自定义活动请明确填写活动名和 HTTPS 链接');
    return result;
  }
  async function source(argument) {
    if (argument === '自定义' || /^自定义\s/.test(argument)) {
      const custom = /^自定义\s+(.+?)\s*[|｜]\s*(\S+)$/.exec(argument);
      if (!custom) fail(400, '请发送 /报名提醒 自定义 活动名 | https://报名链接');
      return {kind: 'custom', title: cleanTitle(custom[1]), url: cleanUrl(custom[2]), revision: '', snapshot: ''};
    }
    const suffix = /(?:^|\s)([a-z][a-z0-9+.-]*:\/\/\S+)$/i.exec(argument);
    if (suffix) {
      const title = argument.slice(0, suffix.index).trim(), url = cleanUrl(suffix[1]);
      if (title) return {kind: 'custom', title: cleanTitle(title), url, revision: '', snapshot: ''};
      const current = await official();
      return {kind: 'official-url', title: current.title, url, revision: current.revision, snapshot: JSON.stringify(current)};
    }
    if (/[a-z][a-z0-9+.-]*:\/\//i.test(argument)) fail(400, usage);
    const current = await official();
    return {kind: argument && argument !== '官方' ? 'official-title' : 'official', title: argument && argument !== '官方' ? cleanTitle(argument) : current.title,
      url: current.officialUrl, revision: current.revision, snapshot: JSON.stringify(current)};
  }
  async function draft(argument, event, reply, actor) {
    const selected = await source(argument), previous = latest(event, actor), now = clock();
    let id;
    do { id = randomBytes(5).toString('hex').toUpperCase(); } while (db.prepare('SELECT 1 FROM qq_registration_reminders WHERE id=?').get(id));
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`UPDATE qq_registration_reminders SET phase='superseded',updated_at=? WHERE app_id=? AND target_group=? AND admin_group=? AND round_id=?
        AND requester_openid=? AND requester_uuid=? AND phase='awaiting'`).run(now, ...scope, event.openid, actor.uuid);
      db.prepare(`INSERT INTO qq_registration_reminders(id,app_id,target_group,admin_group,round_id,requester_openid,requester_uuid,
        source_kind,title,url,revision,source_snapshot,phase,at_all,expires_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'awaiting',NULL,?,?,?)`).run(id, ...scope, event.openid, actor.uuid, selected.kind, selected.title, selected.url, selected.revision, selected.snapshot, now + 600000, now, now);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    const warning = previous && ['sending', 'failed', 'unknown'].includes(previous.phase)
      ? `上一任务 ${previous.id} 的发送结果需先核对比赛群，确认未发送后再确认本次提醒，避免重复打扰。\n\n` : '';
    await reply(warning + `报名提醒草稿 ${id}（10 分钟内有效）：\n目标比赛群：${safePlain(config.targetGroupId)}\n\n${safePlain(selected.title)}现已开启报名\n报名填写链接：${safePlain(markdownUrl(selected.url))}\n\n是否 @全体成员？\n/确认报名提醒 ${id} 是\n/确认报名提醒 ${id} 否\n取消：/取消报名提醒 ${id}`);
  }
  async function confirm(id, atAll, event, reply, actor) {
    let job = owned(id, event, actor);
    if (job.phase !== 'awaiting') {
      await reply(`任务 ${id}：${phaseNames[job.phase] || '需核对'}。` + (job.phase === 'sent' ? '无需再次确认，不会重复发送。' : ['sending', 'failed', 'unknown'].includes(job.phase) ? '请先核对比赛群；本任务不支持再次确认或自动重发。' : '请重新创建报名提醒。'));
      return;
    }
    if (job.source_kind !== 'custom') {
      let current;
      try { current = await official(); }
      catch (error) {
        if (error?.[ownError] && error.status === 409) db.prepare("UPDATE qq_registration_reminders SET phase='stale',updated_at=? WHERE id=? AND phase='awaiting'").run(clock(), id);
        throw error;
      }
      if (JSON.stringify(current) !== job.source_snapshot) {
        db.prepare("UPDATE qq_registration_reminders SET phase='stale',updated_at=? WHERE id=? AND phase='awaiting'").run(clock(), id);
        fail(409, '官方比赛名称、报名链接或报名状态已改变，请重新创建提醒并核对预览');
      }
    }
    const now = clock();
    let reserved = false, transaction = true;
    db.exec('BEGIN IMMEDIATE');
    try {
      const claimed = db.prepare("UPDATE qq_registration_reminders SET phase='sending',at_all=?,updated_at=? WHERE id=? AND phase='awaiting' AND expires_at>?").run(atAll ? 1 : 0, now, id, now);
      if (claimed.changes !== 1) { db.exec('ROLLBACK'); transaction = false; job = owned(id, event, actor); await reply(`任务 ${id}：${phaseNames[job.phase] || '需核对'}，不会重复发送。`); return; }
      if (atAll) {
        const quota = db.prepare('INSERT OR IGNORE INTO qq_registration_reminder_quota VALUES(?,?,?,?,?)').run(config.appId, config.targetGroupId, dayAt(now), id, now);
        if (quota.changes !== 1) { db.exec('ROLLBACK'); transaction = false; fail(409, `目标群今天的 @全体提醒额度已使用或保留（北京时间每天一次）。草稿仍有效，可改发 /确认报名提醒 ${id} 否`); }
      }
      db.exec('COMMIT'); transaction = false; reserved = true;
    } catch (error) {
      if (transaction) db.exec('ROLLBACK');
      throw error;
    }
    if (!reserved) return;
    try {
      // Deliberately omit the management group's message ID for this cross-group send.
      await api.sendMarkdown(config.targetGroupId, bodyOf(job, atAll));
      db.prepare("UPDATE qq_registration_reminders SET phase='sent',updated_at=? WHERE id=? AND phase='sending'").run(clock(), id);
    } catch (error) {
      const phase = error instanceof HttpError && (Number.isSafeInteger(error.code) || (error.status >= 400 && error.status < 500)) ? 'failed' : 'unknown';
      db.prepare("UPDATE qq_registration_reminders SET phase=?,updated_at=? WHERE id=? AND phase='sending'").run(phase, clock(), id);
      await reply(`任务 ${id}：${sendFailure(error)}${atAll ? ' 今天的 @全体额度已保留，不会自动释放。' : ''}`);
      return;
    }
    await reply(`任务 ${id} 已发送到比赛群（${atAll ? '含 @全体提醒' : '未 @全体'}）。`);
  }
  async function handle(event, reply, actor) {
    const content = text(event?.content) ? event.content.trim() : '';
    if (!/^\/(?:报名提醒(?:状态)?|确认报名提醒|取消报名提醒)(?:\s|$)/.test(content)) return false;
    try {
      if (event.groupId !== config.adminGroupId || !text(event.openid) || !text(actor?.uuid) || !actor.uuid) fail(403, '仅管理群中当前已绑定的管理员可操作报名提醒');
      let match;
      if ((match = /^\/报名提醒状态(?:\s+([a-f0-9]{10}))?$/i.exec(content))) {
        const job = match[1] ? owned(match[1].toUpperCase(), event, actor) : latest(event, actor);
        if (!job) await reply('当前届次暂无你创建的报名提醒。');
        else { const current = expire(job); await reply(`报名提醒 ${current.id}：${phaseNames[current.phase] || '需核对'}\n目标比赛群：${safePlain(config.targetGroupId)}\n比赛：${safePlain(current.title)}\n报名填写链接：${safePlain(markdownUrl(current.url))}\n${current.at_all === 1 ? '已选择 @全体' : current.at_all === 0 ? '已选择不 @全体' : '尚未选择是否 @全体'}${['sending', 'failed', 'unknown'].includes(current.phase) ? '\n请先核对比赛群，本任务不会自动重发。' : ''}`); }
      } else if ((match = /^\/取消报名提醒\s+([a-f0-9]{10})$/i.exec(content))) {
        const id = match[1].toUpperCase(), job = owned(id, event, actor);
        if (job.phase !== 'awaiting') await reply(`任务 ${id}：${phaseNames[job.phase] || '需核对'}，仅等待确认的草稿可以取消。`);
        else { const result = db.prepare("UPDATE qq_registration_reminders SET phase='cancelled',updated_at=? WHERE id=? AND phase='awaiting'").run(clock(), id); await reply(result.changes ? `报名提醒 ${id} 已取消。` : `任务 ${id} 状态已改变，请先查看报名提醒状态。`); }
      } else if ((match = /^\/确认报名提醒\s+([a-f0-9]{10})\s+(.+)$/i.exec(content))) {
        const choices = {'是': true, '是的': true, '需要': true, '@全体': true, '@全体成员': true, '艾特全体': true, '否': false, '不要': false, '不需要': false, '不@全体': false, '不@全体成员': false, '不艾特全体': false};
        const choice = match[2].replace(/\s+/g, '');
        if (!Object.hasOwn(choices, choice)) fail(400, '请明确选择“是”或“否”，例如 /确认报名提醒 任务号 否');
        await confirm(match[1].toUpperCase(), choices[choice], event, reply, actor);
      } else if ((match = /^\/报名提醒(?:\s+(.+))?$/.exec(content))) await draft((match[1] || '').trim(), event, reply, actor);
      else fail(400, usage + '\n确认：/确认报名提醒 10位任务号 是 或 否；状态：/报名提醒状态 [任务号]');
    } catch (error) {
      await reply(error?.[ownError] ? error.message : '报名提醒操作失败，请先核对任务状态与比赛群。系统不会自动发送或重发。');
    }
    return true;
  }
  return {handle};
}
