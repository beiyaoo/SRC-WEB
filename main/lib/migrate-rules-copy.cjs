'use strict';
const fs = require('node:fs');
const path = require('node:path');

 
function migrateRulesCopy(file) {
  const marker = path.join(path.dirname(file), '.rules-copy-v316.json');
  if (fs.existsSync(marker) || !fs.existsSync(file)) return false;
  const config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const replacements = require('../public/data/notices.json').filter(n => ['rules', 'registration'].includes(n.slug));
  if (replacements.length !== 2) throw Error('缺少活动规则或报名规则文案');
  config.content ||= {};
  const notices = config.content.notices || [];
  if (!Array.isArray(notices)) throw Error('站点公告配置格式不正确');
  for (const replacement of replacements) {
    const index = notices.findIndex(n => n.slug === replacement.slug);
    const next = {...(index >= 0 ? notices[index] : {published:true}), ...replacement};
    if (index >= 0) notices[index] = next;
    else notices.push(next);
  }
  config.content.notices = notices;
  const backup = file + '.before-rules-v316.bak';
  if (!fs.existsSync(backup)) fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(file + '.rules316.tmp', JSON.stringify(config, null, 2) + '\n');
  fs.renameSync(file + '.rules316.tmp', file);
  fs.writeFileSync(marker, JSON.stringify({version:316, appliedAt:new Date().toISOString()}));
  return true;
}
module.exports = {migrateRulesCopy};
