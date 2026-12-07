import { requestId } from './request-id.js';
import { setupRulesEditor } from './rules-editor.js';
import { setupResultEditor } from './result-editor.js';
import { registrationImportPanel } from './registration-import.js';
import { setupStreamManagement } from './stream-management.js';
import { mountRosterPublication } from './roster-publication.js';
import { setupSubRoundEditor } from './sub-round-editor.js';
import { $, esc, fmt, statuses, color, api, toast, setupDialog } from './common.js';
import { avatar } from './avatars.js';
import { bilibiliRoom } from './bilibili.js';
import { parsePlayerCSV } from './csv.js';
import { FORMAT, FINAL, TEAMS, PHASES, gameIcon, gameById, catalogGames } from './catalog.js';
import { availableGames, needsTiebreak, scoreboard, teamSize, participantLimit } from './tournament.js';

let key = ''; sessionStorage.removeItem('src-admin-key');
let events = [], activeId = '', selectedId = '', detail, preview, editingId, editingEventId, loadToken = 0;
let currentTab = 'players';
let selectedGameConfig = 'bunny-party', gamePreviewUrl;
let rosterPublication, accountToolsGeneration = 0;
async function refreshAdminAccountTools() {
  const current = ++accountToolsGeneration, link = $('adminObsTools');
  if (link) link.hidden = true;
  if (!key) return;
  try {
    const response = await fetch('/api/account/session', {credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(5000)});
    const session = response.ok ? await response.json() : null;
    if (current === accountToolsGeneration && key && link) link.hidden = session?.player?.admin !== true;
  } catch { /* Keep account-only tools hidden when session validation is unavailable. */ }
}
async function admin(path, options = {}) {
  try { return await api(`/admin${path}`, options); }
  catch (error) { if (error.status === 401) logout(); throw error; }
}
function logout() {
  key = ''; detail = null; preview = null; loadToken++; sessionStorage.removeItem('src-admin-key'); $('adminKey').value = '';
  accountToolsGeneration++; $('adminObsTools').hidden = true; rosterPublication?.destroy(); rosterPublication = null;
  subRoundEditor.destroy();
  streamManagement.setEvent(null);
  $('loginView').hidden = false; $('adminView').hidden = true; $('logout').hidden = true;
  document.body.dataset.adminAuth='guest';window.dispatchEvent(new Event('src-admin-state'));
  document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
}
async function busy(button, action) {
  if (button.disabled) return;
  button.disabled = true; button.dataset.busy = 'true';
  try { await action(); } catch (error) { toast(error.message, true); } finally { button.disabled = false; delete button.dataset.busy; }
}
setupRulesEditor(admin, busy);
const resultEditor = setupResultEditor({ admin, busy, getEvent: () => detail?.event, loadEvents, confirmAction });
const subRoundEditor = setupSubRoundEditor({host: $('controlTab'), admin, busy, loadEvents, toast, confirmAction,
  isCurrent: id => !!key && selectedId === id && detail?.event.id === id});
