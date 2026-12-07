import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {Readable, Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {pathToFileURL} from 'node:url';
const release=JSON.parse(fs.readFileSync(new URL('./release.json',import.meta.url),'utf8'));
export async function installGitea(target) {
  const binary=release.binaries[process.platform+'-'+process.arch];
  if(!binary)throw Error('当前系统没有配置 Gitea 官方二进制文件');
  if(fs.existsSync(target)) {
    const hash=createHash('sha256');
    for await(const chunk of fs.createReadStream(target))hash.update(chunk);
    if(hash.digest('hex')===binary.sha256)return target;
    throw Error('Gitea 文件校验不一致，请检查 runtime 中的版本');
  }
  fs.mkdirSync(path.dirname(target),{recursive:true});
  const temporary=target+'.download',hash=createHash('sha256');
  try {
    const response=await fetch(`https://dl.gitea.com/gitea/${release.version}/${binary.name}`,{signal:AbortSignal.timeout(300000)});
    if(!response.ok)throw Error('Gitea 官方下载站返回 '+response.status);
    await pipeline(Readable.fromWeb(response.body),new Transform({transform(chunk,encoding,done){hash.update(chunk);done(null,chunk);}}),fs.createWriteStream(temporary,{mode:0o700}));
    if(hash.digest('hex')!==binary.sha256)throw Error('Gitea 下载校验失败');
    fs.chmodSync(temporary,0o755);fs.renameSync(temporary,target);return target;
  } finally {try{fs.unlinkSync(temporary);}catch{}}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)await installGitea(path.resolve(process.argv[2]||`runtime/gitea${process.platform==='win32'?'.exe':''}`));
