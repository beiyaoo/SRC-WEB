

import path from 'node:path';
import {existsSync} from 'node:fs';
import { isIPv4 } from 'node:net';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');

 
function bool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(value));
}

function int(value, fallback) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
}

export const config = {
  syncPublicOrigin: (() => {
    if (!process.env.SRC_LIVE_PUBLIC_ORIGIN) return null;
    const url = new URL(process.env.SRC_LIVE_PUBLIC_ORIGIN);
    const httpIp = url.protocol === 'http:' && (isIPv4(url.hostname) || ['localhost','[::1]'].includes(url.hostname));
    if ((!httpIp && url.protocol !== 'https:') || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.port === '0') throw Error('SRC_LIVE_PUBLIC_ORIGIN 必须是 HTTPS 地址或 HTTP IP 地址，不带路径');
    return url.origin;
  })(),
   
  port: int(process.env.SRC_PORT ?? process.env.PORT, 8787),
   
  host: process.env.SRC_HOST || '0.0.0.0',
  mainOrigin: (() => {
    if (!process.env.SRC_MAIN_ORIGIN) return null;
    const url = new URL(process.env.SRC_MAIN_ORIGIN);
    const allowHttp = process.env.SRC_ALLOW_HTTP_MAIN_ORIGIN === 'true' && url.protocol === 'http:' && isIPv4(url.hostname);
    if ((!allowHttp && url.protocol !== 'https:') || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('SRC_MAIN_ORIGIN 须为 HTTPS 来源，或显式启用的 HTTP IPv4 主站来源');
    return url.origin;
  })(),

   
  apiKey: process.env.SRC_API_KEY || 'src-dev-key',
   
  disableAuth: bool(process.env.SRC_DISABLE_AUTH, false),
  trustProxy: bool(process.env.SRC_TRUST_PROXY, false),

   
  dataFile: process.env.SRC_DATA_FILE || path.join(existsSync(path.join(ROOT,'../data/storage-layout.json'))?path.join(ROOT,'../data/live'):path.join(ROOT,'data'),'leaderboard.json'),
   
  persistDelay: int(process.env.SRC_PERSIST_DELAY, 500),

   
  seed: (process.env.SRC_SEED || 'demo').toLowerCase(),

   
  heartbeatMs: int(process.env.SRC_HEARTBEAT_MS, 20000),
   
  retryMs: int(process.env.SRC_SSE_RETRY_MS, 3000),

   
  ingestRateLimit: int(process.env.SRC_INGEST_RATE_LIMIT, 600),
   
  maxLimit: int(process.env.SRC_MAX_LIMIT, 500),
   
  historyPoints: int(process.env.SRC_HISTORY_POINTS, 24),

   
  verbose: bool(process.env.SRC_VERBOSE, false),

  publicDir: path.join(ROOT, 'public'),
};

export default config;
