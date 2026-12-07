import { resolveQuestions } from './question-flow.js';
import { requestId } from './request-id.js';
import { $, esc, api, toast, pretty } from './shared.js';
import { registrationState, countdownParts } from './registration-time.js';
import { playerAvatar } from './player-avatar.js';
import { clearWithdrawnEditDraft, confirmWithdrawal, requestWithdrawal, withdrawalCountText, withdrawalResultText } from './withdraw-submission.js';
let draftKey = 'src-registration-draft-v2';
let playerAccount = null;
const query = new URLSearchParams(location.search);
const roundQuery = query.get('round') ? '?round='+encodeURIComponent(query.get('round')) : '';
const formUrl = '/api/form'+roundQuery;
const deviceKey = 'src-registration-device-v1';
let form, step = 0, answers = {}, errors = {}, requestKey = requestId(), submitting = false, withdrawing = false;
let deviceToken = '';
let editing = null, draftRoundId = null, lookup = null, lookupTimer, lookupSequence = 0;
try { deviceToken = localStorage.getItem(deviceKey) || ''; } catch {}
const deviceHeaders = () => deviceToken ? { 'X-SRC-Device': deviceToken } : {};
let countdownTimer, serverTime = Date.now(), serverTimeAnchor = performance.now();
const currentTime = () => serverTime + performance.now() - serverTimeAnchor;
let storageAvailable = true;
function restoreDraft() {
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey) || 'null');
    if (saved?.answers && typeof saved.answers === 'object') { answers = saved.answers; requestKey = saved.requestKey || requestKey; draftRoundId = saved.roundId || null; editing = saved.editing || null; }
  } catch { storageAvailable = false; }
}

function saveDraft() { try { localStorage.setItem(draftKey, JSON.stringify({ answers, requestKey, roundId: form?.round?.id, editing })); } catch { storageAvailable = false; } }
const visibleQuestions = () => resolveQuestions(form.questions,answers).questions;
const activeSections = () => form.sections.filter(s => visibleQuestions().some(q => q.section === s.id));
const isFilled = q => { const a = answers[q.id]; return a !== undefined && a !== null && a !== '' && (!Array.isArray(a) || a.length >= (q.minSelections || 1)); };
const completion = () => { const required = visibleQuestions().filter(q => q.required); return { done: required.filter(isFilled).length, total: required.length }; };
const icon = name => ({ basic: '01', preferences: '02', skills: '03', confirm: '04' })[name];

