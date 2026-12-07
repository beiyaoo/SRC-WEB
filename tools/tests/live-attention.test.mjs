import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {createLiveAttention} = require('../../shared/server/live-attention.cjs');
const env = {SRC_LIVE_INTERNAL_URL: 'http://127.0.0.1:8787', COOKIE: 'must-not-forward-cookie', Authorization: 'must-not-forward-token', SRC_SITE_BRIDGE_KEY: 'must-not-forward-bridge'};
const json = value => new Response(JSON.stringify(value), {headers: {'Content-Type': 'application/json'}});
const off = {ok: true, running: false};

test('attention status is lazy, public and bounded to two fields without forwarding account or bridge credentials', async () => {
  const calls = [];
  const status = createLiveAttention({env, fetchImpl: async (url, options) => { calls.push({url, options}); return json({ok: true, running: true, players: ['PRIVATE_PLAYER'], token: 'PRIVATE_TOKEN'}); }});
  assert.equal(typeof status, 'function'); assert.equal(calls.length, 0);
  const value = await status(); assert.deepEqual(value, {ok: true, running: true});
  assert.equal(String(calls[0].url), 'http://127.0.0.1:8787/api/v1/live-status');
  assert.equal(calls[0].options.method, 'GET'); assert.equal(calls[0].options.redirect, 'error'); assert.equal(calls[0].options.credentials, 'omit');
  assert.deepEqual(calls[0].options.headers, {Accept: 'application/json'}); assert.ok(calls[0].options.signal instanceof AbortSignal);
  assert.ok(!JSON.stringify(calls).includes('must-not-forward'));
  value.running = false; assert.deepEqual(await status(), {ok: true, running: true}); assert.equal(calls.length, 1);
});

test('only fixed loopback HTTP or HTTPS root URLs can be probed', async () => {
  for (const url of [undefined, '', 'https://evil.invalid', 'http://127.0.0.1.evil.invalid', 'http://localhost.evil.invalid', 'ftp://localhost', 'file:///tmp/live',
    'http://user:pass@localhost', 'http://@localhost', 'http://localhost/path', 'http://localhost/?key=secret', 'http://localhost/?', 'http://localhost/#', 'http://localhost/#fragment', 'http://localhost/\n', 'http://localhost:0']) {
    let calls = 0;
    const status = createLiveAttention({env: {SRC_LIVE_INTERNAL_URL: url}, fetchImpl: async () => { calls++; return json({ok: true, running: true}); }});
    assert.deepEqual(await status(), off); assert.equal(calls, 0);
  }
  for (const url of ['http://localhost:8787', 'https://127.0.0.1:8787/', 'http://[::1]:8787/']) {
    const status = createLiveAttention({env: {SRC_LIVE_INTERNAL_URL: url}, fetchImpl: async target => { assert.equal(target.pathname, '/api/v1/live-status'); return json({ok: true, running: true}); }});
    assert.deepEqual(await status(), {ok: true, running: true});
  }
});

test('concurrent requests share one probe and cached responses cannot mutate each other', async () => {
  let calls = 0, release;
  const waiting = new Promise(resolve => { release = resolve; });
  const status = createLiveAttention({env, fetchImpl: async () => { calls++; await waiting; return json({ok: true, running: true}); }});
  const requests = [status(), status(), status()]; assert.equal(calls, 1); release();
  const values = await Promise.all(requests); values[0].running = false;
  assert.deepEqual(values.slice(1), [{ok: true, running: true}, {ok: true, running: true}]); assert.equal(calls, 1);
});

test('the two-second cache expires and a failed refresh immediately replaces an old running result with false', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: 1800000000000});
  let calls = 0, fail = false;
  const status = createLiveAttention({env, fetchImpl: async () => { calls++; if (fail) throw Error('PRIVATE_TRANSPORT_ERROR'); return json({ok: true, running: true}); }});
  assert.deepEqual(await status(), {ok: true, running: true}); fail = true;
  t.mock.timers.tick(1999); assert.deepEqual(await status(), {ok: true, running: true}); assert.equal(calls, 1);
  t.mock.timers.tick(1); assert.deepEqual(await status(), off); assert.equal(calls, 2);
  assert.deepEqual(await status(), off); assert.equal(calls, 2);
  fail = false; t.mock.timers.tick(2000); assert.deepEqual(await status(), {ok: true, running: true}); assert.equal(calls, 3);
});

test('invalid JSON, status shapes, content types, redirects and network failures return false without raw errors', async () => {
  for (const value of [null, [], true, {}, {ok: false, running: true}, {ok: 'true', running: true}, {ok: true, running: 'true'}, {ok: true, running: 1}, {ok: true}]) {
    const status = createLiveAttention({env, fetchImpl: async () => json(value)}); assert.deepEqual(await status(), off);
  }
  for (const respond of [
    () => new Response('PRIVATE_ERROR', {status: 500}),
    () => new Response('PRIVATE_REDIRECT', {status: 302, headers: {Location: 'https://evil.invalid'}}),
    () => new Response('{INVALID_PRIVATE_JSON}', {headers: {'Content-Type': 'application/json'}}),
    () => new Response('{"ok":true,"running":true}', {headers: {'Content-Type': 'text/html'}}),
    () => { throw Error('PRIVATE_TOKEN_AND_PASSWORD'); },
  ]) assert.deepEqual(await createLiveAttention({env, fetchImpl: async () => respond()})(), off);
});

test('both declared and actual streamed JSON size are capped at four kilobytes', async () => {
  const declared = createLiveAttention({env, fetchImpl: async () => new Response('{"ok":true,"running":true}', {headers: {'Content-Type': 'application/json', 'Content-Length': '4097'}})});
  assert.deepEqual(await declared(), off);
  let cancelled = false;
  const streamed = createLiveAttention({env, fetchImpl: async () => new Response(new ReadableStream({start(controller) {
    controller.enqueue(new TextEncoder().encode(' '.repeat(4000))); controller.enqueue(new TextEncoder().encode(' '.repeat(100))); }, cancel() { cancelled = true; }}), {headers: {'Content-Type': 'application/json'}})});
  assert.deepEqual(await streamed(), off); assert.equal(cancelled, true);
});

test('a hung probe times out after two seconds, aborts the request and never returns stale true', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  let signal, resolved = false;
  const status = createLiveAttention({env, fetchImpl: async (url, options) => { signal = options.signal; return new Promise(() => {}); }});
  const result = status().then(value => { resolved = true; return value; });
  t.mock.timers.tick(1999); await Promise.resolve(); assert.equal(resolved, false);
  t.mock.timers.tick(1); assert.deepEqual(await result, off); assert.equal(signal.aborted, true);
});
