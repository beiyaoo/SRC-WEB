import {mountComparison} from './admin-comparison.js';
import { requestId } from './request-id.js';
import { $, esc, api as baseApi, toast, confirmDelete } from './shared.js';
import {logicEditor,wireLogic} from './question-logic-editor.js';
import {hasRosterChanges,discardRosterChanges} from './roster-board.js';
import {renderRoster,renderMail,editRecord} from './admin-offers.js';
import {wireRoundCards} from './round-card.js';
let selectedRound = new URLSearchParams(location.search).get('round') || '';
const api = (url,options) => baseApi(url.startsWith('/api/admin/') && selectedRound ? url+(url.includes('?')?'&':'?')+'round='+encodeURIComponent(selectedRound) : url,options);
let form, stats, tab = ['settings','security'].includes(new URLSearchParams(location.search).get('tab'))?new URLSearchParams(location.search).get('tab'):'submissions', dirty = false;
let formSaved=null;
const avatarMarkup = player => `<span class="player-avatar" aria-hidden="true">${esc(player.slice(0, 1).toUpperCase())}<img src="/api/admin/avatars/${encodeURIComponent(player)}.png" alt="" width="32" height="32" loading="lazy" decoding="async"></span>`;
function wireAvatars() { document.querySelectorAll('.player-avatar img').forEach(image => image.addEventListener('error', () => image.remove(), { once: true })); }
const typeLabels = { text: '单行文本', textarea: '多行文本', radio: '单选题', checkbox: '多选题', rating: '0–10 评分' };
const app = $('#admin-app');
window.addEventListener('beforeunload', event => { if (dirty || hasRosterChanges()) { event.preventDefault(); event.returnValue = ''; } });
const options = (values, selected) => Object.entries(values).map(([value, title]) => `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(title)}</option>`).join('');
const mayLeave=()=>{if(!(dirty||hasRosterChanges()))return true;if(!confirm('有未保存的修改，确定放弃并切换？'))return false;dirty=false;discardRosterChanges();return true;};
const field = (label, name, value, type = 'text', extra = '') => `<label class="field"><span>${esc(label)}</span><input class="input" name="${name}" value="${esc(value)}" type="${type}" ${extra}></label>`;

