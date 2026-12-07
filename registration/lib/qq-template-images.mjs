import {createHash} from 'node:crypto';
import {HttpError} from './validation.mjs';

const TEAM_IDS=new Set(['red','orange','yellow','green','cyan','blue','purple','pink']);
const JSON_LIMIT=32*1024, PNG_LIMIT=5*1024*1024, TIMEOUT_MS=8000;
const PNG_SIGNATURE=Buffer.from('89504e470d0a1a0a','hex');
const PNG_END=Buffer.from('0000000049454e44ae426082','hex');
const ownError=Symbol('safe template image error');
function failure(status,message){const error=new HttpError(status,message);error[ownError]=true;return error;}
const changed=()=>failure(409,'工坊图片与当前正式名单不一致，请重新生成并保存本届图片');
const uuid=value=>typeof value==='string'?value.replaceAll('-','').toLowerCase():'';
const reference=value=>typeof value==='string'&&!!value&&value.length<=128&&!/[\u0000-\u0020\u007f]/.test(value);
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);

function roster(players){
  if(!Array.isArray(players)||!players.length||players.length>32)throw changed();
  const ids=new Set(),names=new Set();
  const normalized=players.map(player=>{
    if(!player||typeof player!=='object'||Array.isArray(player))throw changed();
    const id=uuid(player.id);
    if(!/^[a-f0-9]{32}$/.test(id)||typeof player.name!=='string'||!/^[A-Za-z0-9_]{1,16}$/.test(player.name)||!TEAM_IDS.has(player.team)||ids.has(id)||names.has(player.name.toLowerCase()))throw changed();
    ids.add(id);names.add(player.name.toLowerCase());
    return {id,name:player.name,team:player.team};
  });
  return normalized.sort((a,b)=>a.team.localeCompare(b.team,'en')||a.id.localeCompare(b.id,'en'));
}
function selectedTeams(teams){
  if(!Array.isArray(teams)||![1,4,8].includes(teams.length))throw failure(400,'请选择 1、4 或 8 支正式队伍读取工坊图片');
  const ids=new Set();let size;
  for(const team of teams){
    if(!team||typeof team!=='object'||Array.isArray(team)||!TEAM_IDS.has(team.id)||ids.has(team.id)||!Array.isArray(team.players)||![3,4].includes(team.players.length)||size!==undefined&&team.players.length!==size)throw failure(400,'工坊图片请求的队伍或人数不正确');
    ids.add(team.id);size=team.players.length;
  }
  // Validate all selected identities together, including duplicates across teams.
  try{roster(teams.flatMap(team=>team.players.map(player=>({...player,team:team.id}))));}
  catch{throw failure(400,'工坊图片请求包含无效或重复的玩家身份');}
  return teams;
}

function configuration(env){
  const key=env?.SRC_SITE_BRIDGE_KEY;
  if(typeof env?.SRC_MAIN_INTERNAL_URL!=='string'||typeof key!=='string'||!/^[\x21-\x7e]{1,512}$/.test(key))throw failure(503,'主站工坊联动尚未配置，请通过统一启动器启动');
  let base;
  try{
    base=new URL(env.SRC_MAIN_INTERNAL_URL);
    if(!['http:','https:'].includes(base.protocol)||!['127.0.0.1','localhost','[::1]'].includes(base.hostname)||base.username||base.password||base.pathname!=='/'||base.search||base.hash)throw Error();
  }catch{throw failure(503,'主站工坊联动地址必须为本机根地址');}
  return {base,key};
}
function httpFailure(status){
  if(status===404)return failure(404,'工坊尚未保存本届图片，请先在工坊保存供机器人使用');
  if(status===409)return failure(409,'工坊图片已被更新，请重新创建发布任务并核对图片');
  if(status===401||status===403)return failure(503,'主站工坊联动身份校验失败，请检查统一启动器配置');
  if(status===429)return failure(429,'读取工坊图片过于频繁，请稍后重试');
  return failure(502,'主站工坊服务暂时不可用，请稍后重试');
}
function cancel(response){try{void response.body?.cancel().catch(()=>{});}catch{}}
async function boundedBytes(response,limit){
  const declared=Number(response.headers?.get?.('content-length'));
  if(Number.isFinite(declared)&&declared>limit){cancel(response);throw failure(502,'工坊返回的图片或元数据超过允许大小');}
  if(!response.body?.getReader)throw failure(502,'工坊返回数据格式异常');
  const reader=response.body.getReader(),chunks=[];let length=0;
  try{
    while(true){
      const part=await reader.read();if(part.done)break;
      if(!(part.value instanceof Uint8Array))throw failure(502,'工坊返回数据格式异常');
      length+=part.value.byteLength;
      if(length>limit){await reader.cancel().catch(()=>{});throw failure(502,'工坊返回的图片或元数据超过允许大小');}
      chunks.push(Buffer.from(part.value));
    }
  }finally{reader.releaseLock();}
  return Buffer.concat(chunks,length);
}
function validPng(bytes){
  if(bytes.length<45||!bytes.subarray(0,8).equals(PNG_SIGNATURE)||bytes.readUInt32BE(8)!==13||bytes.toString('ascii',12,16)!=='IHDR'||!bytes.subarray(-12).equals(PNG_END))return false;
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  return width>0&&height>0&&width<=8192&&height<=8192&&width*height<=32*1024*1024&&bytes[26]===0&&bytes[27]===0&&[0,1].includes(bytes[28]);
}

