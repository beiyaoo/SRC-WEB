'use strict';

const TIMEOUT_MS = 2000;
const CACHE_MS = 2000;
const JSON_LIMIT = 4096;
const hidden = () => ({ok: true, running: false});

function liveUrl(value) {
  if (typeof value !== 'string' || !value || /[\u0000-\u0020\u007f?#]/.test(value)) return null;
  try {
    const base = new URL(value);
    if (!['http:', 'https:'].includes(base.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) ||
        base.username || base.password || /^[a-z]+:\/\/[^/]*@/i.test(value) || base.pathname !== '/' || base.search || base.hash || base.port === '0') return null;
    return new URL('/api/v1/live-status', base);
  } catch { return null; }
}

async function boundedStatus(response) {
  if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers?.get?.('content-type') || '') ||
      Number(response.headers?.get?.('content-length')) > JSON_LIMIT || !response.body?.getReader) {
    try { void response.body?.cancel().catch(() => {}); } catch {}
    return hidden();
  }
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      if (!(item.value instanceof Uint8Array) || (size += item.value.byteLength) > JSON_LIMIT) { await reader.cancel(); return hidden(); }
      chunks.push(Buffer.from(item.value));
    }
  } finally { reader.releaseLock(); }
  const data = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  return data && !Array.isArray(data) && data.ok === true && typeof data.running === 'boolean' ? {ok: true, running: data.running} : hidden();
}

function createLiveAttention({env = process.env, fetchImpl = globalThis.fetch} = {}) {
  const url = liveUrl(env.SRC_LIVE_INTERNAL_URL);
  let cached = hidden(), expiresAt = 0, pending;
  async function probe() {
    const controller = new AbortController(); let timer;
    const timeout = new Promise(resolve => { timer = setTimeout(() => { controller.abort(); resolve(hidden()); }, TIMEOUT_MS); });
    try {
      return await Promise.race([timeout, (async () => {
        const response = await fetchImpl(url, {method: 'GET', headers: {Accept: 'application/json'}, credentials: 'omit',
          redirect: 'error', cache: 'no-store', signal: controller.signal});
        return boundedStatus(response);
      })()]);
    } catch { return hidden(); }
    finally { clearTimeout(timer); }
  }
  async function status() {
    if (!url) return hidden();
    if (Date.now() < expiresAt) return {...cached};
    if (!pending) pending = probe().then(value => { cached = value; expiresAt = Date.now() + CACHE_MS; return value; }).finally(() => { pending = null; });
    return {...await pending};
  }
  return status;
}

module.exports = {createLiveAttention};
