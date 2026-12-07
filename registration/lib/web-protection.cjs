'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const hash = data => createHash('sha256').update(data).digest('hex');

function blockedAsset(urlPath) {
  const segments = urlPath.replaceAll('\\', '/').split('/');
  return /[:\x00-\x1f\x7f]/.test(urlPath) || segments.some(part => part.startsWith('.') || /[. ]$/.test(part) || /^(?:node_modules|src|source|tests?|config)$/i.test(part)) ||
    /\.(?:map|bak|backup|old|orig|save|tmp|log|env|sqlite(?:3)?|db|ts|tsx|jsx)(?:[./]|$)/i.test(urlPath) || /~$/.test(urlPath);
}

class ProtectedAssets {
  constructor(publicDir) {
    this.publicDir = path.resolve(publicDir);
    this.directory = path.join(path.dirname(this.publicDir), '.protected-assets');
    this.manifestPath = path.join(this.directory, 'manifest.json');
    this.manifest = null;
    this.checked = new Map();
  }
  resolve(source) {
    if (!/\.(?:m?js|css)$/i.test(source)) return source;
    const relative = path.relative(this.publicDir, source).replaceAll('\\', '/');
    if (relative.startsWith('../') || path.isAbsolute(relative) || blockedAsset(relative)) return null;
    try {
      const stamp = fs.statSync(this.manifestPath).mtimeMs;
      if (stamp !== this.stamp) {
        this.manifest = JSON.parse(fs.readFileSync(this.manifestPath, 'utf8'));
        this.stamp = stamp; this.checked.clear();
      }
      const entry = this.manifest.files[relative];
      if (!entry || !/^[a-f0-9]{64}$/.test(entry.sourceHash) || !/^[a-f0-9]{64}$/.test(entry.outputHash)) throw Error('Missing asset');
      const output = path.join(this.directory, relative);
      const sourceStat = fs.statSync(source), outputStat = fs.statSync(output);
      const signature = `${sourceStat.size}:${sourceStat.mtimeMs}:${outputStat.size}:${outputStat.mtimeMs}`;
      if (this.checked.get(relative) !== signature) {
        if (hash(fs.readFileSync(source)) !== entry.sourceHash || hash(fs.readFileSync(output)) !== entry.outputHash) throw Error('Stale asset');
        this.checked.set(relative, signature);
      }
      return output;
    } catch {
      throw Object.assign(Error('前端构建需要更新，请重新启动网站或运行 launcher/build-assets.mjs'), { status: 503, statusCode: 503 });
    }
  }
  representation(source,acceptEncoding='') {
    const output=this.resolve(source);
    if(!output||! /\.(?:m?js|css)$/i.test(source))return{file:output,headers:{},etag:null};
    const relative=path.relative(this.publicDir,source).replaceAll('\\','/'),entry=this.manifest.files[relative];
    const requested=new Map();
    for(const item of String(acceptEncoding).toLowerCase().split(',')){
      const [name,...options]=item.trim().split(';');if(!name)continue;
      const q=options.find(value=>value.trim().startsWith('q='));const quality=q===undefined?1:Number(q.trim().slice(2));
      requested.set(name,Number.isFinite(quality)&&quality>=0&&quality<=1?quality:0);
    }
    const supported=['br','gzip'].map((name,index)=>({name,quality:requested.get(name)??requested.get('*')??0,index})).filter(item=>item.quality>0&&entry.compressed?.[item.name]).sort((a,b)=>b.quality-a.quality||a.index-b.index);
    const selected=supported[0]?.name;
    if(!selected)return{file:output,headers:{Vary:'Accept-Encoding'},etag:'"'+entry.outputHash+'"'};
    const variant=entry.compressed[selected],file=output+(selected==='br'?'.br':'.gz');
    try{
      if(!variant||! /^[a-f0-9]{64}$/.test(variant.hash)||!Number.isSafeInteger(variant.size))throw Error('Invalid compressed asset');
      const stat=fs.statSync(file),key=relative+'\0'+selected,stamp=stat.size+':'+stat.mtimeMs;
      if(this.checked.get(key)!==stamp){if(stat.size!==variant.size||hash(fs.readFileSync(file))!==variant.hash)throw Error('Stale compressed asset');this.checked.set(key,stamp);}
      return{file,headers:{'Content-Encoding':selected,Vary:'Accept-Encoding'},etag:'"'+variant.hash+'"'};
    }catch{throw Object.assign(Error('压缩资源校验失败，请重新构建前端'),{status:503,statusCode:503});}
  }
}

 
class LoginThrottle {
  constructor({ stateFile, clock = Date.now, accountLimit = 10, ipLimit = 20, windowMs = 900000, maxKeys = 10000 } = {}) {
    Object.assign(this, { stateFile, clock, accountLimit, ipLimit, windowMs, maxKeys });
    this.entries = new Map();
    if (stateFile && fs.existsSync(stateFile)) {
      const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      for (const [key, value] of Object.entries(saved)) {
        if (/^[a-f0-9]{64}$/.test(key) && Number.isSafeInteger(value.count) && value.count > 0 && Number.isFinite(value.until) && value.until > clock()) this.entries.set(key, value);
      }
    }
  }
  save() {
    if (!this.stateFile) return;
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    const temp = this.stateFile + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(Object.fromEntries(this.entries)), { mode: 0o600 });
    fs.renameSync(temp, this.stateFile);
  }
  begin(ip, account) {
    const now = this.clock();
    for (const [key, item] of this.entries) if (item.until <= now) this.entries.delete(key);
    const keys = [[hash('ip:' + ip), this.ipLimit], [hash('account:' + account), this.accountLimit]];
    const denied = keys.map(([key, limit]) => this.entries.get(key)).filter((item, index) => item && item.count >= keys[index][1]);
    if (denied.length || this.entries.size + keys.filter(([key]) => !this.entries.has(key)).length > this.maxKeys) {
      const retryAfter = Math.max(1, Math.ceil(((denied.length ? Math.max(...denied.map(item => item.until)) : now + this.windowMs) - now) / 1000));
      throw Object.assign(Error('登录尝试过多，请稍后再试'), { status: 429, statusCode: 429, retryAfter });
    }
    const reserved = keys.map(([key]) => {
      let entry = this.entries.get(key);
      if (!entry) this.entries.set(key, entry = { count: 0, until: now + this.windowMs });
      entry.count++; return [key, entry];
    });
    this.save();
    let completed = false;
    return {
      success: () => {
        if (completed) return; completed = true;
        for (const [key, entry] of reserved) {
          if (this.entries.get(key) !== entry) continue;
          if (--entry.count === 0) this.entries.delete(key);
        }
        this.save();
      },
    };
  }
}

function varyHeader(existing,value){return [...new Set(String(existing||'').split(',').map(item=>item.trim()).filter(Boolean).concat(String(value||'').split(',').map(item=>item.trim()).filter(Boolean)))].join(', ');}
function etagMatches(header,etag){return !!etag&&String(header||'').split(',').some(value=>value.trim()==='*'||value.trim().replace(/^W\//,'')===etag.replace(/^W\//,''));}
module.exports = { blockedAsset, ProtectedAssets, LoginThrottle, varyHeader, etagMatches };
