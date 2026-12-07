import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {syncShared} from './sync-shared.mjs';
import {auditBrand} from './audit-brand.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
if(Number(process.versions.node.split('.')[0])<24)throw Error('项目需要 Node.js 24 或更新版本');
function run(args,cwd=root){const result=spawnSync(process.execPath,args,{cwd,stdio:'inherit',windowsHide:true});if(result.error)throw result.error;if(result.status!==0)process.exit(result.status||1);}
const command=process.argv[2]||'check';
try{
  if(command==='build'){syncShared(root);run(['main/tools/build-pages.js']);run(['launcher/build-assets.mjs']);}
  else if(command==='check'){
    const shared=syncShared(root,{check:true}),brand=auditBrand(root);
    if(brand.brandResidues)throw Error('产品存在旧品牌残留：'+brand.matches.join('、'));
    let checked=0;
    const skip=new Set(['node_modules','data','config','.runtime','.protected-assets','.git','.gradle','artifacts']);
    function walk(directory){for(const entry of fs.readdirSync(directory,{withFileTypes:true})){if(entry.isSymbolicLink()||entry.name.startsWith('.'))continue;const file=path.join(directory,entry.name);if(entry.isDirectory()){if(!skip.has(entry.name))walk(file);}else if(/\.(?:mjs|cjs|js)$/.test(entry.name)&&!file.includes(path.sep+'vendor'+path.sep)){run(['--check',file]);checked++;}}}
    for(const name of['main','live','registration','forge','launcher','tools'])walk(path.join(root,name));
    console.log(JSON.stringify({syntaxFiles:checked,sharedGroups:shared.groups,sharedTargets:shared.targets,brandResidues:brand.brandResidues}));
  }else if(command==='test'){
    syncShared(root,{check:true});
    run(['--test','launcher/*.test.*','main/lib/*.test.*','tools/tests/*.test.mjs']);
    run(['--test','tests/*.test.*'],path.join(root,'live'));
    run(['--test','tests/*.test.mjs'],path.join(root,'registration'));
  }else if(command==='start'||command==='stop')run(['launcher/'+command+'.mjs']);
  else throw Error('用法：node tools/project.mjs build|check|test|start|stop');
}catch(error){console.error(error.message);process.exitCode=1;}