export function createQqTemplateImages({env=process.env,fetchImpl=fetch}={}){
  async function request(url,key,png=false){
    const controller=new AbortController();let timer;
    const timeout=new Promise((resolve,reject)=>{timer=setTimeout(()=>{controller.abort();reject(failure(504,'读取工坊图片超时，请稍后重试'));},TIMEOUT_MS);});
    try{
      return await Promise.race([timeout,(async()=>{
        const response=await fetchImpl(url,{method:'GET',headers:{Accept:png?'image/png':'application/json','x-src-site-bridge':key},credentials:'omit',redirect:'error',signal:controller.signal});
        if(!response.ok){cancel(response);throw httpFailure(response.status);}
        const type=response.headers?.get?.('content-type')||'';
        if(!(png?/^image\/png(?:\s*;|$)/i:/^application\/json(?:\s*;|$)/i).test(type)){cancel(response);throw failure(502,'工坊返回数据类型不正确');}
        const bytes=await boundedBytes(response,png?PNG_LIMIT:JSON_LIMIT);
        if(png)return bytes;
        try{const value=JSON.parse(bytes.toString('utf8'));if(!value||typeof value!=='object'||Array.isArray(value))throw Error();return value;}
        catch{throw failure(502,'工坊返回的图片元数据格式不正确');}
      })()]);
    }catch(error){if(error?.[ownError])throw error;throw failure(502,'无法读取主站工坊图片，请检查本机联动服务');}
    finally{clearTimeout(timer);}
  }
  async function prepare({roundId,eventId,teams}={}){
    const {base,key}=configuration(env);
    if(!reference(roundId)||!reference(eventId))throw failure(400,'读取工坊图片需要明确的报名届次和 Live 赛事');
    selectedTeams(teams);
    const items=teams.length===8?[{kind:'overview',key:'overview',teams}]:teams.map(team=>({kind:'team',key:team.id,teamId:team.id,teams:[team]}));
    return Promise.all(items.map(async item=>{
      let sourceId='live:'+eventId;
      function address(file=false,sha256){
        const url=new URL('/api/internal/site-team-template-images'+(file?'/file':''),base);
        url.searchParams.set('sourceId',sourceId);url.searchParams.set('kind',item.kind);
        if(item.teamId)url.searchParams.set('teamId',item.teamId);
        if(sha256)url.searchParams.set('sha256',sha256);
        return url;
      }
      let metadata;
      try{metadata=await request(address(),key);}
      catch(error){
        if(!error?.[ownError]||error.status!==404)throw error;
        sourceId='registration:'+roundId;
        metadata=await request(address(),key);
      }
      if(metadata.ok!==true||metadata.sourceId!==sourceId||metadata.kind!==item.kind||(item.kind==='overview'?metadata.teamId!==undefined&&metadata.teamId!=='':metadata.teamId!==item.teamId)||!hex(metadata.sha256)||!hex(metadata.rosterSha256))throw failure(409,'工坊图片元数据与所选赛事不匹配，请重新保存图片');
      const expected=roster(item.teams.flatMap(team=>team.players.map(player=>({...player,team:team.id}))));
      if(JSON.stringify(roster(metadata.players))!==JSON.stringify(expected))throw changed();
      const bytes=await request(address(true,metadata.sha256),key,true);
      if(!validPng(bytes))throw failure(502,'工坊返回的 PNG 图片无效或尺寸过大');
      if(createHash('sha256').update(bytes).digest('hex')!==metadata.sha256)throw failure(409,'工坊图片内容已改变，请重新创建发布任务并核对图片');
      return {key:item.key,bytes,sha256:metadata.sha256};
    }));
  }
  return {prepare};
}