async function init() {
  try { const session = await api('/api/auth/session'); if (session.authenticated) await dashboard(); else login(session); }
  catch (error) { app.innerHTML = `<div class="empty-state"><h2>暂时无法连接后台</h2><p>${esc(error.message)}</p><button id="retry" class="button primary">重试</button></div>`; $('#retry').addEventListener('click', init); }
}
function login(session) {
  $('#logout').hidden = true; dirty = false;
  document.body.dataset.adminAuth='guest';
  const setup = session.setupRequired;
  app.innerHTML = `<div class="login-layout admin-login-layout"><section class="login-content admin-login-card"><img class="admin-login-logo" src="/assets/src-main-logo.png" alt="SRC"><h1>报名管理后台</h1><p class="admin-login-intro">管理报名问卷、分队与邀请，准备下一场相聚。</p><a class="admin-unified-login" data-shared-login href="/login?next=/admin">使用 SRC 账号登录</a><p class="admin-permission-note" data-admin-permission-note hidden></p><p class="admin-login-divider">${setup?'初始化后台独立密码':'或使用后台独立密码'}</p>${setup && !session.setupAllowed ? '<p class="form-error">请在服务器本机打开此页面，完成管理员初始化。</p>' : `<form id="login-form">${field(setup ? '设置管理员密码' : '后台密码', 'password', '', 'password', `required minlength="${setup ? 12 : 1}" maxlength="256" autocomplete="${setup ? 'new-password' : 'current-password'}" placeholder="${setup ? '至少 12 个字符' : '输入后台密码'}"`)}${setup ? field('确认密码', 'confirmPassword', '', 'password', 'required autocomplete="new-password" placeholder="再次输入密码"') : ''}<p id="login-error" class="field-error" role="alert" hidden></p><button class="button primary" type="submit">${setup ? '创建管理员并进入后台' : '进入管理后台'}</button></form>`}<a class="admin-login-back" href="/">← 返回报名页面</a></section></div>`;
  window.dispatchEvent(new Event('src-admin-state'));
  $('#login-form')?.addEventListener('submit', async event => {
    event.preventDefault(); const f = event.currentTarget, values = new FormData(f), button = $('button', f); const password = values.get('password');
    $('#login-error').hidden = true;
    if (setup && password !== values.get('confirmPassword')) { $('#login-error').textContent = '两次输入的密码不一致'; $('#login-error').hidden = false; return; }
    button.disabled = true;
    try { await api(setup ? '/api/auth/setup' : '/api/auth/login', { method: 'POST', body: JSON.stringify({ password }) }); await dashboard(); }
    catch (error) { $('#login-error').textContent = error.message; $('#login-error').hidden = false; button.disabled = false; }
  });
}
async function dashboard() {
  document.body.dataset.adminAuth='authenticated';window.dispatchEvent(new Event('src-admin-state'));
  const editionList=await baseApi('/api/admin/rounds');
  if(!editionList.items.length){
    dirty=false;formSaved=null;selectedRound='';$('#logout').hidden=false;
    app.innerHTML='<section class="workspace-panel"><h1>还没有报名活动</h1><p>创建一届活动后，设置问卷与报名时间。</p><div class="button-row"><button class="button primary" id="switch-edition">新建 / 管理届次</button><button class="button subtle" data-global="security">管理员账号</button><button class="button subtle" data-global="mail">邮件设置</button></div></section><div id="workspace"></div>';
    $('#switch-edition').onclick=()=>openEditionPicker([]);
    document.querySelectorAll('[data-global]').forEach(button=>button.onclick=()=>{tab=button.dataset.global;renderTab();$('#workspace').scrollIntoView({block:'start'});});
    if(['mail','security'].includes(tab))renderTab();return;
  }
  if(!editionList.items.some(r=>r.id===selectedRound))selectedRound=editionList.current?.id||editionList.items[0].id;
  [form, stats] = await Promise.all([api('/api/admin/form'), api('/api/admin/stats')]);
  dirty = false; formSaved=structuredClone(form); $('#logout').hidden = false; selectedRound=form.round.id;
  app.innerHTML = `<section class="edition-context" aria-label="当前活动工作区"><div class="edition-context-label"><span class="eyebrow">ACTIVITY WORKSPACE / 当前届次</span><h1>${esc(form.settings.title)}</h1><p>本页的报名、问卷、分队和邀请均属于这一届活动。${form.siteLink?'本届名称和时间在三个网站自动同步。':''}</p></div><button class="button primary" id="switch-edition">切换 / 管理届次 ▾</button></section><div class="workspace-heading"><div><div class="eyebrow">SRC / REGISTRATION CONSOLE</div><h2>本届报名管理</h2></div><div class="button-row global-tools"><button class="button subtle small" data-global="mail">邮件设置</button><button class="button subtle small" data-global="security">管理员账号</button><a class="button subtle small" href="/apply?round=${encodeURIComponent(selectedRound)}" target="_blank" rel="noopener">预览本届问卷 ↗</a></div></div><div class="stats-grid" id="stats"></div><nav class="admin-tabs" aria-label="当前届次的操作"><button data-tab="submissions" class="active">玩家报名</button><button data-tab="roster">分队与邀请</button><button data-tab="questions">问卷题目</button><button data-tab="settings">报名设置</button></nav><div id="workspace"></div>`;
  $('#switch-edition').onclick=async()=>{try{openEditionPicker((await baseApi('/api/admin/rounds')).items);}catch(error){toast(error.message);}};
  document.querySelectorAll('[data-global]').forEach(button=>button.onclick=()=>{if(!mayLeave())return;dirty=false;tab=button.dataset.global;renderTab();$('#workspace').scrollIntoView({block:'start'});});
  renderStats();
  document.querySelectorAll('[data-tab]').forEach(button => button.addEventListener('click', () => { if(!mayLeave())return;dirty=false;tab = button.dataset.tab;renderTab();$('#workspace').scrollIntoView({block:'start'}); }));
  renderTab();
}
function renderStats() {
  $('#stats').innerHTML = [['total', '本届报名', '▤'], ['pending', '已提交', '◷'], ['approved', '参赛名单', '✓'], ['waitlist', '替补名单', '↔']].map(([key, label, symbol]) => `<div class="stat-card"><div><small>${label}</small><strong>${stats[key]}</strong></div><span class="stat-symbol" aria-hidden="true">${symbol}</span></div>`).join('');
}
async function refreshStats() { stats = await api('/api/admin/stats'); form.round = stats.round; renderStats(); }
function renderTab() {
  if(!dirty&&formSaved)form=structuredClone(formSaved);
  document.querySelectorAll('[data-tab]').forEach(button => { button.classList.toggle('active', button.dataset.tab === tab); if (button.dataset.tab === tab) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current'); });
  if (tab === 'roster') renderRoster(selectedRound);
  if (tab === 'mail') renderMail();
  if (tab === 'submissions') renderSubmissions();
  if (tab === 'questions') renderQuestions();
  if (tab === 'settings') renderSettings();
  if (tab === 'security') renderSecurity();

}
let comparisonTable=null;
function renderSubmissions() {
  $('#workspace').innerHTML='<div class="comparison-workspace"></div>';
  comparisonTable=mountComparison($('.comparison-workspace'),{roundId:selectedRound,title:form.settings.title,events:form.questions.find(q=>q.id==='events')?.options||[],onDetail:openDetail,avatarMarkup,wireAvatars});
}
async function loadSubmissions(){await comparisonTable?.refresh();}
async function openDetail(id) {try { await editRecord(id,async()=>{await refreshStats();await loadSubmissions();}); }catch(e){toast(e.message);}}
function setDirty() { dirty = true; document.querySelectorAll('.save-indicator').forEach(el => el.textContent = '有未保存的修改'); }
function openEditionPicker(items) {
  const dialog=$('#edition-dialog');
  dialog.innerHTML='<div class="detail-content"><div class="edition-picker-heading"><div><div class="eyebrow">ALL ACTIVITIES / 活动总览</div><h2>选择要管理的届次</h2></div><button class="button subtle small" id="close-editions">关闭</button></div><p class="note-muted">选择活动后，进入该届独立的报名工作区。</p><div class="edition-picker-grid">'+items.map(r=>'<article class="edition-choice '+(r.id===selectedRound?'current':'')+'" data-round-card="'+esc(r.id)+'" role="link" tabindex="0" aria-label="管理 '+esc(r.title)+'"><span class="edition-state">'+esc(r.status)+'</span><strong>'+esc(r.title)+'</strong><small>'+r.total+' 份报名'+(r.id===selectedRound?' · 当前工作区':'')+'</small><button type="button" class="button subtle small" data-open-edition="'+esc(r.id)+'">进入本届 →</button><div class="button-row edition-controls">'+[['open','开放报名'],['pause','暂停报名'],['close','截止报名'],['delete','删除本届']].map(([action,label])=>'<button type="button" class="button subtle small" data-edition-action="'+action+'" data-edition-id="'+esc(r.id)+'">'+label+'</button>').join('')+'</div></article>').join('')+'</div><form id="create-edition-form" class="new-edition-panel"><h3>新建一届活动</h3><p class="note-muted">沿用当前问卷题目，独立保存报名和名单。</p><div class="button-row"><input class="input" id="new-edition-title" aria-label="新届次名称" maxlength="120" required placeholder="例如 SRC B9 或 SRC 6"><button class="button primary" type="submit">创建并进入</button></div><p id="edition-error" class="field-error" role="alert"></p></form></div>';
  if(!dialog.open)dialog.showModal();$('#close-editions').onclick=()=>dialog.close();
  const openEdition=id=>{if(id===selectedRound){dialog.close();return;}if(!mayLeave())return;dirty=false;location.assign('/admin?round='+encodeURIComponent(id));};
  wireRoundCards(dialog,openEdition);
  dialog.querySelectorAll('[data-open-edition]').forEach(button=>button.onclick=()=>openEdition(button.dataset.openEdition));
  dialog.querySelectorAll('[data-edition-action]').forEach(button=>button.onclick=async()=>{
    if(dirty||hasRosterChanges())return toast('请先保存当前工作区的修改，再操作届次');
    const row=items.find(r=>r.id===button.dataset.editionId),action=button.dataset.editionAction;
    let confirmTitle;
    if(action==='delete'){
      confirmTitle=prompt(`删除「${row.title}」将移除本届全部问卷、报名记录、分队和邀请，旧邀请链接也会失效。服务器会先备份数据库。主站赛事和 Live 历史不会被删除。\n\n请输入完整届次名称确认：${row.title}`);
      if(confirmTitle===null)return;
      if(confirmTitle!==row.title)return toast('名称不一致，未删除');
    }else if(!confirm(({open:'开放后仍按本届开始和截止时间接受报名。',pause:'暂停后停止提交和修改，已有报名和邀请保留。',close:'截止后停止提交和修改，可以继续确认名单并发送邀请。'})[action]+'\n确定操作「'+row.title+'」？'))return;
    dialog.querySelectorAll('button').forEach(b=>b.disabled=true);
    try{
      const result=await baseApi('/api/admin/'+(action==='delete'?'rounds':'round-control')+'?round='+encodeURIComponent(row.id),{method:action==='delete'?'DELETE':'POST',body:JSON.stringify({action,revision:row.revision,confirmTitle})});
      dialog.close();
      if(action==='delete'&&row.id===selectedRound){selectedRound=result.currentId||'';history.replaceState(null,'',selectedRound?'/admin?round='+encodeURIComponent(selectedRound):'/admin');}
      await dashboard();toast(action==='delete'?'本届已删除，删除前的数据库已备份':action==='open'?'已开放报名（按设置的时间生效）':action==='pause'?'本届报名已暂停':'本届报名已截止');
    }catch(error){$('#edition-error').textContent=error.message;dialog.querySelectorAll('button').forEach(b=>b.disabled=false);}
  });
  $('#create-edition-form').onsubmit=async e=>{e.preventDefault();if(dirty||hasRosterChanges()){ $('#edition-error').textContent='请先保存当前工作区的修改，再新建活动。';return;}const button=$('button',e.currentTarget);button.disabled=true;try{const next=await baseApi('/api/admin/rounds',{method:'POST',body:JSON.stringify({title:$('#new-edition-title').value.trim(),sourceRoundId:selectedRound||undefined})});location.assign('/admin?round='+encodeURIComponent(next.round.id)+'&tab=settings');}catch(error){$('#edition-error').textContent=error.message;button.disabled=false;}};
}
function saveBar() { return `<div class="button-row"><span class="save-indicator">${dirty ? '有未保存的修改' : `已保存 · 版本 ${form.revision}`}</span><button class="button primary" data-save>保存并发布 ✓</button></div>`; }
async function saveForm(button) {
  button.disabled = true;
  try { form = await api('/api/admin/form', { method: 'PUT', body: JSON.stringify(form) }); dirty = false; formSaved=structuredClone(form); await refreshStats(); toast('已保存，报名页将使用新的问卷'); renderTab(); }
  catch (error) { toast(error.message); button.disabled = false; }
}
function wireSave() { document.querySelectorAll('[data-save]').forEach(b => b.addEventListener('click', () => saveForm(b))); }
function editorQuestion(q, i) {
  const pinned = ['mc_username','contact_email'].includes(q.id);
  return `<details class="editor-question" data-editor="${esc(q.id)}"><summary><span class="editor-number">${String(i + 1).padStart(2, '0')}</span><strong class="editor-title">${esc(q.title)}</strong><span class="type-chip">${esc(typeLabels[q.type])}</span>${q.showWhen||q.jumps?.length?'<span class="type-chip">条件 / 跳转</span>':''}${!q.enabled ? '<span class="type-chip">已停用</span>' : ''}</summary><div class="editor-fields"><div class="field-grid"><label class="field full"><span>题目标题</span><input class="input" data-prop="title" value="${esc(q.title)}" maxlength="300"></label><label class="field"><span>题目类型${pinned ? '（账号题固定）' : ''}</span><select class="input" data-prop="type" ${pinned ? 'disabled' : ''}>${options(typeLabels, q.type)}</select></label><label class="field"><span>所属步骤</span><select class="input" data-prop="section">${form.sections.map(s => `<option value="${s.id}" ${q.section === s.id ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select></label><label class="field full"><span>题目说明</span><textarea class="input" data-prop="description" rows="2" maxlength="1000">${esc(q.description)}</textarea></label>${['text', 'textarea'].includes(q.type) ? `<label class="field full"><span>输入提示</span><input class="input" data-prop="placeholder" value="${esc(q.placeholder)}" maxlength="200"></label>` : ''}${['radio', 'checkbox'].includes(q.type) ? `<label class="field full"><span>选项（每行一个）</span><textarea class="input editor-options" data-prop="options" rows="${Math.min(6, q.options.length + 1)}">${esc(q.options.join('\n'))}</textarea><small>更改已有选项后，未提交的玩家可能需要重新选择。</small></label>` : ''}${q.type === 'checkbox' ? `<label class="field"><span>最少选择数</span><input class="input" type="number" min="0" max="30" data-prop="minSelections" value="${q.minSelections || 0}"><small>0 表示不另设下限；必填题仍须至少选一项。</small></label>` : ''}</div>${logicEditor(q,form.questions)}<div class="editor-actions"><div class="button-row"><label class="check-label"><input type="checkbox" data-prop="required" ${q.required ? 'checked' : ''} ${pinned ? 'disabled' : ''}>必填</label><label class="check-label"><input type="checkbox" data-prop="enabled" ${q.enabled ? 'checked' : ''} ${pinned ? 'disabled' : ''}>启用</label></div><div class="button-row"><button class="button subtle small" data-move="-1" ${i === 0 ? 'disabled' : ''} aria-label="上移题目">↑ 上移</button><button class="button subtle small" data-move="1" ${i === form.questions.length - 1 ? 'disabled' : ''} aria-label="下移题目">↓ 下移</button>${!pinned ? '<button class="button subtle small" data-delete-question>删除</button>' : ''}</div></div></div></details>`;
}
function renderQuestions(openId) {
  $('#workspace').innerHTML = `<div class="editor-heading"><div><h2>问卷题目 <span class="muted">${form.questions.length} 道</span></h2><p>编辑内容和顺序，保存后对新的报名生效。</p></div>${saveBar()}</div><div class="section-note">已有报名会保留原题与答案。MC 账号用于防止重复报名，需保持启用和必填。同一步骤内按下方顺序展示。</div><div class="question-editor-list">${form.questions.map(editorQuestion).join('')}</div><div class="editor-footer"><button class="button subtle" id="add-question">＋ 添加题目</button></div>`;
  wireSave();
  if (openId) $(`[data-editor="${openId}"]`).open = true;
  document.querySelectorAll('[data-editor]').forEach(editor => {
    const q = form.questions.find(q => q.id === editor.dataset.editor);
    wireLogic(editor,q,form.questions,setDirty,renderQuestions);
    editor.addEventListener('input', event => {
      const input = event.target; const prop = input.dataset.prop; if (!prop) return;
      q[prop] = ['required', 'enabled'].includes(prop) ? input.checked : prop === 'options' ? input.value.split('\n').map(s => s.trim()).filter(Boolean) : prop === 'minSelections' ? Number(input.value) : input.value;
      if (prop === 'title') $('.editor-title', editor).textContent = q.title || '未命名题目';
      setDirty();
      if (prop === 'section') renderQuestions(q.id);
      if (prop === 'type') { if (['radio', 'checkbox'].includes(q.type) && !q.options.length) q.options = ['选项一', '选项二']; q.minSelections = 0; renderQuestions(q.id); }
    });
    editor.querySelectorAll('[data-move]').forEach(button => button.addEventListener('click', () => { const i = form.questions.indexOf(q), j = i + Number(button.dataset.move); [form.questions[i], form.questions[j]] = [form.questions[j], form.questions[i]]; setDirty(); renderQuestions(q.id); $(`[data-editor="${q.id}"]`).scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }));
    $('[data-delete-question]', editor)?.addEventListener('click', async () => { const refs=form.questions.filter(other=>other.showWhen?.questionId===q.id||other.jumps?.some(rule=>rule.targetId===q.id));if(refs.length)return toast('此题被条件规则引用，请先调整：'+refs.map(q=>q.title).join('、')); if (await confirmDelete(`确定从问卷中删除「${q.title}」吗？已经提交的报名答案仍会保留。保存后生效。`)) { form.questions = form.questions.filter(item => item.id !== q.id); setDirty(); renderQuestions(); } });
  });
  $('#add-question').addEventListener('click', () => {
    if (form.questions.length >= 80) return toast('最多支持 80 道题');
    const q = { id: `q_${requestId().replaceAll('-', '')}`, title: '新的题目', type: 'text', section: 'preferences', required: false, enabled: true, options: [], description: '', placeholder: '', minSelections: 0 };
    form.questions.push(q); setDirty(); renderQuestions(q.id); $(`[data-editor="${q.id}"]`).scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}
function renderSettings() {
  const s = form.settings;
  $('#workspace').innerHTML = `<div class="editor-heading"><div><h2>报名设置</h2><p>管理报名入口、赛事信息和提交提示。</p></div>${saveBar()}</div><section class="workspace-panel settings-panel"><div class="toggle-panel"><div><strong>报名状态</strong><p>开放后按报名时间接收问卷；暂停和截止都会停止提交。截止后可确认名单、发送邀请。</p></div><select id="registration-open" class="input" aria-label="报名状态">${options({open:"开放报名（按时间生效）",pause:"暂停报名",close:"截止报名"},s.registrationControl==='closed'?'close':s.registrationControl==='paused'||!s.open?'pause':'open')}</select></div><div class="toggle-panel debug-setting"><div><strong>Debug 模式</strong><p>开启后允许同一设备、MC ID 和 IP 重复报名。关闭后恢复限制。</p></div><input id="debug-mode" class="toggle" type="checkbox" role="switch" aria-label="Debug 模式" ${s.debugMode ? 'checked' : ''}></div><div id="settings-fields"><label class="field"><span>报名开始时间（北京时间）</span><input class="input" type="datetime-local" data-setting="registrationStart" value="${esc(s.registrationStart || '')}" step="60"><small>开启报名后，到此时间才接受问卷。留空表示立即开放。</small></label><label class="field"><span>报名截止时间（北京时间）</span><input class="input" type="datetime-local" data-setting="registrationDeadline" value="${esc(s.registrationDeadline || '')}" step="60"><small>保存后显示实时倒计时，到期自动停止接收报名。留空表示不设截止时间；前台显示“截止时间待公布”。</small></label><label class="field"><span>确认时限（小时）</span><input class="input" type="number" data-setting="confirmHours" min="1" max="168" step="1" value="${esc(String(s.confirmHours ?? 24))}" ${form.confirmWindowLocked ? 'disabled' : ''}><small>${form.confirmWindowLocked ? '本届已发出邀请，确认时限不能再修改。等这些邀请确认、过期或清理后，才可再次调整。' : '发出邀请后，玩家需在此时间内确认，默认 24 小时（可填 1–168）。必须在发出邀请前设置，发出后不能修改。'}</small></label><label class="field"><span>问卷标题</span><input class="input" data-setting="title" value="${esc(s.title)}" maxlength="120"></label><label class="field"><span>报名说明</span><textarea class="input" data-setting="description" rows="2" maxlength="1000">${esc(s.description)}</textarea></label><div class="field-grid"><label class="field"><span>联赛官网地址</span><input class="input" data-setting="homeUrl" value="${esc(s.homeUrl)}" type="url"></label><label class="field"><span>赛事 QQ 群号</span><input class="input" data-setting="qqGroup" value="${esc(s.qqGroup)}" maxlength="30"></label></div><label class="field"><span>QQ群加群邀请链接（选填）</span><input class="input" data-setting="qqGroupUrl" type="url" value="${esc(s.qqGroupUrl || '')}" placeholder="粘贴 QQ 分享的加群链接"><small>设置后，成功页可直接打开加群邀请；留空时，点击加入 QQ 群会复制群号。</small></label><h3>赛事日程</h3><p class="settings-note">时间以北京时间填写。修改日程后，请同步到「问卷题目」更新场次选项和时间确认题。</p>${s.events.map((event, i) => `<div class="settings-event" data-event="${i}"><label class="field"><span>赛事名称</span><input class="input" data-event-prop="name" value="${esc(event.name)}" maxlength="80"></label><label class="field"><span>赛事类型</span><input class="input" data-event-prop="subtitle" value="${esc(event.subtitle)}" maxlength="80"></label><label class="field"><span>开赛时间</span><input class="input" type="datetime-local" data-event-prop="date" value="${esc(event.date)}"></label></div>`).join('')}<label class="field"><span>报名成功提示</span><textarea class="input" data-setting="successMessage" rows="3" maxlength="1000">${esc(s.successMessage)}</textarea></label></div><div class="settings-actions">${saveBar()}</div></section>`;
  wireSave(); $('#debug-mode').addEventListener('change', event => { form.settings.debugMode = event.target.checked; setDirty(); }); $('#registration-open').addEventListener('change', event => { form.settings.open = event.target.value==='open'; form.settings.registrationControl={open:'schedule',pause:'paused',close:'closed'}[event.target.value]; setDirty(); });
  $('#settings-fields').addEventListener('input', event => { const input = event.target; if (input.dataset.setting) form.settings[input.dataset.setting] = input.value; if (input.dataset.eventProp) form.settings.events[Number(input.closest('[data-event]').dataset.event)][input.dataset.eventProp] = input.value; setDirty(); });
  $('.settings-note', $('#settings-fields')).textContent = '每届填写一个赛事名称和开赛时间，用于邀请邮件。新建届次不会沿用旧比赛时间。';
  document.querySelectorAll('[data-event]').forEach((element, index) => {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'text-button remove-event'; button.textContent = '移除此赛事';
    button.setAttribute('aria-label', `移除赛事 ${index + 1}`);
    button.addEventListener('click', () => { s.events.splice(index, 1); setDirty(); renderSettings(); }); element.append(button);
  });
  const add = document.createElement('button'); add.type = 'button'; add.id = 'add-event'; add.className = 'button subtle add-event'; add.textContent = '+ 添加赛事'; add.disabled = s.events.length >= 20;
  add.addEventListener('click', () => { s.events.push({ name: '', subtitle: '', date: '' }); setDirty(); renderSettings(); const input = document.querySelector('[data-event]:last-of-type input'); input?.focus(); });
  $('[data-setting="successMessage"]').closest('.field').before(add);
  const note = document.createElement('p'); note.className = 'section-note'; note.textContent = '每届独立管理。报名截止后玩家只能查看，管理员仍可补齐邮箱、编辑问卷和安排分队。发邀请前，请在赛事日程中只保留本届的一场活动。';
  $('.toggle-panel').after(note);
  if(form.siteLink){note.textContent='本届名称、时间和报名状态与主站、Live 自动同步。每届保留一场活动；修改名称请修改问卷标题。已发出的邀请邮件不会自动重发。';$('#add-event').hidden=s.events.length>=1;}
}
async function renderSecurity() {
  const workspace=$('#workspace');workspace.innerHTML='<section class="workspace-panel"><h2>管理员账号</h2><p>正在加载…</p></section>';
  try{
    const data=await api('/api/admin/accounts');
    if(tab!=='security')return;
    workspace.innerHTML='<section class="workspace-panel settings-panel"><h2>管理员账号</h2><p class="settings-note">管理员账号可以访问三个网站的全部管理功能。forever_ning 使用预设邮箱完成注册后自动获得权限。</p><div id="admin-account-list"></div><form id="add-admin" class="security-form">'+field('添加管理员（已注册的 MC ID）','name','','text','required minlength="3" maxlength="16"')+'<button class="button primary">添加管理员</button></form><p id="admin-account-error" class="field-error" role="alert"></p><h3>后台独立密码</h3><p>三个后台仍可只输入密码进入。'+(data.passwordFile?'请在服务器网站文件夹的 <strong>管理员密码.txt</strong> 修改 main、live、registration 三行；保存后立即生效。密码不在网页中显示。':'当前为单独启动模式。整合部署后可使用 管理员密码.txt。')+'</p></section>';
    $('#admin-account-list').innerHTML=data.items.length?data.items.map(p=>'<div class="admin-account-row"><strong>'+esc(p.name)+'</strong><span>'+esc(p.email)+'</span>'+(p.owner?'<span>初始超级管理员</span>':'<button class="button subtle small" data-remove="'+esc(p.name)+'">移除权限</button>')+'</div>').join(''):'<p>尚无已注册的管理员账号。forever_ning 的预设权限将在完成邮箱注册后启用。</p>';
    $('#add-admin').onsubmit=async event=>{event.preventDefault();const button=$('button',event.currentTarget);button.disabled=true;try{await api('/api/admin/accounts',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(event.currentTarget)))});await renderSecurity();}catch(e){$('#admin-account-error').textContent=e.message;button.disabled=false;}};
    document.querySelectorAll('[data-remove]').forEach(button=>button.onclick=async()=>{if(!confirm('确定移除 '+button.dataset.remove+' 的三个网站管理权限？'))return;button.disabled=true;try{await api('/api/admin/accounts',{method:'DELETE',body:JSON.stringify({name:button.dataset.remove})});await init();}catch(e){$('#admin-account-error').textContent=e.message;button.disabled=false;}});
  }catch(e){workspace.textContent=e.message;}
}
window.addEventListener('src-roster-updated',()=>{if($('#stats'))refreshStats().catch(e=>toast(e.message));});
$('#logout').addEventListener('click', async () => {
  if (dirty || hasRosterChanges()) { toast('还有未保存的修改，请先保存后退出'); return; }
  try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); await init(); } catch (error) { toast(error.message); }
});
init();
