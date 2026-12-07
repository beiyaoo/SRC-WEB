import {$,esc,api} from './shared.js';
import {requestId} from './request-id.js';
import {playerAvatar} from './player-avatar.js';
import {mountQqBinding} from './qq-binding.js';
const query=new URLSearchParams(location.search), proposed=query.get('next')||'/';
const next=proposed.startsWith('/')&&!proposed.startsWith('//')&&!/[\\\u0000-\u0020\u007f]/.test(proposed)?proposed:'/';
let mode=['register','reset','code'].includes(query.get('mode'))?query.get('mode'):'password',preview=null,busy=false;
let currentPlayer=null,accountGeneration=0,sessionSerial=0,minecraftBusy=false,skinBusy=false,skinCooldownUntil=0,skinFailureMessage=false,streamBusy=false,signingOut=false,sessionLoading=false,ownAccountEvent=false;
const uuidKey=value=>typeof value==='string'?value.replaceAll('-','').toLowerCase():'';
function uuidText(value){const raw=uuidKey(value);return /^[a-f0-9]{32}$/.test(raw)?`${raw.slice(0,8)}-${raw.slice(8,12)}-${raw.slice(12,16)}-${raw.slice(16,20)}-${raw.slice(20)}`:'';}
function freshCode(){const input=$('[data-verification-code]');if(!input)return;input.value='';input.defaultValue='';input.name=input.id='verification-'+requestId();}
function formData(){const data=Object.fromEntries(new FormData($('#account-form'))),input=$('[data-verification-code]');if(input){data.code=data[input.name]||'';delete data[input.name];}if(mode==='register')data.syncMinecraft=$('#syncMinecraft').checked;return data;}
const labels={password:'密码登录',code:'验证码登录',register:'注册账号',reset:'重置密码'};
const eyeIcon=visible=>`<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>${visible?'<path d="m3 3 18 18"/>':''}</svg>`;
function passwordField(label,name,autocomplete){return `<label class="field">${label}<div class="password-control"><input class="input" id="account-${name}" name="${name}" type="password" required minlength="8" maxlength="128" autocomplete="${autocomplete}"${name==='password'?' placeholder="8–128 个字符"':''}><button class="password-toggle" type="button" data-password-toggle="${name}" aria-controls="account-${name}" aria-label="显示${label}" aria-pressed="false">${eyeIcon(false)}</button></div></label>`;}
const message=text=>{$('#player-error').hidden=!text;$('#player-error').textContent=text;};
function fieldMessage(name,text){const hint=$('#registration-'+name+'-error'),input=$('#account-form [name='+name+']');if(!hint||!input)return;hint.hidden=!text;hint.textContent=text;input.setAttribute('aria-invalid',String(!!text));}
async function go(){
  const adminSite=query.get('adminSite'),site=adminSite||query.get('returnSite');
  if(site==='tmlst'){
    const result=await api('/api/player/login-return?site=tmlst&next='+encodeURIComponent(next));
    location.assign(result.url);return;
  }
  if(['main','live','registration','forge'].includes(site)){
    try{const links=await fetch('/site-links.json',{cache:'no-store'}).then(r=>r.json());const map=['127.0.0.1','localhost','[::1]'].includes(location.hostname)?links.local:links.public;const base=new URL(map[site]);if(['http:','https:'].includes(base.protocol)&&!base.username&&!base.password){const address=new URL(adminSite?'/admin':next,base);if(address.origin===base.origin){location.assign(address.href);return;}}}catch{}
  }
  location.assign(next);
}
function render(){
  $('#account-form').autocomplete=mode==='password'?'on':'off';
  $('#account-tabs').innerHTML=Object.entries(labels).map(([key,label])=>`<button class="button ${mode===key?'primary':'subtle'} small" type="button" data-mode="${key}" aria-pressed="${mode===key}">${label}</button>`).join('');
  $('#account-tabs').querySelectorAll('button').forEach(button=>button.onclick=()=>{if(busy)return;mode=button.dataset.mode;preview=null;render();message('');});
  $('#account-title').textContent=labels[mode];
  $('#account-fields').innerHTML=`${mode==='register'?'<label class="field">Minecraft Java 版 ID · 查询并绑定 UUID<div class="player-search-row"><input class="input" id="player-name" name="name" required minlength="3" maxlength="16" pattern="[A-Za-z0-9_]{3,16}" autocomplete="username" aria-describedby="registration-name-error" placeholder="例如 forever_ning"><button class="button" type="button" id="find-player">查找 MC 账号</button></div><small id="registration-name-error" class="field-error registration-error" role="status" hidden></small></label><div id="player-preview" aria-live="polite"></div><label class="minecraft-check"><input type="checkbox" id="syncMinecraft" name="syncMinecraft" checked aria-describedby="registration-minecraft-sync-note"><span>按 UUID 自动同步 MC ID</span></label><p id="registration-minecraft-sync-note" class="minecraft-note">头像始终按已绑定的 UUID 定期更新，开启此项后同时同步 MC ID；关闭只保留当前站内名称，不影响头像。改名或换皮肤后仍沿用原账号，邮箱、密码、权限、报名与直播链接继续保留，也可在账号页立即同步。</p>':''}
    <label class="field">邮箱<input class="input" name="email" type="email" required maxlength="254" autocomplete="${mode==='password'?'username':'off'}" ${mode==='register'?'aria-describedby="registration-email-error"':''} placeholder="请输入你的邮箱">${mode==='register'?'<small id="registration-email-error" class="field-error registration-error" role="status" hidden></small>':''}</label>
    ${mode!=='password'?'<label class="field">邮箱验证码<div class="player-search-row"><input class="input" data-verification-code inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" required placeholder="6 位验证码"><button class="button" type="button" id="send-code">获取验证码</button></div></label>':''}
    ${mode!=='code'?passwordField(mode==='reset'?'新密码':'密码','password',mode==='password'?'current-password':'new-password'):''}
    ${['register','reset'].includes(mode)?passwordField('确认密码','confirmPassword','new-password'):''}
    <button class="button primary" id="account-submit" type="submit">${labels[mode]} →</button>`;
  freshCode();
  const code=$('[data-verification-code]');if(code){$('#account-form [name=email]').addEventListener('input',freshCode);code.addEventListener('animationstart',event=>{if(event.animationName==='verification-autofill')freshCode();});code.addEventListener('input',()=>{try{if(code.matches(':autofill')||code.matches(':-webkit-autofill'))freshCode();}catch{}});}
  document.querySelectorAll('[data-password-toggle]').forEach(button=>button.onclick=()=>{
    const input=document.getElementById(button.getAttribute('aria-controls')),visible=input.type==='password',start=input.selectionStart,end=input.selectionEnd;
    input.type=visible?'text':'password';button.setAttribute('aria-pressed',String(visible));button.setAttribute('aria-label',(visible?'隐藏':'显示')+(button.dataset.passwordToggle==='confirmPassword'?'确认密码':mode==='reset'?'新密码':'密码'));button.innerHTML=eyeIcon(visible);
    input.focus({preventScroll:true});if(start!==null)input.setSelectionRange(start,end);
  });
  if(mode==='register'){
    $('#player-name').oninput=()=>{preview=null;$('#player-preview').innerHTML='';fieldMessage('name','');message('');};
    const email=$('#account-form [name=email]');
    email.oninput=()=>{fieldMessage('email','');message('');};
    email.onblur=async()=>{const value=email.value.trim();if(!email.validity.valid)return;try{await api('/api/player/availability',{method:'POST',body:JSON.stringify({email:value})});if(email.isConnected&&email.value.trim()===value)fieldMessage('email','');}catch(error){if(email.isConnected&&email.value.trim()===value){if(error.fields?.email)fieldMessage('email',error.fields.email+'，请登录或重置密码');else message(error.message);}}};
    $('#find-player').onclick=()=>run(async()=>{const input=$('#player-name'),name=input.value.trim();if(!input.reportValidity())return;preview=null;$('#player-preview').innerHTML='';fieldMessage('name','');let found;try{found=await api('/api/player/lookup',{method:'POST',body:JSON.stringify({name,purpose:'register'})});}catch(error){if(input.isConnected&&input.value.trim()===name)throw error;return;}if(!input.isConnected||input.value.trim()!==name)return;if(!uuidText(found.player?.uuid))throw Error('未获取到有效 UUID，请重新查找 MC 账号。');preview=found;
      const uuid=uuidText(preview.player.uuid);
      $('#player-preview').innerHTML=`<div class="player-profile"><span data-preview-face></span><div class="minecraft-preview-identity"><strong>${esc(preview.player.name)}</strong><span class="minecraft-uuid-label">查询到的 UUID</span><code class="minecraft-uuid" id="preview-minecraft-uuid">${esc(uuid)}</code></div></div><label class="minecraft-check"><input type="checkbox" id="confirm-avatar" required aria-describedby="confirm-minecraft-identity"><span>确认绑定这个 MC 账号的 UUID</span></label><p class="minecraft-note" id="confirm-minecraft-identity">将 ${esc(preview.player.name)} 与 UUID <code class="minecraft-uuid">${esc(uuid)}</code> 绑定到本次注册的 SRC 账号。</p>`;$('#player-preview [data-preview-face]').append(playerAvatar(preview.player));});
  }
  if($('#send-code'))$('#send-code').onclick=()=>run(async()=>{
    const data=formData();if(!$('#account-form [name=email]').reportValidity())return;
    if(mode==='register'&&(!preview||!$('#confirm-avatar')?.checked))throw Error('请先查找并确认 MC 头像');
    const result=await api('/api/player/code',{method:'POST',body:JSON.stringify({email:data.email,purpose:mode==='code'?'login':mode,confirmation:preview?.confirmation})});freshCode();message(result.message);
    const button=$('#send-code');button.dataset.until=String(Date.now()+60000);
  });
}
async function run(action){if(busy)return;busy=true;message('');document.querySelectorAll('#account-form button').forEach(b=>b.disabled=true);try{await action();}catch(error){message(error.message);for(const [name,text]of Object.entries(error.fields||{}))fieldMessage(name,text+'，请登录或重置密码');}finally{busy=false;document.querySelectorAll('#account-form button').forEach(b=>b.disabled=false);tick();}}
function tick(){const button=$('#send-code');if(!button)return;const seconds=Math.max(0,Math.ceil((Number(button.dataset.until||0)-Date.now())/1000));button.disabled=busy||seconds>0;button.textContent=seconds?`${seconds} 秒后重发`:'获取验证码';}
setInterval(tick,1000);
$('#account-form').onsubmit=event=>{event.preventDefault();run(async()=>{
  const data=formData();
  if(['register','reset'].includes(mode)&&data.password!==data.confirmPassword)throw Error('两次输入的密码不一致');
  if(mode==='register'&&(!preview||!$('#confirm-avatar')?.checked))throw Error('请先查找并确认 MC 头像');
  const route=['register','reset'].includes(mode)?mode:'login';
  await api('/api/player/'+route,{method:'POST',body:JSON.stringify({...data,mode,confirmation:preview?.confirmation})});freshCode();await go();
});};
window.addEventListener('pageshow',freshCode);
render();
function announceAccountChange(detail){
  ownAccountEvent=true;
  try{window.dispatchEvent(detail?new CustomEvent('src-account-change',{detail}):new Event('src-account-change'));}finally{ownAccountEvent=false;}
}
async function setupStreamVisibilityLink(){
  const link=$('#manage-stream-visibility');if(!link)return;
  const local=['127.0.0.1','localhost','[::1]'].includes(location.hostname);
  link.href=new URL('/stream-settings',local?`${location.protocol}//${location.hostname}:8787/`:'https://live.mcsrc.cn/').href;
  try{
    const response=await fetch('/site-links.json',{cache:'no-store',signal:AbortSignal.timeout(5000)});if(!response.ok)return;
    const value=await response.json(),base=new URL((local?value.local:value.public)?.live);
    if(!['http:','https:'].includes(base.protocol)||base.username||base.password||!link.isConnected)return;
    link.href=new URL('/stream-settings',base).href;
  }catch{}
}
function updateAccountBusy(){
  const locked=signingOut||sessionLoading;
  for(const selector of ['#minecraft-sync-enabled','#save-minecraft-preference','#sync-minecraft-profile','#minecraft-new-name','#update-minecraft-name']){const node=$(selector);if(node)node.disabled=locked||minecraftBusy||skinBusy;}
  const skinButton=$('#refresh-player-skin');
  if(skinButton){skinButton.disabled=locked||minecraftBusy||skinBusy||Date.now()<skinCooldownUntil;skinButton.textContent=skinBusy?'正在刷新皮肤…':Date.now()<skinCooldownUntil?'刷新皮肤（稍后再试）':'刷新皮肤';}
  const streamButton=$('#stream-profile-form button');if(streamButton)streamButton.disabled=locked||streamBusy;
  for(const selector of ['#continue-account','#switch-account']){const node=$(selector);if(node)node.disabled=locked;}
  $('#minecraft-profile-form')?.setAttribute('aria-busy',String(minecraftBusy));
  $('#skin-profile-controls')?.setAttribute('aria-busy',String(skinBusy));
}
function accountAlive(token,uuid,form){return token===accountGeneration&&uuidKey(currentPlayer?.uuid)===uuid&&form.isConnected&&!signingOut;}
function validatedPlayer(player,uuid){
  if(!player||!uuidText(player.uuid)||uuidKey(player.uuid)!==uuid)throw Error('返回的账号与当前绑定 UUID 不一致，请刷新后重试。');
  return player;
}
function accountFailure(error){
  if(error.status!==401)return false;
  showExistingAccount(null);message('登录已过期，请重新使用邮箱和密码登录。');announceAccountChange();return true;
}
function showSkinState(state){
  const status=$('#skin-profile-message');if(!status)return;
  const labels={ready:'皮肤头像已加载。',default:'当前为默认皮肤，没有可显示的自定义头像。',stale:'最新皮肤暂不可用，正在显示上次头像；可稍后刷新。',unavailable:'暂时无法获取皮肤，可稍后点击“刷新皮肤”重试。'};
  status.textContent=labels[state]||labels.unavailable;status.classList.toggle('field-error',['stale','unavailable'].includes(state));status.hidden=false;
}
function updateMinecraftIdentity(player,forcePreference=false,forceAvatar=false){
  const checkbox=$('#minecraft-sync-enabled');
  const preferenceDirty=checkbox&&checkbox.checked!==(currentPlayer?.syncMinecraft!==false);
  currentPlayer={...currentPlayer,...player};
  const face=$('#current-account-face');
  const avatarKey=JSON.stringify([uuidKey(currentPlayer.uuid),currentPlayer.name,currentPlayer.avatarVersion,currentPlayer.avatarUrl,currentPlayer.avatarFormat,currentPlayer.avatarState]);
  const avatarRetryAt=Number(face?.firstElementChild?.dataset.avatarRetryAt);
  const retryAvatar=Number.isFinite(avatarRetryAt)&&avatarRetryAt>0&&Date.now()>=avatarRetryAt;
  if(face&&(forceAvatar||retryAvatar||face.dataset.avatarKey!==avatarKey)){
    if(face.dataset.avatarKey!==avatarKey&&!skinBusy)skinFailureMessage=false;
    face.dataset.avatarKey=avatarKey;
    const token=accountGeneration,uuid=uuidKey(currentPlayer.uuid);
    face.replaceChildren(playerAvatar(currentPlayer,'player-avatar',{force:forceAvatar,onState:state=>{
      if(token===accountGeneration&&uuidKey(currentPlayer?.uuid)===uuid&&face.isConnected&&face.dataset.avatarKey===avatarKey&&!skinBusy&&!skinFailureMessage)showSkinState(state);
    }}));
  }
  $('#current-account-name').textContent=currentPlayer.name;
  $('#minecraft-current-name').textContent=currentPlayer.name;
  $('#minecraft-bound-uuid').textContent=uuidText(currentPlayer.uuid)||'暂不可用，请刷新页面';
  if(checkbox&&(forcePreference||!preferenceDirty))checkbox.checked=currentPlayer.syncMinecraft!==false;
  const syncedAt=currentPlayer.minecraftSyncedAt?new Date(currentPlayer.minecraftSyncedAt):null;
  $('#minecraft-last-synced').textContent=syncedAt&&!Number.isNaN(syncedAt.getTime())?'最近同步：'+syncedAt.toLocaleString('zh-CN',{hour12:false}):'可点击“立即同步 MC ID 与头像”查询当前名称和皮肤。';
}
async function refreshPlayerSkin(){
  const controls=$('#skin-profile-controls');
  if(!currentPlayer||!controls||skinBusy||minecraftBusy||signingOut||sessionLoading||Date.now()<skinCooldownUntil)return;
  sessionSerial++;
  const token=accountGeneration,uuid=uuidKey(currentPlayer.uuid),status=$('#skin-profile-message');
  skinBusy=true;skinFailureMessage=false;skinCooldownUntil=Date.now()+30000;
  status.hidden=false;status.classList.remove('field-error');status.textContent='正在刷新皮肤，不会修改 MC ID、同步偏好或直播链接…';updateAccountBusy();
  try{
    const response=await fetch('/api/player/skin/refresh',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(20000)});
    const result=await response.json().catch(()=>({}));
    if(!response.ok){const error=new Error(result.error||'皮肤刷新失败，请稍后重试。');error.status=response.status;error.skinState=result.skin?.state;error.retryAfter=Number(result.skin?.retryAfter||response.headers.get('Retry-After'));throw error;}
    if(!accountAlive(token,uuid,controls))return;
    const player=validatedPlayer(result.player,uuid),avatar={};
    for(const key of ['avatarUrl','avatarVersion','avatarFormat','avatarState','avatarCheckedAt'])if(Object.hasOwn(player,key))avatar[key]=player[key];
    updateMinecraftIdentity({...currentPlayer,...avatar},false,true);
    if(result.skin?.state==='default')showSkinState('default');
    else{status.textContent='皮肤资料已刷新，正在加载头像…';status.classList.remove('field-error');}
    announceAccountChange({skinRefreshed:true});
  }catch(error){
    if(!accountAlive(token,uuid,controls)||accountFailure(error))return;
    skinFailureMessage=true;
    const cooldown=Number.isFinite(error.retryAfter)&&error.retryAfter>0?Math.min(error.retryAfter,300):60;
    skinCooldownUntil=Date.now()+cooldown*1000;
    showSkinState(error.skinState==='stale'?'stale':'unavailable');status.textContent+=' '+error.message+` 请在约 ${cooldown} 秒后重试。`;
  }finally{
    if(accountAlive(token,uuid,controls)){
      skinBusy=false;updateAccountBusy();
      setTimeout(()=>{if(accountAlive(token,uuid,controls))updateAccountBusy();},Math.max(0,skinCooldownUntil-Date.now())+20);
    }
  }
}
async function saveMinecraftProfile(manual,name){
  const form=$('#minecraft-profile-form');
  if(!currentPlayer||!form||minecraftBusy||skinBusy||signingOut||sessionLoading)return;
  const requestedName=typeof name==='string'?name.trim():null,nameUpdate=requestedName!==null;
  const nameInput=$('#minecraft-new-name'),status=$('#minecraft-profile-message');
  if(nameUpdate&&!/^[A-Za-z0-9_]{3,16}$/.test(requestedName)){
    status.hidden=false;status.textContent='请输入 3–16 位新 MC ID，只能包含英文字母、数字和下划线。请先在 Minecraft 官方完成改名。';status.classList.add('field-error');
    nameInput?.setAttribute('aria-invalid','true');nameInput?.focus();return;
  }
  manual=manual||nameUpdate;
  sessionSerial++;
  const token=accountGeneration,uuid=uuidKey(currentPlayer.uuid),checkbox=$('#minecraft-sync-enabled');
  const enabled=checkbox.checked;
  minecraftBusy=true;status.hidden=false;status.classList.remove('field-error');status.textContent=nameUpdate?'正在核对绑定 UUID 的官方当前名称，更新 MC ID…':manual?'正在按绑定 UUID 同步 MC ID 与头像…':'正在保存同步设置…';updateAccountBusy();
  try{
    const result=await api('/api/player/minecraft'+(manual?'/sync':''),{method:manual?'POST':'PATCH',body:JSON.stringify(manual?nameUpdate?{name:requestedName}:{}:{syncMinecraft:enabled})});
    if(!accountAlive(token,uuid,form))return;
    const player=validatedPlayer(result.player,uuid);
    updateMinecraftIdentity(player,!manual,manual);
    if(nameUpdate){
      if(nameInput?.value.trim()===requestedName)nameInput.value='';
      nameInput?.setAttribute('aria-invalid','false');
    }
    status.textContent=nameUpdate?`MC ID 已更新为 ${player.name}，绑定 UUID 不变；原账号的邮箱、密码、权限、报名和直播链接继续保留。`:manual?`MC ID 与头像已同步，当前为 ${player.name}；仍沿用原账号，UUID、权限、报名和直播链接保持不变。`:player.syncMinecraft!==false?'已开启按 UUID 自动同步 MC ID；头像仍会定期更新。':'已关闭 MC ID 自动同步，当前站内名称将保留；头像仍会按 UUID 更新。';
    announceAccountChange(manual?{skinRefreshed:true}:undefined);
  }catch(error){
    if(!accountAlive(token,uuid,form)||accountFailure(error))return;
    if(!manual)checkbox.checked=currentPlayer.syncMinecraft!==false;
    status.textContent=(nameUpdate?'MC ID 更新失败：':manual?'同步失败：':'保存失败：')+error.message;
    if(nameUpdate)nameInput?.setAttribute('aria-invalid','true');
    status.classList.add('field-error');
  }finally{
    if(accountAlive(token,uuid,form)){minecraftBusy=false;updateAccountBusy();}
  }
}
async function signOut(){
  if(!currentPlayer||signingOut||sessionLoading)return;
  const token=++accountGeneration;sessionSerial++;minecraftBusy=false;skinBusy=false;skinCooldownUntil=0;skinFailureMessage=false;streamBusy=false;signingOut=true;message('');updateAccountBusy();
  try{
    await api('/api/account/logout',{method:'POST',body:'{}'});
    if(token!==accountGeneration)return;
    showExistingAccount(null);announceAccountChange();
  }catch(error){if(token===accountGeneration)message(error.message);}
  finally{if(token===accountGeneration){signingOut=false;updateAccountBusy();}}
}
function showExistingAccount(player){
  const host=$('#existing-account');
  if(!player){accountGeneration++;currentPlayer=null;minecraftBusy=false;skinBusy=false;skinCooldownUntil=0;skinFailureMessage=false;streamBusy=false;signingOut=false;host.hidden=true;host.replaceChildren();return;}
  if(currentPlayer&&uuidKey(currentPlayer.uuid)===uuidKey(player.uuid)&&$('#minecraft-profile-form')){updateMinecraftIdentity(player);updateAccountBusy();mountQqBinding(host,player,{isCurrent:()=>uuidKey(currentPlayer?.uuid)===uuidKey(player.uuid)&&!signingOut&&!sessionLoading});return;}
  accountGeneration++;currentPlayer=player;minecraftBusy=false;skinBusy=false;skinCooldownUntil=0;skinFailureMessage=false;streamBusy=false;signingOut=false;
  host.hidden=false;
  host.innerHTML=`<div class="player-profile"><span id="current-account-face"></span><div class="current-account-copy"><p>当前已登录：<strong id="current-account-name">${esc(player.name)}</strong> · ${esc(player.email)}</p><div class="skin-profile-controls" id="skin-profile-controls"><button class="button" id="refresh-player-skin" type="button">刷新皮肤</button><p class="skin-profile-message" id="skin-profile-message" role="status">单独刷新头像，不会修改 MC ID 或其他未保存设置。</p></div></div></div><div class="button-row"><button class="button" id="continue-account" type="button">继续 →</button><button class="button subtle" id="switch-account" type="button">退出当前账号</button></div>
    <form id="minecraft-profile-form" class="minecraft-profile-form" aria-labelledby="minecraft-profile-title"><h2 id="minecraft-profile-title">Minecraft 账号</h2><dl class="minecraft-identity"><div><dt>当前 MC ID</dt><dd id="minecraft-current-name"></dd></div><div><dt>已绑定 UUID</dt><dd><code class="minecraft-uuid" id="minecraft-bound-uuid"></code></dd></div></dl><div class="minecraft-name-update"><label for="minecraft-new-name">新 MC ID</label><div class="minecraft-name-update-row"><input class="input" id="minecraft-new-name" type="text" maxlength="16" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="minecraft-name-update-note minecraft-profile-message" aria-invalid="false" placeholder="输入官方改名后的新 MC ID"><button class="button" id="update-minecraft-name" type="button">更新 MC ID</button></div><p id="minecraft-name-update-note" class="minecraft-note">请先在 Minecraft 官方完成改名，再填写同一 MC 账号的新 ID。网站只核对已绑定 UUID 的官方当前名称，不会更换 UUID；仍沿用原 SRC 账号，邮箱、密码、权限、报名和直播链接继续保留。</p></div><label class="minecraft-check"><input type="checkbox" name="syncMinecraft" id="minecraft-sync-enabled" aria-describedby="minecraft-profile-note"><span>按 UUID 自动同步 MC ID</span></label><p id="minecraft-profile-note" class="minecraft-note">头像始终按绑定的 UUID 定期更新，开启此项后同时同步 MC ID；关闭只保留当前站内名称，不影响头像。改名或换皮肤后也可立即同步，仍沿用原账号，邮箱、密码、权限、报名与直播链接继续保留。</p><div class="button-row"><button class="button primary" id="save-minecraft-preference" type="submit">保存同步设置</button><button class="button" id="sync-minecraft-profile" type="button">立即同步 MC ID 与头像</button></div><p id="minecraft-last-synced" class="minecraft-note"></p><p id="minecraft-profile-message" class="minecraft-profile-message" role="status" hidden></p></form>
    <form id="stream-profile-form" class="stream-profile-form"><h2>我的 B站直播间</h2><p class="stream-profile-note" id="stream-profile-note">填写后，若你在当前联赛名单中，从赛前 20 分钟起，观众可在 Live 站观看直播；比赛结束后保留 30 分钟，之后自动隐藏。往届联赛不展示。留空保存即可取消展示。</p><label class="field">B站直播间链接<input class="input" type="url" name="streamUrl" id="player-stream-url" value="${esc(player.streamUrl||'')}" maxlength="500" autocomplete="url" spellcheck="false" placeholder="https://live.bilibili.com/123456" aria-describedby="stream-profile-note"></label><div class="button-row"><button class="button primary" type="submit">保存直播链接</button><a class="button" id="manage-stream-visibility" href="https://live.mcsrc.cn/stream-settings" target="_top">本届 / 未来直播展示 ↗</a></div><p id="stream-profile-message" class="stream-profile-message" role="status" hidden></p></form>`;
  mountQqBinding(host,player,{isCurrent:()=>uuidKey(currentPlayer?.uuid)===uuidKey(player.uuid)&&!signingOut&&!sessionLoading});
  void setupStreamVisibilityLink();
  updateMinecraftIdentity(player,true);
  $('#continue-account').onclick=()=>{if(currentPlayer&&!signingOut&&!sessionLoading)void go();};
  $('#switch-account').onclick=()=>void signOut();
  $('#minecraft-profile-form').onsubmit=event=>{event.preventDefault();void saveMinecraftProfile(false);};
  $('#sync-minecraft-profile').onclick=()=>void saveMinecraftProfile(true);
  $('#update-minecraft-name').onclick=()=>void saveMinecraftProfile(true,$('#minecraft-new-name').value);
  $('#minecraft-new-name').oninput=event=>event.currentTarget.setAttribute('aria-invalid','false');
  $('#minecraft-new-name').onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();void saveMinecraftProfile(true,event.currentTarget.value);}};
  $('#refresh-player-skin').onclick=()=>void refreshPlayerSkin();
  const profileForm=$('#stream-profile-form');
  profileForm.onsubmit=async event=>{
    event.preventDefault();
    if(!currentPlayer||streamBusy||signingOut||sessionLoading)return;
    sessionSerial++;
    const token=accountGeneration,uuid=uuidKey(currentPlayer.uuid),input=$('#player-stream-url'),status=$('#stream-profile-message');
    streamBusy=true;status.hidden=true;status.classList.remove('field-error');updateAccountBusy();
    try{
      const result=await api('/api/player/profile',{method:'PATCH',body:JSON.stringify({streamUrl:input.value})});
      if(!accountAlive(token,uuid,profileForm))return;
      const player=validatedPlayer(result.player,uuid);
      currentPlayer={...currentPlayer,streamUrl:player.streamUrl||''};input.value=currentPlayer.streamUrl;
      status.textContent=input.value?'直播链接已保存。':'直播链接已清空。';announceAccountChange();
    }catch(error){
      if(!accountAlive(token,uuid,profileForm)||accountFailure(error))return;
      status.textContent=error.message;status.classList.add('field-error');
    }finally{if(accountAlive(token,uuid,profileForm)){status.hidden=false;streamBusy=false;updateAccountBusy();}}
  };
  updateAccountBusy();
}
async function refreshExistingAccount(refresh=false){
  if(!refresh&&(minecraftBusy||skinBusy||streamBusy||signingOut||sessionLoading||document.visibilityState==='hidden'))return;
  const token=++sessionSerial,initial=!currentPlayer;
  if(refresh){accountGeneration++;minecraftBusy=false;skinBusy=false;streamBusy=false;signingOut=false;sessionLoading=true;updateAccountBusy();}
  try{const {player}=await api('/api/player/session');if(token===sessionSerial){showExistingAccount(player);if(initial&&player)setTimeout(()=>void refreshExistingAccount(),2000);}}
  catch(error){if(token===sessionSerial&&currentPlayer)accountFailure(error);}
  finally{if(token===sessionSerial){sessionLoading=false;updateAccountBusy();}}
}
window.addEventListener('src-account-change',()=>{if(!ownAccountEvent)void refreshExistingAccount(true);});
window.addEventListener('focus',()=>void refreshExistingAccount());
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void refreshExistingAccount();});
setInterval(()=>void refreshExistingAccount(),15000);
void refreshExistingAccount();
