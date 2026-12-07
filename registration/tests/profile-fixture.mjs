 
import { createHash } from 'node:crypto';
const original = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (String(url).startsWith('https://sessionserver.mojang.com/session/minecraft/profile/')) return new Response('', { status: 404 });
  if (String(url).startsWith('https://api.minecraftservices.com/minecraft/profile/lookup/name/')) {
    const name = decodeURIComponent(String(url).split('/').at(-1));
    if (name === 'Missing_Player') return new Response('', { status: 404 });
    if (name === 'Fail_Player') return new Response('', { status: 503 });
    return Response.json({ id: createHash('md5').update(name.toLowerCase()).digest('hex'), name });
  }
  return original(url, options);
};
