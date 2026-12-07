import { createHttpsProxy } from './https-proxy.mjs';
import { syncHeaderAssets } from './sync-header.mjs';
import { buildAssets } from './build-assets.mjs';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { parseEnv } from 'node:util';
import { migrateMailPublicUrl } from './public-links.mjs';
import { root, identity, runtimeDir, controlFile, settings, status } from './common.mjs';
import storage from './storage.cjs';
import contentHelpers from '../main/lib/content.js';

let proxy, server, stopping = false, ownsControl = false;
const sites = [], retries = new Set();
let data;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function openBrowser(url) {
  if (process.env.SRC_NO_BROWSER === '1' || process.platform !== 'win32') return;
  const child = spawn('explorer.exe', [url], { windowsHide: true, detached: true, stdio: 'ignore' });
  child.on('error', () => console.log('请在浏览器打开：' + url)); child.unref();
}
function ensureEnv(site, values) {
  const file = path.join(site.data, '.env');
  if (!fs.existsSync(file)) fs.writeFileSync(file, Object.entries(values).map(([k,v]) => `${k}=${v}`).join('\n') + '\n', { flag: 'wx' });
  return parseEnv(fs.readFileSync(file, 'utf8'));
}
async function freePort(port, host) {
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', () => reject(Error(`端口 ${port} 已被其他程序占用。请停止旧网站，或修改 data/settings.json；本工具不会结束其他程序。`)));
    probe.listen(port, host, () => probe.close(resolve));
  });
}
async function healthy(site) {
  try { const response = await fetch(site.url + site.health, { signal: AbortSignal.timeout(1000) }); return response.ok && (await response.json()).ok === true; }
  catch { return false; }
}
async function waitReady(site, child) {
  const until = Date.now() + (site.name==='forge'?360000:20000);
  while (!stopping && site.child === child && child.exitCode === null && Date.now() < until) {
    if (await healthy(site)) { site.ready = true; return; }
    await delay(250);
  }
    if (!stopping) throw Error(`${site.label} 启动失败。请查看 data/logs/${site.name}.log。`);
}
function launch(site) {
  site.ready = false;
  const log = path.join(data.logs, site.name + '.log');
  if (fs.existsSync(log) && fs.statSync(log).size > 10 * 1024 * 1024) fs.renameSync(log, log + '.' + Date.now());
  const fd = fs.openSync(log, 'a');
  fs.writeSync(fd, '\n--- ' + new Date().toISOString() + ' ---\n');
  const child = spawn(process.execPath, [path.join(import.meta.dirname, 'site.mjs'), path.join(site.root, site.entry)], {
    cwd: site.root, env: site.env, windowsHide: true, stdio: ['ignore', fd, fd, 'ipc'],
  });
  fs.closeSync(fd); site.child = child;
  child.on('error', error => { console.error(`${site.label}：${error.message}`); shutdown(1); });
  child.on('exit', () => {
    site.ready = false;
    if (stopping) return;
    site.failures = site.failures.filter(time => time > Date.now() - 60000); site.failures.push(Date.now());
    if (site.failures.length > 3) { console.error(`${site.label} 连续启动失败，请查看日志。`); shutdown(1); return; }
    console.log(`${site.label} 已退出，3 秒后尝试重启。`);
    const timer = setTimeout(() => {
      retries.delete(timer); if (stopping) return;
      const next = launch(site); waitReady(site, next).catch(error => { console.error(error.message); shutdown(1); });
    }, 3000); retries.add(timer);
  });
  return child;
}
async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const timer of retries) clearTimeout(timer);
    console.log('\n正在停止网站并保存数据…');
  await proxy?.stop();
  await Promise.all(sites.map(site => new Promise(resolve => {
    const child = site.child;
    if (!child || child.exitCode !== null || !child.pid) return resolve();
    const timer = setTimeout(() => { child.kill(); resolve(); }, 8500);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    if (child.connected) child.send('stop', error => { if (error) child.kill(); }); else child.kill();
  })));
  if (ownsControl) { try { fs.unlinkSync(controlFile); } catch {} }
  if (server?.listening) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  console.log('网站已停止。'); process.exit(code);
}
process.on('SIGINT', () => shutdown()); process.on('SIGTERM', () => shutdown());

