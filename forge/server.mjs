import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {spawn,execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createGateway,forgeUsername} from './gateway.mjs';
import {createAudit} from './audit.mjs';
import {installGitea} from './install.mjs';
import accounts from '../registration/lib/admin-access.cjs';

const root=path.resolve(import.meta.dirname,'..'),directory=process.env.SRC_FORGE_DATA_DIR||path.join(root,'data/gitea');
const backendPort=Number(process.env.SRC_FORGE_INTERNAL_PORT||3007),port=Number(process.env.PORT||5176);
const publicOrigin=process.env.SRC_FORGE_PUBLIC_ORIGIN||`http://127.0.0.1:${port}`;
const signupOrigin=process.env.SRC_REGISTRATION_PUBLIC_URL||'http://127.0.0.1:5175';
const upstream=`http://127.0.0.1:${backendPort}`,configFile=path.join(directory,'app.ini');
const executable=process.env.SRC_GITEA_BINARY||path.join(root,'runtime',process.platform==='win32'?'gitea.exe':'gitea');
const slash=value=>value.replaceAll('\\','/');
fs.mkdirSync(directory,{recursive:true,mode:0o700});
const secretsFile=path.join(directory,'secrets.json');
if(!fs.existsSync(secretsFile))fs.writeFileSync(secretsFile,JSON.stringify({secret:randomBytes(32).toString('hex'),internal:randomBytes(32).toString('hex')}),{mode:0o600,flag:'wx'});
const secrets=JSON.parse(fs.readFileSync(secretsFile,'utf8'));
fs.writeFileSync(configFile,`APP_NAME = SRC 开源社区
RUN_MODE = prod
WORK_PATH = ${slash(directory)}

[server]
APP_DATA_PATH = ${slash(path.join(directory,'app-data'))}
PROTOCOL = http
HTTP_ADDR = 127.0.0.1
HTTP_PORT = ${backendPort}
ROOT_URL = ${publicOrigin}/
DOMAIN = ${new URL(publicOrigin).hostname}
DISABLE_SSH = true
SSH_ROOT_PATH = ${slash(path.join(directory,'ssh'))}
SSH_CREATE_AUTHORIZED_KEYS_FILE = false
LFS_START_SERVER = false

[database]
DB_TYPE = sqlite3
PATH = ${slash(path.join(directory,'gitea.sqlite'))}
SQLITE_JOURNAL_MODE = WAL

[repository]
ROOT = ${slash(path.join(directory,'repositories'))}
DEFAULT_PRIVATE = public
DISABLE_HTTP_GIT = false

[security]
INSTALL_LOCK = true
SECRET_KEY = ${secrets.secret}
INTERNAL_TOKEN = ${secrets.internal}
REVERSE_PROXY_TRUSTED_PROXIES = 127.0.0.1/32
REVERSE_PROXY_LIMIT = 1
REVERSE_PROXY_AUTHENTICATION_USER = X-WEBAUTH-USER
REVERSE_PROXY_LOGOUT_REDIRECT = ${signupOrigin}/portal

[service]
DISABLE_REGISTRATION = true
REQUIRE_SIGNIN_VIEW = true
ENABLE_PASSWORD_SIGNIN_FORM = false
ENABLE_INTERNAL_SIGNIN = false
ENABLE_BASIC_AUTHENTICATION = false
ENABLE_PASSKEY_AUTHENTICATION = false
ENABLE_REVERSE_PROXY_AUTHENTICATION = true
ENABLE_REVERSE_PROXY_AUTHENTICATION_API = true
ENABLE_REVERSE_PROXY_AUTO_REGISTRATION = false
ENABLE_REVERSE_PROXY_FULL_NAME = true

[session]
COOKIE_SECURE = ${new URL(publicOrigin).protocol==='https:'}
SAME_SITE = lax

[oauth2]
ENABLED = false

[actions]
ENABLED = false

[ui]
DEFAULT_SHOW_FULL_NAME = true

[admin]
USER_DISABLED_FEATURES = change_username,change_full_name,manage_credentials,deletion
EXTERNAL_USER_DISABLE_FEATURES = change_username,change_full_name,manage_credentials,deletion

[log]
MODE = console
LEVEL = warn
`,{mode:0o600});
await installGitea(executable);
await new Promise((resolve,reject)=>{const probe=net.createServer();probe.once('error',()=>reject(Error('Gitea 内部端口已被占用：'+backendPort)));probe.listen(backendPort,'127.0.0.1',()=>probe.close(resolve));});
const env={...process.env,GITEA_WORK_DIR:directory,GITEA_CUSTOM:path.join(directory,'custom')};
if(process.platform==='win32'){
  const git=execFileSync('where.exe',['git'],{encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/)[0];
  const key=Object.keys(env).find(key=>key.toUpperCase()==='PATH')||'PATH';
  env[key]=path.join(path.dirname(path.dirname(git)),'bin')+';'+env[key];
}
const run=args=>execFileSync(executable,[...args,'--work-path',directory,'--config',configFile],{env,cwd:directory,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000});
const templates=path.join(directory,'custom/templates/custom');fs.mkdirSync(templates,{recursive:true});
const mainOrigin=process.env.SRC_MAIN_PUBLIC_ORIGIN||'http://127.0.0.1:5173';
fs.writeFileSync(path.join(templates,'extra_links.tmpl'),`<a class="item" href="${mainOrigin}/open-source/">资源包公示</a><a class="item" href="${mainOrigin}/">SRC 主站</a><a class="item" href="${signupOrigin}/portal">SRC 账号</a>{{if .IsAdmin}}<a class="item" href="/-/src-audit">访问与下载记录</a>{{end}}`);
let child,server,audit,repositoryDb,stopping=false;
async function stop(code=0) {
  if(stopping)return;stopping=true;
  server?.closeAllConnections();if(server?.listening)await new Promise(resolve=>server.close(resolve));
  audit?.close();repositoryDb?.close();
  if(child&&child.exitCode===null){child.kill();await Promise.race([new Promise(resolve=>child.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,4000))]);}
  process.exit(code);
}
process.on('SIGTERM',()=>stop());process.on('SIGINT',()=>stop());
try {
  child=spawn(executable,['web','--work-path',directory,'--config',configFile],{cwd:directory,env,windowsHide:true,stdio:'inherit'});
  let exited=false;child.once('error',()=>{exited=true;});child.once('exit',()=>{exited=true;if(server&&!stopping)stop(1);});
  let ready=false;
  for(let i=0;i<180&&!exited;i++) {
    try{if((await fetch(upstream+'/api/healthz',{signal:AbortSignal.timeout(500)})).ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  if(!ready)throw Error('Gitea 启动失败，请查看 data/logs/forge.log');
  const bridgeFile=path.join(directory,'bridge-token.json');
  let bridge;
  if(fs.existsSync(bridgeFile))bridge=JSON.parse(fs.readFileSync(bridgeFile,'utf8'));
  else {
    if(!/\bsrc-service\b/.test(run(['admin','user','list'])))run(['admin','user','create','--username','src-service','--email','system@accounts.invalid','--admin','--random-password','--must-change-password=false']);
    const token=run(['admin','user','generate-access-token','--username','src-service','--token-name','signup-bridge-'+Date.now(),'--scopes','all','--raw']).trim().split(/\r?\n/).at(-1);
    if(!/^[a-f0-9]{40,128}$/i.test(token))throw Error('代码站内部访问凭据初始化失败');
    bridge={token};fs.writeFileSync(bridgeFile,JSON.stringify(bridge),{mode:0o600,flag:'wx'});
  }
  async function api(route,options={}) {
    const response=await fetch(upstream+'/api/v1'+route,{...options,headers:{Authorization:'token '+bridge.token,'Content-Type':'application/json'},signal:AbortSignal.timeout(5000),redirect:'error'});
    if(response.status===404)return null;
    if(!response.ok)throw Error('代码站账号同步失败：'+response.status);
    return response.status===204?{}:response.json();
  }
  const pending=new Map(),synced=new Map();
  async function ensureUser(player) {
    const username=forgeUsername(player),signature=player.name+'|'+(player.admin===true);
    if(synced.get(username)===signature)return;
    if(pending.has(username)){await pending.get(username);return ensureUser(player);}
    const action=(async()=>{
      const email=username+'@accounts.invalid';
      let user=await api('/users/'+username);
      if(!user)user=await api('/admin/users',{method:'POST',body:JSON.stringify({username,email,full_name:player.name,password:randomBytes(32).toString('hex'),must_change_password:false,send_notify:false})});
      await api('/admin/users/'+username,{method:'PATCH',body:JSON.stringify({login_name:username,full_name:player.name,email,admin:player.admin===true,must_change_password:false})});
      synced.set(username,signature);
    })();
    pending.set(username,action);try{await action;}finally{pending.delete(username);}
  }
  async function resolveGitUser(req) {
    const response=await fetch(upstream+'/api/v1/user',{headers:{Authorization:req.headers.authorization},signal:AbortSignal.timeout(2000),redirect:'error'});
    if(!response.ok)return null;
    const user=await response.json();if(!/^src_[a-f0-9]{32}$/.test(user.login))return null;
    const url=new URL('/api/internal/forge-account',process.env.SRC_ACCOUNTS_INTERNAL_URL);url.searchParams.set('uuid',user.login.slice(4));
    const account=await fetch(url,{headers:{'x-src-bridge':process.env.SRC_ACCOUNTS_BRIDGE_KEY},signal:AbortSignal.timeout(2000)});
    if(!account.ok)return null;
    const {player}=await account.json();return player;
  }
  audit=createAudit(path.join(directory,'access.sqlite'));
  repositoryDb=new DatabaseSync(path.join(directory,'gitea.sqlite'),{readOnly:true});repositoryDb.exec('PRAGMA busy_timeout=3000');
  const attachmentProject=repositoryDb.prepare('SELECT r.owner_name,r.name FROM attachment a JOIN repository r ON r.id=a.repo_id WHERE a.uuid=?');
  const resolveAttachment=uuid=>{const row=attachmentProject.get(uuid);return row?row.owner_name+'/'+row.name:null;};
  server=createGateway({publicOrigin,signupOrigin,upstream,mainOrigin,resolveSession:accounts.accountSession,ensureUser,resolveGitUser,logout:accounts.logoutAccount,audit,resolveAttachment});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,process.env.HOST||'127.0.0.1',resolve);});
  console.log('SRC 开源社区已启动：'+publicOrigin);
}catch(error){console.error(error.message);await stop(1);}
