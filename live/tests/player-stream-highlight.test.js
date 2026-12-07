import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PlayerStreamsView} from '../public/player-streams.js';

class Tokens {
  constructor() { this.values = new Set(); }
  toggle(name, enabled) { if (enabled) this.values.add(name); else this.values.delete(name); return !!enabled; }
  contains(name) { return this.values.has(name); }
}
class Element {
  constructor(tag, host) { this.tagName = tag; this.host = host; this.children = []; this.dataset = {}; this.attributes = {}; this.classList = new Tokens(); this.sourceWrites = 0; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  append(...children) { this.children.push(...children); for (const child of children) if (child.tagName === 'iframe') this.host.nodes.set('#playerStreamFrame', child); }
  replaceChildren(...children) { this.children = children; }
  querySelectorAll() { return this.children; }
  remove() { if (this.tagName === 'iframe') this.host.nodes.delete('#playerStreamFrame'); }
  set src(value) { this.source = value; this.sourceWrites++; }
  get src() { return this.source; }
}
class Host extends Element {
  constructor() { super('section'); this.host = this; this.nodes = new Map(); this.hidden = true; this.cssVisible = true; this.rebuilds = 0; }
  addEventListener() {}
  checkVisibility() { return !this.hidden && this.cssVisible; }
  querySelector(selector) { return this.nodes.get(selector) || null; }
  replaceChildren() { this.nodes.clear(); }
  set innerHTML(value) {
    this.markup = value; this.rebuilds++;
    for (const id of ['playerStreamsToggle','playerStreamsBody','playerStreamsContent','playerStreamsSuspension','playerStreamCount','playerStreamName','playerStreamStatus','playerStreamRoom']) this.nodes.set('#' + id, new Element('div', this));
    this.nodes.set('.stream-player-list', new Element('div', this));
    this.nodes.set('.player-stream-video', new Element('div', this));
  }
}

function fixture(t, {live = false, embedded = false} = {}) {
  const previous = new Map(['document', 'window', 'location'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const host = new Host();
  globalThis.document = {createElement: tag => new Element(tag, host)};
  globalThis.window = {addEventListener() {}};
  globalThis.location = {search: embedded ? '?embed=scores' : ''};
  t.after(() => { for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; });
  let now = Date.parse('2026-11-22T12:00:00Z'), refreshes = 0;
  const event = {id: 'current', status: live ? 'live' : 'upcoming', scheduledAt: new Date(now + 600000).toISOString(),
    streamUrl: 'https://live.bilibili.com/12345', tournament: {phase: live ? 'playing' : 'setup'}};
  const view = new PlayerStreamsView(host, {clock: () => now, loadStreams: async () => {refreshes++;}});
  const streams = {eventId: event.id, activeEventId: event.id, players: [{id: 'official', kind: 'official', streamUrl: event.streamUrl}]};
  view.setCurrentEvent(event.id); view.setEvent(event); view.setStreams(streams);
  return {host, view, event, streams, now: () => now, advance: milliseconds => {now += milliseconds;}, refreshes: () => refreshes};
}

test('a pre-match to live transition highlights an already visible stream without replacing its frame or orbit', t => {
  const f = fixture(t), frame = f.host.querySelector('#playerStreamFrame'), list = f.host.querySelector('.stream-player-list');
  const button = list.children[0], orbit = button.children[0], refreshes = f.refreshes();
  assert.equal(f.host.hidden, false); assert.equal(f.host.classList.contains('is-live-match'), false);
  assert.equal(orbit.className, 'src-live-orbit'); assert.equal(orbit.attributes['aria-hidden'], 'true');
  assert.equal(frame.sourceWrites, 1);
  f.event.status = 'live'; f.event.tournament.phase = 'playing';
  assert.equal(f.view.tick(), true);
  assert.equal(f.host.classList.contains('is-live-match'), true);
  for (let i = 0; i < 5; i++) assert.equal(f.view.tick(), false);
  f.view.setStreams(structuredClone(f.streams));
  assert.equal(f.host.querySelector('#playerStreamFrame'), frame);
  assert.equal(frame.sourceWrites, 1);
  assert.equal(f.host.querySelector('.stream-player-list').children[0], button);
  assert.equal(button.children[0], orbit, 'unchanged SSE and timer updates retain the animation layer');
  assert.equal(f.refreshes(), refreshes, 'highlight changes alone do not reload streams');
});

test('post-match grace removes the glow while keeping playback, then timeout removes the frame', t => {
  const f = fixture(t, {live: true}), frame = f.host.querySelector('#playerStreamFrame');
  assert.equal(f.host.classList.contains('is-live-match'), true);
  f.event.status = 'ended'; Object.assign(f.event.tournament, {phase: 'finished', final: {finishedAt: f.now()}});
  assert.equal(f.view.tick(), true); assert.equal(f.host.hidden, false);
  assert.equal(f.host.classList.contains('is-live-match'), false);
  assert.equal(f.host.querySelector('#playerStreamFrame'), frame); assert.equal(frame.sourceWrites, 1);
  f.advance(30 * 60000); assert.equal(f.view.tick(), true);
  assert.equal(f.host.hidden, true); assert.equal(f.host.classList.contains('is-live-match'), false);
  assert.equal(f.host.querySelector('#playerStreamFrame'), null);
});

test('pause and MC receipt timeouts remove highlighting without requiring another SSE packet', t => {
  const f = fixture(t, {live: true});
  f.event.mcSync = {serverId: 'server', runId: 'run', receivedAt: f.now()};
  f.event.tournament.pause = {startedAt: f.now()};
  f.advance(30 * 60000 - 1); assert.equal(f.view.tick(), false);
  f.advance(1); assert.equal(f.view.tick(), true);
  assert.equal(f.host.hidden, true); assert.equal(f.host.classList.contains('is-live-match'), false);
});

test('CSS-hidden hosts and active tab changes never retain a live glow', t => {
  const f = fixture(t, {live: true}), frame = f.host.querySelector('#playerStreamFrame');
  f.host.cssVisible = false; assert.equal(f.view.tick(), true);
  assert.equal(f.host.classList.contains('is-live-match'), false);
  assert.equal(f.host.querySelector('#playerStreamFrame'), frame);
  assert.equal(f.view.tick(), false);
  f.host.cssVisible = true; assert.equal(f.view.tick(), true);
  assert.equal(f.host.classList.contains('is-live-match'), true);
  assert.equal(f.host.querySelector('#playerStreamFrame'), frame); assert.equal(frame.sourceWrites, 1);
  f.view.setActive(false); assert.equal(f.host.hidden, true); assert.equal(f.host.classList.contains('is-live-match'), false);
});

test('an externally hidden host is not reopened merely to update its highlight', t => {
  const f = fixture(t, {live: true});
  f.host.hidden = true; assert.equal(f.view.tick(), true);
  assert.equal(f.host.hidden, true); assert.equal(f.host.classList.contains('is-live-match'), false);
  assert.equal(f.view.tick(), false);
});

test('historical events and archived events cannot retain a live glow', t => {
  const f = fixture(t, {live: true});
  assert.equal(f.view.setCurrentEvent('another-event'), true);
  assert.equal(f.host.hidden, true); assert.equal(f.host.classList.contains('is-live-match'), false);
  f.view.setCurrentEvent(f.event.id);
  assert.equal(f.host.classList.contains('is-live-match'), true);
  f.event.tournament.phase = 'archived'; assert.equal(f.view.tick(), true);
  assert.equal(f.host.hidden, true); assert.equal(f.host.classList.contains('is-live-match'), false);
});

test('score embeds remain hidden and never get a rotating border even after setActive', t => {
  const f = fixture(t, {live: true, embedded: true});
  f.view.setActive(true);
  assert.equal(f.host.hidden, true); assert.equal(f.host.classList.contains('is-live-match'), false);
  assert.equal(f.host.querySelector('#playerStreamFrame'), null);
});
