'use strict';
const fs = require('node:fs');
const {createHash, createHmac, timingSafeEqual, randomBytes} = require('node:crypto');
const digest = s => createHash('sha256').update(String(s)).digest();
const equal = (a,b) => timingSafeEqual(digest(a),digest(b));
const secret = randomBytes(32);
const fallbacks = new Map();
const configured = () => !!process.env.SRC_ADMIN_CREDENTIALS_FILE;
function credentials() {
  const file = process.env.SRC_ADMIN_CREDENTIALS_FILE;
  if (!file) return null;
  const entries = Object.create(null);
  for (const line of fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const at = line.indexOf('='); if (at < 1) continue;
    const key=line.slice(0,at).trim();
    if (Object.hasOwn(entries,key)) throw Error('管理员密码.txt 存在重复配置项');
    entries[key]=line.slice(at+1).trim();
  }
  for (const site of ['main','live','registration']) if (!entries[site] || entries[site].length<12 || entries[site].length>128) throw Error('管理员密码.txt 的三个密码都须为 12–128 个字符');
  return entries;
}
function password(site) { return configured() ? credentials()[site] : fallbacks.get(site); }
function validPassword(site,value) { const expected=password(site); return !!expected && typeof value==='string' && equal(expected,value); }
function stamp(site) { return digest(password(site)).toString('hex'); }
function playerCookie(token='',seconds=0,secure=process.env.COOKIE_SECURE==='true') {
  const domain=process.env.SRC_PLAYER_COOKIE_DOMAIN || '';
  if(domain && (!secure || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(domain))) throw Error('共享玩家 Cookie 需要 HTTPS 和有效父域名');
  return `src_player=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure?'; Secure':''}${domain?'; Domain='+domain:''}`;
}
function cookie(site,token='',seconds=28800) { return `src_${site}_access=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${process.env.COOKIE_SECURE==='true'?'; Secure':''}`; }
function sign(site) { const payload=Buffer.from(JSON.stringify({exp:Date.now()+28800000,stamp:stamp(site)})).toString('base64url'); return cookie(site,payload+'.'+createHmac('sha256',secret).update(site+payload).digest('base64url')); }
function authorized(req,site) {
  if (!password(site)) return false;
  const value=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(`src_${site}_access=`))?.split('=')[1];
  if (!value || value.length>1024) return false;
  const [payload,mac,extra]=value.split('.');
  if (extra || !mac || !equal(mac,createHmac('sha256',secret).update(site+payload).digest('base64url'))) return false;
  try { const data=JSON.parse(Buffer.from(payload,'base64url')); return data.exp>Date.now() && equal(data.stamp,stamp(site)); } catch { return false; }
}
async function accountSession(req) {
  if(req.srcAccountSession)return req.srcAccountSession;
  req.srcAccountSession=(async()=>{
  const url=process.env.SRC_ACCOUNTS_INTERNAL_URL, key=process.env.SRC_ACCOUNTS_BRIDGE_KEY;
  const token=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>/^src_player=[a-f0-9]{64}$/.test(x));
  if (!url || !key || !token) return null;
  try {
    const address=new URL(url); if (!['http:','https:'].includes(address.protocol)||!['127.0.0.1','[::1]','localhost'].includes(address.hostname)||address.username||address.password) return null;
    const response=await fetch(new URL('/api/internal/player-session',address),{headers:{cookie:token,'x-src-bridge':key},signal:AbortSignal.timeout(2000),redirect:'error'});
    if(!response.ok)return null;
    const {player}=await response.json();
    if(!player||typeof player.uuid!=='string'||!(/^[a-f0-9-]{32,36}$/i.test(player.uuid))||typeof player.name!=='string'||!(/^[A-Za-z0-9_]{3,16}$/.test(player.name)))return null;
    const avatar={};
    if(typeof player.avatarVersion==='string'&&/^(?:[a-f0-9]{16,128})?$/i.test(player.avatarVersion))avatar.avatarVersion=player.avatarVersion.toLowerCase();
    if(player.avatarFormat==='skin'||player.avatarFormat==='image')avatar.avatarFormat=player.avatarFormat;
    if(['ready','default','unavailable','stale'].includes(player.avatarState))avatar.avatarState=player.avatarState;
    if(Number.isFinite(player.avatarCheckedAt)&&player.avatarCheckedAt>=0)avatar.avatarCheckedAt=player.avatarCheckedAt;
    return {uuid:player.uuid,name:player.name,admin:player.admin===true,owner:player.owner===true,...avatar};
  } catch { return null; }
  })();
  return req.srcAccountSession;
}
async function accountAdmin(req){return (await accountSession(req))?.admin===true;}
async function accountAvatar(req) {
  const player=await accountSession(req);
  if(!player)return null;
  const address=new URL(process.env.SRC_ACCOUNTS_INTERNAL_URL);
  const token=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>/^src_player=[a-f0-9]{64}$/.test(x));
  if(!token)return null;
  const headers={cookie:token},condition=req.headers['if-none-match'];
  if(typeof condition==='string'&&condition.length<=512&&!/[\r\n\x00-\x1f\x7f]/.test(condition))headers['if-none-match']=condition;
  const response=await fetch(new URL('/api/account/avatar',address),{headers,cache:'no-store',signal:AbortSignal.timeout(15000),redirect:'error'});
  const format=response.headers.get('x-avatar-format')==='skin'?'skin':'image';
  const rawVersion=response.headers.get('x-avatar-version')||'';
  const version=/^(?:[a-f0-9]{16,128})?$/i.test(rawVersion)?rawVersion.toLowerCase():'';
  const rawState=response.headers.get('x-avatar-state');
  const fallback=response.headers.get('x-avatar-source')==='fallback';
  const state=['ready','default','unavailable','stale'].includes(rawState)?rawState:fallback?'unavailable':'ready';
  const rawEtag=response.headers.get('etag')||'';
  let etag=/^(?:W\/)?"[a-zA-Z0-9:_-]{1,180}"$/.test(rawEtag)?rawEtag:'';
  const cacheControl=['ready','default'].includes(state)?'private, max-age=86400':'private, no-store';
  if(response.status===304)return {notModified:true,fallback,format,version,state,etag,cacheControl};
  if(!response.ok||!response.headers.get('content-type')?.startsWith('image/png'))throw Error('头像服务暂不可用');
  const chunks=[];let length=0;
  for await(const chunk of response.body){length+=chunk.length;if(length>131072)throw Error('头像文件过大');chunks.push(chunk);}
  const bytes=Buffer.concat(chunks);
  if(bytes.length<24||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('头像格式无效');
  if(format==='skin'&&(bytes.readUInt32BE(16)!==64||![32,64].includes(bytes.readUInt32BE(20))))throw Error('头像尺寸无效');
  if(!etag&&['ready','default'].includes(state))etag='"'+createHash('sha256').update(player.uuid+'\0'+format+'\0'+state+'\0').update(bytes).digest('hex')+'"';
  return {bytes,fallback,format,version,state,etag,cacheControl};
}
async function logoutAccount(req) {
  const url=process.env.SRC_ACCOUNTS_INTERNAL_URL,key=process.env.SRC_ACCOUNTS_BRIDGE_KEY;
  const token=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>/^src_player=[a-f0-9]{64}$/.test(x));
  if(!url||!key||!token)return;
  const address=new URL(url);if(!['127.0.0.1','[::1]','localhost'].includes(address.hostname))throw Error('账号服务地址必须是本机');
  const response=await fetch(new URL('/api/internal/player-logout',address),{method:'POST',headers:{cookie:token,'x-src-bridge':key},signal:AbortSignal.timeout(2000),redirect:'error'});
  if(!response.ok)throw Error('账号退出失败，请稍后重试');
}
function sameOrigin(req) {
  if (['GET','HEAD','OPTIONS'].includes(req.method)) return true;
  if (req.headers['sec-fetch-site']==='cross-site') return false;
  try { return !req.headers.origin || new URL(req.headers.origin).host===req.headers.host; } catch { return false; }
}
module.exports={playerCookie,configured,credentials,validPassword,authorized,sign,cookie,accountSession,accountAdmin,accountAvatar,logoutAccount,sameOrigin,equal,setFallback:(site,value)=>fallbacks.set(site,value)};
