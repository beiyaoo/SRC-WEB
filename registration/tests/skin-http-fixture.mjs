import {readFileSync} from 'node:fs';
import {skinPng} from './skin-fixture.mjs';
const original=globalThis.fetch;
globalThis.fetch=async(url,options)=>{
 const source=String(url);
 if(source.startsWith('https://sessionserver.mojang.com/session/minecraft/profile/')){
  const state=JSON.parse(readFileSync(process.env.SRC_TEST_SKIN_FILE,'utf8'));
  if(state.status)return new Response('',{status:state.status});
  if(source.split('/').at(-1)!==state.profile.id)return new Response('',{status:404});return Response.json(state.profile);
 }
 if(source.startsWith('https://textures.minecraft.net/texture/'))return new Response(skinPng(source.endsWith('a'.repeat(64))?30:200),{headers:{'Content-Type':'image/png'}});
 if(source.startsWith('https://api.minecraftservices.com/'))return new Response('',{status:404});
 return original(url,options);
};