function registrationStatus() {
  const state = registrationState(form.settings, currentTime());
  return `<div class="registration-status"><span class="registration-badge"><span class="status-dot ${state.open ? '' : 'closed'}"></span>${state.paused ? '报名已暂停' : state.expired ? '报名已截止' : state.open ? '报名进行中' : '报名已关闭'}</span></div>`;
}
function countdownMarkup() {
  return `<div class="registration-countdown"><div class="countdown-title">报名结束倒计时</div><div class="countdown-digits" id="registration-countdown" role="timer" aria-live="off" hidden>${['天', '时', '分', '秒'].map((unit, i) => `<span class="countdown-unit"><strong data-countdown-part="${i}">00</strong><small>${unit}</small></span>`).join('')}</div><p class="countdown-message" id="countdown-message"></p><p class="countdown-deadline" id="countdown-deadline" hidden></p></div>`;
}
function updateCountdown() {
  const digits = $('#registration-countdown'); if (!digits) return;
  const state = registrationState(form.settings, currentTime());
  const hasDeadline = Number.isFinite(state.deadline);
  digits.hidden = !hasDeadline || !form.settings.open;
  if (!digits.hidden) countdownParts(state.deadline, currentTime()).forEach((value, i) => { $(`[data-countdown-part="${i}"]`).textContent = String(value).padStart(2, '0'); });
  const message = $('#countdown-message');
  message.textContent = state.paused ? '报名已暂停' : state.expired ? '报名已截止' : !form.settings.open ? '报名已关闭' : !hasDeadline ? '截止时间待公布' : '';
  message.hidden = !message.textContent;
  const deadline = $('#countdown-deadline'); deadline.hidden = !hasDeadline;
  if (hasDeadline) deadline.innerHTML = `<span>${esc(form.settings.registrationDeadline.slice(5).replace('-', '/').replace('T', ' '))} 截止</span><span>北京时间</span>`;
  if (state.expired && $('#registration-form') && !submitting) { saveDraft(); render(); }
}
function startCountdown() {
  clearInterval(countdownTimer);
  countdownTimer = setInterval(updateCountdown, 1000);
  updateCountdown();
}
function sidebar() {
  const settings = form.settings; const current = activeSections();
  return `<aside class="registration-sidebar"><article class="event-card"><div class="event-image"><img src="/assets/background.jpg" alt="Minecraft 联赛中的方块世界" width="640" height="360"><span class="image-tag">MINECRAFT · SRC</span>${countdownMarkup()}</div><div class="event-content"><div class="eyebrow">UPCOMING EVENTS</div><h2>${esc(settings.title)}</h2>${settings.events.map((e, i) => { const [date, time] = e.date.split('T'); const [, month, day] = date.split('-'); return `<div class="event-row"><div class="event-date"><small>${Number(month)} 月</small><strong>${day}</strong></div><div class="event-name"><strong>${esc(e.name)}</strong><span>${esc(e.subtitle)}</span></div><span class="event-time">${esc(time)}</span></div>`; }).join('')}<p class="event-timezone">以上均为北京时间（UTC+8）</p></div></article>
  <div class="step-card"><div class="eyebrow">YOUR REGISTRATION</div><ol class="step-list">${current.map((s, i) => `<li><button type="button" class="step-button ${i === step ? 'current' : ''} ${i < step ? 'complete' : ''}" data-step="${i}" ${i === step ? 'aria-current="step"' : ''}><span class="step-number">${i < step ? '✓' : icon(s.id)}</span><span>${esc(s.title)}<small>${i === step ? '正在填写' : i < step ? '已完成此步骤' : '等待填写'}</small></span>${i === step ? '<span class="step-arrow">↗</span>' : ''}</button></li>`).join('')}</ol></div>
  <div class="help-note"><span class="help-symbol" aria-hidden="true">?</span><div><strong>遇到问题？来群里聊聊</strong><p>赛事 QQ 群 <button class="text-button" id="copy-qq" type="button">${esc(settings.qqGroup)} <span aria-hidden="true">⧉</span></button></p></div></div></aside>`;
}
function renderWithdrawalNotice(title, message, roundId, canReapply = false) {
  clearInterval(countdownTimer);
  const links = canReapply
    ? `<a class="button primary" href="/apply?round=${encodeURIComponent(roundId)}">重新填写报名</a>`
    : '';
  $('#app').innerHTML = `<section class="question-panel player-gate" tabindex="-1"><h1>${esc(title)}</h1><p role="status">${esc(message)}</p><div class="button-row">${links}<a class="button subtle" href="/#mine">查看我的报名信息</a></div></section>`;
  $('#app section').focus();
}

async function withdrawRegistration(button, record) {
  if (submitting || withdrawing || !record.canWithdraw || !confirmWithdrawal(record)) return;
  withdrawing = true;
  button.disabled = true;
  try {
    const result = await requestWithdrawal(record.id);
    ++lookupSequence;
    clearTimeout(lookupTimer);
    clearWithdrawnEditDraft(playerAccount.uuid, result.roundId, record.id);
    renderWithdrawalNotice('报名已撤回', withdrawalResultText(result), result.roundId, !result.blocked);
  } catch (error) {
    toast(error.message);
  } finally {
    withdrawing = false;
    button.disabled = false;
  }
}