try {
  if (Number(process.versions.node.split('.')[0]) < 24) throw Error('需要 Node.js 24 或更新版本。请保留 runtime/node.exe。');
  const config = settings(), home = `http://127.0.0.1:${config.ports.launcher}`;
  const existing = await status(config.ports.launcher);
  if (existing?.identity === identity) { console.log('此文件夹的网站已经在运行。'); openBrowser(home); process.exit(0); }
  for(const port of [config.ports.main,config.ports.live,config.ports.registration,config.ports.launcher])await freePort(port,'127.0.0.1');
  data=storage.initializeStorage(root);
  if(data.migrated)console.log('三个站点的数据已迁移到 data 文件夹，更新代码时请保留整个 data 文件夹。');
  syncHeaderAssets(root);
  buildAssets(root);
  fs.mkdirSync(runtimeDir, { recursive: true }); fs.mkdirSync(data.logs, { recursive: true });
  const token = randomBytes(32).toString('hex');
  for (const [name, label, entry, health] of [
    ['main','主网站','server.js','/api/health'], ['live','Live 实时比赛','deploy/start.mjs','/api/v1/health'], ['registration','报名与玩家登录','server.mjs','/api/health'],
  ]) sites.push({ name, label, entry, health, root: path.join(root, name), data:data[name], port: config.ports[name], url: `http://127.0.0.1:${config.ports[name]}`, publicUrl: config.publicOrigins[name], ready: false, failures: [] });
  if(config.forgeEnabled){
    await freePort(config.ports.gitea,'127.0.0.1');fs.mkdirSync(data.forge,{recursive:true,mode:0o700});
    sites.push({name:'forge',label:'开源社区',entry:'server.mjs',health:'/api/health',root:path.join(root,'forge'),data:data.forge,port:config.ports.forge,url:`http://127.0.0.1:${config.ports.forge}`,publicUrl:config.publicOrigins.forge,ready:false,failures:[]});
  }
  server = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Frame-Options', 'DENY');
    if (req.headers.host !== `127.0.0.1:${config.ports.launcher}`) { res.writeHead(403); return res.end(); }
    if (req.url === '/status' && req.method === 'GET') {
      res.setHeader('Content-Type','application/json'); return res.end(JSON.stringify({ identity, stopping, sites: sites.map(s => ({ name:s.name, ready:s.ready, pid:s.child?.pid })) }));
    }
    if (req.url === '/stop' && req.method === 'POST' && req.headers['x-src-launcher'] === token) {
      res.end('Stopping'); setImmediate(() => shutdown()); return;
    }
    if (req.url !== '/' || req.method !== 'GET') { res.writeHead(404); return res.end(); }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
    res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="15"><title>SRC 网站启动入口</title><style>body{margin:0;background:#eef8f7;color:#215353;font:16px/1.7 'Microsoft YaHei',sans-serif}main{max-width:760px;margin:60px auto;padding:24px}h1{margin-bottom:4px}p{color:#557875}.card{background:white;border:1px solid #d5e7e4;border-radius:18px;padding:24px;margin:18px 0;display:flex;flex-wrap:wrap;gap:12px;align-items:center}.card strong{flex:1;min-width:190px}a{color:#187c77}a.open{background:#237f7a;color:white;padding:8px 16px;border-radius:9px;text-decoration:none}small{display:block;color:#6a8a86}.note{padding:18px;border-left:3px solid #2d928a;background:#e1f1ef}</style><main><h1>SRC 网站已启动</h1><p>点击下面的入口打开网站。此页每 15 秒更新一次状态。</p>${sites.map(site => `<div class="card"><strong>${esc(site.label)}<small>${esc(site.publicUrl)} · ${site.ready ? '运行中' : '正在启动 / 恢复'}</small></strong><a class="open" href="${site.publicUrl}/" target="_blank" rel="noopener">打开网站 ↗</a><a href="${site.publicUrl}/admin" target="_blank" rel="noopener">管理后台</a></div>`).join('')}<p><a href="${sites[2].publicUrl}/login" target="_blank" rel="noopener">打开玩家登录 →</a></p><div class="note">${config.httpsEnabled ? "已配置 HTTPS 域名。Windows 防火墙与云服务器安全组放行 TCP 80、443。证书首次签发需要 DNS 解析正确；服务就绪不代表证书已签发，可查看 logs/https.log。" : config.publicIp ? `${sites.some(s=>config.publicPorts[s.name]!==s.port) ? "已配置端口映射。Windows 放行内部 TCP" : "已配置独立 IP 直连。Windows 防火墙与云服务器安全组放行 TCP"} ${sites.map(s=>s.port).join("、")}；玩家使用上方外网地址。当前使用 HTTP。` : "当前使用本机地址。"} 停止网站请双击 stop.bat。</div><p>请保留启动窗口。关闭远程桌面的连接不会主动停止本启动器，但注销 Windows、关机或关闭启动窗口会停止网站。后台登录信息见文件夹内“后台登录说明.txt”。</p></main></html>`);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.ports.launcher, '127.0.0.1', resolve); });
  ownsControl = true;
  fs.writeFileSync(controlFile, JSON.stringify({ identity, port: config.ports.launcher, token, pid: process.pid }), { mode: 0o600 });
  for (const site of sites) await freePort(site.port, config.listenHost);
  if (config.httpsEnabled && !config.externalHttpsProxy) {
    await freePort(80,'0.0.0.0'); await freePort(443,'0.0.0.0');
    proxy=createHttpsProxy(root,config,error=>{console.error(error.message);shutdown(1);},data);
    proxy.prepare();
  }
  const main = sites[0], live = sites[1], registration = sites[2];
  migrateMailPublicUrl(registration.data, registration.publicUrl);
  const siteLinks = {public:Object.fromEntries(sites.map(s=>[s.name,s.publicUrl+'/'])),local:Object.fromEntries(sites.map(s=>[s.name,s.url+'/']))};
  for (const site of sites.filter(s=>s.name!=='forge')) fs.writeFileSync(path.join(site.root,'public/site-links.json'),JSON.stringify(siteLinks,null,2));
  main.fileEnv = ensureEnv(main, {HOST:'127.0.0.1',PORT:main.port});
  live.fileEnv = ensureEnv(live, {SRC_HOST:'127.0.0.1',SRC_PORT:live.port,SRC_API_KEY:randomBytes(32).toString('hex'),SRC_ADMIN_KEY:randomBytes(32).toString('hex'),SRC_SEED:'empty',SRC_DISABLE_AUTH:'false'});
  registration.fileEnv = ensureEnv(registration, {HOST:'127.0.0.1',PORT:registration.port,COOKIE_SECURE:'false',ADMIN_PASSWORD:randomBytes(18).toString('hex')});
  const credentialFile=data.credentials;
  if(!fs.existsSync(credentialFile)){
    let oldMain='';try{oldMain=JSON.parse(fs.readFileSync(path.join(main.data,'config/admin.json'),'utf8')).password||'';}catch{}
    const suitable=value=>typeof value==='string'&&value.length>=12&&value.length<=128&&!/[\r\n]/.test(value);
    fs.writeFileSync(credentialFile,'\ufeff'+[
      '# SRC 三个网站的后台密码（只需输入密码，不需要用户名）',
      '# 每行等号后为密码，12–128 个字符。保存为 UTF-8；保存后立即生效。',
      '# 修改某站密码会让该站的密码登录会话失效；玩家管理员权限不受影响。',
      '# 请勿把本文件发给玩家或放入 public 文件夹。',
      'main='+(suitable(oldMain)?oldMain:randomBytes(18).toString('hex')),
      'live='+(suitable(live.fileEnv.SRC_ADMIN_KEY)?live.fileEnv.SRC_ADMIN_KEY:randomBytes(18).toString('hex')),
      'registration='+(suitable(registration.fileEnv.ADMIN_PASSWORD)?registration.fileEnv.ADMIN_PASSWORD:randomBytes(18).toString('hex')),
      '', '# forever_ning 的固定邮箱为 710412233@qq.com；邮箱注册后自动获得三个网站的管理员权限。',
      '# 添加其他管理员：报名后台 → 管理员账号。', '',
    ].join('\r\n'),{flag:'wx',mode:0o600});
  }
  const bridgeKey=randomBytes(32).toString('hex');
  for (const site of sites) {
    site.env = {...process.env, ...site.fileEnv,SRC_ENV_FILE:path.join(site.data,'.env'),COOKIE_SECURE:String(config.httpsEnabled),SRC_PLAYER_COOKIE_DOMAIN:config.playerCookieDomain || '',SRC_ADMIN_CREDENTIALS_FILE:credentialFile,SRC_MAIN_CONFIG_FILE:path.join(main.data,'config/site.json'),SRC_ACCOUNTS_INTERNAL_URL:registration.url,SRC_ACCOUNTS_BRIDGE_KEY:bridgeKey,SRC_SITE_BRIDGE_KEY:bridgeKey,SRC_MAIN_INTERNAL_URL:main.url,SRC_REGISTRATION_INTERNAL_URL:registration.url,SRC_LIVE_INTERNAL_URL:live.url,SRC_FORGE_PUBLIC_ORIGIN:config.publicOrigins.forge||'',SRC_TMLST_PUBLIC_ORIGIN:config.publicOrigins.tmlst||'',SRC_REGISTRATION_PUBLIC_URL:registration.publicUrl,SRC_MAIN_PUBLIC_ORIGIN:main.publicUrl};
    if (site.name === 'live') Object.assign(site.env, {SRC_LIVE_PUBLIC_ORIGIN:live.publicUrl,SRC_HOST:config.listenHost,SRC_PORT:String(site.port),SRC_DATA_FILE:path.join(site.data,'leaderboard.json'),SRC_MAIN_ORIGIN:main.publicUrl,SRC_ALLOW_HTTP_MAIN_ORIGIN:String(!config.httpsEnabled),SRC_TRUST_PROXY:String(config.httpsEnabled)});
    else Object.assign(site.env, {HOST:config.listenHost,PORT:String(site.port)});
    if (site.name === 'registration') Object.assign(site.env, {DATA_DIR:site.data,SRC_REGISTRATION_PUBLIC_URL:registration.publicUrl,SRC_MAIN_ORIGIN:main.publicUrl,TRUSTED_PROXY_IPS:config.httpsEnabled?'127.0.0.1,::1':''});
    if (site.name === 'main') Object.assign(site.env,{SRC_STATE_DIR:site.data,SRC_LOCAL_LIVE_ORIGIN:live.publicUrl,SRC_LOCAL_MAIN_ORIGIN:main.publicUrl,SRC_LOCAL_LIVE_PORT:String(live.port)});
    if (site.name === 'forge') Object.assign(site.env,{SRC_FORGE_DATA_DIR:data.forge,SRC_FORGE_INTERNAL_PORT:String(config.ports.gitea)});
  }
  const mainFile = path.join(main.data, 'config/site.json');
  const content = JSON.parse(fs.readFileSync(mainFile, 'utf8').replace(/^\uFEFF/,''));
  const previousContent = JSON.stringify(content.content);
  content.content = contentHelpers.normalizeContent(content.content);
  if (previousContent !== JSON.stringify(content.content) || content.links.register.url !== registration.publicUrl + '/' || content.links.live?.url !== live.publicUrl + '/' || content.content.live.url !== live.publicUrl + '/' || content.content.live.disabled !== false) {
    const backup = mainFile + '.before-portable.bak'; if (!fs.existsSync(backup)) fs.copyFileSync(mainFile,backup);
    if (content.links.live?.url !== live.publicUrl + '/') {
      const liveBackup = mainFile + '.before-live-link-fix.bak'; if (!fs.existsSync(liveBackup)) fs.copyFileSync(mainFile,liveBackup);
    }
    content.links.register.url = registration.publicUrl + '/';
    content.links.live = {...content.links.live, url:live.publicUrl + '/'};
    content.content.live.url = live.publicUrl + '/';
    content.content.live.disabled = false;
    const temp = mainFile + '.tmp'; fs.writeFileSync(temp,JSON.stringify(content,null,2)); fs.renameSync(temp,mainFile);
  }
  const info = path.join(root,'后台登录说明.txt');
  if(fs.existsSync(info)&&!fs.existsSync(info+'.before-accounts.bak'))fs.copyFileSync(info,info+'.before-accounts.bak');
  fs.writeFileSync(info,'\ufeff'+[
    '三个后台的密码请查看并修改 data/管理员密码.txt。只输入密码即可进入后台。',
    ...sites.map(site=>site.label+' 后台：'+site.publicUrl+'/admin'),
    '', '玩家首次使用需验证邮箱并设置密码。forever_ning 仅可绑定 710412233@qq.com，注册后自动获得全部管理权限。',
    '其他管理员：报名后台 → 管理员账号 → 输入已注册玩家的 MC ID。',
    '先用文件中的密码进入报名后台 → 邮件设置，保存 QQ SMTP 授权码并发送测试邮件，再使用邮箱验证码。',
    'MC 上报使用 data/live/.env 中的 SRC_API_KEY，与玩家账号和后台密码相互独立。',
    '修改管理员密码不会重置数据库、活动、报名或 SMTP 配置。',
    config.httpsEnabled ? '三个网站使用 HTTPS；内部端口仅监听本机。' : '目前公网使用 HTTP，登录密码会通过未加密连接传输；正式收集玩家密码前请配置 HTTPS。',
  ].join('\r\n'));
  const started = sites.map(site => [site, launch(site)]);
  await Promise.all(started.map(([site, child]) => waitReady(site, child)));
  storage.markStorageReady(root);
  if (!stopping && proxy) await proxy.start();
  if (!stopping) {
    if (proxy) console.log('HTTPS 入口已启动，首次证书签发情况请查看 data/logs/https.log。');
    console.log('\n网站启动成功：'); for (const site of sites) console.log(`${site.label}：${site.publicUrl}`);
    console.log(`启动入口：${home}\n${process.platform==='win32'?'请保留此窗口。停止时双击 stop.bat。':'停止时使用部署目录中的 Compose 命令。'}\n后台信息：${info}`);
    openBrowser(home);
  }
} catch (error) {
  console.error('\n启动失败：' + (error.code === 'EADDRINUSE' ? '启动器端口已被占用，请检查是否从另一个文件夹启动了网站。' : error.message));
  await shutdown(1);
}
