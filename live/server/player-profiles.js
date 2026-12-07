import {fail} from './validation.js';
import {bindSync} from './mc-sync.js';
import {FORMAT} from '../public/catalog.js';
import {rosterCheck,teamSize} from '../public/tournament.js';

export function normalizeJavaUUID(value){
  if(typeof value!=='string'||!(/^[a-f0-9]{32}$/i.test(value)||/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)))return null;
  const id=value.replaceAll('-','').toLowerCase();return `${id.slice(0,8)}-${id.slice(8,12)}-${id.slice(12,16)}-${id.slice(16,20)}-${id.slice(20)}`;
}
const validName=name=>typeof name==='string'&&/^[A-Za-z0-9_]{3,16}$/.test(name);
export function createProfileLookup(fetchProfile=fetch){
  const cache=new Map(),pending=new Map();
  return async function lookup(input){
    const name=typeof input==='string'?input.trim():'';
    if(!validName(name))fail(`玩家“${name}”的 MC 名字应为 3–16 位英文字母、数字或下划线`);
    const key=name.toLowerCase(),saved=cache.get(key);if(saved?.expires>Date.now())return {...saved.profile};
    if(pending.has(key))return pending.get(key);if(pending.size>=32)fail('账号查询繁忙，请稍后重试',503);
    const task=(async()=>{
      try{
        let response;
        const sources=[`https://api.minecraftservices.com/minecraft/profile/lookup/name/${encodeURIComponent(name)}`,`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`];
        for(const url of sources){
          try{response=await fetchProfile(url,{signal:AbortSignal.timeout(3500),redirect:'error'});if(response.ok||[204,404].includes(response.status))break;}
          catch{response=null;}
        }
        if(!response)throw Error('Profile services unavailable');
        if([204,404].includes(response.status))fail(`找不到玩家“${name}”的 Java 版账号，请核对 MC 名字`,404);
        if(response.status===429)fail(`查询玩家“${name}”时账号服务限流，请稍后重试`,503);
        if(!response.ok)throw Error('Profile service unavailable');
        const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>16384)throw Error('Profile too large');chunks.push(chunk);}
        const data=JSON.parse(Buffer.concat(chunks).toString('utf8')),id=normalizeJavaUUID(data.id);
        if(!id||!validName(data.name)||data.name.toLowerCase()!==key)throw Error('Invalid profile');
        const profile={id,name:data.name};if(cache.size>=512)cache.delete(cache.keys().next().value);cache.set(key,{profile,expires:Date.now()+300000});return {...profile};
      }catch(error){if(error.statusCode)throw error;fail(`暂时无法查询玩家“${name}”的 UUID，Minecraft 账号服务连接失败，请稍后重试`,503);}
    })();pending.set(key,task);try{return await task;}finally{pending.delete(key);}
  };
}
export const lookupPlayer=createProfileLookup();

export async function bindWithPlayerProfiles(leagues,eventId,body,lookup=lookupPlayer){
  const store=leagues.get(eventId,true);
  function available(){if(store.event.format!==FORMAT||store.event.tournament?.phase!=='setup'||store.event.mcSync)fail('赛事已开始或已绑定，请刷新后台状态',409);}
  available();const version=store.version,original=[...store.players.values()];if(!original.length)fail('请先添加至少一位选手');
  rosterCheck(original,false,teamSize(store.event.tournament));
   
  const players=await Promise.all(original.map(async player=>{
    const id=normalizeJavaUUID(player.id);if(id)return {...player,id};
    const profile=await lookup(player.name);return {...player,id:profile.id,name:profile.name};
  }));
  if(leagues.stores.get(eventId)!==store||store.version!==version)fail('查询期间名单已更新，请重新点击绑定',409);available();
  const seen=new Set();for(const player of players){if(!normalizeJavaUUID(player.id))fail(`玩家“${player.name}”的 UUID 查询结果无效`);if(seen.has(player.id))fail(`玩家“${player.name}”与名单中另一条记录对应同一个 UUID，请先移除重复记录`,409);seen.add(player.id);}
  const previous={event:structuredClone(store.event),players:store.players,version:store.version,ranks:store._lastRanks,dirty:store._dirty};
  store.players=new Map(players.map(p=>[p.id,p]));
  let binding;
  try{binding=bindSync(store,body);}
  catch(error){store.event=previous.event;store.players=previous.players;store.version=previous.version;store._lastRanks=previous.ranks;store._dirty=previous.dirty;throw error;}
  leagues.emit('events');return binding;
}
