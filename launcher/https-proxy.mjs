import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {spawn, execFileSync} from 'node:child_process';
import storage from './storage.cjs';

export function caddyConfig(config, storagePath) {
  return `{
  admin off
  storage file_system {
    root ${JSON.stringify(storagePath.replaceAll('\\','/'))}
  }
  servers {
    protocols h1 h2
  }
}

${['main','live','registration',...(config.forgeEnabled?['forge']:[]),...(config.publicOrigins.tmlst?['tmlst']:[])].map(site=>`${new URL(config.publicOrigins[site]).hostname} {
  header Strict-Transport-Security "max-age=31536000"
  reverse_proxy 127.0.0.1:${config.ports[site==='tmlst'?'main':site]} {
    flush_interval -1
  }
}`).join('\n\n')}
`;
}

export function createHttpsProxy(root, config, onFailure, data=storage.storagePaths(root)) {
  const executable=path.join(root,'runtime/caddy.exe'), file=path.join(data.https,'Caddyfile');
  let child, stopping=false;
  return {
    prepare() {
      if (!fs.existsSync(executable)) throw Error('缺少 runtime/caddy.exe，请完整复制 HTTPS 更新包');
      fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.writeFileSync(file,caddyConfig(config,path.join(data.https,'certificates')));
      try { execFileSync(executable,['validate','--config',file,'--adapter','caddyfile'],{cwd:root,windowsHide:true,stdio:'pipe',timeout:15000}); }
      catch { throw Error('HTTPS 配置验证失败，请确认 Caddy 能在此 Windows 系统上运行'); }
    },
    async start() {
      const fd=fs.openSync(path.join(data.logs,'https.log'),'a');
      child=spawn(executable,['run','--config',file,'--adapter','caddyfile'],{cwd:root,windowsHide:true,stdio:['ignore',fd,fd]});
      fs.closeSync(fd);
      let failure;
      child.once('error',error=>{failure=error;if(!stopping)onFailure(error);});
      child.once('exit',()=>{failure=Error('HTTPS 服务已退出，请查看 data/logs/https.log');if(!stopping)onFailure(failure);});
      for(let attempt=0;attempt<100;attempt++) {
        if(failure)throw failure;
        if(stopping)throw Error('HTTPS 启动已取消');
        const ready=await new Promise(resolve=>{const socket=net.connect({host:'127.0.0.1',port:443});socket.setTimeout(200);socket.once('connect',()=>{socket.destroy();resolve(true);});socket.once('error',()=>resolve(false));socket.once('timeout',()=>{socket.destroy();resolve(false);});});
        if(ready)return;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      throw Error('HTTPS 服务启动超时，请查看 data/logs/https.log');
    },
    async stop() {
      stopping=true;
      if(!child || child.exitCode!==null || !child.pid)return;
      await new Promise(resolve=>{const timer=setTimeout(resolve,5000);child.once('exit',()=>{clearTimeout(timer);resolve();});child.kill();});
    }
  };
}