function showLookup() {
  const player = String(answers.mc_username || '').trim();
  if (!submitting && !withdrawing && playerAccount?.name === lookup?.player && lookup?.withdrawalBlocked && !lookup.exists) {
    renderWithdrawalNotice('本届无法再次报名', `${withdrawalCountText(lookup)}撤回超过 3 次后，本届无法再次报名。`, form.round.id);
    return;
  }
  const hint = $('#id-lookup'); if (!hint) return;
  if (editing) { hint.hidden = false; hint.innerHTML = '<span>正在修改你已提交的问卷，保存后将重新进入待审核。</span>'; return; }
  if (!lookup || lookup.player !== player) { hint.hidden = true; return; }
  hint.hidden = false;
  if (lookup.loading) hint.textContent = '正在检查本届报名…';
  else if (lookup.error) hint.textContent = lookup.error;
  else if (!lookup.exists) {
    hint.textContent = ['这个 ID 尚未报名本届联赛。', lookup.withdrawalCount > 0 ? withdrawalCountText(lookup) : ''].filter(Boolean).join('');
  } else {
    const description = lookup.canEdit ? '该 ID 已报名本届联赛。' : `该 ID 已报名本届联赛。${lookup.reason || ''}`;
    const editAction = lookup.canEdit ? '<button type="button" class="text-button" id="edit-existing">修改问卷 →</button>' : '';
    const withdrawAction = lookup.canWithdraw ? '<button type="button" class="text-button" data-withdraw-submission>撤回报名</button>' : '';
    hint.innerHTML = `<span>${esc(description)}${lookup.canWithdraw ? esc(withdrawalCountText(lookup)) : ''}</span>${editAction}${withdrawAction}`;
    $('#edit-existing',hint)?.addEventListener('click', loadExisting);
    const button = $('[data-withdraw-submission]',hint);
    const record = { ...lookup, id: lookup.submissionId };
    button?.addEventListener('click', () => withdrawRegistration(button, record));
  }
}
async function lookupRegistration(player) {
  const result = await api(`/api/submissions/lookup?player=${encodeURIComponent(player)}&round=${encodeURIComponent(form.round.id)}`, { headers: deviceHeaders() });
  if (result.roundId !== form.round.id) throw new Error('当前联赛已更新，请刷新页面后填写。');
  return { ...result, player };
}

