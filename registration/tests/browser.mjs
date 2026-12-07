 
 
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

const output = path.resolve(process.env.TEST_OUTPUT_DIR || path.join(import.meta.dirname, '../../.runtime/reports/registration/browser')); mkdirSync(output, { recursive: true });
const temporary = mkdtempSync(path.join(os.tmpdir(), 'src-browser-'));
const edgePath = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
let browser, server, ws; const pending = new Map(); let sequence = 0, sessionId; const errors = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function command(method, params = {}, root = false) {
  const id = ++sequence;
  return new Promise((resolve, reject) => { const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 12000); pending.set(id, { resolve, reject, timeout }); ws.send(JSON.stringify({ id, method, params, ...(!root && sessionId ? { sessionId } : {}) })); });
}
async function evaluate(expression) { const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ': ' + JSON.stringify(result.exceptionDetails.exception)); return result.result.value; }
async function waitFor(expression) { for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await delay(80); } throw new Error(`UI timeout: ${expression}`); }
async function navigate(url) { await command('Page.navigate', { url }); await waitFor('document.readyState === "complete"'); }
async function screenshot(name) { await delay(200); const result = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); writeFileSync(path.join(output, name + '.png'), Buffer.from(result.data, 'base64')); }
async function click(selector) { await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); }
async function fill(selector, value) { await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));})()`); }
async function viewport(width, height) { await command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 }); }
async function noOverflow() { assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false, 'page should not overflow horizontally'); }
async function completeRegistration(name) {
  assert.equal(await evaluate('document.querySelector("[name=mc_username]").value'), name);
  for (const field of ['schedule_ack', 'events', 'priority']) await click(`[name="${field}"]`);
  await click('#next-step'); await waitFor('!!document.querySelector("[name=attitude]")');
  for (const field of ['attitude', 'substitute', 'team_preference']) await click(`[name="${field}"]`);
  await click('#next-step'); await waitFor('!!document.querySelector("[name=pvp]")');
  for (const field of ['pvp', 'parkour', 'strategy']) await click(`[name="${field}"][value="0"]`);
  await click('#next-step'); await waitFor('!!document.querySelector("[name=agreement]")');
  await evaluate('document.querySelectorAll("[name=agreement]").forEach(e=>e.click())');
  await click('#next-step');
}
try {
  server = spawn(process.execPath, ['--import', './tests/profile-fixture.mjs', 'server.mjs'], { windowsHide: true, env: { ...process.env, PORT: '0', DATA_DIR: path.join(temporary, 'data'), ADMIN_PASSWORD: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const base = await new Promise((resolve, reject) => { const timeout = setTimeout(() => reject(new Error('Server did not start')), 10000); server.stdout.on('data', data => { const match = data.toString().match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timeout); resolve(match[0]); } }); server.once('error', reject); });
  browser = spawn(edgePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${path.join(temporary, 'edge-profile')}`, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const debuggerUrl = await new Promise((resolve, reject) => { const timeout = setTimeout(() => reject(new Error('Browser did not start')), 20000); browser.stderr.on('data', data => { const match = data.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/); if (match) { clearTimeout(timeout); resolve(match[1]); } }); browser.once('error', reject); });
  ws = new WebSocket(debuggerUrl); await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  ws.addEventListener('message', event => { const message = JSON.parse(event.data); if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails); if (!message.id) return; const entry = pending.get(message.id); if (!entry) return; clearTimeout(entry.timeout); pending.delete(message.id); message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result); });
  const target = await command('Target.createTarget', { url: 'about:blank' }, true); sessionId = (await command('Target.attachToTarget', { targetId: target.targetId, flatten: true }, true)).sessionId;
  await command('Page.enable'); await command('Runtime.enable'); await viewport(1440, 1100);
  await command('Page.addScriptToEvaluateOnNewDocument', { source: 'Object.defineProperty(crypto, "randomUUID", { value: undefined });' });
  await navigate(base + '/login'); await waitFor('!!document.querySelector("#player-search")'); await fill('#player-name', 'Browser_Player'); await click('#find-player'); await waitFor('!!document.querySelector("#confirm-player")'); await screenshot('player-confirm'); await click('#confirm-player'); await waitFor('!!document.querySelector("#registration-form")'); await noOverflow(); await screenshot('registration-desktop');
  assert.equal(await evaluate('document.querySelector("#countdown-message").textContent'), '截止时间待公布');
  assert.equal(await evaluate('document.querySelector("#registration-countdown").hidden'), true);
  await click('#next-step'); assert.ok(await evaluate('document.querySelectorAll(".has-error").length > 0'));
  assert.equal(await evaluate('document.querySelector("[name=mc_username]").readOnly'), true);
  for (const name of ['schedule_ack', 'events', 'priority']) await click(`[name="${name}"]`);
  await click('#next-step'); await waitFor('!!document.querySelector("[name=attitude]")');
  for (const name of ['attitude', 'substitute', 'team_preference']) await click(`[name="${name}"]`);
  await fill('[name="message"]', '来自隔离浏览器测试的报名'); await click('#next-step');
  await waitFor('!!document.querySelector("[name=pvp]")');
  for (const name of ['pvp', 'parkour', 'strategy']) await click(`[name="${name}"][value="0"]`);
  await screenshot('registration-ratings'); await click('#next-step');
  await waitFor('!!document.querySelector("[name=agreement]")');
  await evaluate('document.querySelectorAll("[name=agreement]").forEach(e=>e.click())'); await click('#next-step');
  await waitFor('!!document.querySelector(".success-layout")'); await screenshot('registration-success');
  assert.equal(await evaluate('document.querySelector(".success-art h1").textContent'), '请等待管理组审核分队后公布');
  assert.equal(await evaluate('document.querySelector(".success-layout").textContent.includes("报名编号")'), false);
  assert.equal(await evaluate('document.querySelector(".join-group strong").textContent'), '943455560');
  assert.equal(await evaluate('!!document.querySelector("#debug-submit-again")'), false);
  await click('#copy-qq-success'); await waitFor('document.querySelector("#group-join-hint").textContent.includes("QQ")');
  await viewport(390, 844); await noOverflow(); await screenshot('registration-success-mobile'); await viewport(1440, 1100);
  assert.equal(await evaluate('localStorage.getItem("src-registration-draft-v1")'), null);
  await navigate(base + '/admin'); await waitFor('!!document.querySelector("#login-form")'); await screenshot('admin-setup');
  await fill('[name=password]', 'BrowserPassword!123'); await fill('[name=confirmPassword]', 'BrowserPassword!123'); await click('#login-form button');
  await waitFor('!!document.querySelector("[data-detail]")'); await screenshot('admin-desktop');
  await click('[data-detail]'); await waitFor('document.querySelector("#detail-dialog").open'); await fill('[name=status]', 'approved'); await fill('[name=notes]', '浏览器审核成功'); await click('#review-form button[type=submit]');
  await waitFor('!document.querySelector("#detail-dialog").open'); await waitFor('!!document.querySelector("td .badge.approved")');
  await navigate(base); await waitFor('!!document.querySelector("#registration-form")');
  await waitFor('!!document.querySelector("#edit-existing")'); await screenshot('registration-edit-prompt');
  await click('#edit-existing'); await waitFor('!!document.querySelector(".edit-banner")');
  assert.equal(await evaluate('document.querySelector("[name=mc_username]").readOnly'), true);
  await click('#next-step'); await waitFor('!!document.querySelector("[name=message]")'); await fill('[name=message]', '玩家修改后重新送审');
  await click('#next-step'); await waitFor('!!document.querySelector("[name=pvp]")');
  assert.equal(await evaluate('document.querySelector("[name=pvp][value=\\"0\\"]").checked'), true);
  await click('#next-step'); await waitFor('!!document.querySelector("[name=agreement]")'); await click('#next-step');
  await waitFor('!!document.querySelector(".success-layout")');
  await navigate(base + '/admin'); await waitFor('!!document.querySelector("td .badge.pending")');
  assert.equal(await evaluate('document.querySelectorAll("[data-detail]").length'), 1);
  await click('[data-detail]'); await waitFor('document.querySelector("#detail-dialog").open');
  assert.equal(await evaluate('document.querySelector("[name=notes]").value'), '浏览器审核成功'); await click('#close-detail');
  assert.equal(await evaluate('!!document.querySelector(".player-avatar img")'), true);
  await click('[data-tab=questions]'); await click('#add-question');
  await fill('details[open] [data-prop=title]', '浏览器新增的选填题'); await click('[data-save]');
  await waitFor('document.querySelector(".save-indicator")?.textContent.includes("已保存")');
  assert.equal(await evaluate('document.querySelectorAll("[data-editor]").length'), 15); await screenshot('admin-questions');
  await click('[data-tab=settings]');
  await click('#add-event'); assert.equal(await evaluate('document.querySelectorAll("[data-event]").length'), 3);
  await fill('[data-event="2"] [data-event-prop=name]', 'SRC 新赛事');
  await fill('[data-event="2"] [data-event-prop=subtitle]', '友谊赛');
  await fill('[data-event="2"] [data-event-prop=date]', '2027-03-10T19:30');
  await click('[data-save]'); await waitFor('document.querySelector(".save-indicator")?.textContent.includes("已保存")');
  assert.equal(await evaluate('(async()=>{const f=await(await fetch("/api/form")).json();return f.questions.find(q=>q.id==="events").options.includes("SRC 新赛事（3.10）")})()'), true);
  await evaluate('document.querySelector("#add-event").scrollIntoView({block:"center"})'); await screenshot('admin-schedules');
  await viewport(390, 844); await noOverflow(); await screenshot('admin-schedules-mobile'); await viewport(1440, 1100);
  await click('[data-event="2"] .remove-event'); await click('[data-save]'); await waitFor('document.querySelector(".save-indicator")?.textContent.includes("已保存")');
  assert.equal(await evaluate('document.querySelectorAll("[data-event]").length'), 2);
  assert.equal(await evaluate('document.querySelector("#debug-mode").checked'), false);
  await click('#debug-mode'); await fill('[data-setting=qqGroupUrl]', 'https://qm.qq.com/q/test-invite'); await click('[data-save]');
  await waitFor('document.querySelector(".save-indicator")?.textContent.includes("已保存")'); await screenshot('admin-debug-settings');
  await navigate(base); await waitFor('!!document.querySelector("#registration-form")'); await completeRegistration('Browser_Player');
  await waitFor('!!document.querySelector(".success-layout")');
  assert.equal(await evaluate('!!document.querySelector("#debug-submit-again")'), true);
  assert.equal(await evaluate('document.querySelector("#join-qq-success").getAttribute("href")'), 'https://qm.qq.com/q/test-invite');
  await navigate(base + '/admin'); await waitFor('!!document.querySelector("td .badge.debug")');
  await click('[data-tab=settings]'); assert.equal(await evaluate('document.querySelector("#debug-mode").checked'), true);
  await click('#debug-mode'); await click('[data-save]'); await waitFor('document.querySelector(".save-indicator")?.textContent.includes("已保存")');
  await navigate(base); await waitFor('!!document.querySelector("#registration-form")'); await completeRegistration('Browser_Player');
  await waitFor('!document.querySelector("#form-error").hidden'); assert.match(await evaluate('document.querySelector("#form-error").textContent'), /已经报名/);
  await navigate(base + '/admin'); await waitFor('!!document.querySelector("[data-tab=settings]")');
  await click('[data-tab=settings]'); await click('#registration-open'); await click('[data-save]');
  await waitFor('document.querySelector(".save-indicator")?.textContent.includes("已保存")');
  await navigate(base); await waitFor('!!document.querySelector(".closed-state")');
  await navigate(base + '/admin'); await waitFor('!!document.querySelector("[data-tab=settings]")'); await click('[data-tab=settings]'); await click('#registration-open'); await click('[data-save]');
  await waitFor('document.querySelector(".save-indicator")?.textContent.includes("已保存")');
  await fill('[data-setting=registrationDeadline]', '2020-01-01T00:00'); await click('[data-save]');
  await waitFor('document.querySelector(".save-indicator")?.textContent.includes("已保存")');
  await navigate(base); await waitFor('!!document.querySelector(".closed-state")');
  assert.equal(await evaluate('document.querySelector("#countdown-message").textContent'), '报名已截止');
  assert.equal(await evaluate('[...document.querySelectorAll("[data-countdown-part]")].every(e=>e.textContent==="00")'), true);
  await navigate(base + '/admin'); await waitFor('!!document.querySelector("[data-tab=settings]")'); await click('[data-tab=settings]');
  const futureDeadline = new Date(Date.now() + (2 * 24 + 3 + 8) * 3600000 + 4 * 60000).toISOString().slice(0, 16);
  await fill('[data-setting=registrationDeadline]', futureDeadline); await click('[data-save]');
  await waitFor('document.querySelector(".save-indicator")?.textContent.includes("已保存")');
  await screenshot('admin-deadline-settings');
  await command('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
  await navigate(base); await waitFor('!!document.querySelector("#registration-form")');
  assert.equal(await evaluate('document.querySelector("#registration-countdown").hidden'), false);
  assert.equal(await evaluate('document.querySelector("[data-countdown-part=\\"0\\"]").textContent'), '02');
  const secondsBefore = await evaluate('document.querySelector("[data-countdown-part=\\"3\\"]").textContent');
  await delay(1200);
  assert.notEqual(await evaluate('document.querySelector("[data-countdown-part=\\"3\\"]").textContent'), secondsBefore);
  await screenshot('registration-countdown-desktop');
  await navigate(base + '/admin'); await waitFor('!!document.querySelector("[data-tab=submissions]")');
  await viewport(390, 844); await click('[data-tab=submissions]'); await waitFor('!!document.querySelector("[data-detail]")'); await noOverflow(); await screenshot('admin-mobile');
  await navigate(base); await waitFor('!!document.querySelector("#registration-form")'); await noOverflow(); await screenshot('registration-mobile');
  assert.ok(await evaluate('document.querySelector("[name=mc_username]").getBoundingClientRect().top < innerHeight'), 'first question is visible on mobile without scrolling');
  await click('[data-theme-toggle]'); await screenshot('registration-mobile-dark'); await noOverflow();
  await viewport(780, 1000); await noOverflow();
  await viewport(1440, 1100); await navigate(base + '/admin'); await waitFor('!!document.querySelector("[data-detail]")');
  await evaluate(`(async()=>{const rows=(await(await fetch('/api/admin/submissions')).json()).items;for(let i=0;i<rows.length;i++){const r=rows[i];const response=await fetch('/api/admin/submissions/'+r.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:i===0?'waitlist':'approved',notes:r.notes,updatedAt:r.updatedAt})});if(!response.ok)throw Error('Review failed');}})()`);
  await click('[data-tab=settings]'); await click('#registration-open'); await click('[data-save]'); await waitFor('document.querySelector(".save-indicator")?.textContent.includes("已保存")');
  await click('[data-tab=archives]'); await waitFor('document.querySelector("#workspace").textContent.includes("还没有归档联赛")');
  await click('[data-tab=submissions]'); await waitFor('!!document.querySelector("td .badge.waitlist")');
  await evaluate('document.querySelector("td .badge.waitlist").closest("tr").querySelector("[data-detail]").click()');
  await waitFor('document.querySelector("#detail-dialog").open'); await fill('[name=status]', 'approved'); await click('#review-form button[type=submit]');
  await waitFor('!document.querySelector("#detail-dialog").open');
  await click('[data-tab=archives]'); await waitFor('!!document.querySelector("[data-archive]")'); await screenshot('admin-archives');
  await click('[data-archive]'); await waitFor('!!document.querySelector("[data-detail]")'); await click('[data-detail]'); await waitFor('document.querySelector("#detail-dialog").open');
  assert.equal(await evaluate('!!document.querySelector("#review-form")'), false); await click('#close-detail');
  await click('[data-tab=settings]'); await waitFor('!!document.querySelector("#new-round-form")');
  await fill('#new-round-form [name=title]', 'SRC 新一届联赛'); await click('#new-round-form button');
  await waitFor('!!document.querySelector("#registration-open")'); assert.equal(await evaluate('document.querySelector("#registration-open").checked'), false);
  await click('#registration-open'); await click('[data-save]'); await waitFor('document.querySelector(".save-indicator")?.textContent.includes("已保存")');
  await navigate(base); await waitFor('!!document.querySelector("#registration-form")');
  assert.equal(await evaluate('document.querySelector("[name=mc_username]").value'), 'Browser_Player', 'new round keeps the logged-in player');
  await waitFor('document.querySelector("#id-lookup").textContent.includes("尚未报名")');
  await completeRegistration('Browser_Player'); await waitFor('!!document.querySelector(".success-layout")');
  assert.deepEqual(errors, [], 'no unhandled JavaScript errors');
  console.log('PASS: Editable schedules, ID lookup and questionnaire edits, avatars, pending/waitlist archival, read-only history, next-round reapplication, and existing registration/admin/countdown/Debug/mobile flows.');
  console.log('Screenshots: ' + output);
} finally {
  if (ws?.readyState === WebSocket.OPEN) { try { await command('Browser.close', {}, true); } catch {} ws.close(); }
  browser?.kill(); server?.kill();
  for (const entry of pending.values()) clearTimeout(entry.timeout);
}
