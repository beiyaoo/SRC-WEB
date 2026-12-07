import {mountRosterBoard} from './roster-board.js';
import {openDirectPlayer} from './admin-direct-player.js';
import {mountCarryover} from './admin-carryover.js';
import {watchMailStatus} from './mail-status.js';
import {resolveQuestions} from './question-flow.js';
import {$,esc,api,toast,dateTime} from './shared.js';
import {answerList,showQuestionnaireDialog} from './questionnaire-dialog.js';
import {mountRosterPublication} from './roster-publication.js';
import {mountRosterInsights} from './roster-insights.js';
export async function editRecord(id,onSaved){
  const row=await api('/api/admin/submissions/'+id),form=await api('/api/admin/form?round='+encodeURIComponent(row.roundId)),d=$('#detail-dialog');
  const locked=!!row.offer;
  const questions=form.questions.filter(q=>q.enabled),subtitle=`${row.label} · ${row.id}`;
  function showAnswers(){
    showQuestionnaireDialog(d,{title:`${row.player} 的报名问卷`,subtitle,body:answerList(row.questions,row.answers,row.notes),footer:locked?'':`<button type="button" class="button primary" id="edit-record-mode">编辑问卷</button>`});
    $('#edit-record-mode',d)?.addEventListener('click',showEditor);
  }
  function control(q){
    const value=row.answers[q.id];
    if(q.type==='checkbox')return q.options.map(option=>`<label class="check-label"><input type="checkbox" name="${esc(q.id)}" value="${esc(option)}" ${Array.isArray(value)&&value.includes(option)?'checked':''}>${esc(option)}</label>`).join('');
    if(q.type==='radio')return `<select class="input" id="record-answer-${esc(q.id)}" name="${esc(q.id)}"><option value="">请选择</option>${q.options.map(option=>`<option ${option===value?'selected':''} value="${esc(option)}">${esc(option)}</option>`).join('')}</select>`;
    if(q.type==='textarea')return `<textarea class="input" id="record-answer-${esc(q.id)}" name="${esc(q.id)}" rows="2">${esc(value||'')}</textarea>`;
    return `<input class="input" id="record-answer-${esc(q.id)}" name="${esc(q.id)}" type="${q.type==='rating'?'number':q.id==='contact_email'?'email':'text'}" value="${esc(value??'')}" ${q.id==='mc_username'?'readonly':''} ${q.type==='rating'?'min="0" max="10"':''}>`;
  }
  function showEditor(){
    if(locked)return;
    showQuestionnaireDialog(d,{title:`编辑 ${row.player} 的问卷`,subtitle,body:`<p class="questionnaire-note">MC ID 与玩家账号保持一致。若本届新增了必填题，保存时需补齐。</p><form id="edit-record"><fieldset class="questionnaire-fields">${questions.map(q=>`<div class="field ${['textarea','checkbox'].includes(q.type)?'questionnaire-wide':''}" data-answer-question="${esc(q.id)}" ${q.type==='checkbox'?`role="group" aria-labelledby="record-label-${esc(q.id)}"`:''}>${q.type==='checkbox'?`<span id="record-label-${esc(q.id)}">${esc(q.title)}${q.required?' *':''}</span>`:`<label for="record-answer-${esc(q.id)}">${esc(q.title)}${q.required?' *':''}</label>`}${control(q)}</div>`).join('')}<label class="field questionnaire-wide"><span>管理备注（仅后台可见）</span><textarea class="input" name="admin_notes" rows="2">${esc(row.notes)}</textarea></label></fieldset><p class="field-error" id="edit-record-error" role="alert" hidden></p></form>`,footer:'<button class="button danger" type="button" id="delete-record">删除报名</button><button class="button subtle" type="button" id="cancel-edit-record">取消编辑</button><button class="button primary" type="submit" form="edit-record" id="save-edit-record">保存玩家信息</button>'});
    const editor=$('#edit-record',d);
    function collect(){const values=new FormData(editor),answers={};for(const q of questions){const raw=values.get(q.id);answers[q.id]=q.type==='checkbox'?values.getAll(q.id):q.type==='rating'?(raw===''||raw==null?null:Number(raw)):raw;}return answers;}
    function visibility(){const visible=new Set(resolveQuestions(form.questions,collect()).questions.map(q=>q.id));for(const field of d.querySelectorAll('[data-answer-question]')){field.hidden=!visible.has(field.dataset.answerQuestion);if(field.hidden)field.querySelectorAll('input,textarea,select').forEach(input=>{if(['checkbox','radio'].includes(input.type))input.checked=false;else input.value='';});}}
    visibility();editor.addEventListener('input',visibility);editor.addEventListener('change',visibility);
    $('#cancel-edit-record',d).onclick=showAnswers;
    editor.onsubmit=async event=>{
      event.preventDefault();const button=$('#save-edit-record',d),errorBox=$('#edit-record-error',d);button.disabled=true;errorBox.hidden=true;
      try{await api('/api/admin/submissions/'+id,{method:'PATCH',body:JSON.stringify({answers:collect(),notes:new FormData(editor).get('admin_notes'),updatedAt:row.updatedAt})});d.close();toast('玩家信息已更新');await onSaved?.();}
      catch(error){errorBox.textContent=error.message+(error.fields?'：'+Object.entries(error.fields).map(([key,value])=>`${questions.find(q=>q.id===key)?.title||key} ${value}`).join('；'):'');errorBox.hidden=false;errorBox.scrollIntoView({block:'nearest'});button.disabled=false;}
    };
    $('#delete-record',d).onclick=event=>action(event.currentTarget,async()=>{if(!confirm(`确定删除 ${row.player} 的本届报名？删除后无法撤销。`))return;await api('/api/admin/submissions/'+id,{method:'DELETE'});d.close();toast('报名已删除');await onSaved?.();});
  }
  showAnswers();
}
const roleLabels={pending:'未选定',member:'参赛成员',substitute:'替补成员',rejected:'未入选',withdrawn:'已移出'};
const time=v=>v?dateTime(new Date(v).toISOString()):'—';
const options=(values,v)=>Object.entries(values).map(([key,label])=>`<option value="${esc(key)}" ${key===v?'selected':''}>${esc(label)}</option>`).join('');
const mailToast=message=>toast(message,{kind:'mail',duration:8000});
async function action(button,fn,{mail=false}={}){button.disabled=true;try{await fn();}catch(e){if(mail)mailToast(e.message);else toast(e.message);}finally{if(button.isConnected)button.disabled=false;}}
export async function renderRoster(roundId){
  const query='?round='+encodeURIComponent(roundId), parent=$('#workspace');
  parent.innerHTML='<div class="roster-workspace"><p>正在加载本届参赛名单…</p></div>';
  const workspace=parent.firstElementChild;
  try{
    const data=await api('/api/admin/roster'+query);window.dispatchEvent(new Event('src-roster-updated'));if(!workspace.isConnected)return;
    workspace.innerHTML=`<section class="workspace-panel"><div class="editor-heading"><div><h2>分队与参赛邀请</h2><p>普通报名按保存分队 → 确认名单 → 发出邀请处理。也可由管理员直接添加玩家，免发送邀请。</p></div><button class="button subtle" id="roster-refresh">刷新状态</button></div><p class="section-note">${data.published_at?'录取结果已发布，分队仍可修改。换队保留邀请与确认状态；更改参赛或替补身份后，请重新确认资格。移入待分配或未入选会撤销原资格。':'普通报名确认名单后显示录取结果，发出邀请后由玩家确认；管理员直接添加的玩家无需邀请。'} ${data.confirmed_version===data.version?'当前分队已确认。':'当前分队尚未确认。'}</p><div class="roster-controls"><button class="button primary" id="add-direct-player">直接添加玩家（免邀请）</button><button class="button subtle" id="save-roster">1. 保存分队</button><button class="button subtle" id="finalize-roster">2. 确认名单</button><button class="button primary" id="send-invitations">3. 发出邀请</button><button class="button subtle" id="clear-expired">清理过期未确认名额</button><button class="button subtle" id="view-audit">操作记录</button></div>${!data.registrationClosed?'<p class="section-note">请先在报名设置中截止本届报名，再直接添加玩家或编辑分队。</p>':''}<div id="roster-board"></div></section>`;
    const publicationHost=document.createElement('section');workspace.prepend(publicationHost);
    let carryover,publication,insights;
    const board=mountRosterBoard($('#roster-board',workspace),data,{onDirty:dirty=>{ $('#finalize-roster',workspace).disabled=dirty;$('#send-invitations',workspace).disabled=dirty;publication?.setBlocked(dirty);if(dirty)carryover?.invalidate(); },onChange:()=>insights?.updateState()});
    const insightsHost=document.createElement('div');$('#roster-board',workspace).before(insightsHost);
    insights=mountRosterInsights(insightsHost,{roundId,board,registrationClosed:data.registrationClosed,isCurrent:()=>workspace.isConnected});
    publication=mountRosterPublication(publicationHost,{
      url:'/api/admin/roster/publication'+query,
      isCurrent:()=>workspace.isConnected,
      hasChanges:()=>board.dirty(),
      onPublished:({batchSize})=>toast(`已公布 ${batchSize} 支队伍，Live 公开名单已更新`),
    });
    carryover=mountCarryover({roundId,data,workspace,hasChanges:()=>board.dirty(),onSaved:()=>renderRoster(roundId)});
    watchMailStatus({roundId,workspace,items:data.items,onUpdate:rows=>board.updateMailStatus(rows)});
    if(!data.registrationClosed){$('#add-direct-player',workspace).disabled=true;$('#save-roster',workspace).disabled=true;$('#finalize-roster',workspace).disabled=true;$('#send-invitations',workspace).disabled=true;}
    $('#add-direct-player',workspace).onclick=()=>openDirectPlayer({roundId,data,workspace,hasChanges:()=>board.dirty(),onSaved:()=>renderRoster(roundId)});
    $('#roster-refresh',workspace).onclick=()=>{if(!board.dirty()||confirm('放弃未保存的分队修改并刷新？'))renderRoster(roundId);};
    $('#save-roster',workspace).onclick=e=>action(e.currentTarget,async()=>{await api('/api/admin/roster'+query,{method:'PUT',body:JSON.stringify(board.payload())});toast('分队草稿已保存');await renderRoster(roundId);});
    $('#finalize-roster').onclick=e=>action(e.currentTarget,async()=>{if(!confirm('确认当前参赛成员、替补与分队名单？未选定的玩家将显示未入选。'))return;await api('/api/admin/roster/finalize'+query,{method:'POST',body:JSON.stringify({version:data.version})});toast('名单已确认，可以预览邀请');await renderRoster(roundId);});
    $('#send-invitations').onclick=e=>action(e.currentTarget,()=>invite(roundId,{kind:'invite'}),{mail:true});
    $('#clear-expired').onclick=e=>action(e.currentTarget,async()=>{if(board.dirty())return toast('请先保存分队，再清理过期名额');if(!confirm(`将本届超过${data.confirmHours ?? 24}小时未确认的成员和替补移出名单？已确认及尚未成功发信的玩家会保留。`))return;const r=await api('/api/admin/offers/clear-expired'+query,{method:'POST',body:'{"confirm":true}'});toast(`已清理 ${r.removed} 个过期名额，请手动选择替补递补`);await renderRoster(roundId);});
    workspace.addEventListener('click',e=>{
      const b=e.target.closest('[data-force],[data-retry],[data-promote],[data-profile],[data-confirm-direct],[data-approve-carryover]');if(!b)return;
      action(b,async()=>{
        if(b.dataset.profile){if(board.dirty())return toast('请先保存分队，再查看或修改问卷');await editRecord(b.dataset.profile,()=>renderRoster(roundId));return;}
        if(board.dirty())return toast('请先保存分队，再处理邀请');
        if(b.dataset.approveCarryover){await approveCarryover(roundId,b.dataset.approveCarryover,{workspace,hasChanges:()=>board.dirty(),onSaved:()=>renderRoster(roundId)});return;}
        if(b.dataset.confirmDirect){const row=data.items.find(row=>row.id===b.dataset.confirmDirect);if(row)await directMail(roundId,row);return;}
        if(b.dataset.force){const reason=prompt('管理员代确认原因（必填）：');if(!reason?.trim())return;await api('/api/admin/offers/force-confirm',{method:'POST',body:JSON.stringify({submissionId:b.dataset.force,reason})});toast('已代确认');await renderRoster(roundId);}
        if(b.dataset.retry){await api('/api/admin/offers/retry',{method:'POST',body:JSON.stringify({submissionId:b.dataset.retry})});mailToast('邀请已加入重试队列。请刷新查看发件结果；玩家仍需查收邮件并确认参赛。');await renderRoster(roundId);}
        if(b.dataset.promote){const team=prompt('将这名已确认的替补递补到哪个队伍？');if(!team?.trim())return;await invite(roundId,{kind:'promote',submissionId:b.dataset.promote,team:team.trim()});}
      },{mail:!!(b.dataset.retry||b.dataset.promote||b.dataset.confirmDirect)});
    });
    $('#view-audit').onclick=e=>action(e.currentTarget,async()=>{const r=await api('/api/admin/audit'+query),d=$('#detail-dialog');d.innerHTML=`<div class="detail-content"><h2>本届操作记录</h2><div class="audit-list">${r.items.map(x=>`<p>${time(x.created_at)} · ${esc(x.action)}<br>${esc(x.detail)}</p>`).join('')||'暂无记录'}</div><button class="button subtle" id="close-audit">关闭</button></div>`;d.showModal();$('#close-audit').onclick=()=>d.close();});
  }catch(e){workspace.innerHTML=`<p class="section-note">${esc(e.message)}</p>`;}
}
async function approveCarryover(roundId,submissionId,{workspace,hasChanges,onSaved}){
  if(!workspace.isConnected)return;
  if(hasChanges())return toast('请先保存本届分队，再直接同意参赛。');
  const data=await api('/api/admin/roster/carryover-approve-preview?round='+encodeURIComponent(roundId),{method:'POST',body:JSON.stringify({submissionId}),signal:AbortSignal.timeout(15000)});
  if(!workspace.isConnected)return;
  if(hasChanges())return toast('分队有未保存的修改，请保存后重新预览直接同意。');
  if(data.submissionId!==submissionId)throw Error('返回的名单记录不一致，请刷新本届名单后重试。');
  const dialog=$('#detail-dialog');
  if(dialog.open)return toast('请先关闭当前窗口，再操作管理员直接同意。');
  dialog.innerHTML=`<div class="detail-content invitation-feedback"><h2 id="detail-title">管理员直接同意本届参赛</h2><p class="mail-important-note">${esc(data.notice||'该玩家已由管理员手动筛选并导入，且往届确认记录可核实；本次需单独确认本届资格。')}</p><p><strong>${esc(data.player)}</strong> · ${esc(roleLabels[data.role]||data.role)}${data.team?' · '+esc(data.team):''}</p><p>确认来源：${esc(data.sourceTitle)}${data.sourcePlayer&&data.sourcePlayer!==data.player?' · 往届 MC ID：'+esc(data.sourcePlayer):''}</p><p>本次会直接确认该玩家的本届资格，不发送邮件，也不修改往届记录。之后仍可按需点击「发送确认邮件」补充通知。</p><form id="approve-carryover-form"><label class="field"><span>输入「${esc(data.phrase)}」</span><input class="input" id="approve-carryover-phrase" autocomplete="off" required></label><div class="mail-send-error" id="approve-carryover-error" role="alert" hidden></div><div class="button-row"><button class="button subtle" type="button" id="cancel-approve-carryover">取消</button><button class="button primary" type="submit" id="confirm-approve-carryover" disabled>直接同意本届参赛（免邮件）</button></div></form></div>`;
  const form=$('#approve-carryover-form',dialog),phrase=$('#approve-carryover-phrase',dialog),submit=$('#confirm-approve-carryover',dialog),cancel=$('#cancel-approve-carryover',dialog),errorBox=$('#approve-carryover-error',dialog);
  let saving=false,expired=false;
  const preventCancel=event=>{if(saving)event.preventDefault();};
  dialog.addEventListener('cancel',preventCancel);
  dialog.addEventListener('close',()=>dialog.removeEventListener('cancel',preventCancel),{once:true});
  phrase.oninput=()=>submit.disabled=saving||expired||phrase.value!==data.phrase;
  cancel.onclick=()=>dialog.close();
  form.onsubmit=async event=>{
    event.preventDefault();
    if(saving||expired||phrase.value!==data.phrase||!workspace.isConnected)return;
    if(hasChanges()){errorBox.textContent='分队有未保存的修改，请关闭窗口，保存后重新预览。';errorBox.hidden=false;submit.disabled=true;expired=true;return;}
    saving=true;errorBox.hidden=true;submit.disabled=true;cancel.disabled=true;phrase.disabled=true;
    try{
      await api('/api/admin/roster/carryover-approve?round='+encodeURIComponent(roundId),{method:'POST',body:JSON.stringify({token:data.token,phrase:phrase.value}),signal:AbortSignal.timeout(15000)});
      if(!workspace.isConnected||!form.isConnected)return;
      dialog.close();toast('已直接确认该玩家的本届参赛资格，未发送邮件；之后仍可按需发送确认邮件。');await onSaved?.();
    }catch(error){
      if(!workspace.isConnected||!form.isConnected)return;
      expired=[409,410].includes(error.status);
      errorBox.innerHTML=`<strong>未能直接同意本届参赛</strong><p>原因：${esc(error.message)}</p>${expired?'<p>来源确认状态、本届分队或预览可能已改变，请关闭窗口，刷新名单后重新操作。</p>':''}`;errorBox.hidden=false;
    }finally{
      saving=false;
      if(form.isConnected){cancel.disabled=false;phrase.disabled=false;submit.disabled=expired||phrase.value!==data.phrase;}
    }
  };
  dialog.showModal();phrase.focus();
}
async function directMail(roundId,row){
  const input={kind:'direct-confirmation',submissionId:row.id};
  if(typeof row.email==='string'&&/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(row.email))return invite(roundId,input);
  const dialog=$('#detail-dialog');
  dialog.innerHTML=`<div class="detail-content invitation-feedback"><h2>补充本次确认邮件的收件邮箱</h2><p class="mail-important-note">${esc(row.player)} 已由管理员确认资格。发送确认邮件不会撤销其现有资格。</p><p>此玩家尚未填写有效联系邮箱。补充的邮箱仅用于本次邮件，不修改账号或原问卷。</p><form id="direct-mail-email-form"><label class="field"><span>收件邮箱</span><input class="input" id="direct-mail-email" type="email" maxlength="254" required autocomplete="off"></label><div class="mail-send-error" id="direct-mail-email-error" role="alert" hidden></div><div class="button-row"><button class="button subtle" type="button" id="direct-mail-cancel">取消</button><button class="button primary" type="submit">预览确认邮件</button></div></form></div>`;
  if(!dialog.open)dialog.showModal();$('#direct-mail-cancel').onclick=()=>dialog.close();
  $('#direct-mail-email-form').onsubmit=async event=>{event.preventDefault();const button=$('button[type=submit]',event.currentTarget),errorBox=$('#direct-mail-email-error');button.disabled=true;errorBox.hidden=true;try{await invite(roundId,{...input,email:$('#direct-mail-email').value.trim()});}catch(error){if(errorBox.isConnected){errorBox.textContent=error.message;errorBox.hidden=false;button.disabled=false;}}};
}
async function invite(roundId,input){
  const data=await api('/api/admin/invitations/preview?round='+encodeURIComponent(roundId),{method:'POST',body:JSON.stringify(input)});
  const d=$('#detail-dialog'),direct=input.kind==='direct-confirmation';
  const warning=direct?`<p class="mail-important-note">${esc(data.notice||'该玩家已由管理员确认资格。是否再次发送确认邮件？发送、失败或未再次确认都不会撤销原有资格。')}</p>`:'';
  d.innerHTML=`<div class="detail-content invitation-feedback"><div class="eyebrow">INVITATION PREVIEW / 第一次确认</div><h2>${direct?'该玩家已确认，是否再次发送确认邮件？':input.kind==='promote'?'递补邀请':'发出参赛邀请'}</h2>${warning}<p>${esc(data.event.name)} · ${esc(data.event.date.replace('T',' '))}（北京时间）</p><p class="mail-important-note">将发送 ${data.recipients.length} 封邀请邮件。发件服务器接受邮件后，玩家有 ${data.confirmHours ?? 24} 小时查收并确认参赛。</p><p>请核对收件人、队伍和活动时间。确认时限在「报名设置」中调整，发出邀请后不可修改。</p><ol class="invitation-list">${data.recipients.map(r=>`<li>${esc(r.player)} · ${esc(roleLabels[r.role])}${r.team?' · '+esc(r.team):''}<br>${esc(r.email)}</li>`).join('')}</ol><div class="button-row"><button class="button subtle" id="cancel-invite">取消</button><button class="button primary" id="next-invite">名单无误，继续 →</button></div></div>`;
  d.showModal();$('#cancel-invite').onclick=()=>d.close();
  $('#next-invite').onclick=()=>{
    d.innerHTML=`<div class="detail-content invitation-feedback"><div class="eyebrow">FINAL CONFIRMATION / 第二次确认</div><h2>${direct?'确认再次发送确认邮件':`确认发送 ${data.recipients.length} 封邀请`}</h2>${warning}<p class="mail-important-note">确认后将加入发送队列。请在名单页面查看发件结果，并提醒玩家查收邀请、确认参赛。</p><p>请输入「${esc(data.phrase)}」。</p><form id="confirm-send-form"><label class="field"><span>确认文字</span><input class="input" id="confirmation-phrase" autocomplete="off" required></label><div id="send-error" class="mail-send-error" role="alert" hidden></div><div class="button-row"><button type="button" class="button subtle" id="cancel-final">取消</button><button class="button primary" type="submit">确认发送</button></div></form></div>`;
    $('#cancel-final').onclick=()=>d.close();$('#confirmation-phrase').focus();
    $('#confirm-send-form').onsubmit=async e=>{e.preventDefault();const button=$('button[type=submit]',e.currentTarget),errorBox=$('#send-error');button.disabled=true;errorBox.hidden=true;try{await api('/api/admin/invitations/send',{method:'POST',body:JSON.stringify({token:data.token,phrase:$('#confirmation-phrase').value})});d.close();mailToast(direct?'再次确认邮件已加入发送队列，原有参赛资格保持不变。':'邀请已加入发送队列。请查看发件结果；玩家仍需查收邮件并确认参赛。');await renderRoster(roundId);}catch(error){const advice=[401,403].includes(error.status)?'请重新登录拥有管理员权限的账号后操作。':[409,410].includes(error.status)?'名单或预览可能已变化，请刷新本届名单并重新预览邀请。':'核对确认文字、邮件设置和本届比赛时间，再重试。';errorBox.innerHTML=`<strong>邀请未能加入发件队列</strong><p>原因：${esc(error.message)}</p><p>${esc(advice)}</p>`;errorBox.hidden=false;errorBox.scrollIntoView({block:'nearest'});button.disabled=false;}};
  };
}
export async function renderMail(){
  const workspace=$('#workspace');workspace.innerHTML='<p>正在读取邮件设置…</p>';
  try{const c=await api('/api/admin/mail');workspace.innerHTML=`<section class="workspace-panel mail-form"><h2>邮件通知设置</h2><p class="settings-note">发件邮箱预设为 710412233@qq.com。请在该邮箱开启 SMTP，并填写邮箱提供的授权码。授权码留空会保留原值。</p><form id="mail-form">${[['host','SMTP 服务器','text'],['port','SMTP 端口','number'],['user','SMTP 登录邮箱','email'],['from','发件邮箱','email'],['publicUrl','报名网站公网地址','url']].map(([k,l,t])=>`<label class="field"><span>${l}</span><input class="input" name="${k}" type="${t}" value="${esc(c[k])}" required></label>`).join('')}<label class="check-label"><input name="secure" type="checkbox" ${c.secure?'checked':''}> 使用直接 TLS 加密（465端口）；取消后使用 STARTTLS</label><label class="field"><span>SMTP 授权码${c.passwordSet?'（已保存）':'（尚未设置）'}</span><input class="input" name="password" type="password" autocomplete="new-password" placeholder="填写邮箱授权码"></label><button class="button primary" type="submit">保存邮件设置</button></form><hr><h3>发送测试邮件</h3><p class="note-muted">保存设置后，先发到自己的邮箱检查能否收到。</p><form id="test-mail"><label class="field"><span>测试收件邮箱</span><input class="input" name="to" type="email" value="${esc(c.from)}" required></label><button class="button subtle" type="submit">发送测试邮件</button></form><div id="mail-test-result" class="mail-test-feedback" role="status" hidden></div></section>`;
    $('#mail-form').onsubmit=e=>{e.preventDefault();const f=e.currentTarget;action($('button',f),async()=>{const v=Object.fromEntries(new FormData(f));v.port=Number(v.port);v.secure=f.elements.secure.checked;await api('/api/admin/mail',{method:'PUT',body:JSON.stringify(v)});toast('邮件设置已保存');await renderMail();});};
    $('#test-mail').onsubmit=async e=>{
      e.preventDefault();const form=e.currentTarget,button=$('button',form),result=$('#mail-test-result',workspace);button.disabled=true;result.hidden=true;
      try{
        await api('/api/admin/mail/test',{method:'POST',body:JSON.stringify({to:form.elements.to.value})});
        result.classList.remove('is-error');result.innerHTML='<strong>测试邮件已被发件服务器接受</strong><p>请检查收件箱和垃圾邮件。发件服务器接受邮件后，仍可能被收件邮箱拦截或归入垃圾邮件。</p>';
        mailToast('测试邮件已被发件服务器接受，请检查收件箱和垃圾邮件。');
      }catch(error){
        result.classList.add('is-error');result.innerHTML=`<strong>测试邮件未能发送成功</strong><p>原因：${esc(error.message)}</p><p>请核对发件邮箱、SMTP 授权码、服务器地址、端口和加密方式后重试。</p>`;
      }finally{if(result.isConnected){result.hidden=false;result.scrollIntoView({block:'nearest'});}if(button.isConnected)button.disabled=false;}
    };

  }catch(e){workspace.innerHTML=`<p class="section-note">${esc(e.message)}</p>`;}
}
