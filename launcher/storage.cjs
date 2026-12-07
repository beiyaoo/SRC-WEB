'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');

function storagePaths(projectRoot){
  const root=path.resolve(projectRoot),directory=path.join(root,'data');
  return {root,directory,settings:path.join(directory,'settings.json'),credentials:path.join(directory,'管理员密码.txt'),main:path.join(directory,'main'),live:path.join(directory,'live'),registration:path.join(directory,'registration'),forge:path.join(directory,'gitea'),https:path.join(directory,'https'),logs:path.join(directory,'logs'),marker:path.join(directory,'storage-layout.json')};
}
function settingsFile(projectRoot){
  const files=storagePaths(projectRoot);
  return fs.existsSync(files.settings)?files.settings:path.join(files.root,'settings.json');
}
function assertInside(root,file){
  const relative=path.relative(root,path.resolve(file));
  if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw Error('数据迁移路径必须位于项目目录内');
  let current=root;
  for(const part of relative.split(path.sep)){
    current=path.join(current,part);
    if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw Error('数据迁移不支持符号链接：'+relative);
  }
}
function initializeStorage(projectRoot){
  const files=storagePaths(projectRoot);
  assertInside(files.root,files.directory);
  assertInside(files.root,files.marker);
  if(fs.existsSync(files.marker)){
    const marker=JSON.parse(fs.readFileSync(files.marker,'utf8'));
    if(marker.version!==1)throw Error('数据目录版本不受支持');
    for(const file of [files.settings,path.join(files.main,'config/site.json'),...(marker.required||[]).map(relative=>path.join(files.directory,relative))]){
      assertInside(files.directory,file);
      if(!fs.existsSync(file))throw Error('保留的数据文件缺失：'+path.relative(files.root,file));
    }
    return {...files,migrated:false};
  }
  fs.mkdirSync(files.directory,{recursive:true,mode:0o700});
  const copied=[];
  function copy(source,target){
    assertInside(files.root,source);assertInside(files.root,target);
    if(!fs.existsSync(source))return;
    const stat=fs.lstatSync(source);
    if(stat.isDirectory()){
      fs.mkdirSync(target,{recursive:true,mode:0o700});
      for(const name of fs.readdirSync(source))copy(path.join(source,name),path.join(target,name));
      return;
    }
    if(!stat.isFile())throw Error('无法迁移的数据类型：'+path.relative(files.root,source));
    if(fs.existsSync(target))return;
    fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
    const temporary=target+'.storage-migration.tmp';
    fs.copyFileSync(source,temporary);fs.chmodSync(temporary,0o600);
    const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    if(hash(source)!==hash(temporary))throw Error('数据迁移校验失败：'+path.relative(files.root,source));
    fs.renameSync(temporary,target);copied.push(path.relative(files.directory,target).replaceAll('\\','/'));
  }
  copy(path.join(files.root,'settings.json'),files.settings);
  copy(path.join(files.root,'管理员密码.txt'),files.credentials);
  copy(path.join(files.root,'main/config'),path.join(files.main,'config'));
  copy(path.join(files.root,'main/data'),path.join(files.main,'data'));
  copy(path.join(files.root,'live/data'),files.live);
  copy(path.join(files.root,'registration/data'),files.registration);
  for(const site of ['main','live','registration'])copy(path.join(files.root,site,'.env'),path.join(files[site],'.env'));
  copy(path.join(files.root,'https/data'),path.join(files.https,'certificates'));
  copy(path.join(files.root,'logs'),files.logs);
  for(const directory of [files.main,files.live,files.registration,files.https,files.logs])fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const required=['live/live.sqlite','registration/registration.sqlite','管理员密码.txt'].filter(relative=>fs.existsSync(path.join(files.directory,relative)));
  for(const file of [files.settings,path.join(files.main,'config/site.json')])if(!fs.existsSync(file))throw Error('缺少初始化配置：'+path.relative(files.root,file));
  JSON.parse(fs.readFileSync(files.settings,'utf8').replace(/^\uFEFF/,''));
  JSON.parse(fs.readFileSync(path.join(files.main,'config/site.json'),'utf8').replace(/^\uFEFF/,''));
  fs.writeFileSync(files.marker+'.tmp',JSON.stringify({version:1,createdAt:new Date().toISOString(),required,copied},null,2)+'\n',{mode:0o600});
  fs.renameSync(files.marker+'.tmp',files.marker);
  return {...files,migrated:true,copied:copied.length};
}
function markStorageReady(projectRoot){
  const files=storagePaths(projectRoot),required=['live/live.sqlite','registration/registration.sqlite','管理员密码.txt','main/.env','live/.env','registration/.env'];
  for(const relative of required){const file=path.join(files.directory,relative);assertInside(files.directory,file);if(!fs.existsSync(file))throw Error('启动后的数据文件缺失：'+relative);}
  const marker=JSON.parse(fs.readFileSync(files.marker,'utf8'));
  if(JSON.stringify(marker.required)===JSON.stringify(required))return;
  fs.writeFileSync(files.marker+'.tmp',JSON.stringify({...marker,required},null,2)+'\n',{mode:0o600});fs.renameSync(files.marker+'.tmp',files.marker);
}
module.exports={storagePaths,settingsFile,initializeStorage,markStorageReady};
