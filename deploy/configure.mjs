import fs from 'node:fs';
import path from 'node:path';
import {isIPv4} from 'node:net';
import {root,identity,validateSettings,status} from '../launcher/common.mjs';
import storage from '../launcher/storage.cjs';
const args=process.argv.slice(2),options={};
for(let i=0;i<args.length;i+=2){
  if(!['--public-ip','--domain'].includes(args[i])||!args[i+1])throw Error('使用 --public-ip IPv4 或 --domain 共同父域名');
  if(options[args[i]])throw Error('参数不能重复');options[args[i]]=args[i+1];
}
if(options['--public-ip']&&options['--domain'])throw Error('IP 与域名部署方式只能选一种');
let file=storage.settingsFile(root);
const original=fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''),config=JSON.parse(original);
if(options['--public-ip']){
  if(!isIPv4(options['--public-ip'])||options['--public-ip']==='0.0.0.0')throw Error('请填写实际服务器 IPv4');
  config.publicIp=options['--public-ip'];config.listenHost='0.0.0.0';
  delete config.publicOrigins;delete config.playerCookieDomain;delete config.externalHttpsProxy;
}else if(options['--domain']){
  const domain=options['--domain'];
  config.publicIp='';config.listenHost='127.0.0.1';config.playerCookieDomain=domain;config.externalHttpsProxy=true;
  config.publicOrigins={main:`https://${domain}`,live:`https://live.${domain}`,registration:`https://signup.${domain}`,forge:`https://open.${domain}`,tmlst:`https://tmlst.${domain}`};
}else if(config.publicOrigins){config.externalHttpsProxy=true;}
validateSettings(structuredClone(config));
const current=await status(config.ports.launcher);
if(current?.identity===identity)throw Error('请先停止网站，再迁移或修改部署配置。');
const data=storage.initializeStorage(root);file=data.settings;
if(original.trim()!==JSON.stringify(config,null,2)){
  const backup=file+'.before-linux.bak';if(!fs.existsSync(backup))fs.writeFileSync(backup,original,{mode:0o600});
  fs.writeFileSync(file+'.tmp',JSON.stringify(config,null,2)+'\n',{mode:0o600});fs.renameSync(file+'.tmp',file);
}
fs.mkdirSync(data.logs,{recursive:true});fs.mkdirSync(path.join(root,'.runtime'),{recursive:true});
console.log('部署配置已保存，当前赛事、报名和账号数据保持原值。');
