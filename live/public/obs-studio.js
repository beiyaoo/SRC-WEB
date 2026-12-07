import { parseOverlayOptions } from './obs-model.js';
import { buildSceneCollection } from './obs-collection.js';
import { guardObsPage } from './obs-auth.js';

await guardObsPage();

const $ = id => document.getElementById(id);
const scenes = {
  starting: { title: '开播等待', caption: '赛事开始前的完整等待画面', help: '在 OBS 新建「开播等待」场景，添加浏览器源，宽度 1920、高度 1080。', transparent: false },
  live: { title: '比赛中', caption: '棋盘格区域透明，供游戏或摄像头画面透出', help: '将此浏览器源放在游戏、摄像头或采集卡来源上方。宽度 1920、高度 1080，保留 OBS 默认透明背景 CSS。', transparent: true },
  break: { title: '暂离休息', caption: '完整暂离画面，仍保持实时赛况同步', help: '在 OBS 新建「暂离休息」场景，添加此浏览器源，宽度 1920、高度 1080。休息结束后手动切回比赛场景。', transparent: false },
  ending: { title: '直播结束', caption: '完整结束画面，展示赛事最终状态', help: '在 OBS 新建「直播结束」场景，添加此浏览器源，宽度 1920、高度 1080。画面会显示公开的赛事结果。', transparent: false },
};
const initial = new URLSearchParams(location.search);
let scene = Object.hasOwn(scenes, initial.get('scene')) ? initial.get('scene') : 'starting';
const eventSelect = $('studioEvent');
const initialEvent = parseOverlayOptions(location.search).eventId;
if (initialEvent) eventSelect.add(new Option('指定赛事 · 正在读取…', initialEvent, true, true));

const sceneFrame = $('studioScenePreview');
const transitionFrame = $('studioTransitionPreview');
const sourceInput = $('studioSceneUrl');
let currentSource = '', request, replayTimer, stopped = false;
const blobUrls = new Set();

function setStatus(id, text, state = '') {
  $(id).textContent = text;
  $(id).dataset.state = state;
}

function fitFrame(frame, stage) {
  const width = stage.clientWidth, height = stage.clientHeight;
  if (!width || !height) return;
  const scale = Math.min(width / 1920, height / 1080);
  frame.style.transform = `translate(${(width - 1920 * scale) / 2}px,${(height - 1080 * scale) / 2}px) scale(${scale})`;
}
const resize = new ResizeObserver(() => {
  fitFrame(sceneFrame, $('studioPreviewStage'));
  fitFrame(transitionFrame, $('studioTransitionStage'));
});
resize.observe($('studioPreviewStage'));
resize.observe($('studioTransitionStage'));

function sourceUrl() {
  const url = new URL('/obs/scenes', location.origin);
  url.searchParams.set('scene', scene);
  if (eventSelect.value) url.searchParams.set('event', eventSelect.value);
  return url;
}

