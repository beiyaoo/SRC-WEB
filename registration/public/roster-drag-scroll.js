// Native drag events suppress normal wheel scrolling. Keep scrolling while a
// roster card is held near a visible container or viewport edge.
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
function edgeVelocity(y, top, bottom) {
  if (bottom <= top) return 0;
  const edge = Math.min(64, (bottom - top) / 3);
  if (y < top + edge) return -900 * clamp((top + edge - y) / edge, 0, 1);
  if (y > bottom - edge) return 900 * clamp((y - bottom + edge) / edge, 0, 1);
  return 0;
}
function topInset(doc, view) {
  const header = doc.querySelector('[data-admin-header]');
  if (!header) return 0;
  const bounds = header.getBoundingClientRect();
  return /^(fixed|sticky)$/.test(view.getComputedStyle(header).position) && bounds.top <= 0 && bounds.bottom > 0
    ? Math.min(bounds.bottom + 8, view.innerHeight / 3) : 0;
}
function visibleBounds(element, doc, view, inset) {
  const bounds = element.getBoundingClientRect();
  let top = Math.max(inset, bounds.top + element.clientTop), bottom = Math.min(view.innerHeight, bounds.top + element.clientTop + element.clientHeight);
  for (let parent = element.parentElement; parent && parent !== doc.body && parent !== doc.documentElement; parent = parent.parentElement) {
    if (!/^(auto|scroll|overlay|hidden|clip)$/.test(view.getComputedStyle(parent).overflowY)) continue;
    const outer = parent.getBoundingClientRect();
    top = Math.max(top, outer.top + parent.clientTop);
    bottom = Math.min(bottom, outer.top + parent.clientTop + parent.clientHeight);
  }
  return { top, bottom };
}
function scrollElement(element, velocity, elapsed) {
  const before = element.scrollTop, max = element.scrollHeight - element.clientHeight;
  if (!velocity || max <= 0) return false;
  const top = clamp(before + velocity * elapsed / 1000, 0, max);
  // The site enables smooth scrolling globally; per-frame smooth requests
  // repeatedly restart that animation and can prevent a held drag from moving.
  if (typeof element.scrollTo === 'function') element.scrollTo({ top, behavior: 'instant' });
  else element.scrollTop = top;
  return Math.abs(element.scrollTop - before) > .1;
}
export function scrollRosterDrag(root, point, elapsed = 16, { doc = root.ownerDocument, view = doc.defaultView } = {}) {
  if (!root.isConnected || !point || !Number.isFinite(point.x) || !Number.isFinite(point.y)
    || point.x < 0 || point.x > view.innerWidth || point.y < 0 || point.y > view.innerHeight) return false;
  const inset = topInset(doc, view), duration = clamp(elapsed, 1, 32);
  const hit = doc.elementFromPoint(point.x, point.y);
  // Only scroll an inner list under this board's own drag pointer. At the end
  // of an inner list, continue outward so the page can reach another team.
  if (hit && root.contains(hit)) {
    for (let element = hit; element && element !== doc.body && element !== doc.documentElement; element = element.parentElement) {
      if (!/^(auto|scroll|overlay)$/.test(view.getComputedStyle(element).overflowY) || element.scrollHeight <= element.clientHeight + 1) continue;
      const bounds = visibleBounds(element, doc, view, inset);
      if (scrollElement(element, edgeVelocity(point.y, bounds.top, bounds.bottom), duration)) return true;
    }
  }
  return scrollElement(doc.scrollingElement || doc.documentElement, edgeVelocity(point.y, inset, view.innerHeight), duration);
}

export function createRosterDragScroll(root, { onStop = () => {}, doc = root.ownerDocument, view = doc.defaultView } = {}) {
  let active = false, pointer = null, frame = null, previous = null, observer = null;
  const update = event => { pointer = { x: event.clientX, y: event.clientY }; };
  const leave = event => {
    if (!event.relatedTarget && (event.clientX <= 0 || event.clientX >= view.innerWidth || event.clientY <= 0 || event.clientY >= view.innerHeight)) pointer = null;
  };
  const escape = event => { if (event.key === 'Escape') stop(); };
  const visibility = () => { if (doc.hidden) stop(); };
  function stop() {
    if (!active) return;
    active = false;
    if (frame !== null) view.cancelAnimationFrame(frame);
    frame = previous = pointer = null;
    observer?.disconnect(); observer = null;
    doc.removeEventListener('dragover', update, true);
    doc.removeEventListener('dragleave', leave, true);
    doc.removeEventListener('drop', stop);
    doc.removeEventListener('dragend', stop);
    doc.removeEventListener('keydown', escape, true);
    doc.removeEventListener('visibilitychange', visibility);
    view.removeEventListener('blur', stop);
    onStop();
  }
  function tick(time) {
    frame = null;
    if (!active) return;
    if (!root.isConnected) { stop(); return; }
    scrollRosterDrag(root, pointer, previous === null ? 16 : time - previous, { doc, view });
    previous = time;
    frame = view.requestAnimationFrame(tick);
  }
  function start(event) {
    stop();
    if (!root.isConnected || !event.dataTransfer || !root.contains(event.target)) return;
    active = true; update(event);
    doc.addEventListener('dragover', update, true);
    doc.addEventListener('dragleave', leave, true);
    doc.addEventListener('drop', stop);
    doc.addEventListener('dragend', stop);
    doc.addEventListener('keydown', escape, true);
    doc.addEventListener('visibilitychange', visibility);
    view.addEventListener('blur', stop);
    if (view.MutationObserver) {
      observer = new view.MutationObserver(() => { if (!root.isConnected) stop(); });
      observer.observe(doc.documentElement, { childList: true, subtree: true });
    }
    frame = view.requestAnimationFrame(tick);
  }
  return { start, stop, destroy: stop };
}
