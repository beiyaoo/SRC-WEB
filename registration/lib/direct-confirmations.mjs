import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { HttpError } from './validation.mjs';
import { mailFailureCode, mailFailureInfo } from '../public/mail-failures.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const emailValid = value => typeof value === 'string' && value.length <= 254 && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(value);
const phrase = '确认再次发送';
const notice = '此玩家已由管理员直接加入并确认资格。本邮件仅用于再次确认，不撤销已确认资格；邮件未确认或过期也不会自动移出名单。';
function plain(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new HttpError(400, '再次确认邮件参数无效');
}

export function createDirectConfirmations(db, rounds, offers, mailer, { clock = Date.now } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS direct_confirmation_previews(
    token TEXT PRIMARY KEY,owner TEXT NOT NULL,round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
    submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,data TEXT NOT NULL,
    fingerprint TEXT NOT NULL,expires INTEGER NOT NULL,result TEXT);
    CREATE TABLE IF NOT EXISTS direct_confirmations(
    id TEXT PRIMARY KEY,round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
    submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    direct_offer_id TEXT NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
    player TEXT NOT NULL,player_uuid TEXT,role TEXT NOT NULL,team TEXT NOT NULL,email TEXT NOT NULL,
    event_title TEXT NOT NULL,event_date TEXT NOT NULL,confirm_hours INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,state TEXT NOT NULL,
    created_at INTEGER NOT NULL,sent_at INTEGER,deadline INTEGER,confirmed_at INTEGER);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_direct_confirmation_active ON direct_confirmations(submission_id) WHERE state IN ('queued','sent');
    CREATE TABLE IF NOT EXISTS direct_confirmation_jobs(
    id TEXT PRIMARY KEY,confirmation_id TEXT NOT NULL UNIQUE REFERENCES direct_confirmations(id) ON DELETE CASCADE,
    token TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt INTEGER NOT NULL DEFAULT 0,error TEXT NOT NULL DEFAULT '');`);
  db.exec("UPDATE direct_confirmation_jobs SET status='pending' WHERE status='sending'");
  const transaction = work => { db.exec('BEGIN IMMEDIATE'); try { const value = work(); db.exec('COMMIT'); return value; } catch (error) { db.exec('ROLLBACK'); throw error; } };
  const current = id => db.prepare('SELECT * FROM direct_confirmations WHERE id=?').get(id);
  const jobFor = id => db.prepare('SELECT * FROM direct_confirmation_jobs WHERE confirmation_id=?').get(id);

  function context(roundId, submissionId) {
    const round = rounds.get(roundId);
    if (round.archived_at) throw new HttpError(409, '已归档届次不能再次发送确认邮件');
    const row = db.prepare('SELECT * FROM submissions WHERE id=?').get(submissionId);
    if (!row || row.round_id !== roundId) throw new HttpError(404, '请选择本届玩家');
    const direct = offers.active(row.id), roster = db.prepare('SELECT role,team FROM roster WHERE submission_id=?').get(row.id);
    if (row.is_debug || !direct || direct.kind !== 'direct' || direct.state !== 'confirmed' || !['member','substitute'].includes(roster?.role)
      || roster.role !== direct.role || roster.team !== direct.team) throw new HttpError(409, '仅当前由管理员直接加入且资格已确认的正式成员或替补可发送再次确认邮件');
    const form = rounds.form(roundId);
    if (form.settings.events?.length !== 1 || typeof form.settings.events[0].name !== 'string' || typeof form.settings.events[0].date !== 'string' || !form.settings.events[0].date) throw new HttpError(400, '请先设置本届唯一的赛事名称和开赛时间');
    return { row, direct, roster, form, event: form.settings.events[0], confirmHours: offers.confirmHours(roundId) };
  }
  const fingerprint = value => hash(JSON.stringify({ row:value.row, direct:value.direct, roster:value.roster, form:value.form, confirmHours:value.confirmHours }));
  function valid(record, full = false) {
    try {
      const value = context(record.round_id, record.submission_id);
      return value.direct.id === record.direct_offer_id && value.row.player_uuid === record.player_uuid
        && value.roster.role === record.role && value.roster.team === record.team && (!full || fingerprint(value) === record.fingerprint);
    } catch { return false; }
  }
  function cancel(id) {
    db.prepare("UPDATE direct_confirmations SET state='cancelled' WHERE id=?").run(id);
    db.prepare("UPDATE direct_confirmation_jobs SET status='cancelled',token='',error='' WHERE confirmation_id=?").run(id);
  }
  function reconcile(roundId) {
    const filter = roundId ? ' AND round_id=?' : '';
    const rows = db.prepare("SELECT * FROM direct_confirmations WHERE state IN ('queued','sent')" + filter).all(...(roundId ? [roundId] : []));
    for (const record of rows) {
      if (!valid(record, record.state === 'queued')) cancel(record.id);
      else if (record.state === 'sent' && record.deadline <= clock()) db.prepare("UPDATE direct_confirmations SET state='expired' WHERE id=?").run(record.id);
    }
  }
  function noOutstanding(submissionId) {
    const outstanding = db.prepare("SELECT c.state,j.status FROM direct_confirmations c JOIN direct_confirmation_jobs j ON j.confirmation_id=c.id WHERE c.submission_id=? AND (c.state='sent' OR (c.state='queued' AND j.status IN ('pending','sending'))) LIMIT 1").get(submissionId);
    if (outstanding) throw new HttpError(409, '该玩家已有正在发送或等待确认的邮件，请先查看当前邮件状态，避免重复发送');
    const latest = db.prepare('SELECT created_at FROM direct_confirmations WHERE submission_id=? ORDER BY created_at DESC LIMIT 1').get(submissionId);
    if (latest && latest.created_at + 600000 > clock()) throw new HttpError(429, '该玩家十分钟内已发送过再次确认邮件，请稍后重试；发件失败可使用重试按钮');
  }
  function preview(roundId, input, owner) {
    plain(input, ['submissionId','email','kind']);
    if (typeof owner !== 'string' || !owner) throw new HttpError(401, '请先登录管理后台');
    if (typeof input.submissionId !== 'string' || input.kind !== undefined && input.kind !== 'direct-confirmation') throw new HttpError(400, '请选择需要再次确认的本届玩家');
    reconcile(roundId);
    const value = context(roundId, input.submissionId);
    noOutstanding(value.row.id);
    let stored;
    try { stored = JSON.parse(value.row.answers).contact_email; } catch { stored = ''; }
    const email = input.email === undefined ? stored : input.email;
    if (!emailValid(email)) throw new HttpError(400, '请填写有效的联系邮箱；补充的邮箱仅用于本次邮件，不修改账号或报名问卷');
    mailer.ready();
    const token = randomBytes(32).toString('hex'), expires = clock() + 600000;
    db.prepare('DELETE FROM direct_confirmation_previews WHERE expires<=?').run(clock());
    db.prepare('INSERT INTO direct_confirmation_previews(token,owner,round_id,submission_id,data,fingerprint,expires) VALUES(?,?,?,?,?,?,?)').run(hash(token),owner,roundId,value.row.id,JSON.stringify({email}),fingerprint(value),expires);
    return { token,kind:'direct-confirmation',phrase,expires,event:value.event,confirmHours:value.confirmHours,
      recipients:[{player:value.row.player,email,role:value.roster.role,team:value.roster.team}],notice,qualificationPreserved:true };
  }
  function sendPreview(token, confirmationPhrase, owner) {
    if (typeof token !== 'string' || !/^[a-f\d]{64}$/.test(token)) return null;
    const preview = db.prepare('SELECT * FROM direct_confirmation_previews WHERE token=?').get(hash(token));
    if (!preview) return null;
    if (typeof owner !== 'string' || !owner || preview.owner !== owner || preview.expires <= clock()) throw new HttpError(410, '再次确认预览已过期或不属于当前管理员，请重新预览');
    if (confirmationPhrase !== phrase) throw new HttpError(400, '请输入完整文字「确认再次发送」');
    return transaction(() => {
      const p = db.prepare('SELECT * FROM direct_confirmation_previews WHERE token=?').get(hash(token));
      if (p.result) return { ...JSON.parse(p.result),alreadyQueued:true };
      reconcile(p.round_id);
      const value = context(p.round_id,p.submission_id);
      if (fingerprint(value) !== p.fingerprint) throw new HttpError(409, '玩家资料、直接资格或本届设置已改变，请重新预览');
      noOutstanding(value.row.id); mailer.ready();
      const id = randomUUID(), raw = randomBytes(32).toString('hex'), email = JSON.parse(p.data).email;
      for (const old of db.prepare("SELECT id FROM direct_confirmations WHERE submission_id=? AND state='queued'").all(value.row.id)) cancel(old.id);
      db.prepare('INSERT INTO direct_confirmations(id,round_id,submission_id,direct_offer_id,player,player_uuid,role,team,email,event_title,event_date,confirm_hours,fingerprint,token_hash,state,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,p.round_id,value.row.id,value.direct.id,value.row.player,value.row.player_uuid,value.roster.role,value.roster.team,email,value.event.name,value.event.date,value.confirmHours,p.fingerprint,hash(raw),'queued',clock());
      db.prepare('INSERT INTO direct_confirmation_jobs(id,confirmation_id,token) VALUES(?,?,?)').run(randomUUID(),id,raw);
      offers.audit(p.round_id,'direct-mail-queued',{submissionId:value.row.id,confirmationId:id,owner});
      const result = {ok:true,queued:1,confirmationId:id};
      db.prepare('UPDATE direct_confirmation_previews SET result=? WHERE token=?').run(JSON.stringify(result),p.token);
      return result;
    });
  }
  function lookupToken(token) {
    if (typeof token !== 'string' || !/^[a-f\d]{64}$/.test(token)) return null;
    const found = db.prepare('SELECT * FROM direct_confirmations WHERE token_hash=?').get(hash(token));
    if (!found) return null;
    reconcile(found.round_id);
    const record = current(found.id);
    if (record.state === 'cancelled' || !valid(record)) throw new HttpError(409, '该邮件对应的直接参赛资格已变更，请联系管理员；旧邮件不能恢复参赛资格');
    return record;
  }
  function tokenView(token) {
    const record = lookupToken(token);
    return record ? {id:record.id,kind:'direct-confirmation',player:record.player,role:record.role,team:record.team,
      event:record.event_title,eventDate:record.event_date,state:record.state,sentAt:record.sent_at,deadline:record.deadline,confirmedAt:record.confirmed_at,
      notice,qualificationPreserved:true} : null;
  }
  function confirmToken(token) {
    const record = lookupToken(token);
    if (!record) return null;
    if (record.state === 'confirmed') return {ok:true,alreadyConfirmed:true,qualificationPreserved:true};
    if (record.state !== 'sent' || record.deadline <= clock()) throw new HttpError(409, record.state === 'expired' ? '再次确认邮件已过期；管理员已确认的参赛资格不受影响' : '邮件尚未成功发出，请稍后确认');
    return transaction(() => {
      if (!valid(record)) throw new HttpError(409, '直接参赛资格已变更，请联系管理员');
      db.prepare("UPDATE direct_confirmations SET state='confirmed',confirmed_at=? WHERE id=? AND state='sent'").run(clock(),record.id);
      offers.audit(record.round_id,'direct-mail-confirmed',{submissionId:record.submission_id,confirmationId:record.id});
      return {ok:true,qualificationPreserved:true};
    });
  }
  function listForRound(roundId) {
    rounds.get(roundId); reconcile(roundId);
    const result = {};
    for (const record of db.prepare('SELECT * FROM direct_confirmations WHERE round_id=? ORDER BY created_at DESC,id DESC').all(roundId)) {
      if (Object.hasOwn(result,record.submission_id)) continue;
      const job = jobFor(record.id), failure = job?.error ? mailFailureInfo(job.error) : null;
      result[record.submission_id] = {id:record.id,kind:'direct-confirmation',state:record.state,
        status:record.state === 'queued' ? job?.status || 'pending' : record.state,
        attempts:job?.attempts || 0,error:failure?.code || '',...(failure ? {failure} : {}),sentAt:record.sent_at,deadline:record.deadline,confirmedAt:record.confirmed_at};
    }
    return result;
  }
  function retry(submissionId) {
    const row = db.prepare('SELECT round_id FROM submissions WHERE id=?').get(submissionId);
    if (!row) throw new HttpError(404, '玩家记录不存在');
    reconcile(row.round_id);
    const record = db.prepare('SELECT * FROM direct_confirmations WHERE submission_id=? ORDER BY created_at DESC,id DESC LIMIT 1').get(submissionId),job = record && jobFor(record.id);
    if (!record || record.state !== 'queued' || job?.status !== 'failed' || !valid(record,true)) throw new HttpError(409, '仅当前未成功发出的再次确认邮件可以重试');
    mailer.ready();
    db.prepare("UPDATE direct_confirmation_jobs SET status='pending',attempts=0,next_attempt=0,error='' WHERE id=?").run(job.id);
    offers.audit(row.round_id,'direct-mail-retry',{submissionId,confirmationId:record.id});
    return {ok:true};
  }
  let busy = false, stopped = false;
  async function tick() {
    if (busy || stopped) return;
    busy = true;
    try {
      reconcile();
      const job = db.prepare("SELECT j.* FROM direct_confirmation_jobs j JOIN direct_confirmations c ON c.id=j.confirmation_id WHERE j.status='pending' AND j.next_attempt<=? AND c.state='queued' ORDER BY c.created_at,c.id LIMIT 1").get(clock());
      if (!job) return;
      const record = current(job.confirmation_id);
      if (!valid(record,true)) { cancel(record.id); return; }
      db.prepare("UPDATE direct_confirmation_jobs SET status='sending',attempts=attempts+1 WHERE id=?").run(job.id);
      try {
        const config = mailer.ready(),date = record.event_date.replace('T',' ')+'（北京时间）';
        await mailer.deliver({to:record.email,subject:'SRC 参赛再次确认',messageId:`<${record.id}@src-registration.local>`,
          text:`${record.player}：\n你已由管理员直接加入 ${record.event_title} 的${record.role === 'member' ? '参赛成员' : '替补成员'}名单，当前资格已确认。${record.team ? '\n所属队伍：'+record.team+'。' : ''}\n活动时间：${date}。\n管理员再次发送本届参赛确认邮件，请在邮件成功发出后的${record.confirm_hours}小时内点击以下链接并确认：\n${config.publicUrl}/offer#${job.token}\n\n${notice}\n如果本届身份或时间有变化，请联系管理员。`});
        transaction(() => {
          const latest = current(record.id),currentJob = jobFor(record.id);
          if (!latest || latest.state !== 'queued' || currentJob?.status !== 'sending') return;
          if (!valid(latest,true)) { cancel(record.id); return; }
          const sentAt = clock();
          db.prepare("UPDATE direct_confirmations SET state='sent',sent_at=?,deadline=? WHERE id=?").run(sentAt,sentAt+record.confirm_hours*3600000,record.id);
          db.prepare("UPDATE direct_confirmation_jobs SET status='sent',token='',error='' WHERE id=?").run(job.id);
          offers.audit(record.round_id,'direct-mail-sent',{submissionId:record.submission_id,confirmationId:record.id,confirmHours:record.confirm_hours});
        });
      } catch (error) {
        const latest = current(record.id),currentJob = jobFor(record.id);
        if (!latest || latest.state !== 'queued' || currentJob?.status !== 'sending') return;
        if (!valid(latest,true)) { cancel(record.id); return; }
        const attempts = job.attempts+1;
        db.prepare("UPDATE direct_confirmation_jobs SET status=?,next_attempt=?,error=? WHERE id=?").run(attempts>=3?'failed':'pending',clock()+attempts*60000,mailFailureCode(error),job.id);
      }
    } finally { busy = false; }
  }
  return {preview,sendPreview,tokenView,confirmToken,listForRound,retry,tick,
    stop:async()=>{stopped=true;while(busy)await new Promise(resolve=>setTimeout(resolve,50));}};
}
