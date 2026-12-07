import {randomBytes,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {HttpError} from './validation.mjs';

const derive=promisify(scrypt);
// OWASP scrypt profile: 32 MiB per operation. Limit concurrent memory use.
const options={N:32768,r:8,p:3,maxmem:64*1024*1024};
const prefix='scrypt$32768$8$3$';
let active=0;const waiting=[];
async function key(password,salt,legacy=false){
  if(active<2)active++;
  else {if(waiting.length>=14)throw new HttpError(503,'登录验证繁忙，请稍后重试');await new Promise(resolve=>waiting.push(resolve));}
  try{return await derive(password,salt,64,legacy?{N:16384,r:8,p:1,maxmem:32*1024*1024}:options);}
  finally{const next=waiting.shift();if(next)next();else active--;}
}
function parse(stored){
  if(typeof stored!=='string')return null;
  const current=/^scrypt\$32768\$8\$3\$([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(stored);
  if(current)return {salt:current[1],hash:current[2],legacy:false};
  const old=/^([^:\s]{8,128}):([a-f0-9]{128})$/i.exec(stored);
  return old?{salt:old[1],hash:old[2],legacy:true}:null;
}
export async function passwordHash(password){const salt=randomBytes(16).toString('hex');return prefix+salt+'$'+(await key(password,salt)).toString('hex');}
export async function checkPassword(password,stored){
  const parsed=parse(stored),value=parsed||{salt:'0'.repeat(32),hash:'0'.repeat(128)};
  const actual=await key(password,value.salt,value.legacy);
  return timingSafeEqual(actual,Buffer.from(value.hash,'hex'))&&!!parsed;
}
export const passwordNeedsUpgrade=stored=>parse(stored)?.legacy===true;
