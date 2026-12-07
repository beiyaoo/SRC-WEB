import {createUuidProfileLookup,minecraftUuid} from './player-minecraft.mjs';
import {HttpError} from './validation.mjs';

export function createAvatars(fallback, fetchImage = fetch, {lookupUuid=createUuidProfileLookup(fetchImage),clock=Date.now}={}) {
  const cache = new Map(), pending = new Map();
  const skins = new Map(), skinPending = new Map(), previousSkins = new Map();
  const failures = new Map();
  const generations = new Map();
  const unavailable=()=>({bytes:fallback,fallback:true,format:'image',version:'',state:'unavailable'});
  function failed(uuid){const prior=previousSkins.get(uuid);return prior?{...prior,state:'stale'}:unavailable();}
  const queue = []; let active = 0;
  async function acquire() { if (active < 4) active++; else await new Promise(resolve => queue.push(resolve)); }
  function release() { const next = queue.shift(); if (next) next(); else active--; }
  async function load(player) {
    const key = player.toLowerCase(), saved = cache.get(key);
    if (saved && saved.expires > Date.now()) return saved;
    if (pending.has(key)) return pending.get(key);
    if (pending.size >= 64) return { bytes: fallback, fallback: true };
    const request = (async () => {
      await acquire();
      let result = { bytes: fallback, fallback: true, expires: Date.now() + 30000 };
      try {
        const response = await fetchImage(`https://minotar.net/helm/${encodeURIComponent(player)}/64.png`, { signal: AbortSignal.timeout(4000), redirect: 'error' });
        if (!response.ok || !response.headers.get('content-type')?.includes('image/png')) throw new Error('Avatar unavailable');
        const chunks = []; let size = 0;
        for await (const chunk of response.body) { size += chunk.length; if (size > 131072) throw new Error('Avatar too large'); chunks.push(chunk); }
        const bytes = Buffer.concat(chunks);
        if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('Invalid PNG');
        result = { bytes, fallback: false, expires: Date.now() + 6 * 3600000 };
      } catch {   }
      finally { release(); }
      if (cache.size >= 512) cache.delete(cache.keys().next().value);
      cache.set(key, result); return result;
    })();
    pending.set(key, request);
    try { return await request; } finally { pending.delete(key); }
  }
  async function loadUuid(input,{knownHash,force=false,strict=false}={}) {
    let uuid;try { uuid=minecraftUuid(input); } catch { return unavailable(); }
    const pendingKey=uuid+':'+(force?'force':knownHash??'unknown');
    if(skinPending.has(pendingKey))return skinPending.get(pendingKey);
    if(skinPending.size>=64){if(strict)throw new HttpError(503,'皮肤刷新繁忙，请稍后重试');return failed(uuid);}
    if(!force&&failures.get(pendingKey)>clock())return failed(uuid);
    if(force){if(generations.size>=512&&!generations.has(uuid))generations.delete(generations.keys().next().value);generations.set(uuid,(generations.get(uuid)||0)+1);}
    const generation=generations.get(uuid)||0,current=()=>generation===(generations.get(uuid)||0);
    const request=(async()=>{
      let acquired=false;
      try{
        let profile,hash=knownHash;
        if(force||knownHash===undefined){profile=await lookupUuid(uuid,{force});if(minecraftUuid(profile.uuid)!==uuid||!Object.hasOwn(profile,'skinHash'))throw Error('Invalid texture identity');hash=profile.skinHash;}
        if(hash===''){if(current())previousSkins.delete(uuid);failures.delete(pendingKey);return {bytes:fallback,fallback:true,format:'image',version:'',state:'default',profile};}
        if(typeof hash!=='string'||!/^[a-f0-9]{32,64}$/.test(hash))throw Error('Invalid texture identity');
        const key=uuid+':'+hash,cached=skins.get(key);
        if(!force&&cached&&cached.expires>clock()){if(current())previousSkins.set(uuid,cached);return {...cached,profile};}
        await acquire();acquired=true;
        const response=await fetchImage('https://textures.minecraft.net/texture/'+hash,{signal:AbortSignal.timeout(5000),redirect:'error'});
        if(!response.ok||!response.headers.get('content-type')?.includes('image/png')||Number(response.headers.get('content-length'))>262144)throw Error('Minecraft skin unavailable');
        const chunks=[];let size=0;
        for await(const chunk of response.body){size+=chunk.length;if(size>262144)throw Error('Minecraft skin too large');chunks.push(chunk);}
        const bytes=Buffer.concat(chunks);
        if(bytes.length<33||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||bytes.subarray(12,16).toString()!=='IHDR'||bytes.readUInt32BE(16)!==64||![32,64].includes(bytes.readUInt32BE(20)))throw Error('Invalid Minecraft skin PNG');
        const value={bytes,fallback:false,format:'skin',version:hash,state:'ready',expires:clock()+86400000};
        if(skins.size>=512)skins.delete(skins.keys().next().value);skins.set(key,value);
        if(current()){if(previousSkins.size>=512&&!previousSkins.has(uuid))previousSkins.delete(previousSkins.keys().next().value);previousSkins.set(uuid,value);}
        failures.delete(pendingKey);return {...value,profile};
      }catch{
        if(failures.size>=512)failures.delete(failures.keys().next().value);failures.set(pendingKey,clock()+60000);
        const previous=failed(uuid);
        if(strict){const error=new HttpError(503,'暂时无法刷新 Minecraft 皮肤，请稍后重试；原头像与账号资料已保留');error.skin={state:previous.state,version:previous.version,retryAfter:60};throw error;}
        return previous;
      }finally{if(acquired)release();}
    })();
    skinPending.set(pendingKey,request);try{return await request;}finally{skinPending.delete(pendingKey);}
  }
  return { load, loadUuid };
}
