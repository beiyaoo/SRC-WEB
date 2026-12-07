'use strict';
const {createHash,timingSafeEqual}=require('node:crypto');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function authorized(req){const key=process.env.SRC_SITE_BRIDGE_KEY,candidate=req.headers['x-src-site-bridge'];return !!key&&typeof candidate==='string'&&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)&&timingSafeEqual(Buffer.from(hash(key)),Buffer.from(hash(candidate)));}
async function request(base,route,body){
 if(!base||!process.env.SRC_SITE_BRIDGE_KEY)throw Error('三站联动尚未配置，请通过整合包 run.bat 启动');
 const origin=new URL(base);if(!['127.0.0.1','localhost','[::1]'].includes(origin.hostname)||!['http:','https:'].includes(origin.protocol))throw Error('联动接口仅允许本机地址');
 const response=await fetch(new URL(route,origin),{method:body===undefined?'GET':'POST',headers:{'x-src-site-bridge':process.env.SRC_SITE_BRIDGE_KEY,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(4000),redirect:'error'});
 if(!response.ok){const detail=await response.json().catch(()=>({}));throw Object.assign(Error(detail.message||detail.error||'联动服务暂不可用（HTTP '+response.status+'）'),{status:response.status,statusCode:response.status});}
 const text=await response.text();if(text.length>2*1024*1024)throw Error('联动数据过大');return JSON.parse(text);
}
function beijing(value){return value?new Date(Date.parse(value)+28800000).toISOString().slice(0,16):'';}
function validateSnapshot(value){
 if(!value||!Array.isArray(value.events)||value.events.length>50)throw Error('主站活动数据格式不正确');
 const ids=new Set();for(const event of value.events){if(!event||typeof event.id!=='string'||!event.id||event.id.length>60||ids.has(event.id)||typeof event.name!=='string'||!event.name.trim()||event.name.length>80)throw Error('主站活动编号或名称无效');ids.add(event.id);for(const date of [event.startsAt,event.opensAt,event.closesAt])if(date&&!Number.isFinite(Date.parse(date)))throw Error('主站活动时间无效');}
 return value;
}
function poll(work,interval=1000){let running=false,stopped=false,timer;async function tick(){if(running||stopped)return;running=true;try{await work();}catch{}finally{running=false;}}timer=setInterval(tick,interval);timer.unref();void tick();return {tick,stop(){stopped=true;clearInterval(timer);}};}
module.exports={hash,authorized,request,beijing,validateSnapshot,poll};
