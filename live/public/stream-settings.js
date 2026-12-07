import { api } from './common.js';

const $ = id => document.getElementById(id);
const form = $('streamSettingsForm'), eventSelect = $('streamSettingsEvent');
const currentInput = $('streamSettingsEventVisible'), futureInput = $('streamSettingsFutureVisible');
const params = new URLSearchParams(location.search);
let selectedId = params.get('event') || params.get('eventId') || '', events = [], state = null;
let generation = 0, loading = false, saving = false, auth = 'unknown', controller, registrationBase;
const uuidKey = value => typeof value === 'string' ? value.replaceAll('-', '').toLowerCase() : '';
const ended = event => event?.status === 'ended' || ['finished', 'archived'].includes(event?.tournament?.phase);
const statusName = event => ended(event) ? '已结束 · 只读' : event.status === 'live' ? '进行中' : '即将开始';
const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
registrationBase = new URL(local ? `${location.protocol}//${location.hostname}:5175/` : 'https://signup.mcsrc.cn/');

function updateLinks() {
  const returnPath = '/stream-settings' + (selectedId ? '?event=' + encodeURIComponent(selectedId) : '');
  const login = new URL('/login', registrationBase);
  login.searchParams.set('returnSite', 'live'); login.searchParams.set('next', returnPath);
  $('streamSettingsLoginLink').href = login.href;
  $('streamSettingsAccountLink').href = login.href;
  $('streamSettingsBack').href = selectedId ? '/?event=' + encodeURIComponent(selectedId) : '/';
}
async function resolveLinks() {
  try {
    const response = await fetch('/site-links.json', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!response.ok) return;
    const value = await response.json(), url = new URL((local ? value.local : value.public)?.registration);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
    registrationBase = url; updateLinks();
  } catch { /* The normal local/public account address remains available. */ }
}
function dirty() { return !!state && ((state.event?.editable && currentInput.checked !== state.eventVisible) || futureInput.checked !== state.futureVisible); }
function syncBusy() {
  currentInput.disabled = loading || saving || !state?.event?.editable;
  futureInput.disabled = loading || saving || !state;
  eventSelect.disabled = !events.length || auth === 'unauthenticated';
  $('saveStreamSettings').disabled = loading || saving || !dirty();
  $('saveStreamSettings').textContent = saving ? '正在保存…' : '保存展示设置';
  $('reloadStreamSettings').disabled = loading || saving;
  form.setAttribute('aria-busy', String(loading || saving));
}
function renderEvents() {
  eventSelect.replaceChildren();
  if (!events.length) {
    const option = document.createElement('option'); option.value = ''; option.textContent = '暂无已发布联赛'; eventSelect.append(option); return;
  }
  for (const event of events) {
    const option = document.createElement('option'); option.value = event.id;
    option.textContent = `${event.name} · ${statusName(event)}`; eventSelect.append(option);
  }
  eventSelect.value = selectedId;
}
function renderState(value) {
  state = value; auth = 'authenticated'; selectedId = value.event?.id || '';
  if (value.event && !events.some(event => event.id === value.event.id)) { events.push(value.event); renderEvents(); }
  eventSelect.value = selectedId;
  $('streamSettingsWorkspace').hidden = false; $('streamSettingsLogin').hidden = true;
  $('streamSettingsPlayerName').textContent = value.player.name;
  $('streamSettingsPlayerUuid').textContent = value.player.uuid;
  currentInput.checked = value.eventVisible; futureInput.checked = value.futureVisible;
  const event = value.event;
  $('streamSettingsEventHint').textContent = !event ? '暂无可编辑联赛，仍可管理未来赛事的默认展示。' : ended(event) ? '本届赛事已结束，展示设置只读；仍可管理未来赛事默认值。' : !event.inRoster ? '你不在本届参赛或已确认替补名单中，本届展示暂不可修改；未来默认仍可管理。' : '你已在本届参赛或已确认替补名单中，可保存本届的直播展示选择。';
  $('streamSettingsCurrentHelp').textContent = !event ? '暂无本届赛事。' : event.editable ? '只修改当前选中的联赛，单届明确设置优先。' : '当前联赛的本届展示设置只读。';
  const hint = $('streamSettingsAdminHint');
  hint.classList.toggle('is-blocked', !!event && !value.adminEventVisible);
  hint.textContent = !event ? '' : !value.adminEventVisible ? '管理员已关闭本届直播展示。你可以保存自己的选择，但无法覆盖管理员的关闭设置。' : !value.eventVisible ? '你已关闭本届直播展示。' : value.effectiveEventVisible ? '本届展示权限已允许，实际展示还需满足参赛/替补名单、直播链接和展示时段条件；指定游戏进行时会暂停观看，结束后恢复。' : '本届暂不满足展示权限条件。';
  updateLinks(); syncBusy();
}
function validate(value, id, playerUuid) {
  if (!value?.player || typeof value.player.uuid !== 'string' || typeof value.player.name !== 'string'
    || typeof value.futureVisible !== 'boolean' || typeof value.eventVisible !== 'boolean'
    || (id && value.event?.id !== id) || (playerUuid && uuidKey(value.player.uuid) !== playerUuid)) throw Error('返回的账号或联赛与当前选择不一致，请重新读取设置。');
  return value;
}
function clearPrivate() {
  generation++; controller?.abort(); state = null; loading = false; saving = false; auth = 'unauthenticated';
  $('streamSettingsWorkspace').hidden = true; $('streamSettingsLogin').hidden = false;
  $('streamSettingsLoading').hidden = true; $('streamSettingsStatus').hidden = true;
  $('streamSettingsPlayerName').textContent = ''; $('streamSettingsPlayerUuid').textContent = '';
  currentInput.checked = false; futureInput.checked = false; $('streamSettingsAdminHint').textContent = '';
  syncBusy(); updateLinks();
}
async function loadSettings(id = selectedId) {
  controller?.abort(); controller = new AbortController();
  const token = ++generation;
  selectedId = id; state = null; saving = false; loading = true;
  $('streamSettingsError').hidden = true; $('streamSettingsStatus').hidden = true;
  $('streamSettingsLoading').hidden = false; $('streamSettingsLoading').textContent = '正在读取你的展示设置…';
  currentInput.checked = false; futureInput.checked = false;
  syncBusy(); updateLinks();
  try {
    const value = validate(await api('/player/stream-visibility' + (id ? '?eventId=' + encodeURIComponent(id) : ''), { signal: controller.signal }), id);
    if (token !== generation) return;
    renderState(value);
  } catch (error) {
    if (token !== generation) return;
    if (error.status === 401) { clearPrivate(); return; }
    $('streamSettingsError').textContent = `读取失败：${error.message}。请重新读取设置。`; $('streamSettingsError').hidden = false;
  } finally {
    if (token === generation) { loading = false; $('streamSettingsLoading').hidden = true; syncBusy(); }
  }
}
async function loadPage() {
  const token = ++generation;
  loading = true; syncBusy();
  try {
    const list = await api('/events');
    if (token !== generation) return;
    events = (Array.isArray(list.events) ? list.events : []).filter(event => event && typeof event.id === 'string');
    events.sort((a, b) => Number(ended(a)) - Number(ended(b)) || Number(b.status === 'live') - Number(a.status === 'live'));
    const preferred = events.find(event => event.id === selectedId)
      || events.find(event => event.id === list.activeEventId && !ended(event))
      || events.find(event => !ended(event)) || events.find(event => event.id === list.activeEventId) || events[0];
    selectedId = preferred?.id || ''; renderEvents();
  } catch {
    if (token !== generation) return;
    // The authenticated endpoint can still provide future defaults if the list is unavailable.
    events = []; selectedId = ''; renderEvents();
  }
  if (token === generation) await loadSettings(selectedId);
}
eventSelect.addEventListener('change', () => {
  selectedId = eventSelect.value;
  const url = new URL(location.href); url.searchParams.delete('eventId');
  if (selectedId) url.searchParams.set('event', selectedId); else url.searchParams.delete('event');
  history.replaceState(null, '', url); void loadSettings(selectedId);
});
for (const input of [currentInput, futureInput]) input.addEventListener('change', () => {
  $('streamSettingsStatus').hidden = true; $('streamSettingsError').hidden = true; syncBusy();
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!state || loading || saving || !dirty()) return;
  const previous = state, token = generation, id = selectedId, playerUuid = uuidKey(state.player.uuid);
  const body = id ? { eventId: id } : {};
  if (state.event?.editable && currentInput.checked !== state.eventVisible) body.eventVisible = currentInput.checked;
  if (futureInput.checked !== state.futureVisible) body.futureVisible = futureInput.checked;
  saving = true; $('streamSettingsError').hidden = true; $('streamSettingsStatus').hidden = true; syncBusy();
  try {
    const value = validate(await api('/player/stream-visibility', { method: 'PATCH', body: JSON.stringify(body) }), id, playerUuid);
    if (token !== generation || id !== selectedId) return;
    renderState(value); $('streamSettingsStatus').textContent = '直播展示设置已保存。'; $('streamSettingsStatus').hidden = false;
  } catch (error) {
    if (token !== generation || id !== selectedId) return;
    if (error.status === 401) { clearPrivate(); return; }
    renderState(previous); $('streamSettingsError').textContent = `保存失败：${error.message}。已恢复原设置，请调整后重试。`; $('streamSettingsError').hidden = false;
  } finally { if (token === generation) { saving = false; syncBusy(); } }
});
$('reloadStreamSettings').addEventListener('click', () => void loadPage());
window.addEventListener('src-account-change', () => { clearPrivate(); $('streamSettingsLogin').hidden = true; void loadPage(); });
updateLinks(); void resolveLinks(); void loadPage();
