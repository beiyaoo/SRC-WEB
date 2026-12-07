import { readFileSync } from 'node:fs';
const original = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const prefix = 'https://sessionserver.mojang.com/session/minecraft/profile/';
  if (String(url).startsWith(prefix)) {
    const state = JSON.parse(readFileSync(process.env.SRC_TEST_MINECRAFT_FILE, 'utf8'));
    if (state.status) return new Response('', { status: state.status });
    if (String(url).slice(prefix.length) !== state.profile.id) return new Response('', { status: 404 });
    return Response.json({properties:[],...state.profile});
  }
  if (String(url).startsWith('https://api.minecraftservices.com/minecraft/profile/lookup/name/')) return new Response('', { status: 404 });
  return original(url, options);
};
