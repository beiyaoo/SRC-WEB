import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRosterDragScroll, scrollRosterDrag } from '../public/roster-drag-scroll.js';

class Events {
  handlers = new Map();
  addEventListener(name, fn) { if (!this.handlers.has(name)) this.handlers.set(name, new Set()); this.handlers.get(name).add(fn); }
  removeEventListener(name, fn) { this.handlers.get(name)?.delete(fn); if (!this.handlers.get(name)?.size) this.handlers.delete(name); }
  emit(name, event = {}) { for (const fn of [...(this.handlers.get(name) || [])]) fn(event); }
}
function fixture() {
  const doc = new Events(), view = new Events(), frames = new Map();
  let frameId = 0;
  Object.assign(view, { innerWidth: 1000, innerHeight: 600, getComputedStyle: el => el.style || { overflowY: 'visible' },
    requestAnimationFrame(fn) { const id = ++frameId; frames.set(id, fn); return id; }, cancelAnimationFrame(id) { frames.delete(id); } });
  const node = (top, height, parent, overflowY = 'visible', scrollHeight = height) => ({
    parentElement: parent, clientTop: 0, clientHeight: height, scrollHeight, scrollTop: 0, style: { overflowY },
    getBoundingClientRect: () => ({ top, bottom: top + height, left: 0, right: 1000 }),
    scrollTo(options) { this.lastBehavior = options.behavior; this.scrollTop = options.top; },
  });
  doc.documentElement = node(0, 600, null, 'auto', 3000); doc.body = node(0, 600, doc.documentElement);
  doc.scrollingElement = doc.documentElement; doc.defaultView = view; doc.hidden = false;
  const root = node(100, 1000, doc.body); root.isConnected = true; root.ownerDocument = doc;
  root.contains = element => { for (; element; element = element.parentElement) if (element === root) return true; return false; };
  let hit = root, header = null;
  doc.querySelector = () => header; doc.elementFromPoint = () => hit;
  const observations = [];
  view.MutationObserver = class { constructor(fn) { this.fn = fn; observations.push(this); } observe() {} disconnect() { this.disconnected = true; } };
  return { doc, view, root, node, frames, observations,
    hit(element) { hit = element; }, header(value) { header = value; },
    frame(time) { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn(time)); },
    drag(target = root, x = 500, y = 590) { return { target, clientX: x, clientY: y, dataTransfer: {} }; },
  };
}

test('inner roster lists scroll in both directions without moving the page and bypass smooth scrolling', () => {
  const f = fixture(), list = f.node(120, 200, f.root, 'auto', 1000);
  f.hit(list);
  assert.equal(scrollRosterDrag(f.root, { x: 500, y: 315 }), true);
  assert.ok(list.scrollTop > 0); assert.equal(f.doc.scrollingElement.scrollTop, 0); assert.equal(list.lastBehavior, 'instant');
  list.scrollTop = 200;
  assert.equal(scrollRosterDrag(f.root, { x: 500, y: 125 }), true);
  assert.ok(list.scrollTop < 200); assert.equal(f.doc.scrollingElement.scrollTop, 0);
});

test('scrolling hands off from an exhausted inner list to an outer pane, then the page at the viewport edge', () => {
  const f = fixture(), outer = f.node(100, 500, f.root, 'auto', 1500), list = f.node(400, 200, outer, 'auto', 800);
  f.hit(list); list.scrollTop = 600;
  assert.equal(scrollRosterDrag(f.root, { x: 500, y: 595 }), true); assert.ok(outer.scrollTop > 0); assert.equal(f.doc.scrollingElement.scrollTop, 0);
  outer.scrollTop = 1000;
  assert.equal(scrollRosterDrag(f.root, { x: 500, y: 595 }), true); assert.ok(f.doc.scrollingElement.scrollTop > 0);
  list.scrollTop = outer.scrollTop = 0; f.doc.scrollingElement.scrollTop = 500;
  assert.equal(scrollRosterDrag(f.root, { x: 500, y: 5 }), true); assert.ok(f.doc.scrollingElement.scrollTop < 500);
});

