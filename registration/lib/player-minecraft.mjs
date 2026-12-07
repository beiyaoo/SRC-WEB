import { HttpError } from './validation.mjs';

export function minecraftUuid(value) {
  if (typeof value !== 'string' || !/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(value)) throw new HttpError(400, 'Minecraft UUID 格式无效');
  const id = value.replaceAll('-', '').toLowerCase();
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}
export function minecraftProfile(value, expectedUuid) {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.name !== 'string' || !/^[A-Za-z0-9_]{3,16}$/.test(value.name)) throw Error();
    const uuid = minecraftUuid(value.uuid ?? value.id);
    if (uuid !== minecraftUuid(expectedUuid)) throw Error();
    const profile = { uuid, name: value.name };
    if (Object.hasOwn(value, 'skinHash')) {
      if (typeof value.skinHash !== 'string' || (value.skinHash && !/^[a-f0-9]{32,64}$/.test(value.skinHash))) throw Error();
      profile.skinHash = value.skinHash;
    } else if (Object.hasOwn(value, 'properties')) profile.skinHash = minecraftSkinHash(value, uuid);
    return profile;
  } catch { throw new HttpError(503, 'Minecraft 账号资料无效，尚未修改你的账号'); }
}

// Mojang may publish HTTP texture URLs. Only a verified texture hash is retained;
// image requests always reconstruct the fixed HTTPS textures.minecraft.net URL.
export function minecraftSkinHash(profile, expectedUuid) {
  if (!Array.isArray(profile.properties)) throw Error('Invalid Minecraft texture properties');
  const properties = profile.properties.filter(property => property?.name === 'textures');
  if (properties.length > 1) throw Error('Duplicate Minecraft texture properties');
  if (!properties.length) return '';
  const encoded = properties[0].value;
  if (typeof encoded !== 'string' || encoded.length > 32768 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw Error('Invalid Minecraft texture encoding');
  const texture = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  if (!texture || typeof texture !== 'object' || Array.isArray(texture)
    || (Object.hasOwn(texture, 'profileId') && minecraftUuid(texture.profileId) !== minecraftUuid(expectedUuid))
    || (Object.hasOwn(texture, 'profileName') && (typeof texture.profileName !== 'string' || !/^[A-Za-z0-9_]{3,16}$/.test(texture.profileName)))
    || !texture.textures || typeof texture.textures !== 'object' || Array.isArray(texture.textures)) throw Error('Invalid Minecraft texture identity');
  if (!Object.hasOwn(texture.textures, 'SKIN')) return '';
  const url = new URL(texture.textures.SKIN?.url);
  if (!['http:', 'https:'].includes(url.protocol) || url.hostname !== 'textures.minecraft.net' || url.port || url.username || url.password || url.search || url.hash) throw Error('Invalid Minecraft texture source');
  const match = url.pathname.match(/^\/texture\/([a-f0-9]{32,64})$/);
  if (!match) throw Error('Invalid Minecraft texture hash');
  return match[1];
}

// Official UUID lookup, with bounded requests, shared in-flight work and outage backoff.
export function createUuidProfileLookup(fetchProfile = fetch, { clock = Date.now, ttlMs = 300000, backoffMs = 60000, timeoutMs = 5000, maxPending = 8 } = {}) {
  const cache = new Map(), pending = new Map();
  return async function lookup(uuid, { force = false } = {}) {
    const key = minecraftUuid(uuid), saved = cache.get(key);
    if (!force && saved?.retryAt > clock()) throw saved.error;
    if (!force && saved?.expires > clock()) return saved.profile;
    const running=pending.get(key);
    if(running){
      if(!force||running.force)return running.promise;
      await running.promise.catch(()=>{});
      return lookup(uuid,{force:true});
    }
    if (pending.size >= maxPending) throw new HttpError(503, 'Minecraft 账号同步繁忙，请稍后重试');
    const request = (async () => {
      try {
        const response = await fetchProfile('https://sessionserver.mojang.com/session/minecraft/profile/' + key.replaceAll('-', ''), { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
        if ([204, 404].includes(response.status)) throw new HttpError(404, '未找到此 UUID 的 Minecraft 账号资料');
        if (!response.ok) throw Error();
        const chunks = []; let size = 0;
        for await (const chunk of response.body) { size += chunk.length; if (size > 65536) throw Error(); chunks.push(chunk); }
        const raw = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (typeof raw.id !== 'string' || !/^[a-f0-9]{32}$/i.test(raw.id)) throw Error();
        const profile = minecraftProfile({uuid:raw.id,name:raw.name}, key);
        profile.skinHash = minecraftSkinHash(raw, key);
        if (cache.size >= 512) cache.delete(cache.keys().next().value);
        cache.set(key, { profile, expires: clock() + ttlMs });
        return profile;
      } catch (error) {
        const safe = error instanceof HttpError ? error : new HttpError(503, '暂时无法连接 Minecraft 账号服务，请稍后重试');
        if (cache.size >= 512) cache.delete(cache.keys().next().value);
        cache.set(key, { error: safe, retryAt: clock() + backoffMs });
        throw safe;
      }
    })();
    pending.set(key, {promise:request,force});
    try { return await request; } finally { if(pending.get(key)?.promise===request)pending.delete(key); }
  };
}

export function createMinecraftSync({ lookupUuid = createUuidProfileLookup(), read, apply, clock = Date.now, intervalMs = 300000, skinIntervalMs=86400000, backoffMs = 60000, maxPending = 8 }) {
  const pending = new Map(), attempts = new Map();
  async function refresh(uuid, { automatic = false, force = false, expectedName } = {}) {
    if(expectedName!==undefined&&(typeof expectedName!=='string'||!/^[A-Za-z0-9_]{3,16}$/.test(expectedName)))throw new HttpError(400,'MC ID 应为 3–16 位英文字母、数字或下划线');
    const requestedName=expectedName?.toLowerCase();
    const row = read(uuid);
    if (!row || row.verification !== 'email') throw new HttpError(401, '请先登录玩家账号');
    const nameDue=!!row.sync_minecraft&&(!row.minecraft_synced_at||clock()-row.minecraft_synced_at>=intervalMs);
    const skinDue=!row.minecraft_skin_checked_at||clock()-row.minecraft_skin_checked_at>=skinIntervalMs;
    if (automatic&&!nameDue&&!skinDue) return row;
    const key = minecraftUuid(uuid), existing = pending.get(key);
    if (existing) {
      if(requestedName!==existing.expectedName){
        await existing.promise.catch(()=>{});
        return refresh(uuid,{automatic,force,expectedName});
      }
      if (!automatic) existing.manual = true; return existing.promise;
    }
    if (automatic && attempts.get(key) > clock()) return row;
    if (pending.size >= maxPending) throw new HttpError(503, 'Minecraft 账号同步繁忙，请稍后重试');
    if (attempts.size >= 512) attempts.delete(attempts.keys().next().value);
    attempts.set(key, clock() + backoffMs);
    const task = { manual: !automatic, expectedName:requestedName };
    task.promise = (async () => {
      const profile = minecraftProfile(await lookupUuid(uuid, { force }), uuid);
      if(requestedName!==undefined&&profile.name.toLowerCase()!==requestedName)throw new HttpError(409,'填写的 MC ID 与当前绑定 Minecraft 账号的官方名称不一致；请先在 Minecraft 官方完成改名，不能换绑其他账号');
      const fresh = read(uuid);
      if (!fresh || fresh.verification !== 'email') throw new HttpError(401, '请先登录玩家账号');
      if(fresh.minecraft_skin_checked_at!=null&&fresh.minecraft_skin_checked_at!==row.minecraft_skin_checked_at)delete profile.skinHash;
      if (!task.manual && !fresh.sync_minecraft) {
        if (!Object.hasOwn(profile, 'skinHash')) return fresh;
        profile.name = fresh.name;
      }
      if(!task.manual&&fresh.minecraft_skin_checked_at&&clock()-fresh.minecraft_skin_checked_at<skinIntervalMs)delete profile.skinHash;
      const result = apply(uuid, profile, clock());
      if(Object.hasOwn(profile,'skinHash'))attempts.delete(key);else attempts.set(key,clock()+backoffMs);
      return result;
    })();
    pending.set(key, task);
    try { return await task.promise; } finally { pending.delete(key); }
  }
  return { refresh, queue(uuid) { void refresh(uuid, { automatic: true }).catch(() => {}); } };
}
