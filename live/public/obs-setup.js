import { parseOverlayOptions } from './obs-model.js';
import { guardObsPage } from './obs-auth.js';

await guardObsPage();

const byId = id => document.getElementById(id);
const controls = {
  event: byId('obsEvent'), mode: byId('obsMode'), theme: byId('obsTheme'),
  accent: byId('obsAccent'), opacity: byId('obsOpacity'), scale: byId('obsScale'),
  position: byId('obsPosition'), rows: byId('obsRows'),
};
const initial = parseOverlayOptions(location.search);
for (const [name, control] of Object.entries(controls)) {
  if (name !== 'event') control.value = initial[name];
}
if (initial.eventId) {
  const selected = new Option('指定赛事 · 正在读取…', initial.eventId, true, true);
  controls.event.add(selected);
}

const preview = byId('obsPreview');
const stage = byId('obsPreviewStage');
const sourceInput = byId('obsSourceUrl');
let previewMode = 'focus';
let previewTimer;
let frameObserver;
let currentSource = '';
let eventRequest;

function setCopyStatus(text, state = '') {
  const status = byId('obsCopyStatus');
  status.textContent = text;
  status.dataset.state = state;
}

function buildSource() {
  const url = new URL('/obs', location.origin);
  for (const [name, control] of Object.entries(controls)) {
    if (name === 'event' && !control.value) continue;
    url.searchParams.set(name, name === 'accent' ? control.value.slice(1) : control.value);
  }
  return url;
}

function fitPreview() {
  const width = stage.clientWidth, height = stage.clientHeight;
  if (!width || !height) return;
  let scale = Math.min(width / 1920, height / 1080);
  let x = (width - 1920 * scale) / 2, y = (height - 1080 * scale) / 2;
  if (previewMode === 'focus') {
    try {
      const rect = preview.contentDocument?.getElementById('overlay')?.getBoundingClientRect();
      if (rect?.width && rect?.height) {
        scale = Math.min(width / (rect.width + 64), height / (rect.height + 64), 1.15);
        x = (width - rect.width * scale) / 2 - rect.left * scale;
        y = (height - rect.height * scale) / 2 - rect.top * scale;
      }
    } catch { /* A blocked preview still leaves a usable source address. */ }
  }
  preview.style.transform = `translate(${x}px,${y}px) scale(${scale})`;
}

function updateSource({ immediate = false } = {}) {
  byId('obsAccentValue').textContent = controls.accent.value.toUpperCase();
  byId('obsOpacityValue').textContent = `${controls.opacity.value}%`;
  byId('obsScaleValue').textContent = `${controls.scale.value}%`;
  byId('rowsField').hidden = !['full', 'teams'].includes(controls.mode.value);
  const url = buildSource();
  const next = url.href;
  sourceInput.value = next;
  byId('openObsPreview').href = next;
  const settingsUrl = new URL(location.href);
  settingsUrl.search = url.search;
  history.replaceState(null, '', settingsUrl);
  setCopyStatus('复制此地址到 OBS 的「浏览器」来源。');
  clearTimeout(previewTimer);
  const apply = () => {
    if (currentSource === next) return;
    currentSource = next;
    preview.src = next;
  };
  if (immediate) apply();
  else previewTimer = setTimeout(apply, 160);
}

byId('obsSettings').addEventListener('submit', event => event.preventDefault());
byId('obsSettings').addEventListener('input', () => updateSource());
byId('obsSettings').addEventListener('change', () => updateSource({ immediate: true }));

byId('copyObsUrl').addEventListener('click', async () => {
  const address = sourceInput.value;
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(address);
    if (address === sourceInput.value) setCopyStatus('地址已复制，可以粘贴到 OBS。', 'success');
  } catch {
    sourceInput.focus();
    sourceInput.select();
    sourceInput.setSelectionRange(0, sourceInput.value.length);
    setCopyStatus('已选中地址，请按 Ctrl+C 或长按复制。', 'error');
  }
});
sourceInput.addEventListener('click', () => sourceInput.select());

function setPreviewMode(mode) {
  previewMode = mode;
  byId('previewFocus').setAttribute('aria-pressed', String(mode === 'focus'));
  byId('previewCanvas').setAttribute('aria-pressed', String(mode === 'canvas'));
  byId('obsPreviewCaption').textContent = mode === 'focus'
    ? '近景仅用于预览，不影响 OBS 中的位置'
    : '1920 × 1080 完整画布';
  fitPreview();
}
byId('previewFocus').addEventListener('click', () => setPreviewMode('focus'));
byId('previewCanvas').addEventListener('click', () => setPreviewMode('canvas'));
preview.addEventListener('load', () => {
  frameObserver?.disconnect();
  byId('obsPreviewLoading').hidden = true;
  preview.style.visibility = 'visible';
  try {
    const overlay = preview.contentDocument?.getElementById('overlay');
    if (overlay) {
      frameObserver = new ResizeObserver(fitPreview);
      frameObserver.observe(overlay);
    }
  } catch { /* The full canvas remains available if frame inspection is blocked. */ }
  fitPreview();
});
new ResizeObserver(fitPreview).observe(stage);

async function loadEvents() {
  eventRequest?.abort();
  const controller = new AbortController();
  eventRequest = controller;
  const timeout = setTimeout(() => controller.abort(), 12000);
  const status = byId('obsEventStatus'), reload = byId('reloadObsEvents');
  status.textContent = '正在读取已发布赛事…';
  reload.hidden = true;
  try {
    const response = await fetch('/api/v1/events', { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error('Unable to load events');
    const result = await response.json();
    if (!Array.isArray(result.events)) throw new Error('Invalid event list');
    if (controller !== eventRequest) return;
    const selectedId = controls.event.value;
    controls.event.replaceChildren(new Option('跟随当前主联赛', ''));
    for (const event of result.events) {
      if (typeof event.id !== 'string' || !event.id) continue;
      controls.event.add(new Option(String(event.name || '未命名赛事'), event.id));
    }
    if (selectedId && !result.events.some(event => event.id === selectedId)) {
      controls.event.add(new Option('指定赛事 · 未发布或已移除', selectedId));
    }
    controls.event.value = selectedId;
    const active = result.events.find(event => event.id === result.activeEventId);
    status.textContent = active
      ? `当前主联赛：${active.name || '未命名赛事'}`
      : '当前没有主联赛；发布并激活赛事后，叠加层会自动读取。';
  } catch {
    if (controller !== eventRequest) return;
    status.textContent = '赛事列表暂时无法读取，可重试。浏览器源地址仍可使用。';
    reload.hidden = false;
  } finally {
    clearTimeout(timeout);
  }
}
byId('reloadObsEvents').addEventListener('click', loadEvents);
window.addEventListener('pagehide', () => { clearTimeout(previewTimer); eventRequest?.abort(); frameObserver?.disconnect(); });
window.addEventListener('src-obs-access-lost', () => { clearTimeout(previewTimer); eventRequest?.abort(); frameObserver?.disconnect(); });
updateSource({ immediate: true });
loadEvents();