test('the page scrolls both ways, respects a fixed header and clamps its ends', () => {
  const f = fixture(), header = f.node(0, 80, f.doc.body); header.style.position = 'sticky'; f.header(header); f.hit(header);
  f.doc.scrollingElement.scrollTop = 500;
  assert.equal(scrollRosterDrag(f.root, { x: 500, y: 92 }), true); assert.ok(f.doc.scrollingElement.scrollTop < 500);
  const previous = f.doc.scrollingElement.scrollTop;
  assert.equal(scrollRosterDrag(f.root, { x: 500, y: 598 }), true); assert.ok(f.doc.scrollingElement.scrollTop > previous);
  f.doc.scrollingElement.scrollTop = 2400;
  assert.equal(scrollRosterDrag(f.root, { x: 500, y: 598 }), false); assert.equal(f.doc.scrollingElement.scrollTop, 2400);
  f.doc.scrollingElement.scrollTop = 0;
  assert.equal(scrollRosterDrag(f.root, { x: 500, y: 0 }), false);
});

test('held native drag continues scrolling between dragover events, suspends outside the viewport and cleans up on drop', () => {
  const f = fixture(); let stopped = 0;
  const manager = createRosterDragScroll(f.root, { onStop: () => stopped++ });
  f.doc.emit('dragover', f.drag()); assert.equal(f.frames.size, 0);
  manager.start(f.drag(f.root, 500, 300));
  f.doc.emit('dragover', f.drag()); f.frame(16); const first = f.doc.scrollingElement.scrollTop;
  f.frame(32); assert.ok(f.doc.scrollingElement.scrollTop > first);
  f.doc.emit('dragleave', { relatedTarget: null, clientX: 1001, clientY: 590 }); const paused = f.doc.scrollingElement.scrollTop;
  f.frame(48); assert.equal(f.doc.scrollingElement.scrollTop, paused);
  f.doc.emit('dragover', f.drag()); f.frame(64); assert.ok(f.doc.scrollingElement.scrollTop > paused);
  f.doc.emit('drop'); assert.equal(stopped, 1); assert.equal(f.frames.size, 0); assert.equal(f.doc.handlers.size, 0); assert.equal(f.view.handlers.size, 0);
  assert.equal(f.observations[0].disconnected, true);
  f.doc.emit('dragover', f.drag()); assert.equal(f.frames.size, 0);
});

test('escape, blur, dragend, visibility changes, destruction and board removal stop scrolling without leaked listeners', () => {
  for (const reason of ['escape','blur','dragend','hidden','destroy','removed']) {
    const f = fixture(); let stopped = 0;
    const manager = createRosterDragScroll(f.root, { onStop: () => stopped++ }); manager.start(f.drag());
    if (reason === 'escape') f.doc.emit('keydown', { key: 'Escape' });
    if (reason === 'blur') f.view.emit('blur');
    if (reason === 'dragend') f.doc.emit('dragend');
    if (reason === 'hidden') { f.doc.hidden = true; f.doc.emit('visibilitychange'); }
    if (reason === 'destroy') manager.destroy();
    if (reason === 'removed') { f.root.isConnected = false; f.observations[0].fn(); }
    assert.equal(stopped, 1, reason); assert.equal(f.frames.size, 0, reason); assert.equal(f.doc.handlers.size, 0, reason); assert.equal(f.view.handlers.size, 0, reason);
    manager.stop(); assert.equal(stopped, 1, reason);
  }
});

test('unrelated drags, center positions and removed boards cannot scroll the roster or page', () => {
  const f = fixture(), outside = f.node(0, 500, f.doc.body), manager = createRosterDragScroll(f.root);
  manager.start(f.drag(outside)); assert.equal(f.frames.size, 0); assert.equal(f.doc.handlers.size, 0);
  manager.start({ ...f.drag(), dataTransfer: null }); assert.equal(f.frames.size, 0);
  assert.equal(scrollRosterDrag(f.root, { x: 500, y: 300 }), false);
  assert.equal(scrollRosterDrag(f.root, { x: 500, y: 601 }), false);
  f.root.isConnected = false;
  assert.equal(scrollRosterDrag(f.root, { x: 500, y: 599 }), false);
  assert.equal(f.doc.scrollingElement.scrollTop, 0);
});
