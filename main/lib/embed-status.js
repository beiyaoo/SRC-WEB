'use strict';
const https=require('https');
const dns=require('dns').promises;
const net=require('net');
function publicAddress(address) {
  if(net.isIP(address)===4) {
    const [a,b]=address.split('.').map(Number);
    return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0)||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19));
  }
   
  return net.isIP(address)===6&&/^[23]/i.test(address)&&!/^2001:(?:0:|db8:)/i.test(address);
}
function frameAllowed(headers,target,parent) {
  const xfo=String(headers['x-frame-options']||'').toLowerCase();
  if(xfo.includes('deny')||(xfo.includes('sameorigin')&&target!==parent))return false;
  const csp=String(headers['content-security-policy']||'');
  for(const policy of csp.split(',')) {
    const match=policy.match(/(?:^|;)\s*frame-ancestors\s+([^;]+)/i);
    if(!match)continue;
    const allowed=match[1].trim().split(/\s+/).some(source=>{
      if(source==="'none'")return false;
      if(source==='*'||source==="'self'"&&target===parent)return true;
      if(source==='https:')return parent.startsWith('https:');
      try {
        const u=new URL(source),p=new URL(parent);
        return u.protocol===p.protocol&&u.port===p.port&&(u.hostname===p.hostname||(u.hostname.startsWith('*.')&&p.hostname.endsWith(u.hostname.slice(1))));
      }catch{return false;}
    });
    if(!allowed)return false;
  }
  return true;
}
async function probe(url,parent) {
  const deadline=Date.now()+7000;
  for(let hop=0;hop<4;hop++) {
    const target=new URL(url);
    if(target.protocol!=='https:'||target.username||target.password||(target.port&&target.port!=='443'))throw Error('unsupported address');
    let timeout;
    const addresses=await Promise.race([dns.lookup(target.hostname,{all:true}),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('DNS timeout')),Math.max(1,deadline-Date.now()));})]).finally(()=>clearTimeout(timeout));
    if(!addresses.length||addresses.some(item=>!publicAddress(item.address)))throw Error('non-public address');
    const pinned=addresses[0];
    const result=await new Promise((resolve,reject)=>{
      const req=https.get(target,{headers:{'User-Agent':'SRC-Site-Availability/1.0','Accept':'text/html'},lookup:(_host,options,callback)=>callback(null,options?.all?[pinned]:pinned.address,pinned.family)},res=>{
        const result={status:res.statusCode,headers:res.headers};res.destroy();resolve(result);
      });
      const timer=setTimeout(()=>req.destroy(Error('timeout')),Math.max(1,deadline-Date.now()));
      req.on('error',reject);req.on('close',()=>clearTimeout(timer));
    });
    if([301,302,303,307,308].includes(result.status)&&result.headers.location) {url=new URL(result.headers.location,target).href;continue;}
    if(result.status<200||result.status>=300||!frameAllowed(result.headers,target.origin,parent))return {available:false};
    return {available:true,url:target.href};
  }
  return {available:false};
}
function createEmbedStatus(check=probe) {
  const cache=new Map();
  return async function status(settings,parent) {
    if(!settings||settings.disabled||settings.published===false||!settings.url)return {available:false};
    const key=settings.url+'|'+parent,hit=cache.get(key);
    if(hit&&hit.until>Date.now())return hit.promise;
    if(cache.size>60)cache.clear();
    const promise=check(settings.url,parent).catch(()=>({available:false}));
    cache.set(key,{until:Date.now()+20000,promise});
    return promise;
  };
}
module.exports={createEmbedStatus,publicAddress,frameAllowed};
