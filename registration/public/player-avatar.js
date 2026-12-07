import {createPixelAvatar,paintPixelAvatar,skinFacePixels} from './pixel-avatar.js';

const cache=new Map(),lastPixels=new Map(),failures=new Map();
function pixels(url,expectedFormat,expectedState,force=false){
  const key=JSON.stringify([url,expectedFormat,expectedState]);
  if(force){cache.delete(key);failures.delete(key);}
  const saved=cache.get(key);if(saved&&saved.expires>Date.now())return saved.promise;
  const entry={expires:Date.now()+300000};
  function retryLater(){
    const count=(failures.get(key)||0)+1;
    if(failures.size>=64&&!failures.has(key))failures.delete(failures.keys().next().value);
    failures.set(key,count);return count<=1?Date.now()+300000:Infinity;
  }
  entry.promise=(async()=>{
    const response=await fetch(url,{credentials:'same-origin',cache:force?'reload':'default',signal:AbortSignal.timeout(15000)});
    const expectedVersion=new URL(url).searchParams.get('v');
    const responseState=response.headers.get('X-Avatar-State');
    if(response.ok&&responseState==='default'){failures.delete(key);return {data:null,retryAt:Infinity,state:'default'};}
    if(!response.ok||response.headers.get('X-Avatar-Source')==='fallback'||!response.headers.get('Content-Type')?.startsWith('image/png'))throw Error('Avatar unavailable');
    const responseVersion=response.headers.get('X-Avatar-Version');
    const stale=responseState==='stale'||expectedVersion!==null&&responseVersion!==null&&responseVersion!==expectedVersion;
    const retryAt=stale?retryLater():Infinity,state=stale?'stale':'ready';
    if(stale)entry.expires=retryAt;
    else failures.delete(key);
    const blob=await response.blob(),image=new Image();
    const dataUrl=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob);});
    await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=reject;image.src=dataUrl;});
    const format=response.headers.get('X-Avatar-Format')||expectedFormat;
    if(format==='skin')return {data:skinFacePixels(image),retryAt,state};
    if(image.naturalWidth!==64||image.naturalHeight!==64)throw Error('Invalid avatar size');
    const canvas=document.createElement('canvas');canvas.width=canvas.height=8;
    const context=canvas.getContext('2d');if(!context)throw Error('Avatar unavailable');
    context.imageSmoothingEnabled=false;context.fillStyle='#000';context.fillRect(0,0,8,8);context.drawImage(image,0,0,8,8);
    return {data:context.getImageData(0,0,8,8).data,retryAt,state};
  })().catch(error=>{entry.expires=retryLater();error.avatarRetryAt=entry.expires;throw error;});
  if(cache.size>=64)cache.delete(cache.keys().next().value);cache.set(key,entry);
  return entry.promise;
}

export function playerAvatar(player,className='player-avatar',{force=false,onState}={}){
  const face=createPixelAvatar(`${player.name} 的头像`,className);
  if(!player.avatarUrl)return face;
  try{
    const uuid=String(player.uuid||'').replaceAll('-','').toLowerCase();
    if(/^[a-f\d]{32}$/.test(uuid)&&lastPixels.has(uuid))paintPixelAvatar(face,lastPixels.get(uuid));
    const url=new URL(player.avatarUrl,location.origin);if(url.origin!==location.origin)throw Error('Invalid avatar URL');
    if(typeof player.avatarVersion==='string')url.searchParams.set('v',player.avatarVersion);
    const identity=JSON.stringify([player.uuid,player.name,player.avatarVersion,player.avatarUrl,player.avatarFormat,player.avatarState]);
    face.dataset.avatarIdentity=identity;
    pixels(url.href,player.avatarFormat,player.avatarState,force).then(({data,retryAt,state})=>{
      if(!face.isConnected||face.dataset.avatarIdentity!==identity)return;
      face.dataset.avatarRetryAt=String(retryAt);
      face.dataset.avatarState=state;
      if(!data){lastPixels.delete(uuid);paintPixelAvatar(face,new Uint8ClampedArray(8*8*4));face.dataset.pixelFace='black';onState?.(state);return;}
      paintPixelAvatar(face,data);
      if(/^[a-f\d]{32}$/.test(uuid)){
        if(lastPixels.size>=64&&!lastPixels.has(uuid))lastPixels.delete(lastPixels.keys().next().value);
        lastPixels.set(uuid,data.slice());
      }
      onState?.(state);
    }).catch(error=>{if(face.isConnected&&face.dataset.avatarIdentity===identity){face.dataset.avatarRetryAt=String(error.avatarRetryAt??Infinity);face.dataset.avatarState='unavailable';onState?.('unavailable');}});
  }catch{}
  return face;
}
