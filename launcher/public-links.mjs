import fs from 'node:fs';
import path from 'node:path';

 
 
export function migrateMailPublicUrl(dataDir, publicUrl) {
  const url = new URL(publicUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('报名网站公网地址格式不正确');
  const file = path.join(dataDir, 'smtp.json');
  if (!fs.existsSync(file)) return false;
  const settings = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (settings.publicUrl === url.origin) return false;
  const backup = file + '.before-public-url.bak';
  if (!fs.existsSync(backup)) fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
  settings.publicUrl = url.origin;
  fs.writeFileSync(file + '.tmp', JSON.stringify(settings, null, 2), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
  return true;
}