function checkExisting() {
  clearTimeout(lookupTimer); const sequence = ++lookupSequence;
  if (editing) return showLookup();
  const player = String(answers.mc_username || '').trim();
  if (!/^[A-Za-z0-9_]{3,16}$/.test(player)) { lookup = null; return showLookup(); }
  lookup = { player, loading: true }; showLookup();
  lookupTimer = setTimeout(async () => {
    try {
      const result = await lookupRegistration(player);
      if (sequence !== lookupSequence) return;
      lookup = result;
    } catch (error) { if (sequence !== lookupSequence) return; lookup = { player, error: error.message }; }
    showLookup();
  }, 350);
}
async function loadExisting() {
  const button = $('#edit-existing'); if (button) button.disabled = true;
  try {
    const row = await api(`/api/submissions/${lookup.submissionId}`, { headers: deviceHeaders() });
    if (row.roundId !== form.round.id) throw new Error('当前联赛已更新，请刷新页面');
    answers = {};
    for (const question of form.questions) {
      const value = row.answers[question.id]; if (value === undefined) continue;
      if (question.type === 'checkbox') answers[question.id] = Array.isArray(value) ? value.filter(option => question.options.includes(option)) : [];
      else if (question.type === 'radio') { if (question.options.includes(value)) answers[question.id] = value; }
      else if (question.type === 'rating') { if (Number.isInteger(value) && value >= 0 && value <= 10) answers[question.id] = value; }
      else if (typeof value === 'string') answers[question.id] = value;
    }
    editing = { id: row.id, player: row.player, updatedAt: row.updatedAt, roundId: row.roundId };
    requestKey = requestId(); step = 0; errors = {}; saveDraft(); render(); toast('已载入原问卷，可修改后重新提交');
  } catch (error) { toast(error.message); if (button) button.disabled = false; }
}
function renderQuestion(q, number) {
  const a = answers[q.id]; const id = `q-${q.id}`; const error = errors[q.id];
  const questionDescription = q.id === 'mc_username' && playerAccount ? '已使用当前登录玩家的 MC ID；更换玩家请点击上方“切换账号”。' : q.description;
  const description = questionDescription ? `<p class="question-description" id="desc-${q.id}">${esc(questionDescription)}</p>` : '';
  const attributes = `${q.description ? `aria-describedby="desc-${q.id} error-${q.id}"` : `aria-describedby="error-${q.id}"`} ${error ? 'aria-invalid="true"' : ''}`;
  let control;
  if (q.type === 'text') control = `<input class="input large-input ${q.id === 'mc_username' ? 'mono' : ''}" id="${id}" name="${esc(q.id)}" data-question="${esc(q.id)}" type="${q.id === 'contact_email' ? 'email' : 'text'}" value="${esc(a || '')}" placeholder="${esc(q.placeholder)}" maxlength="${q.id === 'mc_username' ? 16 : 4000}" autocomplete="off" ${q.id === 'mc_username' ? 'spellcheck="false" autocapitalize="none"' : ''} ${q.id === 'mc_username' && (editing || playerAccount) ? 'readonly' : ''} ${attributes}>${q.id === 'mc_username' ? '<div id="id-lookup" class="id-lookup" role="status" aria-live="polite" hidden></div>' : ''}`;
  if (q.type === 'textarea') control = `<textarea class="input" id="${id}" name="${esc(q.id)}" data-question="${esc(q.id)}" rows="3" maxlength="4000" placeholder="${esc(q.placeholder)}" ${attributes}>${esc(a || '')}</textarea>`;
  if (['radio', 'checkbox'].includes(q.type)) control = `<div class="options ${q.options.every(o => o.length < 25) && q.options.length <= 3 ? 'compact-options' : ''}">${q.options.map((option, i) => `<label class="option"><input type="${q.type}" name="${esc(q.id)}" data-question="${esc(q.id)}" value="${esc(option)}" ${q.type === 'radio' ? a === option ? 'checked' : '' : Array.isArray(a) && a.includes(option) ? 'checked' : ''} ${attributes}><span class="option-indicator" aria-hidden="true"></span><span>${esc(option)}</span></label>`).join('')}</div>`;
  if (q.type === 'rating') control = `<div class="rating-options">${Array.from({ length: 11 }, (_, i) => `<label class="rating-option"><input type="radio" name="${esc(q.id)}" data-question="${esc(q.id)}" value="${i}" ${a === i ? 'checked' : ''} ${attributes}><span>${i}</span></label>`).join('')}</div><div class="rating-labels"><span>还在练习</span><span>很有自信</span></div>`;
  const title = `<span class="question-number">${String(number).padStart(2, '0')}</span>${esc(q.title)}${q.required ? '<span class="required" aria-label="必填">*</span>' : '<span class="optional">选填</span>'}`;
  return `<fieldset class="question ${error ? 'has-error' : ''}" data-question-block="${esc(q.id)}"><legend>${['text', 'textarea'].includes(q.type) ? `<label for="${id}">${title}</label>` : title}</legend>${description}${control}<p class="field-error" id="error-${q.id}" ${error ? '' : 'hidden'}>${esc(error || '')}</p></fieldset>`;
}
function render() {
  if (playerAccount && !editing) answers.mc_username = playerAccount.name;
  answers = resolveQuestions(form.questions,answers).answers;
  const current = activeSections(); step=Math.max(0,Math.min(step,current.length-1)); const section = current[step];
  const { done, total } = completion();
  const state = registrationState(form.settings, currentTime());
  $('#app').innerHTML = `<div class="player-toolbar"><span data-player-face></span><strong>${esc(playerAccount.name)}</strong><div class="player-actions"><a class="text-link" href="/login">切换账号</a><button class="text-button" id="player-logout" type="button">退出登录</button></div></div>${registrationStatus()}<div class="registration-layout">${sidebar()}<section class="question-panel" id="question-area" tabindex="-1">
  ${!state.open ? `<div class="closed-state"><div class="empty-icon">Ⅱ</div><div class="eyebrow">REGISTRATION CLOSED</div><h2>${state.paused ? '报名已暂停' : state.expired ? '本次报名已截止' : state.upcoming ? '报名尚未开始' : '报名暂未开放'}</h2><p>${state.paused ? '管理组暂停了本届报名，已有信息会保留，请等待重新开放。' : state.expired ? '可以在「我的报名信息」查看报名进度与邀请。' : '开放后即可填写问卷，请留意本届报名时间。'}</p><a class="button primary" href="${esc(form.settings.homeUrl)}">返回联赛主页 ↗</a></div>` : `<div class="form-heading"><div><span class="eyebrow">STEP ${String(step + 1).padStart(2, '0')} / ${String(current.length).padStart(2, '0')}</span><h2>${esc(section.title)}</h2><p>${esc(section.description)}</p></div><span class="section-index" aria-hidden="true">${String(step + 1).padStart(2, '0')}</span></div><div class="progress-meta"><span id="progress-label">已完成 ${done} / ${total} 道必填题</span><span>* 为必填项</span></div><progress id="form-progress" value="${done}" max="${total || 1}" aria-label="报名填写进度"></progress>
  <form id="registration-form" novalidate><div class="questions">${visibleQuestions().map((q, i) => q.section === section.id ? renderQuestion(q, i + 1) : '').join('')}</div>${step === current.length-1 ? `<details class="review"><summary>检查已填写的信息 <span>展开查看</span></summary>${visibleQuestions().filter(q => q.section !== 'confirm').map(q => `<div class="review-row"><dt>${esc(q.title)}</dt><dd>${esc(pretty(answers[q.id]))}</dd></div>`).join('')}</details><p class="privacy-note">报名信息仅供 SRC 管理组用于参赛审核与分组，不会在前台公开。</p>` : ''}<p class="form-error" id="form-error" role="alert" hidden></p><div class="form-bottom"><span class="draft-status"><span aria-hidden="true">▤</span> ${storageAvailable ? '草稿自动保存在此设备' : '此浏览器无法保存草稿'}</span><div class="button-row">${step ? '<button class="button subtle" type="button" id="previous-step">← 上一步</button>' : ''}<button class="button primary" type="submit" id="next-step">${step === current.length - 1 ? '确认并提交报名' : '下一步'} <span aria-hidden="true">→</span></button></div></div></form>`}</section></div>`;
  $('[data-player-face]').append(playerAvatar(playerAccount));
  $('#player-logout').addEventListener('click', async () => { try { await api('/api/player/logout', { method: 'POST', body: '{}' }); location.assign('/login'); } catch (error) { toast(error.message); } });
  document.querySelectorAll('[data-home-link]').forEach(a => a.href = form.settings.homeUrl);
  document.querySelectorAll('[data-step]').forEach(b => b.addEventListener('click', () => changeStep(Number(b.dataset.step))));
  $('#copy-qq')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(form.settings.qqGroup); toast('QQ群号已复制'); } catch { toast(`QQ群号：${form.settings.qqGroup}`); } });
  $('#previous-step')?.addEventListener('click', () => changeStep(step - 1));
  $('#registration-form')?.addEventListener('input', onInput);
  $('#registration-form')?.addEventListener('submit', onSubmit);
  if (editing && $('#registration-form')) {
    const banner = document.createElement('div'); banner.className = 'edit-banner';
    banner.innerHTML = `<span>修改 ${esc(editing.player)} 的报名问卷</span><button class="text-button" id="cancel-edit" type="button">取消修改</button>`;
    $('#registration-form').prepend(banner);
    $('#cancel-edit').addEventListener('click', () => { editing = null; answers = {}; requestKey = requestId(); lookup = null; step = 0; errors = {}; saveDraft(); render(); });
    if (step === current.length - 1) $('#next-step').textContent = '保存修改并重新送审 →';
  }
  if ($('#id-lookup')) {
    if (lookup?.player === playerAccount.name && !lookup.loading) showLookup();
    else checkExisting();
  }
  startCountdown();
}
function onInput(event) {
  const input = event.target; const q = form.questions.find(q => q.id === input.dataset.question); if (!q) return;
  const previousIds=visibleQuestions().map(q=>q.id).join('|'),sectionId=activeSections()[step]?.id;
  if (q.type === 'checkbox') answers[q.id] = [...document.querySelectorAll(`[name="${q.id}"]:checked`)].map(i => i.value);
  else answers[q.id] = q.type === 'rating' ? Number(input.value) : input.value;
  if (errors[q.id]) { delete errors[q.id]; const block = input.closest('fieldset'); block.classList.remove('has-error'); block.querySelector('.field-error').hidden = true; block.querySelectorAll('[aria-invalid]').forEach(e => e.removeAttribute('aria-invalid')); }
  const resolved=resolveQuestions(form.questions,answers);answers=resolved.answers;
  const visibleIds=new Set(resolved.questions.map(q=>q.id));for(const id of Object.keys(errors))if(!visibleIds.has(id))delete errors[id];
  saveDraft();
  if(previousIds!==resolved.questions.map(q=>q.id).join('|')){
    const sections=activeSections();const index=sections.findIndex(s=>s.id===sectionId);step=index<0?Math.min(step,sections.length-1):index;
    const value=input.value;render();const focus=[...document.querySelectorAll('[data-question]')].find(el=>el.dataset.question===q.id&&el.value===value);focus?.focus({preventScroll:true});return;
  }
  const { done, total } = completion(); $('#progress-label').textContent = `已完成 ${done} / ${total} 道必填题`; $('#form-progress').value = done; $('#form-progress').max=total||1;
  if (q.id === 'mc_username') checkExisting();
}
function validateSection(section) {
  const found = {};
  for (const q of visibleQuestions().filter(q => q.section === section)) {
    if (q.required && !isFilled(q)) found[q.id] = q.minSelections ? `请完成至少 ${q.minSelections} 项确认` : '请完成这一题';
    if (q.id === 'contact_email' && !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/i.test(String(answers[q.id]||'').trim())) found[q.id]='请填写有效的邮箱';
    if (q.id === 'mc_username' && !/^[A-Za-z0-9_]{3,16}$/.test(String(answers[q.id] || '').trim())) found[q.id] = '正版 ID 应为 3–16 位英文字母、数字或下划线';
    if (['text', 'textarea'].includes(q.type) && q.required && !String(answers[q.id] || '').trim()) found[q.id] = '请填写这一题';
    if (q.type === 'radio' && isFilled(q) && !q.options.includes(answers[q.id])) found[q.id] = '选项已更新，请重新选择';
    if (q.type === 'checkbox' && Array.isArray(answers[q.id]) && answers[q.id].some(v => !q.options.includes(v))) found[q.id] = '选项已更新，请重新选择';
  }
  return found;
}
function focusError() { const el = $('.has-error'); el?.scrollIntoView({ behavior: 'smooth', block: 'center' }); el?.querySelector('input,textarea')?.focus({ preventScroll: true }); }
function changeStep(next) {
  if (submitting || withdrawing) return;
  if (next > step) { errors = {}; for (let i = 0; i < next; i++) Object.assign(errors, validateSection(activeSections()[i].id)); if (Object.keys(errors).length) { step = activeSections().findIndex(s => form.questions.some(q => q.section === s.id && errors[q.id])); render(); focusError(); return; } }
  step = next; render(); $('#question-area')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); $('#question-area')?.focus({ preventScroll: true });
}
async function onSubmit(event) {
  event.preventDefault(); if (submitting || withdrawing) return;
  errors = validateSection(activeSections()[step].id); if (Object.keys(errors).length) { render(); focusError(); return; }
  if (step < activeSections().length - 1) return changeStep(step + 1);
  for (const section of activeSections()) Object.assign(errors, validateSection(section.id));
  if (Object.keys(errors).length) { step = activeSections().findIndex(s => form.questions.some(q => q.section === s.id && errors[q.id])); render(); focusError(); return; }
  submitting = true; const button = $('#next-step'); button.disabled = true; button.textContent = '正在提交…'; $('#form-error').hidden = true;
  try {
    const receipt = await api(editing ? `/api/submissions/${editing.id}` : '/api/submissions', { method: editing ? 'PATCH' : 'POST', headers: deviceHeaders(), body: JSON.stringify({ answers, revision: form.revision, requestKey, roundId: form.round.id, updatedAt: editing?.updatedAt }) });
    clearInterval(countdownTimer);
    try { localStorage.removeItem(draftKey); } catch {}
    $('#app').innerHTML = `<section class="success-layout"><div class="success-art"><img src="/assets/background.jpg" alt="Minecraft 方块世界"><div><span class="eyebrow">REGISTRATION RECEIVED</span><h1>请等待管理组<br>审核分队后公布</h1></div></div><div class="success-content"><span class="success-check">✓</span><h2>报名已提交</h2><a class="button primary" href="/#mine">查看我的报名信息 →</a><p>${esc(form.settings.successMessage)}</p><div class="receipt join-group"><span>加入 QQ 群</span><strong>${esc(form.settings.qqGroup)}</strong><span class="badge pending">等待审核与分队</span></div>${form.settings.qqGroupUrl ? `<a class="button primary" id="join-qq-success" href="${esc(form.settings.qqGroupUrl)}" target="_blank" rel="noopener noreferrer">加入 QQ 群 ↗</a><button id="copy-qq-success" class="text-button copy-group-link">复制群号 ⧉</button>` : '<button id="copy-qq-success" class="button primary">加入 QQ 群 ⧉</button>'}<p class="group-join-hint" id="group-join-hint">${form.settings.qqGroupUrl ? '加群后请留意管理组发布的审核与分队结果。' : '点击复制群号，在 QQ 中搜索群号并申请加入。'}</p><a class="text-link" href="${esc(form.settings.homeUrl)}">返回联赛主页 ↗</a></div></section>`;
    $('#copy-qq-success').addEventListener('click', async () => { try { await navigator.clipboard.writeText(form.settings.qqGroup); $('#group-join-hint').textContent = '群号已复制，请打开 QQ 搜索该群并申请加入。'; toast('QQ群号已复制'); } catch { $('#group-join-hint').textContent = `请在 QQ 中搜索群号 ${form.settings.qqGroup} 并申请加入。`; } });
    if (receipt.canWithdraw) {
      const actions = document.createElement('div');
      actions.className = 'button-row';
      actions.innerHTML = `<button type="button" class="button subtle small" data-withdraw-submission>撤回报名</button><span class="note-muted">${esc(withdrawalCountText(receipt))}</span>`;
      $('.success-content > a').after(actions);
      const withdrawButton = $('[data-withdraw-submission]',actions);
      withdrawButton.addEventListener('click', () => withdrawRegistration(withdrawButton, receipt));
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (error) {
    if (error.fields) { errors = error.fields; const target = activeSections().findIndex(s => form.questions.some(q => q.section === s.id && errors[q.id])); if (target >= 0) step = target; render(); focusError(); }
    $('#form-error').hidden = false; $('#form-error').textContent = error.message; $('#next-step').disabled = false; $('#next-step').textContent = '重新提交 →';
  } finally { submitting = false; }
}
async function load() {
  try {
    playerAccount = (await api('/api/player/session')).player;
    if (!playerAccount) {
      const publicForm = await api(formUrl);
      document.querySelectorAll('[data-home-link]').forEach(a => a.href = publicForm.settings.homeUrl);
      $('#app').innerHTML = '<section class="question-panel player-gate"><span class="eyebrow">PLAYER LOGIN</span><h1>先认识一下参赛的你</h1><p>使用邮箱登录后即可填写报名。<br>首次注册需要验证邮箱并确认 MC 头像。</p><a class="button primary" href="/login">玩家登录 →</a></section>';
      const loginLink=$('#app a');loginLink.href='/login?next='+encodeURIComponent(location.pathname+location.search);
      return;
    }
    $('#player-header-link').textContent = playerAccount.name;
    const headerAvatar = $('#player-header-avatar');
    if (headerAvatar && playerAccount.avatarUrl) { headerAvatar.src = playerAccount.avatarUrl; headerAvatar.hidden = false; headerAvatar.onerror = () => { headerAvatar.hidden = true; }; }
    draftKey = 'src-registration-draft-v3:' + playerAccount.uuid + ':' + (query.get('round')||'current');
    restoreDraft();
    const started = performance.now();
    form = await api(formUrl, { headers: deviceHeaders() });
    if (draftRoundId && draftRoundId !== form.round.id) {
      answers = {}; editing = null; requestKey = requestId(); saveDraft();
    }
    if (answers.contact_email === undefined && !editing) answers.contact_email = playerAccount.email || '';
    draftRoundId = form.round.id;
    deviceToken = form.deviceToken || deviceToken;
    try { localStorage.setItem(deviceKey, deviceToken); } catch {}
    serverTimeAnchor = performance.now();
    serverTime = (form.serverNow || Date.now()) + (serverTimeAnchor - started) / 2;
    document.title = `${form.settings.title} · SRC 联赛`;
    $('.breadcrumb > span:last-child').textContent = form.settings.title;
    if (registrationState(form.settings, currentTime()).open) {
      try {
        lookup = await lookupRegistration(playerAccount.name);
      } catch (error) {
        lookup = { player: playerAccount.name, error: error.message };
      }
      if (lookup.withdrawalBlocked && !lookup.exists) {
        showLookup();
        return;
      }
    }
    render();
    if (query.get('edit')) {
      lookup = { submissionId: query.get('edit') };
      await loadExisting();
    }
  }
  catch (error) { $('#app').innerHTML = `<div class="empty-state"><h2>问卷暂时没有加载成功</h2><p>${esc(error.message)}</p><button class="button primary" id="retry-load">重新加载</button></div>`; $('#retry-load').addEventListener('click', load); }
}
load();