function updateScene() {
  const selected = scenes[scene], url = sourceUrl();
  document.querySelectorAll('[data-scene]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.scene === scene)));
  $('scenePreviewTitle').textContent = selected.title;
  $('studioSceneCaption').textContent = selected.caption;
  $('studioSceneHelp').textContent = selected.help;
  $('sceneTransparency').textContent = selected.transparent ? '透明叠加层' : '完整背景';
  $('sceneTransparency').classList.toggle('is-transparent', selected.transparent);
  sourceInput.value = url.href;
  $('studioOpenScene').href = url.href;
  sceneFrame.title = `${selected.title}场景实时预览`;
  setStatus('studioCopyStatus', '复制地址，在 OBS 中添加「浏览器」来源。');
  if (currentSource !== url.href) {
    $('studioSceneLoading').hidden = false;
    sceneFrame.src = currentSource = url.href;
  }
  const settings = new URL(location.href);
  settings.search = url.search;
  history.replaceState(null, '', settings);
}

for (const button of document.querySelectorAll('[data-scene]')) button.addEventListener('click', () => {
  scene = button.dataset.scene;
  updateScene();
});
eventSelect.addEventListener('change', updateScene);
sceneFrame.addEventListener('load', () => { $('studioSceneLoading').hidden = true; fitFrame(sceneFrame, $('studioPreviewStage')); });
function transitionReady() {
  let ready = false;
  try { ready = !!transitionFrame.contentDocument?.getElementById('transitionCanvas'); } catch { /* Frame access can be disabled by the host. */ }
  $('studioReplayTransition').disabled = !ready;
  setStatus('studioReplayStatus', ready ? '头尾透明，中央完全遮挡时切换场景。' : '转场预览暂时不可用，可下载视频后在 OBS 中查看。');
  fitFrame(transitionFrame, $('studioTransitionStage'));
}
transitionFrame.addEventListener('load', transitionReady);
try { if (transitionFrame.contentDocument?.getElementById('transitionCanvas')) transitionReady(); } catch { /* Wait for the normal load event. */ }

$('studioCopyUrl').addEventListener('click', async () => {
  const address = sourceInput.value;
  try {
    if (!navigator.clipboard?.writeText) throw Error('Clipboard unavailable');
    await navigator.clipboard.writeText(address);
    if (address === sourceInput.value) setStatus('studioCopyStatus', '地址已复制，可以粘贴到 OBS。', 'success');
  } catch {
    sourceInput.focus(); sourceInput.select(); sourceInput.setSelectionRange(0, sourceInput.value.length);
    setStatus('studioCopyStatus', '已选中地址，请按 Ctrl+C 或长按复制。', 'error');
  }
});
sourceInput.addEventListener('click', () => sourceInput.select());

$('studioReplayTransition').addEventListener('click', () => {
  transitionFrame.contentWindow?.postMessage({ type: 'src:transition:play' }, location.origin);
  clearTimeout(replayTimer);
  setStatus('studioReplayStatus', '正在播放 · 1000 ms 时画布完全遮挡');
  replayTimer = setTimeout(() => setStatus('studioReplayStatus', '播放结束 · 可再次重播或下载到 OBS。'), 2100);
});

$('downloadSceneCollection').addEventListener('click', () => {
  try {
    const collection = buildSceneCollection(location.origin, eventSelect.value);
    const blob = new Blob([JSON.stringify(collection, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    blobUrls.add(url);
    const link = document.createElement('a');
    link.href = url; link.download = 'src-obs-scenes.json';
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => { URL.revokeObjectURL(url); blobUrls.delete(url); }, 10000);
    setStatus('studioDownloadStatus', '已导出当前网站地址与所选赛事的场景集合。在 OBS「场景集合 → 导入」中选择该 JSON。', 'success');
  } catch {
    setStatus('studioDownloadStatus', '场景集合暂时无法导出。仍可复制每个场景地址，手动添加浏览器源。', 'error');
  }
});

async function loadEvents() {
  request?.abort();
  const controller = new AbortController(); request = controller;
  const timeout = setTimeout(() => controller.abort(), 12000);
  $('studioReloadEvents').hidden = true;
  setStatus('studioEventStatus', '正在读取已发布赛事…');
  try {
    const response = await fetch('/api/v1/events', { cache: 'no-store', credentials: 'omit', signal: controller.signal });
    if (!response.ok) throw Error('Unable to load events');
    const result = await response.json();
    if (!Array.isArray(result.events)) throw Error('Invalid event list');
    if (controller !== request || stopped) return;
    const selected = eventSelect.value;
    eventSelect.replaceChildren(new Option('跟随当前主联赛', ''));
    for (const event of result.events) {
      if (typeof event.id !== 'string' || !event.id) continue;
      eventSelect.add(new Option(String(event.name || '未命名赛事'), event.id));
    }
    if (selected && !result.events.some(event => event.id === selected)) eventSelect.add(new Option('指定赛事 · 未发布或已移除', selected));
    eventSelect.value = selected;
    const active = result.events.find(event => event.id === result.activeEventId);
    setStatus('studioEventStatus', active ? `当前主联赛：${active.name || '未命名赛事'}` : '暂无主联赛。赛事公布后，场景会自动读取。');
  } catch {
    if (controller !== request || stopped) return;
    $('studioReloadEvents').hidden = false;
    setStatus('studioEventStatus', '赛事列表暂不可用，可重试；仍可复制场景地址。', 'error');
  } finally { clearTimeout(timeout); }
}
$('studioReloadEvents').addEventListener('click', loadEvents);
addEventListener('pagehide', () => {
  stopped = true; request?.abort(); clearTimeout(replayTimer); resize.disconnect();
  for (const url of blobUrls) URL.revokeObjectURL(url);
  blobUrls.clear();
});
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
addEventListener('src-obs-access-lost', () => {
  stopped = true; request?.abort(); clearTimeout(replayTimer); resize.disconnect();
  for (const url of blobUrls) URL.revokeObjectURL(url);
  blobUrls.clear();
});
updateScene();
loadEvents();
