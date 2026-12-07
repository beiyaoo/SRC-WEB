'use strict';
const fs=require('node:fs'),path=require('node:path');
const {defaults,normalizeContent}=require('./content');
function migrateHomeCopy(file){
  const marker=path.join(path.dirname(file),'.home-copy-v3174.json');
  if(fs.existsSync(marker)||!fs.existsSync(file))return false;
  const config=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  const content=normalizeContent(config.content),copy=defaults();
  for(const replacement of copy.notices.filter(item=>['rules','registration'].includes(item.slug))){
    const saved=content.notices.find(item=>item.slug===replacement.slug);
    if(saved)Object.assign(saved,{title:replacement.title,summary:replacement.summary,sections:structuredClone(replacement.sections),...(replacement.link?{link:structuredClone(replacement.link)}:{})});
    else content.notices.push(structuredClone(replacement));
  }
  const introduction=copy.pages.find(page=>page.slug==='introduction');
  const index=content.pages.findIndex(page=>page.slug==='introduction');
  if(index<0)content.pages.push(structuredClone(introduction));
  else content.pages[index]={...content.pages[index],title:introduction.title,type:'article',url:'',sections:structuredClone(introduction.sections)};
  content.preparation={...content.preparation,...copy.preparation};
  for(const item of content.navigation)if(item.url==='/#event-flow')item.label=copy.preparation.title;
  config.content=content;
  config.eventFlow=structuredClone(require('../public/data/event-flow.json'));
  const backup=file+'.before-home-copy-v3174.bak';
  if(!fs.existsSync(backup))fs.copyFileSync(file,backup,fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(file+'.home-copy.tmp',JSON.stringify(config,null,2)+'\n',{mode:0o600});
  fs.renameSync(file+'.home-copy.tmp',file);
  fs.writeFileSync(marker+'.tmp',JSON.stringify({version:'3.17.4',appliedAt:new Date().toISOString()})+'\n',{mode:0o600});
  fs.renameSync(marker+'.tmp',marker);
  return true;
}
module.exports={migrateHomeCopy};
