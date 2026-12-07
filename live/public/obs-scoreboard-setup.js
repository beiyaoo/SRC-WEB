import { parseOverlayOptions } from './obs-model.js';
import { guardObsPage } from './obs-auth.js';

await guardObsPage();
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const views = ['round', 'teams', 'top10'];
let view = views.includes(query.get('view')) ? query.get('view') : 'teams';
const initialEvent = parseOverlayOptions(location.search).eventId;
if (initialEvent) $('boardEvent').add(new Option('指定赛事 · 正在读取…', initialEvent, true, true));
$('boardPosition').value = ['left', 'right', 'center'].includes(query.get('position')) ? query.get('position') : 'right';
$('boardControls').checked = query.get('controls') !== '0';
const frame = $('boardPreview'), stage = $('boardPreviewStage');
let frameObserver, request, currentUrl = '', previewMode = 'focus', stopped = false;
function status(text, state = '') { $('boardCopyStatus').textContent = text; $('boardCopyStatus').dataset.state = state; }
function fit() {
  const width = stage.clientWidth, height = stage.clientHeight;
  if (!width || !height) return;
  let scale = Math.min(width / 1920, height / 1080), x = (width - 1920 * scale) / 2, y = (height - 1080 * scale) / 2;
  if (previewMode === 'focus') {
    try {
      const rect = frame.contentDocument?.getElementById('scoreboardPanel')?.getBoundingClientRect();
      if (rect?.width && rect?.height) { scale = Math.min(width / (rect.width + 60), height / (rect.height + 60), 1.25); x = (width - rect.width * scale) / 2 - rect.left * scale; y = (height - rect.height * scale) / 2 - rect.top * scale; }
    } catch {}
  }
  frame.style.transform = `translate(${x}px,${y}px) scale(${scale})`;
}
function update() {
  document.querySelectorAll('[data-board-view]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.boardView === view)));
  const url = new URL('/obs/scoreboard', location.origin);
  url.searchParams.set('view', view); url.searchParams.set('position', $('boardPosition').value);
  url.searchParams.set('controls', $('boardControls').checked ? '1' : '0');
  if ($('boardEvent').value) url.searchParams.set('event', $('boardEvent').value);
  $('boardSourceUrl').value = url.href; $('boardOpen').href = url.href;
  status('复制此地址到 OBS 的「浏览器」来源。');
  const page = new URL(location.href); page.search = url.search; history.replaceState(null, '', page);
  if (url.href !== currentUrl) { $('boardPreviewLoading').hidden = false; frame.src = currentUrl = url.href; }
}
document.querySelectorAll('[data-board-view]').forEach(button => button.addEventListener('click', () => { view = button.dataset.boardView; update(); }));
$('boardForm').addEventListener('submit', event => event.preventDefault());
$('boardForm').addEventListener('change', update);
frame.addEventListener('load', () => {
  frameObserver?.disconnect(); $('boardPreviewLoading').hidden = true; frame.style.visibility = 'visible';
  try { const panel = frame.contentDocument?.getElementById('scoreboardPanel'); if (panel) { frameObserver = new ResizeObserver(fit); frameObserver.observe(panel); } } catch {}
  fit();
});
const stageObserver = new ResizeObserver(fit); stageObserver.observe(stage);
for (const [id, mode] of [['boardFocus', 'focus'], ['boardCanvas', 'canvas']]) $(id).addEventListener('click', () => {
  previewMode = mode; $('boardFocus').setAttribute('aria-pressed', String(mode === 'focus')); $('boardCanvas').setAttribute('aria-pressed', String(mode === 'canvas')); $('boardPreviewCaption').textContent = mode === 'focus' ? '近景仅用于预览' : '1920 × 1080 完整画布'; fit();
});
$('boardCopy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('boardSourceUrl').value); status('地址已复制，可以粘贴到 OBS。', 'success'); }
  catch { const input = $('boardSourceUrl'); input.focus(); input.select(); input.setSelectionRange(0, input.value.length); status('已选中地址，请按 Ctrl+C 或长按复制。', 'error'); }
});
$('boardSourceUrl').addEventListener('click', () => $('boardSourceUrl').select());
async function loadEvents() {
  request?.abort(); const controller = request = new AbortController(), timeout = setTimeout(() => controller.abort(), 12000);
  $('boardEventStatus').textContent = '正在读取赛事…'; $('boardReloadEvents').hidden = true;
  try {
    const response = await fetch('/api/v1/events', { cache: 'no-store', credentials: 'omit', signal: controller.signal });
    if (!response.ok) throw Error('Events unavailable'); const result = await response.json();
    if (!Array.isArray(result.events)) throw Error('Invalid events'); if (controller !== request || stopped) return;
    const selected = $('boardEvent').value; $('boardEvent').replaceChildren(new Option('跟随当前主联赛', ''));
    for (const event of result.events) if (typeof event.id === 'string' && event.id) $('boardEvent').add(new Option(String(event.name || '未命名赛事'), event.id));
    if (selected && !result.events.some(event => event.id === selected)) $('boardEvent').add(new Option('指定赛事 · 未发布或已移除', selected));
    $('boardEvent').value = selected;
    const active = result.events.find(event => event.id === result.activeEventId); $('boardEventStatus').textContent = active ? `当前主联赛：${active.name}` : '等待主联赛公布，计分板会自动读取。';
  } catch { if (controller === request && !stopped) { $('boardEventStatus').textContent = '赛事列表暂不可用，可重试。'; $('boardReloadEvents').hidden = false; } }
  finally { clearTimeout(timeout); }
}
$('boardReloadEvents').addEventListener('click', loadEvents);
addEventListener('pagehide', () => { stopped = true; request?.abort(); frameObserver?.disconnect(); stageObserver.disconnect(); });
addEventListener('src-obs-access-lost', () => { stopped = true; request?.abort(); frameObserver?.disconnect(); stageObserver.disconnect(); });
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
update(); loadEvents();
