import {$,esc,api,toast} from './shared.js';
import {showQuestionnaireDialog} from './questionnaire-dialog.js';

let dialogGeneration=0;

export function openDirectPlayer({roundId,data,workspace,hasChanges,onSaved}){
  if(hasChanges())return toast('请先保存分队，再直接添加玩家。');
  if(!data.registrationClosed)return toast('请先截止本届报名，再直接添加玩家。');
  const dialog=$('#detail-dialog'),generation=++dialogGeneration;
  let preview=null,serial=0,lookupController=null,looking=false,saving=false;
  const teams=[...new Set(data.teams.filter(team=>typeof team==='string'&&team.trim()))];
  showQuestionnaireDialog(dialog,{
    title:'直接添加玩家',
    subtitle:'管理员确认资格 · 无需发送邀请',
    closeLabel:'关闭直接添加玩家',
    body:`<p class="questionnaire-note">填写 Java 版 MC ID，核对头像和 UUID 后选择身份与队伍。未注册站点账号的玩家也可以添加；此操作只加入本届名单，不会创建登录账号或发送邮件。</p><form id="direct-player-lookup" class="direct-player-lookup"><label class="field" for="direct-player-name"><span>玩家 MC ID</span><input class="input" id="direct-player-name" name="name" maxlength="16" minlength="3" pattern="[A-Za-z0-9_]{3,16}" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="输入完整 Java 版 MC ID" required></label><button class="button subtle" id="lookup-direct-player" type="submit">查找 MC 账号</button></form><p class="direct-player-status" id="direct-player-status" role="status" aria-live="polite">先查询 MC ID，再确认加入本届名单。</p><div id="direct-player-preview" class="direct-player-preview" hidden></div><form id="direct-player-add"><fieldset id="direct-player-fields" class="direct-player-fields" disabled><label class="field" for="direct-player-role"><span>本届身份</span><select class="input" id="direct-player-role" name="role"><option value="member">参赛成员</option><option value="substitute">替补成员</option></select></label><label class="field" for="direct-player-team" id="direct-player-team-field"><span>所属队伍</span><select class="input" id="direct-player-team" name="team" required><option value="">请选择已有队伍</option>${teams.map(team=>`<option value="${esc(team)}">${esc(team)}</option>`).join('')}</select></label></fieldset><p class="note-muted" id="direct-player-team-note">参赛成员需要选择队伍；如需新队伍，请先在分队面板添加并保存。</p><p class="field-error" id="direct-player-error" role="alert" hidden></p></form>`,
    footer:'<button class="button subtle" type="button" id="cancel-direct-player">取消</button><button class="button primary" id="confirm-direct-player" type="submit" form="direct-player-add" disabled>直接加入（免邀请）</button>',
  });
  dialog.classList.add('direct-player-dialog');
  const name=$('#direct-player-name',dialog),lookup=$('#lookup-direct-player',dialog),lookupForm=$('#direct-player-lookup',dialog);
  const assignment=$('#direct-player-add',dialog),fields=$('#direct-player-fields',dialog),role=$('#direct-player-role',dialog),team=$('#direct-player-team',dialog);
  const confirm=$('#confirm-direct-player',dialog),cancel=$('#cancel-direct-player',dialog),close=$('#close-record',dialog);
  const profile=$('#direct-player-preview',dialog),status=$('#direct-player-status',dialog),error=$('#direct-player-error',dialog);
  const alive=()=>generation===dialogGeneration&&workspace.isConnected&&dialog.open&&dialog.contains(name);
  function showError(message){error.textContent=message;error.hidden=false;}
  function sync(){
    name.disabled=saving;lookup.disabled=saving||looking;
    fields.disabled=saving||looking||!preview;
    team.disabled=role.value==='substitute';team.required=role.value==='member';
    $('#direct-player-team-field',dialog).hidden=role.value==='substitute';
    $('#direct-player-team-note',dialog).textContent=role.value==='substitute'?'替补无需分队，确认后直接保留本届替补资格。':'参赛成员需要选择队伍；如需新队伍，请先在分队面板添加并保存。';
    confirm.disabled=saving||looking||!preview||(role.value==='member'&&!team.value);
    confirm.textContent=saving?'正在加入…':'直接加入（免邀请）';
    cancel.disabled=close.disabled=saving;
    dialog.setAttribute('aria-busy',String(saving||looking));
  }
  function clearPreview(){
    preview=null;profile.hidden=true;profile.replaceChildren();
    status.textContent='先查询 MC ID，再确认加入本届名单。';
  }
  function invalidate(){serial++;lookupController?.abort();lookupController=null;looking=false;clearPreview();error.hidden=true;sync();}
  name.addEventListener('input',invalidate);
  role.addEventListener('change',sync);team.addEventListener('change',sync);
  const closeDialog=()=>{if(!saving)dialog.close();};
  close.onclick=closeDialog;cancel.onclick=closeDialog;
  const cancelEvent=event=>{if(saving)event.preventDefault();};
  dialog.addEventListener('cancel',cancelEvent);
  dialog.addEventListener('close',()=>{
    serial++;lookupController?.abort();dialog.removeEventListener('cancel',cancelEvent);
    dialog.classList.remove('direct-player-dialog');dialog.removeAttribute('aria-busy');
    if(generation===dialogGeneration)dialogGeneration++;
  },{once:true});
  lookupForm.addEventListener('submit',async event=>{
    event.preventDefault();if(saving||looking||!alive())return;
    const typed=name.value.trim();
    if(!/^[A-Za-z0-9_]{3,16}$/.test(typed)){showError('MC ID 应为 3–16 位英文字母、数字或下划线。');return;}
    lookupController?.abort();lookupController=new AbortController();
    const token=++serial;
    looking=true;clearPreview();error.hidden=true;status.textContent='正在查询 Minecraft 官方账号资料…';sync();
    try{
      const value=await api('/api/admin/roster/direct-preview?round='+encodeURIComponent(roundId),{method:'POST',body:JSON.stringify({name:typed}),signal:lookupController.signal});
      if(!alive()||token!==serial)return;
      if(!value?.player||!/^[A-Za-z0-9_]{3,16}$/.test(value.player.name)||!/^([a-f\d]{8}-)[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(value.player.uuid)
        ||typeof value.confirmation!=='string'||!value.confirmation||!Number.isSafeInteger(value.version))throw Error('账号查询结果无效，请重新查找。');
      preview=value;
      profile.innerHTML=`<span class="direct-player-avatar" aria-hidden="true">${esc(value.player.name.slice(0,1))}<img src="/api/admin/avatars/${encodeURIComponent(value.player.name)}.png" alt="" width="64" height="64"></span><div><strong>${esc(value.player.name)}</strong><span class="direct-player-uuid">UUID：${esc(value.player.uuid)}</span><p>${value.existingSubmission?'本届已有报名记录，将保留原问卷并直接确认资格。':'本届尚无报名记录，将仅添加 MC 身份与参赛资格。'}</p></div>`;
      profile.querySelector('img').addEventListener('error',event=>event.currentTarget.remove(),{once:true});
      profile.hidden=false;
      const existing=value.existingSubmission;
      if(existing&&['member','substitute'].includes(existing.role))role.value=existing.role;
      if(existing&&teams.includes(existing.team))team.value=existing.team;
      status.textContent='已找到官方 MC 账号，请核对头像、名字和 UUID 后直接加入。';
    }catch(cause){if(alive()&&token===serial){clearPreview();showError(cause.message);}}
    finally{if(alive()&&token===serial){looking=false;sync();}}
  });
  assignment.addEventListener('submit',async event=>{
    event.preventDefault();if(saving||looking||!preview||!alive())return;
    if(hasChanges()){showError('分队有未保存的修改，请关闭窗口并先保存分队。');return;}
    const selectedRole=role.value,selectedTeam=selectedRole==='member'?team.value:'';
    if(!['member','substitute'].includes(selectedRole)||selectedRole==='member'&&!teams.includes(selectedTeam)){showError('请选择玩家身份和已有队伍。');return;}
    const identity=preview,token=serial;
    saving=true;error.hidden=true;status.textContent='正在保存本届参赛资格，不发送邀请邮件…';sync();
    try{
      const result=await api('/api/admin/roster/direct-add?round='+encodeURIComponent(roundId),{method:'POST',body:JSON.stringify({confirmation:identity.confirmation,role:selectedRole,team:selectedTeam,version:identity.version})});
      if(!alive()||token!==serial)return;
      if(result?.ok!==true||!result.roster)throw Error('未能确认添加结果，请刷新名单查看。');
      saving=false;dialog.close();
      const confirmed=result.roster.confirmed_version===result.roster.version;
      toast(confirmed?'玩家已直接加入并确认资格，无需发送邀请。':'玩家已直接加入，无需邀请；请点击“确认名单”确认其余分队草稿。');
      if(workspace.isConnected)await onSaved?.(result);
    }catch(cause){
      if(!alive()||token!==serial)return;
      if(cause.status===409||cause.status===410)clearPreview();
      status.textContent='本次添加尚未确认成功。';showError(cause.message);
    }finally{if(alive()&&token===serial){saving=false;sync();}}
  });
  sync();name.focus();
}
