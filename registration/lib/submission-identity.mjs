import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export function normalizeIp(value) {
  const ip = String(value || '').trim().toLowerCase();
  if (!isIP(ip)) return '';
  if (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4) return ip.slice(7);
  return isIP(ip) === 6 ? new URL(`http://[${ip}]/`).hostname.slice(1, -1) : ip;
}

export function clientIp(req, trustedProxies = new Set()) {
  const remote = normalizeIp(req.socket.remoteAddress);
  if (!trustedProxies.has(remote)) return remote;
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').map(normalizeIp);
  if (!forwarded.length || forwarded.length > 20 || forwarded.some(ip => !ip)) return remote;
   
  const chain = [...forwarded, remote];
  while (chain.length > 1 && trustedProxies.has(chain.at(-1))) chain.pop();
  return chain.at(-1);
}

export function createIdentityService(db, secure = false) {
  db.prepare('INSERT OR IGNORE INTO app_meta(key,value) VALUES(?,?)').run('submission_identity_secret', randomBytes(32).toString('hex'));
  const secret = db.prepare('SELECT value FROM app_meta WHERE key=?').get('submission_identity_secret').value;
  const hash = (kind, value) => createHmac('sha256', secret).update(`${kind}:${value}`).digest('hex');
  const sign = value => `${value}.${hash('device-token', value)}`;
  function valid(token) {
    if (typeof token !== 'string' || !/^[a-f0-9]{48}\.[a-f0-9]{64}$/.test(token)) return false;
    const [id, signature] = token.split('.');
    return timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(hash('device-token', id), 'hex'));
  }
  function device(req, res) {
    const cookie = (req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith('src_device='))?.slice(11);
    const stored = req.headers['x-src-device'];
    const token = valid(cookie) ? cookie : valid(stored) ? stored : sign(randomBytes(24).toString('hex'));
    if (cookie !== token) res.setHeader('Set-Cookie', `src_device=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000${secure ? '; Secure' : ''}`);
    return { token, hash: hash('device', token.split('.')[0]) };
  }
  return { device, hash };
}
