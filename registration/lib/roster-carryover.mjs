import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { HttpError } from './validation.mjs';
import { deadlineTimestamp } from '../public/registration-time.js';
import { TEAMS } from '../public/teams.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const emailValid = value => typeof value === 'string' && value.length <= 254 && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/i.test(value);
const mcName = value => typeof value === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(value);
const canonicalUuid = value => {
  if (typeof value !== 'string' || !/^(?:[a-f\d]{32}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/i.test(value)) return null;
  const raw = value.replaceAll('-', '').toLowerCase();
  return `${raw.slice(0,8)}-${raw.slice(8,12)}-${raw.slice(12,16)}-${raw.slice(16,20)}-${raw.slice(20)}`;
};
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
function object(input, keys) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) throw new HttpError(400, '往届名单参数无效');
}
const phrase = '确认导入名单';

export function createRosterCarryover(db, rounds, offers, { clock = Date.now } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS roster_carryover_previews(
    token TEXT PRIMARY KEY, owner TEXT NOT NULL, round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
    data TEXT NOT NULL, fingerprint TEXT NOT NULL, expires INTEGER NOT NULL, result TEXT);
    CREATE TABLE IF NOT EXISTS roster_carryover_approval_previews(
    token TEXT PRIMARY KEY,owner TEXT NOT NULL,round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
    submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,expires INTEGER NOT NULL,result TEXT);
    CREATE TABLE IF NOT EXISTS roster_carryover_imports(
    submission_id TEXT PRIMARY KEY REFERENCES submissions(id) ON DELETE CASCADE,
    round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
    source_round_id TEXT NOT NULL, source_title TEXT NOT NULL, source_submission_id TEXT NOT NULL,
    source_player TEXT NOT NULL, player_uuid TEXT NOT NULL, category TEXT NOT NULL, created_at INTEGER NOT NULL,
    UNIQUE(round_id,source_submission_id));`);
  const transaction = work => { db.exec('BEGIN IMMEDIATE'); try { const result = work(); db.exec('COMMIT'); return result; } catch (error) { db.exec('ROLLBACK'); throw error; } };
  const hasPlayers = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='players'").get();
  const rosterMeta = id => db.prepare('SELECT * FROM round_rosters WHERE round_id=?').get(id);
  const summary = row => ({ id: row.id, title: row.title });
  function target(id, requireClosed = false) {
    const row = rounds.get(id);
    if (row.archived_at) throw new HttpError(409, '已归档届次不能导入往届名单');
    const closed = rounds.state(row, clock()) === '已截止';
    if (requireClosed && !closed) throw new HttpError(409, '请先截止本届报名，再导入往届名单');
    return { row, form: rounds.form(id), closed };
  }
  function eventDate(row) {
    const values = (parse(row.form_data, {})?.settings?.events || []).map(event => deadlineTimestamp(event.date)).filter(Number.isFinite);
    return values.length ? Math.max(...values) : null;
  }
  function sources(targetRow) {
    const targetDate = eventDate(targetRow), targetCreated = Date.parse(targetRow.created_at);
    return db.prepare('SELECT * FROM rounds WHERE id!=?').all(targetRow.id).flatMap(row => {
      if (rounds.state(row, clock()) !== '已截止') return [];
      const date = eventDate(row), created = Date.parse(row.created_at);
      if (date !== null) {
        if (date >= clock() || targetDate !== null && date >= targetDate) return [];
        if (targetDate === null && !(created < targetCreated)) return [];
      } else if (!(created < targetCreated)) return [];
      return [{ ...summary(row), date: date === null ? null : new Date(date).toISOString(), orderBasis: date === null ? 'created' : 'event', order: date ?? created }];
    }).sort((a,b) => b.order-a.order || a.id.localeCompare(b.id)).map(({order,...row}) => row);
  }
  function sourceRows(id) {
    return db.prepare(`SELECT s.*,r.role,r.team,o.state offer_state,o.role offer_role,o.team offer_team,o.id offer_id FROM submissions s
      LEFT JOIN roster r ON r.submission_id=s.id LEFT JOIN offers o ON o.submission_id=s.id AND o.active=1
      WHERE s.round_id=? ORDER BY s.created_at,s.id`).all(id);
  }
  function category(row, meta) {
    if (row.role === 'substitute') return 'substitute';
    if (row.role === 'member' && row.offer_state === 'confirmed' && row.offer_role === row.role && row.offer_team === row.team && row.team?.trim()) return 'confirmed';
    if ((meta?.published_at || meta && meta.confirmed_version === meta.version) && ['pending','rejected'].includes(row.role || 'pending')) return 'unselected';
    return null;
  }
  function candidates(targetId, sourceId) {
    const sourceMeta = rosterMeta(sourceId), targetRows = db.prepare('SELECT * FROM submissions WHERE round_id=?').all(targetId);
    const rows = sourceRows(sourceId), identities = new Map();
    for (const row of rows) {
      const uuid = canonicalUuid(row.player_uuid);
      if (uuid && !row.is_debug) identities.set(uuid, (identities.get(uuid) || 0) + 1);
    }
    return rows.flatMap(row => {
      const kind = category(row, sourceMeta);
      if (!kind) return [];
      const uuid = canonicalUuid(row.player_uuid);
      const account = uuid && hasPlayers ? db.prepare("SELECT name FROM players WHERE replace(lower(uuid),'-','')=? AND verification='email'").get(uuid.replaceAll('-','')) : null;
      const player = mcName(account?.name) ? account.name : row.player;
      const previousConfirmed = !!uuid && !row.is_debug && row.offer_state === 'confirmed' && ['member','substitute'].includes(row.role) && row.offer_role === row.role && row.offer_team === row.team && (row.role!=='member'||!!row.team.trim());
      const sourceEmail = parse(row.answers, {})?.contact_email || '';
      const email = previousConfirmed && !emailValid(sourceEmail) ? '' : sourceEmail;
      let reason = '';
      if (row.is_debug) reason = '测试报名不能导入正式名单';
      else if (!uuid) reason = '旧记录未绑定有效 UUID，需核实身份后在本届添加';
      else if (!mcName(player)) reason = 'MC ID 无效，请核实玩家身份';
      else if (!previousConfirmed && !emailValid(email)) reason = '来源联系邮箱缺失或无效，请核实后补齐';
      else if (identities.get(uuid) > 1) reason = '来源届次存在重复 UUID，请先核对历史名单';
      else if (['expired','declined','cancelled','replaced'].includes(row.offer_state)) reason = '来源邀请已放弃或取消，请核实玩家意愿后在本届添加';
      else if (row.offer_id && row.offer_role !== row.role) reason = '来源资格与邀请不一致，请先核对';
      else if (targetRows.some(current => canonicalUuid(current.player_uuid) === uuid)) reason = '该玩家已在本届报名或名单中，请管理本届原记录';
      else if (targetRows.some(current => [player.toLowerCase(), row.player.toLowerCase()].includes(current.player.toLowerCase()))) reason = '本届存在同名记录，不能凭同名认领或覆盖问卷';
      return [{ id: row.id, player, sourcePlayer: row.player, uuid, email, category: kind,
        previousConfirmed,label: kind === 'confirmed' ? '已确认参赛' : kind === 'substitute' ? '替补' : '未入选', eligible: !reason, reason }];
    });
  }
  function list(targetId, sourceRoundId) {
    const current = target(targetId), available = sources(current.row);
    const chosen = sourceRoundId ?? available[0]?.id ?? null;
    if (chosen !== null && (typeof chosen !== 'string' || !available.some(row => row.id === chosen))) throw new HttpError(400, '请选择本届之前、已经结束报名的往届赛事');
    return { sources: available, defaultSourceRoundId: available[0]?.id ?? null, sourceRoundId: chosen,
      target: summary(current.row), registrationClosed: current.closed, candidates: chosen ? candidates(targetId, chosen) : [] };
  }
  function teams(id) {
    const saved = parse(rosterMeta(id)?.teams_json, []), assigned = db.prepare("SELECT DISTINCT r.team FROM roster r JOIN submissions s ON s.id=r.submission_id WHERE s.round_id=? AND r.role='member'").all(id).map(row => row.team);
    const names = [...new Set([...saved,...assigned])];
    return names.length ? names : TEAMS.map(team => team.name);
  }
  function selection(id, input) {
    object(input, ['sourceRoundId','items']);
    target(id, true);
    if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 500) throw new HttpError(400, '请选择 1 至 500 位往届玩家');
    const view = list(id, input.sourceRoundId), seen = new Set(), seenUuids = new Set(), allowedTeams = teams(id);
    if (!view.sourceRoundId) throw new HttpError(400, '没有可用的往届赛事');
    const selected = input.items.map(item => {
      object(item, ['id','role','team']);
      if (typeof item.id !== 'string' || seen.has(item.id) || !['pending','member','substitute'].includes(item.role) || typeof item.team !== 'string' || item.team.length > 60) throw new HttpError(400, '玩家、角色或队伍无效，请重新选择');
      seen.add(item.id);
      const candidate = view.candidates.find(row => row.id === item.id);
      if (!candidate) throw new HttpError(400, '名单包含不属于所选往届范围的玩家');
      if (!candidate.eligible) throw new HttpError(409, `${candidate.player}：${candidate.reason}`);
      if (seenUuids.has(candidate.uuid)) throw new HttpError(409, '所选玩家身份重复，请核对');
      seenUuids.add(candidate.uuid);
      const team = item.team.trim();
      if (item.role === 'member' && (!team || !allowedTeams.includes(team)) || item.role !== 'member' && team) throw new HttpError(400, '正式成员请选择本届现有队伍；待分配和替补无需分队');
      return { ...candidate, role: item.role, team };
    });
    return { sourceRoundId: view.sourceRoundId, items: selected };
  }
  function fingerprint(id, data) {
    const source = rounds.get(data.sourceRoundId);
    return hash(JSON.stringify({ target: rounds.get(id), meta: rosterMeta(id), teams: teams(id), source,
      sourceMeta: rosterMeta(source.id), rows: sourceRows(source.id).filter(row => data.items.some(item => item.id === row.id)),
      selection: selection(id, { sourceRoundId: data.sourceRoundId, items: data.items.map(({id,role,team}) => ({id,role,team})) }),
      current: db.prepare('SELECT * FROM submissions WHERE round_id=? ORDER BY id').all(id),
      roster: db.prepare('SELECT r.* FROM roster r JOIN submissions s ON s.id=r.submission_id WHERE s.round_id=? ORDER BY r.submission_id').all(id),
      offers: db.prepare('SELECT o.* FROM offers o JOIN submissions s ON s.id=o.submission_id WHERE s.round_id=? ORDER BY o.id').all(id) }));
  }
  function preview(id, input, owner) {
    if (typeof owner !== 'string' || !owner) throw new HttpError(401, '请先登录管理后台');
    const data = selection(id, input), current = target(id, true), source = rounds.get(data.sourceRoundId);
    const token = randomBytes(32).toString('hex'), expires = clock() + 600000;
    db.prepare('DELETE FROM roster_carryover_previews WHERE expires<=?').run(clock());
    db.prepare('INSERT INTO roster_carryover_previews(token,owner,round_id,data,fingerprint,expires) VALUES(?,?,?,?,?,?)').run(hash(token), owner, id, JSON.stringify(data), fingerprint(id,data), expires);
    return { token, phrase, expires, source: summary(source), target: summary(current.row),
      event: current.form.settings.events?.[0] || null, confirmHours: offers.confirmHours(id), items: data.items,
      notice: '仅导入本届名单草稿，不视为玩家已重新报名，不复制往届问卷答案。请核实本届参赛意愿，保存并确认名单后预览发送本届邀请，由玩家确认。' };
  }
  function importDraft(id, input, owner) {
    object(input, ['token','phrase']);
    if (typeof owner !== 'string' || !owner) throw new HttpError(401, '请先登录管理后台');
    if (typeof input.token !== 'string' || !/^[a-f\d]{64}$/.test(input.token)) throw new HttpError(400, '请先预览往届名单');
    if (input.phrase !== phrase) throw new HttpError(400, '请输入完整的导入确认文字');
    const response = transaction(() => {
      const p = db.prepare('SELECT * FROM roster_carryover_previews WHERE token=?').get(hash(input.token));
      if (!p || p.round_id !== id || p.owner !== owner || p.expires <= clock()) throw new HttpError(410, '名单预览已过期或不属于当前届次，请重新预览');
      if (p.result) return { ...JSON.parse(p.result), alreadyImported: true };
      const data = JSON.parse(p.data);
      if (fingerprint(id,data) !== p.fingerprint) throw new HttpError(409, '往届资料、本届名单或设置已更新，请重新预览');
      const current = target(id,true), source = rounds.get(data.sourceRoundId), now = new Date(clock()).toISOString(), submissionIds = [];
      db.prepare('INSERT OR IGNORE INTO round_rosters(round_id) VALUES(?)').run(id);
      for (const item of data.items) {
        const key = 'SRC-' + randomBytes(8).toString('hex').toUpperCase();
        db.prepare('INSERT INTO submissions(id,player,status,answers,snapshot,revision,created_at,updated_at,request_key,round_id,player_uuid) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(key,item.player,{pending:'pending',member:'approved',substitute:'waitlist'}[item.role],JSON.stringify({mc_username:item.player,contact_email:item.email}),JSON.stringify(current.form.questions),current.form.revision,now,now,'carryover:'+randomUUID(),id,item.uuid);
        db.prepare('INSERT INTO roster(submission_id,role,team) VALUES(?,?,?)').run(key,item.role,item.team);
        db.prepare('INSERT INTO roster_carryover_imports VALUES(?,?,?,?,?,?,?,?,?)').run(key,id,source.id,source.title,item.id,item.sourcePlayer,item.uuid,item.category,clock());
        submissionIds.push(key);
      }
      db.prepare('UPDATE round_rosters SET version=version+1,confirmed_version=-1 WHERE round_id=?').run(id);
      offers.audit(id,'carryover-import',{sourceRoundId:source.id,sourceTitle:source.title,players:data.items.map(item=>({sourceId:item.id,uuid:item.uuid,role:item.role,team:item.team})),owner});
      const result = { ok:true, imported:submissionIds.length, submissionIds };
      db.prepare('UPDATE roster_carryover_previews SET result=? WHERE token=?').run(JSON.stringify(result),p.token);
      return result;
    });
    return { ...response, roster: offers.list(id) };
  }
  function approvalContext(id,submissionId){
    const round=rounds.get(id);
    const link=db.prepare('SELECT * FROM roster_carryover_imports WHERE round_id=? AND submission_id=?').get(id,submissionId);
    const row=db.prepare('SELECT * FROM submissions WHERE id=? AND round_id=?').get(submissionId,id);
    // A previous confirmation never opts a player into another edition.
    // Only the administrator's explicit selection/import creates this proof.
    if(!row||!link)return null;
    const roster=db.prepare('SELECT * FROM roster WHERE submission_id=?').get(submissionId),active=offers.active(submissionId);
    const sourceRound=db.prepare('SELECT * FROM rounds WHERE id=?').get(link.source_round_id);
    const source=db.prepare('SELECT * FROM submissions WHERE id=? AND round_id=?').get(link.source_submission_id,link.source_round_id);
    const sourceRoster=source&&db.prepare('SELECT * FROM roster WHERE submission_id=?').get(source.id),sourceOffer=source&&offers.active(source.id);
    const identity=!!canonicalUuid(row.player_uuid)&&canonicalUuid(row.player_uuid)===canonicalUuid(link.player_uuid)&&canonicalUuid(source?.player_uuid)===canonicalUuid(link.player_uuid);
    const sourceIdentities=source&&canonicalUuid(source.player_uuid)?db.prepare("SELECT COUNT(*) n FROM submissions WHERE round_id=? AND is_debug=0 AND replace(lower(player_uuid),'-','')=?").get(source.round_id,canonicalUuid(source.player_uuid).replaceAll('-','')).n:0;
    const previousConfirmed=!!sourceRound&&!!source&&!source.is_debug&&identity&&sourceIdentities===1&&sourceOffer?.state==='confirmed'
      &&['member','substitute'].includes(sourceRoster?.role)&&sourceRoster.role===sourceOffer.role&&sourceRoster.team===sourceOffer.team
      &&(sourceRoster.role!=='member'||!!sourceRoster.team.trim());
    let reason='';
    if(!sourceRound||!source)reason='来源届次或报名已不存在，无法核实上届确认资格';
    else if(!identity)reason='本届、来源与导入记录的 UUID 不一致，不能直接同意';
    else if(sourceIdentities!==1)reason='来源存在重复玩家身份，请先核实历史记录';
    else if(!previousConfirmed)reason='来源当前没有与名单一致的已确认资格，请按本届邀请流程处理';
    else if(!sources(round).some(item=>item.id===sourceRound.id))reason='来源不再符合往届范围，请核对后按本届邀请流程处理';
    else if(round.archived_at)reason='已归档届次不能直接同意';
    else if(rounds.state(round,clock())!=='已截止')reason='请先截止本届报名';
    else if(row.is_debug)reason='测试报名不能直接同意正式资格';
    else if(db.prepare("SELECT COUNT(*) n FROM submissions WHERE round_id=? AND (replace(lower(player_uuid),'-','')=? OR player=? COLLATE NOCASE)").get(id,canonicalUuid(row.player_uuid).replaceAll('-',''),row.player).n!==1)reason='本届存在重复或冲突的玩家记录，请先核对';
    else if(active)reason='本届已有邀请或已确认资格，请管理原记录，不能重复同意';
    else if(!['member','substitute'].includes(roster?.role)||roster.role==='member'&&!roster.team.trim()||roster.role==='substitute'&&roster.team)reason='请先分入正式队伍或设为替补，再直接同意';
    const info={eligible:!reason,reason,sourceTitle:sourceRound?.title||link.source_title,sourcePlayer:source?.player||link.source_player,
      previousConfirmed,role:roster?.role||'pending',team:roster?.team||''};
    return {info,round,form:rounds.form(id),link,row,roster,active,meta:rosterMeta(id),sourceRound,sourceMeta:sourceRound?rosterMeta(sourceRound.id):null,source,sourceRoster,sourceOffer};
  }
  function approvalInfo(id){
    rounds.get(id);const result={};
    for(const row of db.prepare('SELECT id FROM submissions WHERE round_id=?').all(id)){
      const context=approvalContext(id,row.id);if(context)result[row.id]=context.info;
    }
    return result;
  }
  const approvalFingerprint=context=>hash(JSON.stringify(context));
  const approvalPhrase='确认直接同意';
  function approvePreview(id,input,owner){
    object(input,['submissionId']);
    if(typeof owner!=='string'||!owner)throw new HttpError(401,'请先登录管理后台');
    if(typeof input.submissionId!=='string')throw new HttpError(400,'请选择本届导入的玩家');
    const context=approvalContext(id,input.submissionId);
    if(!context)throw new HttpError(409,'请先由管理员手动筛选并导入往届名单；本届报名不会自动沿用往届确认资格');
    if(!context.info.eligible)throw new HttpError(409,context.info.reason);
    const token=randomBytes(32).toString('hex'),expires=clock()+600000;
    db.prepare('DELETE FROM roster_carryover_approval_previews WHERE expires<=?').run(clock());
    db.prepare('INSERT INTO roster_carryover_approval_previews(token,owner,round_id,submission_id,fingerprint,expires) VALUES(?,?,?,?,?,?)').run(hash(token),owner,id,input.submissionId,approvalFingerprint(context),expires);
    return {token,phrase:approvalPhrase,expires,submissionId:input.submissionId,player:context.row.player,
      role:context.roster.role,team:context.roster.team,sourceTitle:context.info.sourceTitle,sourcePlayer:context.info.sourcePlayer,version:context.meta?.version||0,
      notice:'此玩家已由管理员手动筛选并导入。本次将单独确认其本届资格，不发送邀请邮件；往届确认不会自动应用到本届或未来赛事，其余分队草稿仍需按本届流程处理。'};
  }
  function approve(id,input,owner){
    object(input,['token','phrase']);
    if(typeof owner!=='string'||!owner)throw new HttpError(401,'请先登录管理后台');
    if(typeof input.token!=='string'||!/^[a-f\d]{64}$/.test(input.token))throw new HttpError(400,'请先预览直接同意资格');
    if(input.phrase!==approvalPhrase)throw new HttpError(400,'请输入完整文字「确认直接同意」');
    const result=transaction(()=>{
      const p=db.prepare('SELECT * FROM roster_carryover_approval_previews WHERE token=?').get(hash(input.token));
      if(!p||p.round_id!==id||p.owner!==owner||p.expires<=clock())throw new HttpError(410,'同意预览已过期或不属于当前管理员和届次，请重新预览');
      if(p.result)return {...JSON.parse(p.result),alreadyApproved:true};
      const context=approvalContext(id,p.submission_id);
      if(!context||!context.info.eligible||approvalFingerprint(context)!==p.fingerprint)throw new HttpError(409,'来源确认资格、本届身份或名单已更新，请重新预览直接同意');
      const response=offers.approveCarryover(id,{submissionId:p.submission_id,uuid:context.link.player_uuid,version:context.meta?.version||0},owner);
      offers.audit(id,'carryover-direct-approve',{submissionId:p.submission_id,sourceRoundId:context.link.source_round_id,sourceSubmissionId:context.link.source_submission_id,sourceTitle:context.info.sourceTitle,role:context.roster.role,team:context.roster.team,owner});
      db.prepare('UPDATE roster_carryover_approval_previews SET result=? WHERE token=?').run(JSON.stringify(response),p.token);
      return response;
    });
    return {...result,roster:offers.list(id)};
  }
  return { list, preview, importDraft,approvalInfo,approvePreview,approve };
}
