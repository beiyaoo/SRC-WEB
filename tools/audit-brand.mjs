import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const oldDomain=String.fromCharCode(109,117,116,109,99);
const oldName=String.fromCharCode(77,85,84);
const domain=new RegExp(oldDomain+'(?:\\.[a-z]+)?','i');
const label=new RegExp('(?<![A-Za-z0-9_-])'+oldName+'(?![A-Za-z0-9_-])','i');
const ignored=new Set(['node_modules','.runtime','.protected-assets','artifacts','data','config','.git','.gradle','build','vendor','licenses','tests']);
const text=/\.(?:m?js|cjs|css|html|json|md|txt|svg)$/i;
export function auditBrand(projectRoot=root){
  const matches=[];let files=0;
  function walk(directory){
    if(!fs.existsSync(directory))return;
    for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
      if(entry.isSymbolicLink()||entry.name.startsWith('.'))continue;
      const file=path.join(directory,entry.name);
      if(entry.isDirectory()){if(!ignored.has(entry.name))walk(file);continue;}
      if(!text.test(entry.name)||fs.statSync(file).size>4*1024*1024)continue;
      const content=fs.readFileSync(file,'utf8');files++;
      if(domain.test(content)||label.test(content))matches.push(path.relative(projectRoot,file).replaceAll('\\','/'));
    }
  }
  for(const name of['main/public','main/lib','live/public','live/server','registration/public','registration/lib','forge','shared','docs','deploy'])walk(path.join(projectRoot,name));
  return{files,brandResidues:matches.length,matches};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const result=auditBrand();console.log(JSON.stringify(result));if(result.brandResidues)process.exitCode=1;}
