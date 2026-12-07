import {createHash, randomBytes} from 'node:crypto';
import {HttpError} from './validation.mjs';
import {TEAMS, teamByName} from '../public/teams.js';
import {renderRosterPoster} from './qq-poster.mjs';
import {createQqRegistrationReminders} from './qq-registration-reminders.mjs';

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const digest = value => createHash('sha256').update(value).digest('hex');
const keyOf = value => String(value || '').replaceAll('-', '').toLowerCase();
const markdownText = value => String(value).replace(/[\\`*_{}\[\]()#+.!<>@]/g, '\\$&');
const playerText = player => /^[A-Za-z0-9_]{3,16}$/.test(player.name || '') ? player.name : 'Player';
const phaseText = {prepared:'已准备，等待发送',publishing:'网站公布待确认',sending_image:'图片发送待确认',sending_mentions:'提醒发送待确认',complete:'已完成',cancelled:'已取消'};
const help = '玩家：/绑定+账号页验证码\n管理群：/报名提醒（或 /报名提醒 比赛名称 https://报名链接）、/确认报名提醒 任务号 是或否、/取消报名提醒 任务号、/报名提醒状态\n分队：/队伍状态、/公布分队 1（或4、8）、/公布分队 红队、/发送总览、/发布状态、/重发分队 任务号、/取消发布 任务号\n获取当前群及成员标识：/群信息';

export function selectPublicationTeams(view, argument) {
  if (!view || !Array.isArray(view.teams)) throw new HttpError(503, '无法读取分队状态');
  let selected;
  if (/^[148]$/.test(argument)) selected = view.teams.filter(team => team.ready && !team.published).slice(0, Number(argument));
  else {
    const names = argument.split(/[,，、\s]+/).filter(Boolean);
    const ids = names.map(name => teamByName(name)?.id);
    if (!ids.length || ids.some(id => !id) || new Set(ids).size !== ids.length) throw new HttpError(400, '请填写 1、4、8 或明确队名，例如 /公布分队 红队');
    selected = view.teams.filter(team => ids.includes(team.id));
    if (selected.length !== ids.length) throw new HttpError(409, '分队数据不完整，请先核对网站名单');
  }
  const expected = /^[148]$/.test(argument) ? Number(argument) : selected.length;
  if (![1, 4, 8].includes(expected) || selected.length !== expected) throw new HttpError(409, '符合公布条件的队伍不足，或队伍数量不是 1、4、8');
  if (selected.some(team => !team.ready || ![3, 4].includes(team.players?.length))) throw new HttpError(409, '所选队伍尚未达到正式人数，请先在网站核对');
  return selected;
}

export function rosterMentions(teams, bindings, targetGroupId) {
  return 'SRC 分队公布\n\n' + teams.map(team => {
    const members = team.players.map(player => {
      const openid = bindings.lookup(player.id, targetGroupId);
      return openid ? `<qqbot-at-user id="${openid}" />` : `@${markdownText(playerText(player))}`;
    });
    return `${markdownText(TEAMS.find(item => item.id === team.id)?.name || team.id)}：${members.join(' ')}  `;
  }).join('\n\n');
}

// A single durable delivery is kept pending until it is sent or explicitly cancelled.
// Callback retries never advance to the next batch, and uncertain sends are retried only by an administrator.
export function createQqBot({db, config, api, bindings, publication, registration, images, isAdmin, render = renderRosterPoster, clock = Date.now}) {
  db.exec(`CREATE TABLE IF NOT EXISTS qq_bot_events(app_id TEXT NOT NULL, event_hash TEXT NOT NULL, received_at INTEGER NOT NULL, PRIMARY KEY(app_id,event_hash));
    CREATE TABLE IF NOT EXISTS qq_bot_jobs(id TEXT PRIMARY KEY, app_id TEXT NOT NULL, round_id TEXT NOT NULL, event_id TEXT NOT NULL, target_group TEXT NOT NULL,
      snapshot TEXT NOT NULL, revision TEXT NOT NULL, phase TEXT NOT NULL, image_sent INTEGER NOT NULL DEFAULT 0,
      mentions_sent INTEGER NOT NULL DEFAULT 0, published INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS qq_bot_pending ON qq_bot_jobs(app_id,round_id,target_group,phase);`);
  const jobColumns=new Set(db.prepare('PRAGMA table_info(qq_bot_jobs)').all().map(column=>column.name));
  for(const name of ['image_plan','image_progress'])if(!jobColumns.has(name))db.exec(`ALTER TABLE qq_bot_jobs ADD COLUMN ${name} TEXT NOT NULL DEFAULT '[]'`);
  const reminders=createQqRegistrationReminders({db,config,api,registration,clock});
  let tail = Promise.resolve(), queued = 0, stopped = false;
  const jobById = id => db.prepare('SELECT * FROM qq_bot_jobs WHERE id=? AND app_id=? AND round_id=? AND target_group=?').get(id, config.appId, config.roundId, config.targetGroupId);
  const latest = () => db.prepare('SELECT * FROM qq_bot_jobs WHERE app_id=? AND round_id=? AND target_group=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(config.appId, config.roundId, config.targetGroupId);
  const pending = () => db.prepare("SELECT * FROM qq_bot_jobs WHERE app_id=? AND round_id=? AND target_group=? AND phase NOT IN ('complete','cancelled') ORDER BY created_at LIMIT 1").get(config.appId, config.roundId, config.targetGroupId);
  function phase(id, value) { db.prepare('UPDATE qq_bot_jobs SET phase=?,updated_at=? WHERE id=?').run(value, clock(), id); }
  async function reply(event, content) { return api.sendText(event.groupId, content, {msgId:event.messageId}); }
  function authorize(event) {
    if (event.groupId !== config.adminGroupId || !config.adminOpenids.has(event.openid)) throw new HttpError(403, '仅管理群中获授权的管理员可操作');
    const player = bindings.playerForOpenid(event.openid, event.groupId);
    if (!player || !isAdmin(player.uuid)) throw new HttpError(403, '请先在管理群绑定具有管理员权限的 SRC 玩家账号');
    return player;
  }
  async function prepareImages(teams,eventId) {
    const result=images ? await images.prepare({roundId:config.roundId,eventId,teams}) : [{key:'poster',bytes:render({teams,eventId})}];
    if(!Array.isArray(result)||!result.length||result.length>8||new Set(result.map(item=>item.key)).size!==result.length)throw new HttpError(503,'工坊图片数据不完整，请重新保存');
    return result.map(item=>{
      if(!/^(poster|overview|red|orange|yellow|green|cyan|blue|purple|pink)$/.test(item.key)||!Buffer.isBuffer(item.bytes)||!item.bytes.length||item.bytes.length>5*1024*1024)throw new HttpError(503,'工坊图片格式无效，请重新保存');
      const sha256=createHash('sha256').update(item.bytes).digest('hex');
      if(item.sha256&&item.sha256!==sha256)throw new HttpError(409,'工坊图片校验失败，请重新保存');
      return {...item,sha256};
    });
  }
  const imagePlan=list=>list.map(({key,sha256})=>({key,sha256}));
  async function deliver(job,prepared) {
    const teams = JSON.parse(job.snapshot);
    let view = await publication.read(config.roundId);
    let current = view.teams.filter(team => teams.some(saved => saved.id === team.id));
    const signature = list => digest(JSON.stringify(list.map(team => [team.id, team.players.map(player => [keyOf(player.id),player.name]).sort((a,b) => a[0].localeCompare(b[0]))]).sort((a,b) => a[0].localeCompare(b[0]))));
    function verifySnapshot() {
      if (view.eventId !== job.event_id || signature(current) !== signature(teams) || current.some(team => !team.ready)) throw new HttpError(409, '队伍名单或关联赛事已改变，请取消此任务并核对后重新公布');
    }
    verifySnapshot();
    const sent=new Set(JSON.parse(job.image_progress)), savedPlan=JSON.parse(job.image_plan);
    if(!job.image_sent&&savedPlan.length&&savedPlan.every(item=>sent.has(item.key))){db.prepare('UPDATE qq_bot_jobs SET image_sent=1 WHERE id=?').run(job.id);job.image_sent=1;}
    const uploads=[];
    if(!job.image_sent){
      const list=prepared || await prepareImages(teams,view.eventId), plan=imagePlan(list);
      if(savedPlan.length&&JSON.stringify(savedPlan)!==JSON.stringify(plan))throw new HttpError(409,'工坊成图已改变，请取消旧任务并核对后重新发布');
      if(!savedPlan.length)db.prepare('UPDATE qq_bot_jobs SET image_plan=? WHERE id=?').run(JSON.stringify(plan),job.id);
      for(const item of list)if(!sent.has(item.key))uploads.push({key:item.key,fileInfo:await api.uploadImage(config.targetGroupId,item.bytes)});
    }
    // Media upload is asynchronous: compare the roster again before releasing any names.
    view = await publication.read(config.roundId);
    current = view.teams.filter(team => teams.some(saved => saved.id === team.id));
    verifySnapshot();
    if (current.some(team => !team.published)) {
      if (job.published) throw new HttpError(409, '网站已重新隐藏该队伍，请取消此任务并核对名单');
      phase(job.id, 'publishing');
      await publication.publish(config.roundId, {revision:view.revision, batchSize:teams.length, teamIds:teams.map(team => team.id)});
    }
    db.prepare('UPDATE qq_bot_jobs SET published=1 WHERE id=?').run(job.id);
    if (!job.image_sent) {
      phase(job.id, 'sending_image');
      // The management group's message ID must never be reused in the competition group.
      for(const item of uploads){
        await api.sendImage(config.targetGroupId,item.fileInfo);
        sent.add(item.key);
        db.prepare('UPDATE qq_bot_jobs SET image_progress=? WHERE id=?').run(JSON.stringify([...sent]),job.id);
      }
      db.prepare('UPDATE qq_bot_jobs SET image_sent=1 WHERE id=?').run(job.id);
    }
    if (!job.mentions_sent) {
      phase(job.id, 'sending_mentions');
      await api.sendMarkdown(config.targetGroupId, rosterMentions(teams, bindings, config.targetGroupId));
      db.prepare('UPDATE qq_bot_jobs SET mentions_sent=1 WHERE id=?').run(job.id);
    }
    phase(job.id, 'complete');
  }
  async function execute(event) {
    const content = event.content;
    if (content === '/群信息') return reply(event, `当前群标识：${event.groupId}\n你的群成员标识：${event.openid}`);
    if (![config.targetGroupId, config.adminGroupId].includes(event.groupId)) return;
    if (content === '/帮助') return reply(event, help);
    if (content.startsWith('/绑定')) {
      const match = /^\/绑定(?:\s*\+\s*|\s+)?([A-Za-z0-9]{10})$/.exec(content);
      if (!match) throw new HttpError(400, '请在账号页获取验证码，发送 /绑定+验证码；每个群需要分别绑定');
      const player = bindings.consume(match[1], {openid:event.openid, groupId:event.groupId});
      return reply(event, `绑定成功：${player.playerName}。此群公布分队时将提醒你。验证码已作废。`);
    }
    const actor=authorize(event);
    if(await reminders.handle(event,text=>reply(event,text),actor))return;
    if (content === '/队伍状态') {
      const view = await publication.read(config.roundId);
      return reply(event, view.teams.map(team => `${TEAMS.find(item => item.id === team.id)?.name || team.id}：${team.size}/${team.expectedSize}，${team.published?'已公布':team.ready?'待公布':'未齐员'}`).join('\n'));
    }
    if (content === '/发布状态') {
      const job = pending() || latest();
      return reply(event, job ? `任务 ${job.id}：${phaseText[job.phase]||'待核对'}\n网站公布：${job.published?'已完成':'待处理'}；图片：${job.image_sent?'已发送':'未确认'}；@提醒：${job.mentions_sent?'已发送':'未确认'}${!['complete','cancelled'].includes(job.phase)?`\n可发送 /重发分队 ${job.id}；网络超时后的重发可能重复发送未确认的消息。`:''}` : '当前届次暂无发布任务。');
    }
    const retry = /^\/重发分队\s+([A-F0-9]{10})$/i.exec(content);
    const cancel = /^\/取消发布\s+([A-F0-9]{10})$/i.exec(content);
    if (retry || cancel) {
      const job = jobById((retry || cancel)[1].toUpperCase());
      if (!job) throw new HttpError(404, '未找到当前届次的发布任务');
      if (job.phase === 'complete' || job.phase === 'cancelled') return reply(event, `任务 ${job.id} 已${job.phase==='complete'?'完成':'取消'}。`);
      if (cancel) { phase(job.id,'cancelled');return reply(event, `任务 ${job.id} 已取消。网站中已公布的队伍仍然保持公布。`); }
      await deliver(job);
      return reply(event, `任务 ${job.id} 已完成：分队图片和提醒已发送到比赛群。`);
    }
    const publish = /^\/公布分队(?:\s+|\s*\+\s*)(.+)$/.exec(content);
    const overview=['/发送总览','/分队总览'].includes(content);
    if (!publish&&!overview) return reply(event, help);
    const active = pending();
    if (active) throw new HttpError(409, `尚有未完成任务 ${active.id}，请先 /重发分队 ${active.id} 或 /取消发布 ${active.id}`);
    const view = await publication.read(config.roundId);
    const teams=overview?selectPublicationTeams(view,TEAMS.map(team=>team.id).join(' ')):selectPublicationTeams(view,publish[1].trim());
    if(overview&&teams.some(team=>!team.published))throw new HttpError(409,'请先公布全部八队，再发送总览，避免提前公开名单');
    // Read exact saved artwork before publishing; a missing/stale poster cannot release a roster.
    const prepared=await prepareImages(teams,view.eventId);
    const id = randomBytes(5).toString('hex').toUpperCase(), now = clock();
    db.prepare("INSERT INTO qq_bot_jobs(id,app_id,round_id,event_id,target_group,snapshot,revision,phase,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'prepared',?,?)").run(id,config.appId,config.roundId,view.eventId,config.targetGroupId,JSON.stringify(teams),view.revision,now,now);
    db.prepare('UPDATE qq_bot_jobs SET image_plan=? WHERE id=?').run(JSON.stringify(imagePlan(prepared)),id);
    await deliver(jobById(id),prepared);
    return reply(event, `任务 ${id} 已完成：${teams.map(team => TEAMS.find(item => item.id===team.id)?.name || team.id).join('、')}的图片和提醒已发送到比赛群。`);
  }
  function enqueue(payload) {
    if (stopped) throw new HttpError(503,'机器人正在停止，请稍后重试');
    if (payload?.op !== 0 || payload.t !== 'GROUP_AT_MESSAGE_CREATE') return;
    const d = payload.d;
    if (!d || !validId(d.group_openid) || !validId(d.author?.member_openid) || typeof d.id !== 'string' || !d.id || d.id.length > 256 || typeof d.content !== 'string' || d.content.length > 2048) throw new HttpError(400, '群消息事件格式不正确');
    const event = {groupId:d.group_openid,openid:d.author.member_openid,messageId:d.id,content:d.content.replace(/^\s*<@!?\d+>\s*/,'').trim()};
    if (!event.content.startsWith('/')) return;
    const hash = digest(event.groupId+'\0'+event.messageId);
    if (db.prepare('SELECT 1 FROM qq_bot_events WHERE app_id=? AND event_hash=?').get(config.appId,hash)) return;
    if (queued >= 32) throw new HttpError(503,'机器人繁忙，请稍后重试');
    db.prepare('DELETE FROM qq_bot_events WHERE received_at<?').run(clock()-7*86400000);
    db.prepare('INSERT INTO qq_bot_events VALUES(?,?,?)').run(config.appId,hash,clock());
    queued++;
    tail = tail.then(async () => {
      try { await execute(event); }
      catch (error) {
        // Never log callback bodies, binding codes, tokens, or raw platform errors.
        const job = pending();
        const message = error instanceof HttpError ? error.message : '机器人操作失败，请检查配置与联动服务';
        try { await reply(event, message + (job && event.groupId===config.adminGroupId ? `\n待处理任务 ${job.id}，可用 /发布状态 查看进度。` : '')); } catch {}
      } finally { queued--; }
    });
  }
  return {enqueue, drain:() => tail, async stop() {stopped=true;await tail;}};
}
