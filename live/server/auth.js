import fs from 'node:fs';
import adminAccess from './admin-access.cjs';
export {adminAccess};
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import config from './config.js';

export const adminKeyFile = path.join(path.dirname(config.dataFile), 'admin-key.txt');
let adminKey = process.env.SRC_ADMIN_KEY;
if (!adminKey) {
  fs.mkdirSync(path.dirname(adminKeyFile), { recursive: true });
  if (!fs.existsSync(adminKeyFile)) fs.writeFileSync(adminKeyFile, randomBytes(24).toString('base64url'), { mode: 0o600, flag: 'wx' });
  adminKey = fs.readFileSync(adminKeyFile, 'utf8').trim();
}
if (adminKey.length < 16) throw new Error('SRC_ADMIN_KEY 至少需要 16 个字符');
export function authorized(req, key) {
  const header = req.headers.authorization || '';
  const candidate = /^Bearer /i.test(header) ? header.slice(7).trim() : req.headers['x-api-key'] || '';
  const a = Buffer.from(String(candidate)), b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}
adminAccess.setFallback('live',adminKey);
export async function prepareAdmin(req){req.accountAdministrator=await adminAccess.accountAdmin(req);}
export function isAdmin(req) { return req.accountAdministrator===true || adminAccess.authorized(req,'live') || (!adminAccess.configured() && authorized(req, adminKey)); }
export function canIngest(req) { return authorized(req, adminKey) || config.disableAuth || authorized(req, config.apiKey); }
