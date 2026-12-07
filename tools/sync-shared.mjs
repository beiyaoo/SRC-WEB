import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const projectRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
function safeFile(root,relative,source=false) {
  if(typeof relative!=='string'||relative.includes('\\')||relative.split('/').some(part=>!part||part.startsWith('.'))||!/(?:\.(?:js|cjs|css)|\/LICENSES\.txt)$/.test(relative))throw Error('共享文件清单包含无效路径');
  const prefixes=source?['shared/public/','shared/server/']:['main/public/','main/lib/','live/public/','live/server/','registration/public/','registration/lib/'];
  if(!prefixes.some(prefix=>relative.startsWith(prefix))&&!(relative==='launcher/web-protection.cjs'&&!source))throw Error('共享文件目标不在批准的代码目录');
  const file=path.resolve(root,relative);
  if(!file.startsWith(path.resolve(root)+path.sep))throw Error('共享文件路径越界');
  let current=root;
  for(const part of relative.split('/')){current=path.join(current,part);if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw Error('共享文件不支持符号链接');}
  return file;
}
export function syncShared(root=projectRoot,{check=false}={}) {
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'shared/manifest.json'),'utf8'));
  if(manifest.version!==1||!Array.isArray(manifest.files)||manifest.files.length>64)throw Error('共享文件清单版本不正确');
  const targets=new Set(),changes=[];
  // Validate the complete plan before writing any generated file.
  const plan=manifest.files.flatMap(item=>{
    if(!Array.isArray(item.targets)||!item.targets.length)throw Error('共享文件缺少生成目标');
    const source=safeFile(root,item.source,true),bytes=fs.readFileSync(source);
    return item.targets.map(relative=>{const target=safeFile(root,relative);if(targets.has(relative))throw Error('共享文件生成目标重复');targets.add(relative);return{source:item.source,relative,target,bytes};});
  });
  for(const item of plan){if(!fs.existsSync(item.target)||!item.bytes.equals(fs.readFileSync(item.target)))changes.push(item);}
  if(check&&changes.length)throw Error('共享生成文件已过期，请先运行同步：'+changes.map(item=>item.relative).join('、'));
  if(!check)for(const item of changes){fs.mkdirSync(path.dirname(item.target),{recursive:true});const temporary=item.target+'.shared-tmp';try{fs.writeFileSync(temporary,item.bytes);fs.renameSync(temporary,item.target);}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}}
  return{groups:manifest.files.length,targets:targets.size,updated:changes.map(item=>item.relative)};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){try{console.log(JSON.stringify(syncShared(projectRoot,{check:process.argv.includes('--check')})));}catch(error){console.error(error.message);process.exitCode=1;}}
