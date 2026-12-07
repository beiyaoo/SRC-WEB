'use strict';

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

function failure(statusCode, message) { return Object.assign(new Error(message), {statusCode}); }
function pngHeight(bytes) {
  if (bytes.length < 33 || bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' ||
      bytes.toString('ascii',12,16) !== 'IHDR' || bytes.readUInt32BE(16) !== 64 ||
      ![32,64].includes(bytes.readUInt32BE(20))) throw failure(502,'获取到的皮肤格式无效，请手动填写图片地址');
  return bytes.readUInt32BE(20);
}

function createPlayerSkins(directory, {fetchImpl = globalThis.fetch, timeoutMs = 10000} = {}) {
  const cache = new Map(), pending = new Map();
  async function lookup(player) {
    const input = typeof player === 'string' ? player.trim() : '';
    const isUuid = /^(?:[a-f\d]{32}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/i.test(input);
    if (!isUuid && !/^[A-Za-z0-9_]{1,16}$/.test(input)) throw failure(400,'请输入 Java 版玩家名（1–16 位字母、数字、下划线）或 UUID');
    const key = isUuid ? input.replaceAll('-','').toLowerCase() : input.toLowerCase();
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;
    if (pending.has(key)) return pending.get(key);
    if (pending.size >= 8) throw failure(429,'正在查询的玩家较多，请稍后重试');

    const task = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(()=>controller.abort(),timeoutMs);
      async function request(url, binary = false) {
        const response = await fetchImpl(url, {signal:controller.signal,redirect:'error',headers:{Accept:binary?'image/png':'application/json'}});
        if ([204,404].includes(response.status)) throw failure(404,'未找到这个玩家，请检查 Java 版玩家名或 UUID');
        if (response.status === 429) throw failure(429,'Minecraft 查询服务暂时限流，请稍后重试');
        if (!response.ok) throw failure(502,'Minecraft 查询服务暂时不可用，请稍后重试或手动填写地址');
        const reader = response.body.getReader(), chunks = [];
        let size = 0;
        try {
          while (true) {
            const {done,value} = await reader.read(); if(done) break;
            size += value.length;
            if (size > 256 * 1024) { await reader.cancel(); throw failure(502,'皮肤服务返回的数据过大'); }
            chunks.push(Buffer.from(value));
          }
        } finally { reader.releaseLock(); }
        const bytes = Buffer.concat(chunks);
        return binary ? bytes : JSON.parse(bytes.toString('utf8'));
      }
      try {
        let uuid = key;
        if (!isUuid) {
          const profile = await request('https://api.minecraftservices.com/minecraft/profile/lookup/name/'+encodeURIComponent(input));
          uuid = profile.id;
        }
        if (!/^[a-f\d]{32}$/i.test(uuid)) throw failure(502,'Minecraft 返回了无效的玩家资料，请稍后重试');
        const profile = await request('https://sessionserver.mojang.com/session/minecraft/profile/'+uuid);
        if (!/^[A-Za-z0-9_]{1,16}$/.test(profile.name) || profile.id?.toLowerCase() !== uuid.toLowerCase()) throw failure(502,'Minecraft 返回了无效的玩家资料，请稍后重试');
        const encoded = profile.properties?.find(property=>property.name === 'textures')?.value;
        const texture = encoded && JSON.parse(Buffer.from(encoded,'base64').toString('utf8')).textures?.SKIN;
        if (!texture?.url) throw failure(404,'该玩家没有可获取的自定义皮肤，可手动填写图片地址');
        if (!/^https?:\/\/textures\.minecraft\.net\/texture\/[a-f\d]{32,128}$/i.test(texture.url)) throw failure(502,'Minecraft 返回了无效的皮肤地址');
        const bytes = await request(texture.url.replace(/^http:/i,'https:'),true);
        pngHeight(bytes);
        const hash = crypto.createHash('sha256').update(bytes).digest('hex');
        await fs.mkdir(directory,{recursive:true});
         
        const temp = path.join(directory, hash+'.'+crypto.randomBytes(6).toString('hex')+'.tmp');
        try { await fs.writeFile(temp,bytes); await fs.rename(temp,path.join(directory,hash+'.png')); }
        finally { await fs.unlink(temp).catch(()=>{}); }
        const value = {name:profile.name,uuid:uuid.toLowerCase(),skin:'/api/player-skins/'+hash+'.png',avatar:'/api/player-avatars/'+hash+'.svg'};
        if (cache.size >= 256) cache.delete(cache.keys().next().value);
        cache.set(key,{value,expires:Date.now()+5*60*1000});
        return value;
      } catch(error) {
        if (controller.signal.aborted) throw failure(504,'查询超时，请稍后重试；也可以手动填写图片地址');
        if (error.statusCode) throw error;
        throw failure(502,'暂时无法获取皮肤，请稍后重试或手动填写图片地址');
      } finally { clearTimeout(timer); }
    })();
    pending.set(key,task);
    try { return await task; } finally { pending.delete(key); }
  }

  async function serve(req,res,pathname,{privateCache=false}={}) {
    const match = /^\/api\/(player-skins|player-avatars)\/([a-f\d]{64})\.(png|svg)$/.exec(pathname);
    if (!match || !['GET','HEAD'].includes(req.method) || (match[1]==='player-skins') !== (match[3]==='png')) return false;
    let bytes;
    try { bytes = await fs.readFile(path.join(directory,match[2]+'.png')); }
    catch(error) { if(error.code==='ENOENT')return false; throw error; }
    let content = bytes, type = 'image/png';
    if (match[1] === 'player-avatars') {
      const height = pngHeight(bytes), data = 'data:image/png;base64,'+bytes.toString('base64');
      content = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 8 8"><svg width="8" height="8" overflow="hidden"><image href="${data}" x="-8" y="-8" width="64" height="${height}" style="image-rendering:pixelated"/><image href="${data}" x="-40" y="-8" width="64" height="${height}" style="image-rendering:pixelated"/></svg></svg>`);
      type = 'image/svg+xml';
    }
    res.writeHead(200,{'Content-Type':type,'Content-Length':content.length,'Cache-Control':privateCache?'private, no-store':'public, max-age=31536000, immutable','X-Content-Type-Options':'nosniff'});
    res.end(req.method === 'HEAD' ? undefined : content);
    return true;
  }
  return {lookup,serve};
}
module.exports = {createPlayerSkins};
