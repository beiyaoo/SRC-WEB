'use strict';
const fs=require('node:fs'),path=require('node:path');
const {punctuation,safeUrl}=require('./copy-format.cjs');
const voiceUrl='https://chat.xiaoheihe.cn/isa6yljd';
function emphasize(text,phrase){return text.includes('**'+phrase+'**')?text:text.replace(phrase,'**'+phrase+'**');}
function applyCopyEdits(config){
  const content=config.content||{},qqUrl=safeUrl(config.links?.qqGroup?.url||'');
  for(const notice of content.notices||[]){
    if(!['rules','registration'].includes(notice.slug))continue;
    for(const section of notice.sections||[])section.paragraphs=section.paragraphs.map(value=>{
      let text=value;
      if(notice.slug==='rules'){
        text=text.replace(/对局(?:内|中)不要发布/,'群内不要发布');
        if(text.includes('群昵称')&&!text.includes('Mengxuanye'))text=text.replace(/本人\s*MC\s*ID/,'本人 MC ID（例如：Mengxuanye）');
        if(!text.includes(voiceUrl))text=text.replace('小黑盒语音频道',`[小黑盒语音频道](${voiceUrl})`);
        text=emphasize(text,'26.1.2');
      }
      if(notice.slug==='registration'){
        text=emphasize(text,'三小时左右');text=emphasize(text,'未满16周岁');
      }
      if(!text.includes('**SRC官方QQ群聊（943455560）**'))text=text.replace(/SRC\s*官方\s*QQ\s*群聊\s*[（(]943455560[）)]/,group=>qqUrl?`[**${group}**](${qqUrl})`:'**'+group+'**');
      return text;
    });
  }
  const game=g=>{
    for(const section of g.sections||[])section.paragraphs=section.paragraphs.map(punctuation);
    for(const mini of g.miniGames||[])game(mini);
  };
  for(const g of content.games||[])game(g);
  return config;
}
function migrateCopy(file){
  const marker=path.join(path.dirname(file),'copy-format-3184.json');
  if(fs.existsSync(marker)||!fs.existsSync(file))return false;
  const before=fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'');const config=applyCopyEdits(JSON.parse(before));
  const output=JSON.stringify(config,null,2)+'\n';
  fs.writeFileSync(file+'.copy-format.tmp',output,{mode:0o600});fs.renameSync(file+'.copy-format.tmp',file);
  fs.writeFileSync(marker,JSON.stringify({version:'3.18.4',appliedAt:new Date().toISOString()})+'\n',{mode:0o600,flag:'wx'});
  return true;
}
module.exports={applyCopyEdits,migrateCopy,voiceUrl};
if(require.main===module){migrateCopy(path.resolve(process.argv[2]));console.log('已更新公告重点、小黑盒链接和游戏规则标点。');}
