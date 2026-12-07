 
const BLACK = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><path fill="#000" d="M0 0h8v8H0z"/></svg>';
const cache = new Map(), pending = new Map();
const uuidPattern = /^[a-f0-9]{32}$/i;
let active = 0;

export class AvatarResolver {
  constructor(fetcher = fetch) { this.fetcher = fetcher; }
  async resolve(identity) {
    const compact = identity.replace(/-/g, '');
    if (!uuidPattern.test(compact) && !/^[a-zA-Z0-9_]{1,16}$/.test(identity)) return null;
    const signal = AbortSignal.timeout(6500);
    const getJson = async url => {
      const response = await this.fetcher(url, { signal, redirect: 'error' });
      if (!response.ok) throw new Error('profile unavailable');
      return response.json();
    };
    let uuid = compact;
    if (!uuidPattern.test(uuid)) {
      const profile = await getJson(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(identity)}`);
      uuid = profile.id;
      if (!uuidPattern.test(uuid)) return null;
    }
    const profile = await getJson(`https://sessionserver.mojang.com/session/minecraft/profile/${uuid}`);
    const value = profile.properties?.find(p => p.name === 'textures')?.value;
    if (!value) return null;
    const texture = JSON.parse(Buffer.from(value, 'base64').toString('utf8'))?.textures?.SKIN?.url;
    if (!texture) return null;
    const url = new URL(texture);
    if (url.hostname !== 'textures.minecraft.net' || !/^\/texture\/[a-f0-9]+$/i.test(url.pathname) || url.port || url.username || url.password) return null;
    const response = await this.fetcher(`https://textures.minecraft.net${url.pathname}`, { signal, redirect: 'error' });
    if (!response.ok || Number(response.headers.get('content-length')) > 262144) return null;
    const reader = response.body.getReader();
    const chunks = []; let size = 0;
    while (true) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      size += chunk.byteLength;
      if (size > 262144) { await reader.cancel(); return null; }
      chunks.push(Buffer.from(chunk));
    }
    const image = Buffer.concat(chunks);
    if (image.length < 24 || image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || image.readUInt32BE(16) !== 64 || ![32, 64].includes(image.readUInt32BE(20))) return null;
    return image;
  }
}
const resolver = new AvatarResolver();

export async function serveAvatar(identity, res) {
  const compact = identity.replace(/-/g, '');
  const key = (uuidPattern.test(compact) ? compact : identity).toLowerCase();
  let hit = cache.get(key);
  if (!hit || hit.expires < Date.now()) {
    if (!pending.has(key) && active < 12) {
      active++;
      pending.set(key, resolver.resolve(identity).catch(() => null).then(data => {
        const entry = { data, expires: Date.now() + (data ? 3600000 : 60000) };
        if (cache.size >= 1000) cache.delete(cache.keys().next().value);
        cache.set(key, entry); return entry;
      }).finally(() => { active--; pending.delete(key); }));
    }
    hit = pending.has(key) ? await pending.get(key) : { data: null };
  }
  res.writeHead(200, { 'Content-Type': hit.data ? 'image/png' : 'image/svg+xml', 'Cache-Control': hit.data ? 'public, max-age=3600' : 'public, max-age=30', 'X-Content-Type-Options': 'nosniff' });
  res.end(hit.data || BLACK);
}
