

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import config from './config.js';
import protection from './web-protection.cjs';
const protectedAssets = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.zip': 'application/zip',
  '.map': 'application/json; charset=utf-8',
};

export function sendJson(res, status, body, extraHeaders = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': res.getHeader('Cache-Control') || 'no-store',
    ...corsHeaders(),
    ...extraHeaders,
  });
  res.end(data);
}

export function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Api-Key',
    'Access-Control-Max-Age': '86400',
  };
}

 
export function readJsonBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let exceeded = false;
    req.on('data', (chunk) => {
      if (exceeded) return;
      size += chunk.length;
      if (size > limit) {
        exceeded = true;
        reject(Object.assign(new Error('请求体过大'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (exceeded) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(Object.assign(new Error(`JSON 解析失败: ${err.message}`), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

 
export function clientIp(req) {
  if (!config.trustProxy) return req.socket?.remoteAddress || 'unknown';
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}



export class RateLimiter {
  constructor(ratePerMinute = 600) {
    this.rate = ratePerMinute;
    this.buckets = new Map();
  }

  check(key) {
    const now = Date.now();
    let b = this.buckets.get(key);
    if (!b) {
      b = { tokens: this.rate, last: now };
      this.buckets.set(key, b);
    }
    const elapsed = (now - b.last) / 1000;
    b.tokens = Math.min(this.rate, b.tokens + (elapsed * this.rate) / 60);
    b.last = now;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

   
  sweep(maxIdleMs = 10 * 60 * 1000) {
    const now = Date.now();
    for (const [k, b] of this.buckets) {
      if (now - b.last > maxIdleMs) this.buckets.delete(k);
    }
  }
}



export async function serveStatic(req, res, publicDir = config.publicDir) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url.replace(/^\/+/, '/'), 'http://localhost').pathname);
  } catch {
    return false;
  }
  if (protection.blockedAsset(pathname)) return false;
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/admin' || pathname === '/admin/') pathname = '/admin.html';
  if (pathname === '/api-docs' || pathname === '/api-docs/') pathname = '/api-docs.html';
  if (pathname === '/stream-settings' || pathname === '/stream-settings/') pathname = '/stream-settings.html';
  if (pathname === '/obs' || pathname === '/obs/') pathname = '/obs.html';
  if (pathname === '/obs/setup' || pathname === '/obs/setup/') pathname = '/obs-setup.html';
  if (pathname === '/obs/studio' || pathname === '/obs/studio/') pathname = '/obs-studio.html';
  if (pathname === '/obs/scenes' || pathname === '/obs/scenes/') pathname = '/obs-scenes.html';
  if (pathname === '/obs/transition' || pathname === '/obs/transition/') pathname = '/obs-transition.html';
  if (pathname === '/obs/scoreboard' || pathname === '/obs/scoreboard/') pathname = '/obs-scoreboard.html';
  if (pathname === '/obs/scoreboard/setup' || pathname === '/obs/scoreboard/setup/') pathname = '/obs-scoreboard-setup.html';

  const target = path.join(publicDir, pathname);
  const resolved = path.resolve(target);
  if (!resolved.startsWith(path.resolve(publicDir) + path.sep)) {
    sendJson(res, 403, { ok: false, error: 'forbidden' });
    return true;
  }

  try {
    let stat = await fsp.stat(resolved);
    if (stat.isDirectory()) return false;
    let assets = protectedAssets.get(publicDir);
    if (!assets) protectedAssets.set(publicDir, assets = new protection.ProtectedAssets(publicDir));
    const representation=assets.representation(resolved,req.headers['accept-encoding']);
    const served = representation.file;
    if (!served) return false;
    stat = await fsp.stat(served);
    const ext = path.extname(resolved).toLowerCase();
    const cacheControl=res.getHeader('Cache-Control') || 'no-cache, must-revalidate';
    const variantHeaders={...representation.headers,...(representation.headers.Vary?{Vary:protection.varyHeader(res.getHeader('Vary'),representation.headers.Vary)}:{}),...(representation.etag?{ETag:representation.etag}:{})};
    if(!/private|no-store/i.test(cacheControl)&&protection.etagMatches(req.headers['if-none-match'],representation.etag)){
      res.writeHead(304,{'Cache-Control':cacheControl,...variantHeaders});res.end();return true;
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      ...(/^\/assets\/obs\/[^/]+\.(?:zip|webm|mov)$/.test(pathname) ? { 'Content-Disposition': `attachment; filename="${path.basename(pathname)}"` } : {}),
      ...(/^\/players-template\.(csv|json)$/.test(pathname) ? { 'Content-Disposition': `attachment; filename="SRC-players-template${ext}"` } : {}),
       
      'Cache-Control': cacheControl,
      'Last-Modified': stat.mtime.toUTCString(),
      ...variantHeaders,
    });
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(served).on('error', () => res.destroy()).pipe(res);
    return true;
  } catch (error) {
    if (error.statusCode) throw error;
    return false;
  }
}

export { MIME };
