(() => {
  'use strict';
  const site=document.body.dataset.srcSite;
  if(!['main','live','registration'].includes(site)||new URLSearchParams(location.search).get('embed'))return;
  const adminPage=document.body.classList.contains('src-admin');
  const container=document.querySelector('[data-account-host]')||document.querySelector('.masthead-panel-inner')||document.querySelector('.src-site-navigation');
  if(!container)return;
  const card=document.createElement(adminPage?'details':'section');card.className='src-account';card.dataset.srcAccount='';card.setAttribute('aria-label','SRC 统一账号');container.append(card);
  document.querySelectorAll('.masthead-account-link,.account-chip').forEach(link=>link.dataset.accountReplaced='');
  let links,generation=0,busy=false,lastAdmin,renderedState,avatarGeneration=0,activePlayerKey='',avatarRetry,lastAvatarUuid='',lastAvatarPixels=null;
  const button=(text,action)=>{const node=document.createElement('button');node.type='button';node.textContent=text;node.addEventListener('click',action);return node;};
  const anchor=(text,url,primary=false)=>{const node=document.createElement('a');node.textContent=text;node.href=url;node.target='_top';if(primary)node.className='src-account-primary';return node;};
  async function destinations(){
    if(links)return links;
    const response=await fetch('/site-links.json',{cache:'no-store'});if(!response.ok)throw Error('账号服务暂不可用');
    const config=await response.json(),map=['127.0.0.1','localhost','[::1]'].includes(location.hostname)?config.local:config.public;
    const address=new URL(map?.registration);if(!['http:','https:'].includes(address.protocol)||address.username||address.password)throw Error('账号地址无效');
    links={base:address,login:new URL('/login',address),manage:new URL('/admin?tab=security',address)};
    links.login.searchParams.set('returnSite',site);links.login.searchParams.set('next',location.pathname+location.search+location.hash);
    return links;
  }
  async function logout(){
    if(busy)return;busy=true;
    card.querySelectorAll('button').forEach(node=>node.disabled=true);
    try{
      const response=await fetch('/api/account/logout',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:'{}'});
      if(!response.ok)throw Error('退出失败，请重试');
      busy=false;
      window.dispatchEvent(new Event('src-account-change'));
      if(location.pathname.startsWith('/admin'))location.assign('/');else await refresh();
    }catch(error){const message=document.createElement('p');message.className='src-account-error';message.setAttribute('role','alert');message.textContent=error.message;card.append(message);}
    finally{busy=false;card.querySelectorAll('button').forEach(node=>node.disabled=false);}
  }
  function sharedLogin(urls,state){
    document.querySelectorAll('[data-shared-login]').forEach(link=>{link.href=urls.login.href;link.removeAttribute('aria-disabled');});
    const area=document.querySelector('#login .login-card,#loginView,.admin-login,.login-panel');
    if(!adminPage&&location.pathname.startsWith('/admin')&&area&&!area.querySelector('[data-shared-login]')){const login=anchor('使用统一玩家账号登录',urls.login,true);login.dataset.sharedLogin='';login.classList.add('src-account-login');area.prepend(login);}
    if(state)document.querySelectorAll('[data-admin-permission-note]').forEach(note=>{note.hidden=!(state.player&&!state.admin);note.textContent='当前玩家账号暂无后台权限，请联系管理员授权。';});
  }
  function menuSummary(text){const summary=document.createElement('summary');summary.textContent=text;summary.setAttribute('aria-label','打开 SRC 账号菜单');return summary;}
  function avatarKey(player){return player?JSON.stringify({uuid:player.uuid,name:player.name,version:player.avatarVersion,url:player.avatarUrl,format:player.avatarFormat,state:player.avatarState}):'';}
  function playerAvatar(player,key,epoch){
    const holder=document.createElement('span');holder.className='src-account-avatar';holder.setAttribute('aria-hidden','true');
    const alive=()=>holder.isConnected&&epoch===avatarGeneration&&key===activePlayerKey;
    const uuid=String(player.uuid||'').replaceAll('-','').toLowerCase();
    let face,loading=false,retryAt=0,failures=0,forcePending=false;
    function stateNote(state){
      holder.dataset.avatarState=state;
      const copy=holder.parentElement?.querySelector('div');if(!copy)return;
      let note=copy.querySelector('[data-account-avatar-status]');
      if(!['unavailable','stale'].includes(state)){note?.remove();return;}
      if(!note){note=document.createElement('p');note.className='src-account-note';note.dataset.accountAvatarStatus='';copy.append(note);}
      note.textContent=state==='stale'?'暂时显示上次头像，可在“我的账号”刷新皮肤。':'皮肤暂不可用，可在“我的账号”刷新皮肤。';
    }
    function retryLater(){failures++;retryAt=failures<=1?Date.now()+300000:Infinity;}
    async function load(force=false){
      if(!alive())return;
      if(loading){if(force)forcePending=true;return;}
      if(!force&&Date.now()<retryAt)return;
      if(force)failures=0;
      loading=true;
      try{
        const {createPixelAvatar,paintPixelAvatar,skinFacePixels}=await import(site==='main'?'/js/pixel-avatar.js':'/pixel-avatar.js');
        if(!alive())return;
        if(!face){
          face=createPixelAvatar(`${player.name} 的头像`,'src-account-face');holder.append(face);
          if(uuid&&uuid===lastAvatarUuid&&lastAvatarPixels)paintPixelAvatar(face,lastAvatarPixels);
        }
        const url=new URL('/api/account/avatar',location.origin);url.searchParams.set('v',String(player.avatarVersion??player.avatarUrl??player.name??''));
        const response=await fetch(url.href,{credentials:'same-origin',cache:force?'reload':'default',signal:AbortSignal.timeout(15000)});
        if(!alive())return;
        const responseState=response.headers.get('X-Avatar-State');
        if(response.ok&&responseState==='default'){
          if(lastAvatarUuid===uuid){lastAvatarUuid='';lastAvatarPixels=null;}
          face=createPixelAvatar(`${player.name} 的头像`,'src-account-face');holder.replaceChildren(face);
          retryAt=Infinity;stateNote('default');return;
        }
        if(!response.ok||response.headers.get('X-Avatar-Source')==='fallback'||!response.headers.get('Content-Type')?.startsWith('image/png'))throw Error('Avatar unavailable');
        const responseVersion=response.headers.get('X-Avatar-Version');
        const staleVersion=typeof player.avatarVersion==='string'&&responseVersion!==null&&responseVersion!==player.avatarVersion;
        const blob=await response.blob();
        const dataUrl=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob);});
        const image=new Image();
        await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=reject;image.src=dataUrl;});
        if(!alive())return;
        const format=response.headers.get('X-Avatar-Format')||player.avatarFormat;
        let pixels;
        if(format==='skin')pixels=skinFacePixels(image);
        else{
          if(image.naturalWidth!==64||image.naturalHeight!==64)throw Error('Invalid avatar size');
          const canvas=document.createElement('canvas');canvas.width=canvas.height=8;
          const ctx=canvas.getContext('2d');if(!ctx)throw Error('Avatar unavailable');
          ctx.imageSmoothingEnabled=false;ctx.fillStyle='#000';ctx.fillRect(0,0,8,8);ctx.drawImage(image,0,0,8,8);
          pixels=ctx.getImageData(0,0,8,8).data;
        }
        if(!alive())return;
        paintPixelAvatar(face,pixels);
        if(staleVersion||responseState==='stale'){retryLater();stateNote('stale');}else{retryAt=Infinity;failures=0;stateNote('ready');}
        if(/^[a-f\d]{32}$/.test(uuid)){lastAvatarUuid=uuid;lastAvatarPixels=pixels.slice();}
      }catch{if(alive()){retryLater();stateNote('unavailable');}}
      finally{loading=false;if(forcePending&&alive()){forcePending=false;void load(true);}}
    }
    avatarRetry=load;
    // The holder is attached by render before this first load starts.
    queueMicrotask(()=>void load());
    return holder;
  }
  function render(state,urls,forceAvatar=false){
    sharedLogin(urls,state);
    if(lastAdmin===true&&state.admin!==true&&location.pathname.startsWith('/admin')){lastAdmin=false;location.reload();return;}
    lastAdmin=state.admin===true;
    const key=JSON.stringify({player:state.player?{identity:avatarKey(state.player),admin:state.player.admin,owner:state.player.owner}:null,admin:state.admin});
    if(key===renderedState){void avatarRetry?.(forceAvatar);return;}renderedState=key;
    const epoch=++avatarGeneration;activePlayerKey=avatarKey(state.player);avatarRetry=null;
    if(!state.player){lastAvatarUuid='';lastAvatarPixels=null;}
    const title=document.createElement('p');title.className='src-account-label';title.textContent='SRC 账号';
    const content=document.createElement('div');content.className='src-account-content';
    if(state.player){
      const identity=document.createElement('div');identity.className='src-account-identity';
      const avatar=playerAvatar(state.player,activePlayerKey,epoch);
      const copy=document.createElement('div'),name=document.createElement('strong'),role=document.createElement('span');name.textContent=state.player.name;role.textContent=state.player.owner?'超级管理员':state.player.admin?'管理员':'玩家';copy.append(name,role);identity.append(avatar,copy);content.append(identity);
      const actions=document.createElement('div');actions.className='src-account-actions';actions.append(anchor('我的账号',urls.login),button('退出登录',logout));content.append(actions);
    }else{
      content.append(anchor('登录 / 注册',urls.login,true));
      const note=document.createElement('p');note.className='src-account-note';note.textContent='一个账号，通行三个站点';content.append(note);
    }
    if(state.admin){const actions=document.createElement('div');actions.className='src-account-admin';actions.append(anchor('管理后台','/admin'),anchor('用户与权限',urls.manage));content.append(actions);}
    card.replaceChildren(...(adminPage?[menuSummary(state.player?.name||(state.admin?'管理员':'账号'))]:[]),title,content);
  }
  async function refresh(forceAvatar=false){
    if(busy)return;const current=++generation;
    try{
      const [urls,response]=await Promise.all([destinations().then(urls=>{sharedLogin(urls);return urls;}),fetch('/api/account/session',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(5000)})]);
      if(!response.ok)throw Error('账号服务暂不可用');const state=await response.json();if(current===generation)render(state,urls,forceAvatar===true);
    }catch{
      if(current!==generation)return;renderedState=null;avatarGeneration++;activePlayerKey='';avatarRetry=null;const text=document.createElement('p');text.className='src-account-note';text.textContent='账号服务暂不可用';const content=document.createElement('div');content.className='src-account-content';content.append(text,button('重新连接',refresh));card.replaceChildren(...(adminPage?[menuSummary('账号')]:[]),content);
    }
  }
  refresh();window.addEventListener('pageshow',refresh);window.addEventListener('focus',refresh);window.addEventListener('src-account-change',event=>void refresh(event.detail?.skinRefreshed===true));
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refresh();});
  setInterval(()=>{if(document.visibilityState==='visible')refresh();},15000);
})();
