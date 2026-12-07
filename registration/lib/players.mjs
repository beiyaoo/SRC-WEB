import adminAccess from './admin-access.cjs';
import {randomBytes, randomInt, createHash} from 'node:crypto';
import {passwordHash,checkPassword as matches,passwordNeedsUpgrade} from './passwords.mjs';
import {HttpError} from './validation.mjs';
import protection from './web-protection.cjs';
import { normalizeStreamUrl, streamPlayerIds } from './player-streams.mjs';
import { createMinecraftSync } from './player-minecraft.mjs';
const digest = token => createHash('sha256').update(token).digest('hex');
const tokenFrom = req => (req.headers.cookie || '').split(';').map(x=>x.trim()).find(x=>x.startsWith('src_player='))?.slice(11);
const validName = name => typeof name === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(name);
export function createProfileLookup(fetchProfile = fetch) {
  const cache = new Map(), pending = new Map();
  return async function lookup(input) {
    const name = typeof input === 'string' ? input.trim() : '';
    if (!validName(name)) throw new HttpError(400, 'MC ID 应为 3–16 位英文字母、数字或下划线');
    const key = name.toLowerCase(), saved = cache.get(key);
    if (saved?.expires > Date.now()) return saved.profile;
    if (pending.has(key)) return pending.get(key);
    if (pending.size >= 32) throw new HttpError(503, '账号查询繁忙，请稍后重试');
    const request = (async () => {
      try {
        const response = await fetchProfile(`https://api.minecraftservices.com/minecraft/profile/lookup/name/${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(8000), redirect: 'error' });
        if ([204, 404].includes(response.status)) throw new HttpError(404, '没有找到这个 Java 版 MC 账号，请检查 ID');
        if (!response.ok) throw new Error('Profile service unavailable');
        const chunks = []; let size = 0;
        for await (const chunk of response.body) { size += chunk.length; if (size > 16384) throw new Error('Profile too large'); chunks.push(chunk); }
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!/^[a-f0-9]{32}$/i.test(data.id) || !validName(data.name) || data.name.toLowerCase() !== key) throw new Error('Invalid profile');
        const id = data.id.toLowerCase();
        const profile = { uuid: `${id.slice(0,8)}-${id.slice(8,12)}-${id.slice(12,16)}-${id.slice(16,20)}-${id.slice(20)}`, name: data.name };
        if (cache.size >= 512) cache.delete(cache.keys().next().value);
        cache.set(key, { profile, expires: Date.now() + 300000 });
        return profile;
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(503, '暂时无法连接 Minecraft 账号服务，请稍后重试');
      }
    })();
    pending.set(key, request);
    try { return await request; } finally { pending.delete(key); }
  };
}


export const normalizeEmail=value=>{
  const email=typeof value==='string'?value.trim().toLowerCase():'';
  if(email.length>254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/i.test(email))throw new HttpError(400,'请填写有效的邮箱地址');
  return email;
};
const validatePassword=value=>{if(typeof value!=='string'||value.length<8||value.length>128)throw new HttpError(400,'密码须为 8–128 个字符');return value;};
const ownerName='forever_ning', ownerEmail='710412233@qq.com';
export function createPlayers(db,secure,lookup=createProfileLookup(),mailer, loginOptions = {}) {
  const loginThrottle = new protection.LoginThrottle(loginOptions);
  db.exec(`CREATE TABLE IF NOT EXISTS players (uuid TEXT PRIMARY KEY,name TEXT NOT NULL,verification TEXT NOT NULL DEFAULT 'name-only',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS player_sessions (token TEXT PRIMARY KEY,uuid TEXT NOT NULL REFERENCES players(uuid),expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS player_previews (token TEXT PRIMARY KEY,uuid TEXT NOT NULL,name TEXT NOT NULL,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS account_codes(email TEXT NOT NULL,purpose TEXT NOT NULL,hash TEXT NOT NULL,salt TEXT NOT NULL,expires INTEGER NOT NULL,sent INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,used INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(email,purpose));
    CREATE TABLE IF NOT EXISTS account_mail_limits(email TEXT PRIMARY KEY,day INTEGER NOT NULL,count INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS account_admins(uuid TEXT PRIMARY KEY REFERENCES players(uuid),created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS account_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
  const columns=db.prepare('PRAGMA table_info(players)').all();
  for(const [name,type] of [['email','TEXT'],['password_hash','TEXT'],['stream_url',"TEXT NOT NULL DEFAULT ''"],['sync_minecraft','INTEGER NOT NULL DEFAULT 1'],['minecraft_synced_at','INTEGER'],['minecraft_skin_hash',"TEXT NOT NULL DEFAULT ''"],['minecraft_skin_checked_at','INTEGER']])if(!columns.some(c=>c.name===name))db.exec(`ALTER TABLE players ADD COLUMN ${name} ${type}`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_players_email ON players(email COLLATE NOCASE) WHERE email IS NOT NULL');
  if(!db.prepare('PRAGMA table_info(submissions)').all().some(c=>c.name==='player_uuid'))db.exec('ALTER TABLE submissions ADD COLUMN player_uuid TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_submissions_player_uuid ON submissions(round_id,player_uuid)');
   
  if(!db.prepare("SELECT value FROM account_settings WHERE key='email_migration'").get()) {
    db.exec("DELETE FROM player_sessions; DELETE FROM player_previews; INSERT INTO account_settings VALUES('email_migration','1')");
  }
  if(!db.prepare("SELECT value FROM account_settings WHERE key='owner_uuid'").get()){
    const existing=db.prepare("SELECT uuid FROM players WHERE name=? COLLATE NOCASE AND email=? COLLATE NOCASE AND verification='email'").get(ownerName,ownerEmail);
    if(existing)db.prepare("INSERT OR IGNORE INTO account_settings VALUES('owner_uuid',?)").run(existing.uuid);
  }
  const isOwner=row=>!!row&&row.verification==='email'&&row.email?.toLowerCase()===ownerEmail&&db.prepare("SELECT value FROM account_settings WHERE key='owner_uuid'").get()?.value===row.uuid;
  const publicPlayer=row=>row?{uuid:row.uuid,name:row.name,email:row.email||null,verification:row.verification||'preview',admin:isOwner(row)||!!db.prepare('SELECT uuid FROM account_admins WHERE uuid=?').get(row.uuid),owner:isOwner(row),avatarVersion:row.minecraft_skin_hash||'',avatarState:row.minecraft_skin_hash?'ready':row.minecraft_skin_checked_at!=null?'default':'unavailable',avatarCheckedAt:row.minecraft_skin_checked_at??null,avatarFormat:'skin',avatarUrl:`/api/player/avatar/${row.uuid}.png?v=${row.minecraft_skin_hash||''}`,streamUrl:row.stream_url||'',syncMinecraft:row.sync_minecraft!==0,minecraftSyncedAt:row.minecraft_synced_at||null}:null;
  const cookie=(token,seconds=2592000)=>adminAccess.playerCookie(token,seconds,secure);
  const minecraft = createMinecraftSync({
    lookupUuid: loginOptions.lookupUuid,
    clock: loginOptions.minecraftClock || Date.now,
    read: uuid => db.prepare('SELECT * FROM players WHERE uuid=?').get(uuid),
    apply(uuid,profile,now){
      db.exec('BEGIN IMMEDIATE');
      try {
        const row=db.prepare("SELECT * FROM players WHERE uuid=? AND verification='email'").get(uuid);
        if(!row)throw new HttpError(401,'请先登录玩家账号');
        if(db.prepare("SELECT uuid FROM players WHERE name=? COLLATE NOCASE AND uuid<>? AND verification='email'").get(profile.name,uuid))throw new HttpError(409,'当前 MC ID 与站内其他账号冲突，请联系管理员；账号尚未修改');
        const skinHash=Object.hasOwn(profile,'skinHash')?profile.skinHash:row.minecraft_skin_hash;
        const checkedAt=Object.hasOwn(profile,'skinHash')?now:row.minecraft_skin_checked_at;
        db.prepare('UPDATE players SET name=?,minecraft_skin_hash=?,minecraft_skin_checked_at=?,minecraft_synced_at=?,updated_at=CASE WHEN name<>? OR minecraft_skin_hash<>? THEN ? ELSE updated_at END WHERE uuid=?').run(profile.name,skinHash,checkedAt,now,profile.name,skinHash,now,uuid);
        const fresh=db.prepare('SELECT * FROM players WHERE uuid=?').get(uuid);db.exec('COMMIT');return fresh;
      }catch(error){db.exec('ROLLBACK');throw error;}
    },
  });
  const currentRow=req=>{const token=tokenFrom(req);if(!token||!/^[a-f0-9]{64}$/.test(token))return null;return db.prepare("SELECT p.* FROM players p JOIN player_sessions s ON p.uuid=s.uuid WHERE s.token=? AND s.expires>? AND p.verification='email'").get(digest(token),Date.now())||null;};
  const current=req=>{const row=currentRow(req);if(row)minecraft.queue(row.uuid);return publicPlayer(row);};
  function recordSkin(req,image,expected){
    const row=currentRow(req);if(!row)throw new HttpError(401,'请先登录玩家账号');
    if(expected&&(row.minecraft_skin_hash!==expected.version||(row.minecraft_skin_checked_at??null)!==expected.checkedAt))return publicPlayer(row);
    if(!image||!['ready','default'].includes(image.state)||typeof image.version!=='string'
      ||(image.state==='ready'&&!/^[a-f0-9]{32,64}$/.test(image.version))||(image.state==='default'&&image.version!==''))throw new HttpError(503,'尚未获取有效皮肤，原资料已保留');
    const now=loginOptions.minecraftClock?.()??Date.now();
    db.prepare('UPDATE players SET minecraft_skin_hash=?,minecraft_skin_checked_at=?,updated_at=CASE WHEN minecraft_skin_hash<>? THEN ? ELSE updated_at END WHERE uuid=?').run(image.version,now,image.version,now,row.uuid);
    return publicPlayer(db.prepare('SELECT * FROM players WHERE uuid=?').get(row.uuid));
  }
  function issue(req,row){const token=randomBytes(32).toString('hex');const previous=tokenFrom(req);if(previous)db.prepare('DELETE FROM player_sessions WHERE token=?').run(digest(previous));db.prepare('DELETE FROM player_sessions WHERE expires<?').run(Date.now());db.prepare('INSERT INTO player_sessions VALUES(?,?,?)').run(digest(token),row.uuid,Date.now()+2592000000);return {player:publicPlayer(row),cookie:cookie(token)};}
  function consume(email,purpose,code){
    const row=db.prepare('SELECT * FROM account_codes WHERE email=? AND purpose=?').get(email,purpose);
    if(!row||row.used||row.expires<=Date.now()||row.attempts>=5)throw new HttpError(400,'验证码无效或已过期，请重新获取');
    db.prepare('UPDATE account_codes SET attempts=attempts+1 WHERE email=? AND purpose=?').run(email,purpose);
    if(typeof code!=='string'||!/^\d{6}$/.test(code)||digest(row.salt+code)!==row.hash)throw new HttpError(400,'验证码不正确');
    db.prepare('UPDATE account_codes SET used=1 WHERE email=? AND purpose=?').run(email,purpose);
  }
  function previewRow(token){if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))throw new HttpError(400,'请先查找并确认 MC 头像');const row=db.prepare('SELECT * FROM player_previews WHERE token=? AND expires>?').get(digest(token),Date.now());if(!row)throw new HttpError(410,'头像确认已过期，请重新查找 MC ID');return row;}
  function reserve(row,email){
    const pinned=db.prepare("SELECT value FROM account_settings WHERE key='owner_uuid'").get()?.value;
    if((row.name.toLowerCase()===ownerName||row.uuid===pinned)&&email!==ownerEmail)throw new HttpError(403,'此管理员账号只能使用预设邮箱注册');
    if(row.name.toLowerCase()===ownerName&&pinned&&pinned!==row.uuid)throw new HttpError(403,'管理员 MC 身份已固定，请联系服务器管理者');
  }
  function ensureUnregistered(profile,email){
    const fields={};
    if(email&&db.prepare('SELECT uuid FROM players WHERE email=? COLLATE NOCASE').get(email))fields.email='该邮箱已注册';
    if(profile&&db.prepare("SELECT uuid FROM players WHERE verification='email' AND (uuid=? OR name=? COLLATE NOCASE)").get(profile.uuid,profile.name))fields.name='该 MC ID 已注册';
    if(Object.keys(fields).length)throw new HttpError(409,Object.values(fields).join('，')+'，请登录或重置密码',fields);
  }
  return {
    current,
    recordSkin,
    async refreshSkin(req,input,fetchSkin){
      const row=currentRow(req);if(!row)throw new HttpError(401,'请先登录玩家账号');
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length)throw new HttpError(400,'刷新皮肤仅使用当前账号已绑定的 UUID，请勿提交其他资料');
      let image;
      try{image=await fetchSkin(row.uuid);}catch(cause){
        const error=new HttpError(503,'暂时无法刷新 Minecraft 皮肤，请稍后重试；原头像与账号资料已保留');
        error.skin={state:cause.skin?.state==='stale'?'stale':'unavailable',version:row.minecraft_skin_hash||'',retryAfter:60};throw error;
      }
      const player=recordSkin(req,image);return {player,skin:{state:image.state,version:image.version}};
    },
    updateMinecraft(req,input){
      const row=currentRow(req);if(!row)throw new HttpError(401,'请先登录玩家账号');
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==1||!Object.hasOwn(input,'syncMinecraft')||typeof input.syncMinecraft!=='boolean')throw new HttpError(400,'请提供 Minecraft 自动同步开关，不能更换 UUID 或手动填写 MC ID');
      db.prepare('UPDATE players SET sync_minecraft=? WHERE uuid=?').run(input.syncMinecraft?1:0,row.uuid);
      if(input.syncMinecraft)minecraft.queue(row.uuid);
      return publicPlayer(db.prepare('SELECT * FROM players WHERE uuid=?').get(row.uuid));
    },
    async syncMinecraft(req,input){
      const row=currentRow(req);if(!row)throw new HttpError(401,'请先登录玩家账号');
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>key!=='name'))throw new HttpError(400,'仅可填写同一 Minecraft 账号改名后的 MC ID，不能更换 UUID 或修改其他资料');
      if(Object.hasOwn(input,'name')&&(typeof input.name!=='string'||!/^[A-Za-z0-9_]{3,16}$/.test(input.name)))throw new HttpError(400,'MC ID 应为 3–16 位英文字母、数字或下划线');
      return publicPlayer(await minecraft.refresh(row.uuid,{force:true,expectedName:input.name}));
    },
    updateProfile(req,input){
      const player=current(req);
      if(!player)throw new HttpError(401,'请先登录玩家账号');
      if(!input||typeof input!=='object'||Array.isArray(input)||!Object.hasOwn(input,'streamUrl')||Object.keys(input).some(key=>key!=='streamUrl'))throw new HttpError(400,'请提供要修改的 B站直播链接');
      const streamUrl=normalizeStreamUrl(input.streamUrl);
      db.prepare('UPDATE players SET stream_url=?,updated_at=? WHERE uuid=?').run(streamUrl,Date.now(),player.uuid);
      return publicPlayer(db.prepare('SELECT * FROM players WHERE uuid=?').get(player.uuid));
    },
    streams(ids){
      const requested=streamPlayerIds(ids);
      const byUuid=db.prepare("SELECT name,stream_url FROM players WHERE replace(lower(uuid),'-','')=? AND verification='email'");
      const byName=db.prepare("SELECT name,stream_url FROM players WHERE name=? COLLATE NOCASE AND verification='email'");
      return requested.flatMap(id=>{const row=id.includes('-')?byUuid.get(id.replaceAll('-','')):byName.get(id);return row?[{id,name:row.name,streamUrl:row.stream_url||''}]:[];});
    },
    forgeAccount(uuid){
      if(typeof uuid!=='string'||!/^[a-f0-9]{32}$/i.test(uuid))return null;
      const row=db.prepare("SELECT * FROM players WHERE replace(uuid,'-','')=? COLLATE NOCASE AND verification='email'").get(uuid);
      const player=publicPlayer(row);return player?{uuid:player.uuid,name:player.name,admin:player.admin,owner:player.owner}:null;
    },
    checkRegistration(input){ensureUnregistered(null,normalizeEmail(input.email));return {ok:true};},
    async preview(name,purpose){const profile=await lookup(name);if(purpose==='register')ensureUnregistered(profile);const token=randomBytes(32).toString('hex');db.prepare('DELETE FROM player_previews WHERE expires<?').run(Date.now());db.prepare('INSERT INTO player_previews VALUES(?,?,?,?)').run(digest(token),profile.uuid,profile.name,Date.now()+1800000);return {player:{name:profile.name,uuid:profile.uuid,avatarUrl:`/api/player/avatar/${profile.name}.png`},confirmation:token};},
    async sendCode(input){
      const email=normalizeEmail(input.email),purpose=input.purpose;
      if(!['register','login','reset'].includes(purpose))throw new HttpError(400,'验证码用途无效');
      if(purpose==='register'){const profile=previewRow(input.confirmation);ensureUnregistered(profile,email);reserve(profile,email);}
      mailer?.ready();if(!mailer)throw new HttpError(503,'邮件服务尚未配置');
      const now=Date.now(),day=Math.floor(now/86400000);
      const latest=db.prepare('SELECT MAX(sent) sent FROM account_codes WHERE email=?').get(email);
      if(latest?.sent>now-60000)throw new HttpError(429,'请等待 60 秒后再获取验证码');
      const limit=db.prepare('SELECT * FROM account_mail_limits WHERE email=?').get(email);
      if(limit?.day===day&&limit.count>=20)throw new HttpError(429,'该邮箱今天获取验证码的次数已达上限');
      db.prepare('INSERT INTO account_mail_limits VALUES(?,?,1) ON CONFLICT(email) DO UPDATE SET day=excluded.day,count=CASE WHEN account_mail_limits.day=excluded.day THEN account_mail_limits.count+1 ELSE 1 END').run(email,day);
      const code=String(randomInt(0,1000000)).padStart(6,'0'),salt=randomBytes(24).toString('hex');
      const account=db.prepare("SELECT uuid FROM players WHERE email=? AND verification='email'").get(email);
      db.prepare('INSERT INTO account_codes VALUES(?,?,?,?,?,?,0,0) ON CONFLICT(email,purpose) DO UPDATE SET hash=excluded.hash,salt=excluded.salt,expires=excluded.expires,sent=excluded.sent,attempts=0,used=0').run(email,purpose,digest(salt+code),salt,now+600000,now);
      if(purpose!=='register'&&!account) {db.prepare('UPDATE account_codes SET used=1 WHERE email=? AND purpose=?').run(email,purpose);return {ok:true,message:'若邮箱符合条件，验证码将发送到你的邮箱，10 分钟内有效。'};}
      try{await mailer.deliver({to:email,subject:'SRC 账号验证码',text:`你正在${{register:'注册 SRC 账号',login:'登录 SRC 账号',reset:'重置 SRC 账号密码'}[purpose]}。\n验证码：${code}\n10 分钟内有效，请勿向他人透露。若不是你本人操作，请忽略本邮件。`});}
      catch {db.prepare('UPDATE account_codes SET used=1 WHERE email=? AND purpose=? AND salt=?').run(email,purpose,salt);throw new HttpError(503,'验证码邮件发送失败，请稍后重试或联系管理员检查邮件设置');}
      return {ok:true,message:'若邮箱符合条件，验证码将发送到你的邮箱，10 分钟内有效。'};
    },
    async register(req,input){
      const syncMinecraft=input.syncMinecraft===undefined?true:input.syncMinecraft;
      if(typeof syncMinecraft!=='boolean')throw new HttpError(400,'Minecraft 自动同步开关须为布尔值');
      const email=normalizeEmail(input.email),password=validatePassword(input.password),profile=previewRow(input.confirmation);ensureUnregistered(profile,email);reserve(profile,email);
      consume(email,'register',input.code);const stored=await passwordHash(password);
      db.exec('BEGIN IMMEDIATE');
      try{
        ensureUnregistered(profile,email);
        const now=Date.now();db.prepare("INSERT INTO players(uuid,name,verification,created_at,updated_at,email,password_hash,sync_minecraft,minecraft_synced_at) VALUES(?,?,'email',?,?,?,?,?,?) ON CONFLICT(uuid) DO UPDATE SET name=excluded.name,verification='email',updated_at=excluded.updated_at,email=excluded.email,password_hash=excluded.password_hash,sync_minecraft=excluded.sync_minecraft,minecraft_synced_at=excluded.minecraft_synced_at").run(profile.uuid,profile.name,now,now,email,stored,syncMinecraft?1:0,now);
        if(profile.name.toLowerCase()===ownerName&&email===ownerEmail)db.prepare("INSERT OR IGNORE INTO account_settings VALUES('owner_uuid',?)").run(profile.uuid);
        db.prepare('DELETE FROM player_previews WHERE token=?').run(digest(input.confirmation));
        db.prepare('DELETE FROM player_sessions WHERE uuid=?').run(profile.uuid);
        const result=issue(req,db.prepare('SELECT * FROM players WHERE uuid=?').get(profile.uuid));db.exec('COMMIT');return result;
      }catch(error){db.exec('ROLLBACK');throw error;}
    },
    async login(req,input){
      const email=normalizeEmail(input.email);const row=db.prepare("SELECT * FROM players WHERE email=? AND verification='email'").get(email);
      if(input.mode==='code'){consume(email,'login',input.code);if(!row)throw new HttpError(401,'邮箱或验证码不正确');}
      else if(input.mode==='password'){
        if(typeof input.password!=='string'||input.password.length>128)throw new HttpError(400,'请输入密码');
        const ip = loginOptions.clientIp ? loginOptions.clientIp(req) : req.socket?.remoteAddress || 'unknown';
        const attempt = loginThrottle.begin(ip, email);
        if(!await matches(input.password,row?.password_hash)||!row)throw new HttpError(401,'邮箱或密码不正确');
        attempt.success();
      }
      else throw new HttpError(400,'请选择密码登录或验证码登录');
      const fresh=db.prepare("SELECT * FROM players WHERE uuid=? AND verification='email'").get(row.uuid);
      if(!fresh||fresh.password_hash!==row.password_hash)throw new HttpError(401,'账号信息已更新，请重新登录');
      if(input.mode==='password'&&passwordNeedsUpgrade(fresh.password_hash)){
        const upgraded=await passwordHash(input.password);
        if(!db.prepare('UPDATE players SET password_hash=? WHERE uuid=? AND password_hash=?').run(upgraded,fresh.uuid,fresh.password_hash).changes)throw new HttpError(401,'账号信息已更新，请重新登录');
        fresh.password_hash=upgraded;
      }
      await minecraft.refresh(fresh.uuid,{automatic:true}).catch(()=>{});
      const latest=db.prepare("SELECT * FROM players WHERE uuid=? AND verification='email'").get(fresh.uuid);
      if(!latest||latest.password_hash!==fresh.password_hash)throw new HttpError(401,'账号信息已更新，请重新登录');
      return issue(req,latest);
    },
    async reset(req,input){const email=normalizeEmail(input.email),password=validatePassword(input.password);consume(email,'reset',input.code);const row=db.prepare("SELECT * FROM players WHERE email=? AND verification='email'").get(email);if(!row)throw new HttpError(400,'无法重置此账号');const stored=await passwordHash(password);db.prepare('UPDATE players SET password_hash=?,updated_at=? WHERE uuid=?').run(stored,Date.now(),row.uuid);db.prepare('DELETE FROM player_sessions WHERE uuid=?').run(row.uuid);return issue(req,row);},
    admins(){return db.prepare("SELECT p.* FROM players p LEFT JOIN account_admins a ON a.uuid=p.uuid WHERE a.uuid IS NOT NULL OR p.uuid=(SELECT value FROM account_settings WHERE key='owner_uuid') ORDER BY p.name").all().map(publicPlayer);},
    setAdmin(input){
      if(typeof input.name!=='string'||!validName(input.name))throw new HttpError(400,'请输入已注册的 MC ID');
      const row=db.prepare("SELECT * FROM players WHERE name=? COLLATE NOCASE AND verification='email'").get(input.name);
      if(!row)throw new HttpError(404,'该玩家尚未完成邮箱注册');
      if(isOwner(row))throw new HttpError(400,'初始超级管理员权限不可移除');
      if(input.remove)db.prepare('DELETE FROM account_admins WHERE uuid=?').run(row.uuid);
      else db.prepare('INSERT OR IGNORE INTO account_admins VALUES(?,?)').run(row.uuid,Date.now());
      return {ok:true};
    },
    logout(req){const token=tokenFrom(req);if(token)db.prepare('DELETE FROM player_sessions WHERE token=?').run(digest(token));return cookie('',0);}
  };
}