const streamManagement = setupStreamManagement({
  admin,
  isCurrent: id => !!key && selectedId === id && detail?.event.id === id,
  openSettings: () => {
    if (!key || !detail) return;
    tab('settings');
    const input = $('settingsForm').elements.streamUrl;
    input.scrollIntoView({ block: 'center' }); input.focus({ preventScroll: true });
  },
});
function confirmAction(title, message, requiredName = null) {
  return new Promise(resolve => {
    const dialog = $('confirmDialog'); $('confirmTitle').textContent = title; $('confirmMessage').textContent = message;
    const input = $('confirmName'); input.value = ''; $('confirmNameField').hidden = requiredName === null;
    $('confirmNameHint').textContent = requiredName === null ? '' : `请输入赛事名称：${requiredName}`;
    const matches = () => requiredName === null || input.value === requiredName;
    input.oninput = () => { $('confirmAccept').disabled = !matches(); };
    $('confirmAccept').disabled = !matches();
    dialog.returnValue = ''; $('confirmAccept').onclick = () => { if (matches()) dialog.close('yes'); }; $('confirmCancel').onclick = () => dialog.close('no');
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true }); dialog.showModal();
  });
}
async function loadEvents(preferredId = selectedId) {
  const data = await admin('/events'); events = data.events.filter(e => e.format === FORMAT); activeId = data.activeEventId;
  selectedId = events.some(e => e.id === preferredId) ? preferredId : events[0]?.id || '';
  $('leagueCount').textContent = events.length;
  renderSidebar(); if (selectedId) await selectEvent(selectedId);
  else { loadToken++; detail=null; streamManagement.setEvent(null); rosterPublication?.destroy(); rosterPublication = null; $('workspace').hidden=true; $('adminLoading').hidden=false; $('adminLoading').textContent='暂无赛事，点击“创建联赛”开始。'; }
}
function renderSidebar() {
  $('leagueList').replaceChildren(...events.map(event => {
    const button = document.createElement('button'); button.className = `league-item${event.id === selectedId ? ' selected' : ''}`; button.setAttribute('aria-pressed', String(event.id === selectedId));
    button.innerHTML = `<strong>${esc(event.name)}</strong><small><span>${event.published ? statuses[event.status] || '已发布' : '草稿'}</span><span>${event.players} 位选手</span>${event.id === activeId ? '<span>主联赛</span>' : ''}</small>`;
    button.onclick = () => selectEvent(event.id).catch(error => toast(error.message, true)); return button;
  }));
}
function resetImport() {
  preview = null; $('commitImport').disabled = true; $('importPreview').hidden = true; $('importError').hidden = true;
}
async function selectEvent(id) {
  const token = ++loadToken; const changed = selectedId !== id || detail?.event.id !== id;
  rosterPublication?.destroy(); rosterPublication = null;
  streamManagement.setEvent(null);
  selectedId = id; renderSidebar(); $('workspace').hidden = true; $('adminLoading').hidden = false; $('adminLoading').textContent = '正在载入联赛…';
  if (changed) { resetImport(); $('importText').value = ''; $('importFile').value = ''; $('replaceRoster').checked = false; $('playerSearch').value = ''; }
  try {
    const data = await admin(`/events/${encodeURIComponent(id)}`);
    if (token !== loadToken) return;
    detail = data; renderDetail(); $('workspace').hidden = false; $('adminLoading').hidden = true;
  } catch (error) { if (token === loadToken) $('adminLoading').textContent = `载入失败：${error.message}。点击左侧联赛重试。`; throw error; }
}
function localTime(value) {
  if (!value) return '';
  const date = new Date(value); return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function renderDetail() {
  const event = detail.event;
  resultEditor.render(event);
  const archived = event.tournament.phase === 'archived';
  $('importHint').textContent = archived ? '下载模板，填写往届选手与未乘倍率的个人最终积分（score）；队伍分在比赛控制中单独填写，再上传 CSV 或 JSON 校验导入。' : '可手动添加选手，或下载模板并填写本届名单（无需满员），再上传 CSV 或 JSON 校验导入；score 保持为 0。';
  for (const name of ['games', 'integration']) document.querySelector(`[data-tab="${name}"]`).hidden = archived;
  $('adminEventName').textContent = event.name;
  $('eventMeta').textContent = `联赛 ID：${event.id}`;
  $('publishBadge').textContent = event.published ? '已发布' : '草稿 · 仅管理员可见'; $('publishBadge').className = `pill ${event.published ? 'green' : ''}`;
  $('adminStatus').textContent = statuses[event.status] || '即将开始'; $('activeBadge').hidden = event.id !== activeId;
  $('viewEvent').hidden = !event.published; $('viewEvent').href = `/?event=${encodeURIComponent(event.id)}`;
  $('activateEvent').hidden = event.id === activeId; $('activateEvent').disabled = !event.published;
  $('publishEvent').hidden = !!event.published; $('publishEvent').disabled = detail.players.length === 0;
  $('deleteEvent').disabled = $('deleteEvent').dataset.busy === 'true';
  $('deleteEvent').title = '输入赛事名称确认后，删除本届 Live 名单和成绩';
  $('playerTotal').textContent = detail.players.length;
  for (const [id, done, fallback] of [['importStep', detail.players.length > 0, '2'], ['publishStep', event.published, '3']]) { $(id).classList.toggle('done', !!done); $(id).textContent = done ? '✓' : fallback; }
  const form = $('settingsForm');
  $('statusSourceHint').textContent=event.tournament.manualResult?'赛事已由管理员结束，冠军可使用上方“修改冠军”调整。':event.mcSync?'赛事状态、当前项目和局数由 MC 自动同步。Decision Dome 启动后会显示进行中，无需手动修改状态。':'赛事状态、当前项目和局数由比赛控制自动推进，请在“比赛控制”中操作。';
  form.elements.name.disabled=false;form.elements.scheduledAt.disabled=false;
  const size=teamSize(event.tournament),limit=participantLimit(event.tournament);
  form.elements.teamSize.value=size;
  form.elements.teamSize.disabled=!!event.mcSync||event.tournament.phase!=='setup';
  $('rosterCapacityHint').textContent=`支持 1–${limit} 人，最多 8 队、每队最多 ${size} 人；文件不超过 2 MB`;
  $('controlFormatHint').textContent=`最多 8 队 × ${size} 人，支持少人数测试 · 8 场小游戏 · 前二晋级寸兔必争`;
  $('templateCapacity').textContent=`下载名单模板 · ${limit} 人`;
  $('downloadCsvTemplate').href=size===4?'/players-template-4.csv':'/players-template.csv';
  $('downloadJsonTemplate').href=size===4?'/players-template-4.json':'/players-template.json';
  for (const name of ['name', 'game', 'currentGame', 'status', 'description', 'streamUrl']) form.elements[name].value = event[name] || (name === 'status' ? 'upcoming' : '');
  form.elements.scheduledAt.value = localTime(event.scheduledAt); form.elements.round.value = event.round || 0; form.elements.totalRounds.value = event.totalRounds ?? 8;
  $('ingestExample').textContent = `POST ${location.origin}/api/v1/ingest\nAuthorization: Bearer <SRC_API_KEY>\nContent-Type: application/json\n\n${JSON.stringify({ eventId: event.id, gameId: gameById(event.tournament.rounds.at(-1)?.gameId || 'bunny-party', event.tournament).gameId, mode: 'set', players: [{ id: detail.players[0]?.id || 'player_id', score: 100 }], teams: [{ name: detail.players[0]?.team || '红色杀手兔', rawScore: 303 }] }, null, 2)}`;
  streamManagement.setEvent(event);
  renderLinkedRoster(); renderPlayers(); renderControl(); subRoundEditor.render(detail); renderGameSettings(); tab(currentTab);
  rosterPublication?.destroy();
  rosterPublication = mountRosterPublication($('rosterPublication'), {
    url: `/api/v1/admin/events/${encodeURIComponent(event.id)}/roster-publication`,
    isCurrent: () => !!key && selectedId === event.id && detail?.event.id === event.id,
    confirmAction,
    onPublished: ({batchSize}) => toast(`已公布 ${batchSize} 支队伍，Live 公开名单已更新`),
  });
}
function renderPlayers() {
  const query = $('playerSearch').value.trim().toLowerCase();
  const list = detail.players.filter(p => `${p.name} ${p.team || ''}`.toLowerCase().includes(query));
  $('rosterSummary').textContent = `共 ${detail.players.length} 人`; $('adminPlayersEmpty').hidden = list.length > 0;
  $('adminPlayersEmpty').querySelector('h3').textContent = query ? '没有符合条件的选手' : '暂无选手';
  $('adminPlayers').replaceChildren(...list.map(p => {
    const row = document.createElement('tr');
    row.innerHTML = `<td><div class="player-cell"><div><strong>${esc(p.name)}</strong><small title="${esc(p.id)}">${esc(p.id)}</small></div></div></td><td style="color:${color(p.team)}">${esc(p.team || '未分队')}</td><td>${fmt(p.score)}</td><td><span class="pill ${p.online ? 'green' : ''}">${p.online ? '在线' : '离线'}</span></td><td><div class="button-row"><button class="button" data-edit>编辑</button><button class="button danger" data-delete>移除</button></div></td>`;
    row.querySelector('.player-cell').prepend(avatar(p));
    row.querySelector('[data-edit]').disabled=detail.event.siteLink?.rosterMode==='registration'||!!detail.event.mcSync;row.querySelector('[data-delete]').disabled=detail.event.siteLink?.rosterMode==='registration'||!!detail.event.mcSync;
    row.querySelector('[data-edit]').onclick = () => editPlayer(p);
    const remove = row.querySelector('[data-delete]'); remove.onclick = () => busy(remove, async () => {
      const id = selectedId;
      if (!await confirmAction('移除选手', `确认从本场联赛移除 ${p.name}？该选手在本场的积分也会被移除，其他联赛不受影响。`)) return;
      await admin(`/events/${encodeURIComponent(id)}/players/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
      toast('选手已移除'); await loadEvents(id);
    }); return row;
  }));
}
function editPlayer(player) {
  editingId = player.id; editingEventId = selectedId;
  const form = $('editPlayerForm'); for (const name of ['name', 'team', 'score', 'streamUrl']) form.elements[name].value = player[name] ?? '';
  form.elements.team.disabled = !['setup', 'archived'].includes(detail.event.tournament.phase);
  form.elements.score.disabled = detail.event.tournament.phase !== 'archived';
  form.elements.avatar.value = player.avatarMode || 'auto'; form.elements.online.value = String(player.online); $('editPlayerDialog').showModal();
}
function tab(name) {
  if (detail?.event.tournament.phase === 'archived' && ['games', 'integration'].includes(name)) name = 'players';
  currentTab = name; document.querySelectorAll('[data-tab]').forEach(button => { button.classList.toggle('active', button.dataset.tab === name); button.setAttribute('aria-pressed', String(button.dataset.tab === name)); });
  for (const section of ['players', 'streams', 'settings', 'integration', 'control', 'games']) $(`${section}Tab`).hidden = section !== name;
  streamManagement.setActive(name === 'streams');
}
function eventForm(form) {
  const result = Object.fromEntries(new FormData(form));
  if ('streamUrl' in result) result.streamUrl = streamUrl(result.streamUrl);
  if(form.id==='settingsForm'&&detail?.event.siteLink)result.siteExpected=detail.event.siteLink.scheduleValue;
  result.scheduledAt = result.scheduledAt ? new Date(result.scheduledAt).toISOString() : null;
  if ('round' in result) result.round = Number(result.round);
  if ('teamSize' in result) result.teamSize = Number(result.teamSize);
  if ('totalRounds' in result) result.totalRounds = Number(result.totalRounds); return result;
}
function streamUrl(value) {
  const raw = value.trim();
  if (!raw) return '';
  const room = bilibiliRoom(raw);
  if (!room) throw Error('请填写完整的 B站直播间地址：https://live.bilibili.com/房间号，不支持短链接。');
  return room.streamUrl;
}
async function enter() { await admin('/session'); key = 'authenticated'; $('loginView').hidden = true; $('adminView').hidden = false; $('logout').hidden = false;document.body.dataset.adminAuth='authenticated';window.dispatchEvent(new Event('src-admin-state'));void refreshAdminAccountTools();window.scrollTo(0,0);await loadEvents(); }
$('loginForm').onsubmit = event => {
  event.preventDefault(); const button = event.submitter || event.target.querySelector('button[type=submit]');
  busy(button, async () => { $('loginError').hidden = true; try { await api('/admin/login',{method:'POST',body:JSON.stringify({password:$('adminKey').value})}); await enter(); $('adminKey').value = ''; } catch (error) { $('loginError').textContent = error.message; $('loginError').hidden = false; throw error; } });
};
$('logout').onclick = async()=>{try{await api('/admin/logout',{method:'POST',body:'{}'});logout();}catch(e){toast(e.message,true);}};
$('newLeague').onclick = () => { $('createForm').reset(); $('createDialog').showModal(); };
$('createForm').onsubmit = event => { event.preventDefault(); busy(event.submitter || event.target.querySelector('button[type=submit]'), async () => { const data = await admin('/events', { method: 'POST', body: JSON.stringify(eventForm(event.target)) }); $('createDialog').close(); tab('players'); await loadEvents(data.event.id); toast('联赛已创建并同步，可以继续设置参赛名单'); }); };
$('settingsForm').onsubmit = event => { event.preventDefault(); busy(event.submitter || event.target.querySelector('button[type=submit]'), async () => { const id = selectedId; await admin(`/events/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(eventForm(event.target)) }); await loadEvents(id); toast('联赛设置已保存'); }); };
$('editPlayerForm').onsubmit = event => { event.preventDefault(); busy(event.submitter || event.target.querySelector('button[type=submit]'), async () => { const values = Object.fromEntries(new FormData(event.target)); values.streamUrl = streamUrl(values.streamUrl); values.online = values.online === 'true'; if ('score' in values) values.score = Number(values.score); await admin(`/events/${encodeURIComponent(editingEventId)}/players/${encodeURIComponent(editingId)}`, { method: 'PATCH', body: JSON.stringify(values) }); $('editPlayerDialog').close(); await loadEvents(editingEventId); toast('选手已更新'); }); };
$('publishEvent').onclick = () => busy($('publishEvent'), async () => { const id = selectedId; if (!await confirmAction('发布联赛', `发布“${detail.event.name}”后，观众将能查看赛事信息。分队名单需在“公布分队”中另行选择公布。`)) return; if (selectedId !== id) return; await admin(`/events/${encodeURIComponent(id)}/publish`, { method: 'POST' }); await loadEvents(id); toast('联赛信息已发布；分队由管理员在“公布分队”中单独公布'); });
$('deleteEvent').onclick = () => busy($('deleteEvent'), async () => {
  const event=detail.event, id=event.id, name=event.name;
  const confirmInProgress=!['setup','archived','finished'].includes(event.tournament.phase) && event.status!=='ended';
  if (!await confirmAction(confirmInProgress ? '删除进行中的赛事' : '永久删除赛事',
    (confirmInProgress?'这届赛事仍在进行中。':'')+'确认删除“'+name+'”？本届 Live 的名单、分队和成绩将永久删除，无法撤销。'
    +(event.siteLink?'主站和报名记录保留，本届将停止自动同步到 Live。':'')
    +(event.mcSync?'原 MC 连接将失效，删除不会停止服务器中的游戏。请停用对应的 websync 配置，或重新连接新赛事。':''), name)) return;
  await admin('/events/'+encodeURIComponent(id), {method:'DELETE',body:JSON.stringify({confirmName:name,confirmInProgress})});
  await loadEvents(''); toast('赛事已删除');
});
$('activateEvent').onclick = () => busy($('activateEvent'), async () => { const id = selectedId; if (!await confirmAction('设为主联赛', `观众打开首页时将默认看到“${detail.event.name}”。未指定 eventId 的上报也会进入这场联赛。`)) return; await admin(`/events/${encodeURIComponent(id)}/activate`, { method: 'POST' }); await loadEvents(id); toast('首页主联赛已切换'); });
document.querySelectorAll('[data-tab]').forEach(button => button.onclick = () => {tab(button.dataset.tab);$(`${currentTab}Tab`).scrollIntoView({block:'start'});});
$('playerSearch').oninput = renderPlayers;
$('refreshRoster').onclick = () => busy($('refreshRoster'), () => loadEvents());
$('importText').oninput = resetImport; $('replaceRoster').onchange = resetImport;
$('importFile').onchange = async event => {
  resetImport(); const file = event.target.files[0]; if (!file) return;
  if (file.size > 2 * 1024 * 1024) { toast('文件不能超过 2 MB', true); event.target.value = ''; return; }
  const id = selectedId; const text = await file.text(); if (id === selectedId) $('importText').value = text;
};
$('previewImport').onclick = () => busy($('previewImport'), async () => {
  resetImport(); const id = selectedId; const raw = $('importText').value.trim(); const mode = $('replaceRoster').checked ? 'replace' : 'merge';
  try {
    let players;
    if (raw.startsWith('[') || raw.startsWith('{')) { const parsed = JSON.parse(raw); players = Array.isArray(parsed) ? parsed : parsed.players; }
    else players = parsePlayerCSV(raw);
    const data = await admin(`/events/${encodeURIComponent(id)}/import`, { method: 'POST', body: JSON.stringify({ players, dryRun: true, mode }) });
    if (id !== selectedId || raw !== $('importText').value.trim() || mode !== ($('replaceRoster').checked ? 'replace' : 'merge')) return;
    preview = { players: data.players, mode, id }; $('commitImport').disabled = false; $('importPreview').hidden = false;
    $('previewSummary').textContent = `校验通过，共 ${data.count} 人。${mode === 'replace' ? '将替换现有名单。' : '将合并到现有名单，同 ID 玩家更新已填写的字段。'}${data.count > 50 ? '下方预览前 50 人。' : ''}`;
    $('previewRows').innerHTML = data.players.slice(0, 50).map(p => `<tr><td>${esc(p.name)}</td><td>${esc(p.team || '未分队')}</td><td>${p.score === undefined ? '保留原分 / 新选手 0' : fmt(p.score)}</td><td>${p.avatar === 'black' ? '纯黑' : '自动 / 保留'}</td></tr>`).join('');
  } catch (error) { $('importError').textContent = error.message; $('importError').hidden = false; throw error; }
});
$('commitImport').onclick = () => busy($('commitImport'), async () => {
  const batch = preview; if (!batch || batch.id !== selectedId) return;
  if (batch.mode === 'replace' && !await confirmAction('覆盖参赛名单', `本场联赛名单将替换为 ${batch.players.length} 人，未列出的选手与积分将被移除。确认继续？`)) return;
  const result = await admin(`/events/${encodeURIComponent(batch.id)}/import`, { method: 'POST', body: JSON.stringify({ players: batch.players, mode: batch.mode }) });
  resetImport(); $('importText').value = ''; $('importFile').value = ''; await loadEvents(batch.id); toast(`导入完成：新增 ${result.created} 人，更新 ${result.matched} 人，移除 ${result.removed} 人`);
}).finally(() => { $('commitImport').disabled = !preview; });
$('copyExample').onclick = () => busy($('copyExample'), async () => { await navigator.clipboard.writeText($('ingestExample').textContent); toast('请求示例已复制'); });
function renderGameSettings() {
  if (gamePreviewUrl) { URL.revokeObjectURL(gamePreviewUrl); gamePreviewUrl = null; }
  const games = catalogGames(detail.event.tournament), game = games.find(g => g.id === selectedGameConfig) || games[0];
  selectedGameConfig = game.id;
  $('gameSettingsContent').innerHTML = `<div class="game-settings-grid"><div class="game-settings-preview"><label class="field">选择游戏<select id="gameSettingsSelect">${games.map(g => `<option value="${g.id}" ${g.id === game.id ? 'selected' : ''}>${esc(g.name)}${g.id === FINAL.id ? '（决赛）' : ''}</option>`).join('')}</select></label><div class="game-logo-preview"><img id="gameLogoPreview" src="${esc(game.logo)}" alt="${esc(game.name)}" referrerpolicy="no-referrer"></div><span class="muted">${game.id === FINAL.id ? '决赛项目' : '常规小游戏'}</span></div><form id="gameSettingsForm"><div class="form-grid"><label class="field">游戏名称<input name="name" value="${esc(game.name)}" maxlength="80" required></label><label class="field">上报 gameId<input name="gameId" value="${esc(game.gameId)}" pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,63}" maxlength="64" required spellcheck="false"></label><label class="field wide">Logo 图片地址<input name="logo" value="${esc(game.logo)}" maxlength="500" required spellcheck="false"></label><label class="field wide">或上传新 logo<input id="gameLogoFile" type="file" accept="image/png,image/jpeg,image/webp"><small class="muted">PNG / JPEG / WebP，最大 1 MB</small></label></div><div class="form-actions"><button class="button primary" type="submit">保存游戏配置</button></div></form></div><h3 class="section-space">对应接口示例</h3><p class="inline-note">使用已保存的 gameId；复制后填写实际比分或投票轮次。</p><pre class="api-snippet" id="gameApiExample"></pre><button class="button" id="copyGameApi">复制接口示例</button>`;
  $('gameSettingsSelect').onchange = e => { selectedGameConfig = e.target.value; renderGameSettings(); };
  const form = $('gameSettingsForm');
  const preview = () => {
    const value = form.elements.logo.value;
    if (/^https:\/\//.test(value) || /^\/(assets\/games|api\/v1\/game-logos)\//.test(value)) $('gameLogoPreview').src = value;
  };
  $('gameLogoPreview').onerror = () => { $('gameLogoPreview').onerror = null; $('gameLogoPreview').src = gameIcon(game.id); };
  form.elements.logo.onchange = preview;
  $('gameLogoFile').onchange = e => {
    const file = e.target.files[0]; form.elements.logo.disabled = !!file;
    if (gamePreviewUrl) URL.revokeObjectURL(gamePreviewUrl);
    if (!file) { preview(); return; }
    if (file.size > 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { toast('请选择 1 MB 以内的 PNG、JPEG 或 WebP 图片', true); e.target.value = ''; form.elements.logo.disabled = false; return; }
    gamePreviewUrl = URL.createObjectURL(file); $('gameLogoPreview').src = gamePreviewUrl;
  };
  form.onsubmit = e => {
    e.preventDefault();
    const id = selectedId, gameId = game.id, body = Object.fromEntries(new FormData(form)), file = $('gameLogoFile').files[0];
    busy(e.submitter || form.querySelector('button'), async () => {
      if (file) body.logoData = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('图片读取失败')); reader.readAsDataURL(file); });
      await admin(`/events/${encodeURIComponent(id)}/games/${gameId}`, { method: 'PATCH', body: JSON.stringify(body) });
      if (selectedId === id) await loadEvents(id); toast('游戏配置已保存');
    });
  };
  const requestExample = (route, body) => `POST ${location.origin}/api/v1${route}\nAuthorization: Bearer <SRC_API_KEY>\nContent-Type: application/json\n\n${JSON.stringify(body, null, 2)}`;
  const eventId = detail.event.id;
  $('gameApiExample').textContent = game.id === FINAL.id
    ? requestExample('/final/start', { eventId, gameId: game.gameId }) + '\n\n' + requestExample('/final/goal', { eventId, gameId: game.gameId, team: detail.event.tournament.final.teams[0] || '决赛队伍名称', goalId: 'unique-goal-001' })
    : requestExample('/vote/result', { eventId, round: Math.min(8, detail.event.tournament.voting?.round || detail.event.tournament.rounds.length + 1), gameId: game.gameId, logo: game.logo, multiplier: 1 }) + '\n\n' + requestExample('/ingest', { eventId, gameId: game.gameId, mode: 'set', players: [{ id: detail.players[0]?.id || 'player_id', score: 100 }], teams: [{ name: detail.players[0]?.team || '红色杀手兔', rawScore: 303 }] }) + '\n\n' + requestExample('/round/complete', { eventId, gameId: game.gameId, restSeconds: detail.event.tournament.rounds.at(-1)?.number === 4 ? 300 : 60 });
  $('copyGameApi').onclick = () => busy($('copyGameApi'), async () => { await navigator.clipboard.writeText($('gameApiExample').textContent); toast('游戏接口示例已复制'); });
}
function appendTeamScoreForm(host, tournament, round) {
  const names = [...new Set(detail.players.map(p => p.team))];
  if (!names.length) return;
  const form = document.createElement('form');
  form.className = 'panel';
  form.innerHTML = `<h3>${round ? `第 ${round.number} 局队伍成绩 · ×${round.multiplier}` : '往届队伍最终积分'}</h3><p class="inline-note">${round ? '填写游戏实际的队伍原始分。结算分留空时按整队原始分乘倍率并取整；特殊结算可填写已含倍率的结算分。' : '填写各队已包含倍率的最终总分，不会从个人积分自动推算。'}</p><div class="score-grid">${names.map((name, i) => `<label>${esc(name)}${round ? ` 原始分<input name="raw-${i}" type="number" min="0" max="1000000000" step="1" required value="${round.teamScores?.[name]?.rawScore ?? ''}">` : ''}<span>${round ? '结算分（可选）' : '队伍最终分'}</span><input name="score-${i}" type="number" min="0" max="1000000000000" step="1" ${round ? '' : 'required'} value="${round ? (round.teamScores?.[name]?.source === 'reported' ? round.teamScores[name].score : '') : (tournament.archivedTeamScores?.[name] ?? '')}"></label>`).join('')}</div>${!round && tournament.personalScoresNeedReview ? '<label><input type="checkbox" name="confirmPersonalRaw"> 我已核对并修正所有选手为未乘倍率的个人分</label>' : ''}<div class="form-actions"><button type="submit" class="button">保存队伍成绩</button></div>`;
  host.append(form);
  form.onsubmit = event => {
    event.preventDefault();
    const values = new FormData(form), id = selectedId;
    const teams = names.map((name, i) => ({ name, ...(round ? { rawScore: Number(values.get(`raw-${i}`)) } : {}), ...(values.get(`score-${i}`) !== '' ? { score: Number(values.get(`score-${i}`)) } : {}) }));
    const action = round ? { type: round.completedAt ? 'review-team-scores' : 'score', gameId: round.gameId, teams } : { type: 'archive-scores', teams, confirmPersonalRaw: values.has('confirmPersonalRaw') };
    busy(event.submitter, async () => { await admin(`/events/${encodeURIComponent(id)}/tournament`, { method: 'POST', body: JSON.stringify(action) }); await loadEvents(id); toast('队伍成绩已保存'); });
  };
}

function renderControl() {
  const t = detail.event.tournament, host = $('controlContent');
  if (t.manualResult) {
    host.innerHTML = `<div class="pill">赛事已结束 · 手动确认</div><div class="notice success">${t.final.winner ? `冠军：${esc(t.final.winner)}` : '冠军待确认'}</div><p class="inline-note">本届名单和积分已保留，手动结果已锁定。可使用上方“修改冠军”修正最终结果。</p>`;
    if (t.phase === 'archived' && !detail.event.mcSync) appendTeamScoreForm(host, t, null);
    return;
  }
  if (detail.event.mcSync) {
    const sync=detail.event.mcSync;
    host.innerHTML='<h3>MC 服务器同步</h3><p class="inline-note">比赛状态、计时、个人分和队伍分由游戏服务器提供。</p><p id="mcBindingSummary">服务器：'+esc(sync.serverId)+' · 比赛标识：'+esc(sync.runId)+' · 版本：'+sync.sequence+'</p><p id="mcLastSync">最近同步：'+(sync.receivedAt?new Date(sync.receivedAt).toLocaleString():'等待首个快照')+'</p>';
    const applied=sync.rosterSync;
    const stale=sync.receivedAt&&Date.now()-sync.receivedAt>10000;
    host.insertAdjacentHTML('beforeend','<div class="notice" id="mcRosterStatus">'+(stale?'连接暂时中断；以下是上次分队回执。 ': '')+(applied?.applied?'MC 已同步本届分队：'+applied.players+' 人（在线 '+applied.online+' 人，离线 '+(applied.players-applied.online)+' 人）':sync.receivedAt?'当前插件未回报自动分队状态，请更新至 3.2 插件。':'等待插件连接并应用 Live 分队。')+'</div><p class="inline-note">首次连接会导入 Live 名单。连接后，在 MC 执行 /team、/hc team、/team random 或 leave 命令，当前参赛名单和队伍会自动同步到 Live。白队为旁观队，不进入参赛榜；移出选手会保留已结算的游戏记录。每队最多 '+teamSize(t)+' 人。</p><button class="button" id="showMcConfig">生成连接配置</button><div id="mcConfigPanel" hidden><p class="inline-note">支持 HTTP 裸 IP 和 HTTPS。跨服务器连接时，url 必须填写 MC 能访问的 Live 地址及端口。复制后替换插件 config.yml 中整个 websync 段，保存并重启 MC。配置包含上报密钥，请仅交给服务器管理员。</p><textarea class="code-input" id="mcConfigYaml" rows="9" readonly aria-label="MC 插件连接配置"></textarea><button class="button" id="copyMcConfig">复制配置</button></div>');
    $('showMcConfig').onclick=()=>busy($('showMcConfig'),async()=>{const id=selectedId,data=await admin('/events/'+encodeURIComponent(id)+'/mc-config');if(selectedId!==id)return;$('mcConfigYaml').value=data.yaml;$('mcConfigPanel').hidden=false;});
    $('copyMcConfig').onclick=async()=>{try{await navigator.clipboard.writeText($('mcConfigYaml').value);toast('连接配置已复制');}catch{$('mcConfigYaml').focus();$('mcConfigYaml').select();toast('配置已选中，请按 Ctrl+C 复制');}};
    return;
  }
  if (t.phase === 'archived') {
    host.innerHTML = '<div class="pill">已结束 · 往届联赛</div><p class="inline-note">参赛选手的最终分必须是不含倍率的个人分。队伍最终分在下方单独录入，包含各局倍率。</p>';
    if (t.personalScoresNeedReview) host.insertAdjacentHTML('beforeend', '<p class="notice">旧版个人积分口径待核对，请修正后确认。</p>');
    appendTeamScoreForm(host, t, null);
    return;
  }
  host.innerHTML = `<div class="button-row"><span class="pill yellow">${t.pause ? '游戏已暂停' : esc(PHASES[t.phase])}</span><span class="muted">${t.rounds.filter(r => r.completedAt).length} / 8 场已完成</span><button class="button" id="refreshControl">刷新状态</button></div>`;
  $('refreshControl').onclick = () => busy($('refreshControl'), () => loadEvents());
  for (const round of t.rounds) if (round.completedAt && [...new Set(detail.players.map(p => p.team))].some(name => !Object.hasOwn(round.teamScores || {}, name))) appendTeamScoreForm(host, t, round);
  const command = async action => { const id = selectedId; await admin(`/events/${encodeURIComponent(id)}/tournament`, { method: 'POST', body: JSON.stringify(action) }); await loadEvents(id); toast('比赛状态已更新'); };
  const submit = (id, action) => { $(id).onsubmit = e => { e.preventDefault(); busy(e.submitter || e.target.querySelector('button'), () => command(action(new FormData(e.target)))); }; };
  const actionButton = (id, action) => { $(id).onclick = () => busy($(id), () => command(action)); };
  if (t.pause) {
    const timer = t.phase === 'voting' ? t.voting : t.phase === 'final' ? t.final : t.rest;
    host.insertAdjacentHTML('beforeend', `<div class="pause-control"><h3>游戏已暂停</h3><p>${esc(t.pause.reason || '等待服务器恢复比赛')}</p>${timer?.endsAt ? `<h2 id="adminCountdown" data-ends="${timer.endsAt}"></h2><p class="muted">倒计时已冻结</p>` : ''}<button id="resumeMatch" class="button primary">同步恢复状态</button></div>`);
    actionButton('resumeMatch', { type: 'resume', pauseId: t.pause.id });
    return;
  }
  if (!['setup', 'finished'].includes(t.phase)) {
    host.insertAdjacentHTML('beforeend', '<form id="pauseMatchForm" class="pause-control"><label class="field">暂停原因（可选）<input name="reason" maxlength="200" placeholder="例如：等待选手重新连接"></label><div class="button-row"><button class="button" type="submit">同步暂停状态</button></div><p class="inline-note">用于手动同步服务器状态；游戏服务器也可调用暂停、恢复接口。</p></form>');
    submit('pauseMatchForm', values => ({ type: 'pause', pauseId: requestId(), reason: values.get('reason') }));
  }
  if (t.rest && ['between', 'qualification', 'final-ready'].includes(t.phase)) host.insertAdjacentHTML('beforeend', `<div><h3>${t.rest.afterRound === 4 ? '中场休息 · 5 分钟' : t.rest.afterRound === 8 ? '决赛前休息' : '局间休息'}</h3><h2 id="adminRestCountdown" data-ends="${t.rest.endsAt}"></h2><p class="inline-note">休息结束后可开启下一阶段。</p></div>`);
  if (t.phase === 'setup') {
    host.insertAdjacentHTML('beforeend','<form id="mcBindForm" class="pause-control"><h3>连接 MC 服务器</h3><p class="inline-note">先确定本届选手与标准颜色队伍。缺少 UUID 的选手会按 MC 名字自动查询，全部成功后再绑定。绑定后，此赛事的分数与状态由 MC 同步；重赛请新建赛事。</p><label class="field">服务器标识<input name="serverId" value="mc-main" pattern="[A-Za-z0-9_-]{1,80}" required></label><label class="field">本次比赛标识<input name="runId" value="'+requestId()+'" pattern="[A-Za-z0-9_-]{1,80}" required></label><button class="button" type="submit">绑定 MC 同步</button></form>');
    $('mcBindForm').onsubmit=e=>{e.preventDefault();const id=selectedId,v=new FormData(e.target),button=e.submitter||e.target.querySelector('button[type=submit]');busy(button,async()=>{const label=button.textContent;button.textContent='正在查询 UUID 并绑定…';try{await admin('/events/'+encodeURIComponent(id)+'/mc-sync',{method:'POST',body:JSON.stringify({serverId:v.get('serverId'),runId:v.get('runId')})});if(selectedId===id)await loadEvents(id);toast('UUID 校验完成，MC 同步已绑定');}finally{button.textContent=label;}});};
  }
  if (['setup', 'between'].includes(t.phase)) {
    host.insertAdjacentHTML('beforeend', `<form id="voteStartForm"><label class="field">投票倒计时（秒）<input name="durationSeconds" type="number" value="60" min="1" max="3600" required></label><div class="form-actions"><button id="voteStartButton" class="button primary" type="submit" ${detail.players.length === 0 || t.rest?.endsAt > Date.now() ? 'disabled' : ''}>开启第 ${t.rounds.length + 1} 轮投票</button></div></form><p class="inline-note">也可由游戏端调用 /api/v1/vote/start 同步倒计时。开赛需完整导入本届选手。</p>`);
    submit('voteStartForm', values => ({ type: 'open-vote', round: t.rounds.length + 1, durationSeconds: Number(values.get('durationSeconds')) }));
  } else if (t.phase === 'voting') {
    host.insertAdjacentHTML('beforeend', `<h2 id="adminCountdown" data-ends="${t.voting.endsAt}"></h2><p class="muted">游戏端在投票结束后推送游戏与 logo；网站不计算票数。</p><form id="voteResultForm"><div class="form-grid"><label class="field">选中游戏<select name="gameId" id="resultGame">${availableGames(t).map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></label><label class="field">本局倍率<select name="multiplier">${[1, 1.5, 2, 2.5, 3].map(n => `<option>${n}</option>`).join('')}</select></label><label class="field wide">游戏 logo<input name="logo" id="resultLogo" required value="${esc(availableGames(t)[0].logo)}" maxlength="500"></label></div><div class="form-actions"><button class="button primary" type="submit">推送投票结果</button></div></form>`);
    $('resultGame').onchange = () => { $('resultLogo').value = gameById($('resultGame').value, t).logo; };
    submit('voteResultForm', values => ({ type: 'close-vote', round: t.voting.round, gameId: values.get('gameId'), logo: values.get('logo'), multiplier: Number(values.get('multiplier')) }));
  } else if (t.phase === 'playing') {
    const round = t.rounds.at(-1);
    host.insertAdjacentHTML('beforeend', `<h3>第 ${round.number} 局 · ${esc(gameById(round.gameId, t).name)} · ×${round.multiplier}</h3><p class="inline-note">填写当前名单中全部 ${detail.players.length} 人的原始成绩，零分也需提交。个人和队伍成绩均完整后可结算本局。</p><form id="roundScoreForm"><div class="score-grid">${detail.players.map(p => `<label><span title="${esc(p.team)}">${esc(p.name)}</span><input name="${esc(p.id)}" type="number" min="0" max="10000000" step="1" required value="${round.scores[p.id] ?? ''}" aria-label="${esc(p.name)} 的本局成绩"></label>`).join('')}</div><div class="form-actions"><button class="button" type="submit">保存单局成绩</button></div></form>`);
    submit('roundScoreForm', values => ({ type: 'score', gameId: round.gameId, players: [...values].map(([id, score]) => ({ id, score: Number(score) })) }));
    appendTeamScoreForm(host, t, round);
    host.insertAdjacentHTML('beforeend', `<form id="roundCompleteForm"><label class="field">本局结束后休息（秒）<input name="restSeconds" type="number" min="0" max="3600" step="1" required ${round.number === 4 ? 'value="300" disabled' : 'placeholder="填写服务器安排的秒数"'}></label><p class="inline-note">${round.number === 4 ? '第四局结束后固定休息 5 分钟。' : '普通休息时长由服务器指定，0 表示直接等待下一阶段。'}</p><div class="form-actions"><button class="button primary" type="submit">结算本局并开始休息 →</button></div></form>`);
    submit('roundCompleteForm', values => ({ type: 'complete-round', gameId: round.gameId, restSeconds: round.number === 4 ? 300 : Number(values.get('restSeconds')) }));
  } else if (t.phase === 'qualification') {
    const tied = scoreboard(t, detail.players).teams, needs = needsTiebreak(t, detail.players);
    host.insertAdjacentHTML('beforeend', `<form id="qualifyForm"><p>八场小游戏已完成，确认总积分前两名进入决赛。</p>${needs ? `<label class="field">晋级线同分队伍：按加赛结果从高到低排列，每行一队<textarea name="tieOrder" required>${esc(tied.filter(x => x.score === tied[1].score).map(x => x.name).join('\n'))}</textarea></label><p class="inline-note">请核对裁判的加赛结果后提交。</p>` : ''}<div class="form-actions"><button class="button primary" type="submit">确认决赛名单</button></div></form>`);
    submit('qualifyForm', values => ({ type: 'qualify', ...(needs ? { tieOrder: values.get('tieOrder').split('\n').map(s => s.trim()).filter(Boolean) } : {}) }));
  } else {
    host.insertAdjacentHTML('beforeend', `<h3>${esc(gameById(FINAL.id, t).name)}</h3><p>${t.final.teams.map(name => `${esc(name)} <strong>${t.final.goals[name]}</strong>`).join(' ： ')}</p><h2 id="adminCountdown" data-ends="${t.final.endsAt || ''}">${t.phase === 'overtime' ? '加时 · 下一球制胜' : ''}</h2><p class="inline-note">5 分钟结束时进球多者夺冠，平局进入下一球制胜的加时。</p>`);
    if (t.phase === 'final-ready') { host.insertAdjacentHTML('beforeend', `<button class="button primary" id="startFinal" ${t.rest?.endsAt > Date.now() ? 'disabled' : ''}>开始 5 分钟决赛</button>`); actionButton('startFinal', { type: 'start-final' }); }
    if (['final', 'overtime'].includes(t.phase)) t.final.teams.forEach((team, i) => { host.insertAdjacentHTML('beforeend', `<button class="button" id="goal${i}">${esc(team)} +1 球</button>`); $('goal' + i).onclick = () => busy($('goal' + i), () => command({ type: 'final-goal', team, goalId: requestId() })); });
    if (t.final.winner) host.insertAdjacentHTML('beforeend', `<div class="notice success">冠军：${esc(t.final.winner)}</div>`);
  }
}
setInterval(() => {
  const t = detail?.event.tournament; if (!t) return;
  const now = t.pause?.startedAt ?? Date.now();
  for (const id of ['adminCountdown', 'adminRestCountdown']) {
    const clock = $(id); if (!clock?.dataset.ends) continue;
    const seconds = Math.max(0, Math.ceil((Number(clock.dataset.ends) - now) / 1000));
    clock.textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}${!seconds && t.phase === 'voting' ? ' · 等待结果推送' : ''}`;
  }
  if ($('voteStartButton') && !$('voteStartButton').dataset.busy) $('voteStartButton').disabled = detail.players.length === 0 || t.rest?.endsAt > now;
  if ($('startFinal') && !$('startFinal').dataset.busy) $('startFinal').disabled = t.rest?.endsAt > now;
}, 250);
let pollingControl = false;
setInterval(async () => {
  if (pollingControl || !key || !detail || currentTab !== 'control' || $('workspace').hidden) return;
  pollingControl = true;
  const id = selectedId, token = loadToken;
  try {
    const fresh = await admin(`/events/${encodeURIComponent(id)}`);
    if (id !== selectedId || token !== loadToken || !detail) return;
    const old = detail.event.tournament, next = fresh.event.tournament;
    if(fresh.event.mcSync){
      const current=$('mcRosterStatus'),sync=fresh.event.mcSync,applied=sync.rosterSync,stale=sync.receivedAt&&Date.now()-sync.receivedAt>10000;
      if($('mcBindingSummary'))$('mcBindingSummary').textContent='服务器：'+sync.serverId+' · 比赛标识：'+sync.runId+' · 版本：'+sync.sequence;
      if($('mcLastSync'))$('mcLastSync').textContent='最近同步：'+(sync.receivedAt?new Date(sync.receivedAt).toLocaleString():'等待首个快照');
      detail.event.mcSync=sync;
      if(current)current.textContent=(stale?'连接暂时中断；以下是上次分队回执。 ':'')+(applied?.applied?'MC 已同步本届分队：'+applied.players+' 人（在线 '+applied.online+' 人，离线 '+(applied.players-applied.online)+' 人）':sync.receivedAt?'当前插件未回报自动分队状态，请更新至 3.2 插件。':'等待插件连接并应用 Live 分队。');
    }
    if (old.phase !== next.phase || JSON.stringify(old.manualResult) !== JSON.stringify(next.manualResult) || old.final.winner !== next.final.winner || JSON.stringify(old.pause) !== JSON.stringify(next.pause) || JSON.stringify(old.rest) !== JSON.stringify(next.rest) || JSON.stringify(old.final.goals) !== JSON.stringify(next.final.goals)) { detail = fresh; renderDetail(); }
  } catch {   }
  finally { pollingControl = false; }
}, 2500);
document.querySelectorAll('dialog').forEach(setupDialog);
window.addEventListener('focus', () => void refreshAdminAccountTools());
window.addEventListener('src-account-change', () => void refreshAdminAccountTools());
setInterval(() => {if (key && document.visibilityState === 'visible') void refreshAdminAccountTools();},15000);
enter().catch(error => { logout(); if(error.status!==401){$('loginError').hidden=false;$('loginError').textContent=error.message;} });


function renderLinkedRoster(){
 let panel=$('linkedRoster');if(!panel){panel=document.createElement('section');panel.id='linkedRoster';panel.className='panel section-space';$('playersTab').prepend(panel);}
 const event=detail.event,link=event.siteLink,locked=!!event.mcSync||event.tournament.phase!=='setup',automatic=link?.rosterMode==='registration';
 for(const id of ['importFile','importText','replaceRoster','previewImport'])$(id).disabled=automatic||!!event.mcSync;if(automatic||event.mcSync)resetImport();
 panel.innerHTML=`<h3>参赛名单来源</h3><p>${link?'本届名称和时间与主站、报名站自动同步，可在联赛设置中修改。':'本届正在自动关联三站赛事。'} 支持 1–${participantLimit(event.tournament)} 人，不需要满员才能记录。</p>${link?`<label class="field">名单方式<select id="rosterSource" ${locked?'disabled':''}><option value="registration" ${automatic?'selected':''}>自动读取报名站已确认参赛的正式成员</option><option value="manual" ${!automatic?'selected':''}>手动填写 / 导入名单</option></select></label><p>${link.rosterAt?'最近名单更新：'+esc(new Date(link.rosterAt).toLocaleString()):'尚未同步名单'}</p><p role="status">${esc(link.rosterError||'')}</p><button class="button" id="refreshLinkedRoster">立即同步</button>`:''}${locked?'<p>绑定 MC 后，请在游戏服务器使用分队和 leave 命令修改名单，Live 会自动同步；网站后台的直接编辑保持锁定。</p>':!automatic?`<details><summary>手动添加一位选手</summary><form id="addSinglePlayer"><label class="field">MC 名字<input name="name" required pattern="[A-Za-z0-9_]{3,16}" maxlength="16"></label><label class="field">Java UUID（可留空，自动按 MC 名字查询）<input name="id" placeholder="通常不需要填写" maxlength="36"></label><label class="field">队伍<select name="team">${TEAMS.map(t=>`<option>${esc(t.name)}</option>`).join('')}</select></label><button class="button primary" type="submit">添加选手</button></form></details>`:'<p>替补和未确认邀请的玩家不会进入参赛榜；切换为手动后可自行添加和编辑。</p>'}`;
 registrationImportPanel({host:panel,event,locked,admin,busy,confirmAction,loadEvents,isCurrent:id=>selectedId===id});
 $('rosterSource')?.addEventListener('change',event=>{const mode=event.target.value;busy(event.target,async()=>{if(mode==='registration'&&!await confirmAction('切换自动名单','这会用报名站已确认参赛的名单替换当前名单。确认切换？')){renderLinkedRoster();return;}await admin(`/events/${encodeURIComponent(selectedId)}/roster-source`,{method:'POST',body:JSON.stringify({mode,confirm:true})});await loadEvents();});});
 $('refreshLinkedRoster')?.addEventListener('click',event=>busy(event.target,async()=>{await admin('/site-sync',{method:'POST',body:'{}'});await loadEvents();}));
 $('addSinglePlayer')?.addEventListener('submit',event=>{
  event.preventDefault();const id=selectedId,values=Object.fromEntries(new FormData(event.target)),button=event.submitter||event.target.querySelector('button[type=submit]');values.name=values.name.trim();values.id=values.id.trim();
  busy(button,async()=>{const label=button.textContent;try{
    if(!values.id){button.textContent='正在查询 UUID…';const data=await admin('/player-profile',{method:'POST',body:JSON.stringify({name:values.name})});values.id=data.player.id;values.name=data.player.name;}
    if(selectedId!==id)return;button.textContent='正在添加…';await admin('/events/'+encodeURIComponent(id)+'/import',{method:'POST',body:JSON.stringify({mode:'merge',players:[{...values,score:0}]})});await loadEvents(id);toast('选手已添加，UUID 已填写');
  }finally{button.textContent=label;}});
 });
}
