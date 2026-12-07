import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveFeed } from '../public/obs-feed.js';
import { buildSceneCollection, BROADCAST_SCENES } from '../public/obs-collection.js';

function fixture(eventId = '') {
  let elapsed = 0, list = { activeEventId: 'a', events: [{ id: 'a' }, { id: 'b' }] };
  const frames = [], statuses = [], sources = [], scheduled = new Map();
  let serial = 0;
  const feed = new LiveFeed({ eventId, elapsed: () => elapsed, onData: data => frames.push(data), onStatus: status => statuses.push(status),
    fetcher: async () => ({ ok: true, json: async () => list }),
    schedule: (cb, ms) => { const id = ++serial; scheduled.set(id, { cb, ms }); return id; }, cancel: id => scheduled.delete(id),
    createSource: url => {
      const listeners = new Map();
      const source = { url, closed: false, addEventListener: (event, cb) => listeners.set(event, cb),
        close() { this.closed = true; }, frame(event, data) { listeners.get(event)?.({ data: JSON.stringify(data) }); } };
      sources.push(source); return source;
    },
  });
  return { feed, frames, statuses, sources, scheduled, setElapsed: n => { elapsed = n; }, setList: next => { list = next; } };
}
const snapshot = (id = 'a', version = 1) => ({ event: { id, name: id }, players: [{ id: 'p1', score: 10 }, { id: 'p2', score: 20 }], version, serverTime: 100000 });

test('shared feed follows the active league, merges public patches and ignores stale/wrong-event packets', async () => {
  const f = fixture(); f.feed.start(); await new Promise(resolve => setImmediate(resolve));
  const source = f.sources[0]; assert.equal(source.url, '/api/v1/stream');
  source.frame('snapshot', snapshot()); f.setElapsed(1234); assert.equal(f.feed.now(), 101234);
  source.frame('update', { event: { id: 'a', name: 'changed' }, version: 2, players: [{ id: 'p1', score: 40 }], removed: ['p2'] });
  assert.deepEqual(f.feed.data.players, [{ id: 'p1', score: 40 }]);
  source.frame('update', { event: { id: 'a' }, version: 1, players: [{ id: 'p1', score: 0 }] });
  source.frame('update', { event: { id: 'b' }, version: 99, players: [] });
  assert.equal(f.feed.data.version, 2);
  source.frame('events', { activeEventId: 'b', events: [{ id: 'a' }, { id: 'b' }] });
  assert.equal(f.feed.data, null); assert.equal(f.frames.at(-1), null);
  source.frame('snapshot', snapshot('b', 1)); assert.equal(f.feed.data.event.id, 'b');
  f.feed.stop(); assert.equal(source.closed, true); assert.equal(f.scheduled.size, 0);
  source.frame('snapshot', snapshot('a', 10)); assert.equal(f.feed.data.event.id, 'b');
});

test('shared feed freezes on disconnection and restores time only from a full reconnected snapshot', async () => {
  const f = fixture(); await f.feed.connect(); assert.equal(f.sources.length, 0);
  f.feed.start(); await new Promise(resolve => setImmediate(resolve));
  const source = f.sources[0]; source.frame('snapshot', snapshot()); f.setElapsed(2000);
  source.onerror(); assert.equal(f.feed.now(), 102000); f.setElapsed(20000); assert.equal(f.feed.now(), 102000);
  assert.equal(f.statuses.at(-1).state, 'offline'); assert.equal(source.closed, true);
  const retry = [...f.scheduled.values()].find(timer => timer.ms === 5000); assert.ok(retry);
  await retry.cb(); await new Promise(resolve => setImmediate(resolve));
  const next = f.sources[1]; next.frame('hello', { serverTime: 300000 }); assert.equal(f.feed.now(), 102000);
  next.frame('snapshot', { ...snapshot(), serverTime: 300100 }); assert.equal(f.feed.now(), 300100);
  source.frame('update', { event: { id: 'a' }, version: 999, players: [] }); assert.equal(f.feed.data.version, 1);
  f.feed.stop();
});

test('fixed sources never fall back to another event, clear removed events, and retry waiting publication', async () => {
  const f = fixture('b'); f.feed.start(); await new Promise(resolve => setImmediate(resolve));
  const source = f.sources[0]; assert.equal(source.url, '/api/v1/stream?eventId=b');
  source.frame('snapshot', snapshot('a')); assert.equal(f.feed.data, null);
  source.frame('snapshot', snapshot('b')); source.frame('events', { activeEventId: 'a', events: [{ id: 'a' }, { id: 'b' }] });
  assert.equal(f.feed.data.event.id, 'b');
  source.frame('events', { activeEventId: 'a', events: [{ id: 'a' }] });
  assert.equal(f.feed.data, null); assert.equal(f.statuses.at(-1).state, 'waiting'); assert.ok(source.closed);
  f.setList({ activeEventId: 'a', events: [{ id: 'a' }] }); await f.feed.connect();
  assert.equal(f.statuses.at(-1).message, '所选赛事暂不可用'); assert.equal(f.sources.length, 1);
  f.feed.stop();
});

test('OBS collection contains four real browser scenes and no account/streaming credentials', () => {
  const collection = buildSceneCollection('https://live.example.com', 'event_1');
  assert.equal(collection.scene_order.length, 4); assert.equal(collection.sources.length, 8);
  for (const [index, scene] of BROADCAST_SCENES.entries()) {
    const browser = collection.sources[index * 2], source = collection.sources[index * 2 + 1];
    assert.equal(browser.id, 'browser_source'); assert.equal(browser.settings.width, 1920); assert.equal(browser.settings.height, 1080);
    assert.equal(browser.settings.fps, 60); assert.equal(browser.settings.fps_custom, true);
    const url = new URL(browser.settings.url); assert.equal(url.origin, 'https://live.example.com'); assert.equal(url.searchParams.get('scene'), scene.id); assert.equal(url.searchParams.get('event'), 'event_1');
    assert.equal(source.settings.items[0].source_uuid, browser.uuid); assert.equal(browser.mixers, 0);
  }
  const serialized = JSON.stringify(collection); assert.doesNotMatch(serialized, /password|apiKey|stream_key|Bearer/i);
  assert.throws(() => buildSceneCollection('https://user:secret@example.com'));
  assert.throws(() => buildSceneCollection('javascript:alert(1)'));
  assert.throws(() => buildSceneCollection('https://example.com/path'));
  assert.throws(() => buildSceneCollection('https://example.com', '../invalid'));
});
