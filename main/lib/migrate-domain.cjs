'use strict';
const fs = require('node:fs');

 
function migrateDomain(file) {
  if (!fs.existsSync(file)) return false;
  const original = fs.readFileSync(file, 'utf8');
  const config = JSON.parse(original.replace(/^\uFEFF/, ''));
  const before = JSON.stringify(config);
  const after = before.replace(/https?:\/\/(www|signup|live)\.srcmc\.cn(?=[:/\"?#]|$)/g, match => match.replace(/srcmc\.cn/, 'mcsrc.cn'));
  if (before === after) return false;
  const backup = file + '.before-domain-v317.bak';
  if (!fs.existsSync(backup)) fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(file + '.domain317.tmp', JSON.stringify(JSON.parse(after), null, 2) + '\n');
  fs.renameSync(file + '.domain317.tmp', file);
  return true;
}
module.exports = {migrateDomain};
