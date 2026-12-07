'use strict';
const {randomUUID}=require('node:crypto');
const key=v=>String(v||'').normalize('NFKC').replace(/\s+/g,'').toLowerCase();
const stamp=v=>v?new Date(v).toISOString():'';
const fields=['name','startsAt','opensAt','closesAt','registrationControl'];
const eventOf=e=>({id:e.id,name:e.name,startsAt:e.startsAt||'',opensAt:e.registration?.opensAt||'',closesAt:e.registration?.closesAt||'',registrationControl:e.registration?.control||'schedule'});
const fail=(status,message)=>{throw Object.assign(Error(message),{statusCode:status});};
function validate(value){
 if(!value||typeof value!=='object'||Array.isArray(value))fail(400,'赛事内容格式无效');
 const out={};
 for(const field of fields)if(value[field]!==undefined){
  if(field==='name'){if(typeof value.name!=='string'||!value.name.trim()||value.name.length>80)fail(400,'赛事名称应为 1–80 字');out.name=value.name.trim();}
  else if(field==='registrationControl'){if(!['schedule','paused','closed'].includes(value[field]))fail(400,'报名状态无效');out[field]=value[field];}
  else{if(typeof value[field]!=='string'||(value[field]&&!Number.isFinite(Date.parse(value[field]))))fail(400,'赛事时间格式无效');out[field]=stamp(value[field]);}
 }
 return out;
}
module.exports=function createCatalog({load,save,revision}){
 async function mutate(work){for(let n=0;n<12;n++){const old=await load(),next=structuredClone(old);next.siteEventRegistry||={aliases:{},redirects:{},deleted:{}};const result=work(next);if(JSON.stringify(old)===JSON.stringify(next))return result;if(await save(next,revision(old),true))return result;}fail(409,'赛事正在被其他管理员修改，请稍后重试');}
 function resolve(registry,id){const seen=new Set();while(registry.redirects[id]&&!seen.has(id)){seen.add(id);id=registry.redirects[id];}return id;}
 async function snapshot(){return mutate(config=>{
  const registry=config.siteEventRegistry,seen=new Map();
  config.leagues=config.leagues.filter(e=>{
    
   const identity=key(e.name)+'|'+stamp(e.startsAt),previous=seen.get(identity);
   if(previous){registry.redirects[e.id]=previous.id;return false;}seen.set(identity,e);e.syncSites=true;return true;
  });
  const events=config.leagues.map(eventOf),next=events.filter(e=>Date.parse(e.startsAt)>Date.now()).sort((a,b)=>Date.parse(a.startsAt)-Date.parse(b.startsAt))[0];
  return {events,nextId:next?.id||null,redirects:registry.redirects};
 });}
 async function publish(input){
  if(!input||!['registration','live'].includes(input.source)||typeof input.localId!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(input.localId))fail(400,'赛事来源无效');
  const patch=validate(input.event),expected=input.expected===undefined?null:validate(input.expected),alias=input.source+':'+input.localId;
  return mutate(config=>{
   const registry=config.siteEventRegistry;
   let id=resolve(registry,registry.aliases[alias]||input.id||''),row=config.leagues.find(e=>e.id===id);
   if(id&&!row)fail(409,'此赛事已从主站移除，请刷新后新建一届');
   if(!row){
    if(!patch.name)fail(400,'请填写赛事名称');
    const same=config.leagues.filter(e=>key(e.name)===key(patch.name)&&(!patch.startsAt||!e.startsAt||stamp(e.startsAt)===patch.startsAt));
    if(same.length>1)fail(409,'有多个同名赛事，请先在主站确认赛事名称和时间');
    row=same[0];
    if(!row){if(config.leagues.length>=50)fail(400,'最多保存 50 届赛事');row={id:randomUUID(),name:patch.name,startsAt:patch.startsAt||'',syncSites:true,registration:{opensAt:patch.opensAt||'',closesAt:patch.closesAt||'',control:patch.registrationControl||'paused'}};config.leagues.push(row);}
    registry.aliases[alias]=row.id;
     
    if(input.adopt===true||input.create===true)return {event:eventOf(row)};
   }
   registry.aliases[alias]=row.id;
   if(input.adopt===true||input.create===true)return {event:eventOf(row)};
   const current=eventOf(row);
   for(const field of Object.keys(patch)){
    const currentValue=field.endsWith('At')?stamp(current[field]):current[field];
    if(currentValue===patch[field])continue;
    if(!expected||expected[field]===undefined||expected[field]!==currentValue)fail(409,'这届赛事已在其他网站修改，请刷新后再保存');
   }
   const merged={...current,...patch};
   if(merged.opensAt&&merged.closesAt&&Date.parse(merged.opensAt)>=Date.parse(merged.closesAt))fail(400,'报名截止时间必须晚于开始时间');
   row.name=merged.name;row.startsAt=merged.startsAt;row.syncSites=true;row.registration={opensAt:merged.opensAt,closesAt:merged.closesAt,control:merged.registrationControl};
   return {event:eventOf(row)};
  });
 }
 return {snapshot,publish};
};
