'use strict';
const fs=require('node:fs'),path=require('node:path');
const {normalizeContent}=require('./content');
const additions=require('../public/data/games.json').filter(game=>['star-battle','parkour-temple'].includes(game.slug));
const migration='20261004-two-games';
function migrateGameCatalog(file){
  if(!fs.existsSync(file))return false;
  const markerFile=path.join(path.dirname(file),'game-catalog-migrations.json');
  const completed=fs.existsSync(markerFile)?JSON.parse(fs.readFileSync(markerFile,'utf8')).completed:[];
  if(!Array.isArray(completed))throw Error('游戏目录迁移记录格式无效');
  if(completed.includes(migration))return false;
  const config=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  const content=normalizeContent(config.content);
  let changed=false;
  for(const game of additions){
    if(content.games.some(saved=>saved.slug===game.slug))continue;
    const last=content.games.findLastIndex(saved=>saved.category===game.category);
    content.games.splice(last<0?content.games.length:last+1,0,{...structuredClone(game),published:true});
    changed=true;
  }
  if(changed){config.content=content;fs.writeFileSync(file+'.tmp',JSON.stringify(config,null,2)+'\n',{mode:0o600});fs.renameSync(file+'.tmp',file);}
  fs.writeFileSync(markerFile+'.tmp',JSON.stringify({version:1,completed:[...completed,migration]},null,2)+'\n',{mode:0o600});
  fs.renameSync(markerFile+'.tmp',markerFile);
  return changed;
}
module.exports={migrateGameCatalog};
