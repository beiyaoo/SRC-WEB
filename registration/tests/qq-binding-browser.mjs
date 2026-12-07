// Isolated browser smoke test: no registration server, account, session or QQ API.
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const publicRoot = path.join(projectRoot, 'registration/public');
const runtimeRoot = path.join(projectRoot, '.runtime');
mkdirSync(runtimeRoot, {recursive: true});
const temporary = mkdtempSync(path.join(runtimeRoot, 'qq-binding-browser-'));
const preview = path.join(runtimeRoot, 'qq-binding-preview.png');
const browserPath = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const allowedFiles = new Map([
  ['/qq-binding.js', ['qq-binding.js', 'text/javascript; charset=utf-8']],
  ['/shared.js', ['shared.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/player.css', ['player.css', 'text/css; charset=utf-8']],
]);
const harness = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>QQ 绑定隔离预览</title>
<link rel="icon" href="data:,"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/player.css">
<style>main{max-width:760px;margin:40px auto;padding:0 20px}h1{font-size:26px}.fixture-note{color:var(--muted);font-size:14px}</style>
</head><body><main><h1>QQ 机器人绑定</h1><p class="fixture-note">隔离界面测试 · 使用模拟绑定状态</p><div id="binding-host"></div></main>
<script type="module">
const {mountQqBinding}=await import('/qq-binding.js');
const host=document.querySelector('#binding-host');
window.currentFixturePlayer='fixture-player-one';
window.mountFixturePlayer=uuid=>{window.currentFixturePlayer=uuid;host.replaceChildren();mountQqBinding(host,{uuid},{isCurrent:()=>window.currentFixturePlayer===uuid});};
window.mountFixturePlayer(window.currentFixturePlayer);window.fixtureReady=true;
</script></body></html>`;

let bound = false, codeRequests = [], deleteRequests = 0, stateRequests = 0, holdCode = false, heldCodeResponse;
let server, browser, browserExit, ws, sessionId, sequence = 0, base, dialogs = 0, externalRequests = 0;
const pending = new Map(), browserErrors = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const respond = (res, value, status = 200) => {
  if (res.destroyed) return;
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify(value));
};

function command(method, params = {}, root = false) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout: ' + method)); }, 15000);
    pending.set(id, {resolve, reject, timeout});
    try { ws.send(JSON.stringify({id, method, params, ...(!root && sessionId ? {sessionId} : {})})); }
    catch { clearTimeout(timeout); pending.delete(id); reject(Error('CDP connection closed')); }
  });
}
async function evaluate(expression) {
  const value = await command('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true, userGesture: true});
  // Do not print browser exception payloads or DOM text: they could contain a code.
  if (value.exceptionDetails) throw Error('Browser evaluation failed');
  return value.result.value;
}
async function waitFor(expression) {
  for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await delay(100); }
  throw Error('QQ binding UI did not reach the expected state');
}
const issueSelector = '.qq-binding-panel .button-row button:nth-child(1)';
const refreshSelector = '.qq-binding-panel .button-row button:nth-child(2)';
const unbindSelector = '.qq-binding-panel .button-row button:nth-child(3)';
const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);

try {
  assert.ok(existsSync(browserPath), 'Installed Microsoft Edge is required');
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/' && req.method === 'GET') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'"});
      res.end(harness); return;
    }
    if (req.method === 'GET' && allowedFiles.has(url.pathname)) {
      const [file, contentType] = allowedFiles.get(url.pathname);
      res.writeHead(200, {'Content-Type': contentType, 'Cache-Control': 'no-store'});
      res.end(readFileSync(path.join(publicRoot, file))); return;
    }
    if (url.pathname === '/api/player/qq-binding' && req.method === 'GET') {
      stateRequests++; respond(res, {enabled: true, bound, groupCount: bound ? 1 : 0}); return;
    }
    if (url.pathname === '/api/player/qq-binding' && req.method === 'DELETE') {
      deleteRequests++; bound = false; respond(res, {ok: true}); return;
    }
    if (url.pathname === '/api/player/qq-binding/code' && req.method === 'POST') {
      let body = '', tooLarge = false;
      for await (const part of req) { body += part.toString('utf8'); if (body.length > 1024) { tooLarge = true; break; } }
      let value;
      try { value = JSON.parse(body); } catch { respond(res, {error: 'Invalid fixture request'}, 400); return; }
      if (tooLarge || Object.keys(value).length !== 1 || !/^[a-f0-9]{64}$/.test(value.codeHash)) {
        respond(res, {error: 'Only the binding hash may be submitted'}, 400); return;
      }
      codeRequests.push(value);
      if (holdCode) { heldCodeResponse = res; return; }
      respond(res, {expiresAt: Date.now() + 600000}); return;
    }
    respond(res, {error: 'Unknown isolated fixture route'}, 404);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  browser = spawn(browserPath, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-domain-reliability', '--disable-sync', '--metrics-recording-only',
    '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost',
    '--remote-debugging-port=0', '--user-data-dir=' + path.join(temporary, 'edge-profile'), 'about:blank',
  ], {windowsHide: true, stdio: ['ignore', 'ignore', 'pipe']});
  browserExit = new Promise(resolve => browser.once('exit', resolve));
  const debugUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Headless browser did not start')), 20000);
    browser.stderr.on('data', bytes => {
      const match = bytes.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    browser.once('error', () => { clearTimeout(timer); reject(Error('Headless browser startup failed')); });
  });
  ws = new WebSocket(debugUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, {once: true}); ws.addEventListener('error', () => reject(Error('Local CDP connection failed')), {once: true}); });
  ws.addEventListener('close', () => {
    for (const item of pending.values()) { clearTimeout(item.timeout); item.reject(Error('CDP connection closed')); }
    pending.clear();
  });
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') browserErrors.push('Unhandled browser exception');
    if (message.method === 'Page.javascriptDialogOpening') {
      dialogs++;
      void command('Page.handleJavaScriptDialog', {accept: true}).catch(() => browserErrors.push('Dialog handling failed'));
    }
    if (message.method === 'Fetch.requestPaused') {
      const local = new URL(message.params.request.url).origin === base;
      if (!local) externalRequests++;
      void command(local ? 'Fetch.continueRequest' : 'Fetch.failRequest', {
        requestId: message.params.requestId, ...(!local ? {errorReason: 'BlockedByClient'} : {}),
      }).catch(() => browserErrors.push('Request interception failed'));
    }
    const item = pending.get(message.id);
    if (!item) return;
    clearTimeout(item.timeout); pending.delete(message.id);
    message.error ? item.reject(Error('CDP command failed')) : item.resolve(message.result);
  });
  const target = await command('Target.createTarget', {url: 'about:blank'}, true);
  sessionId = (await command('Target.attachToTarget', {targetId: target.targetId, flatten: true}, true)).sessionId;
  await command('Page.enable'); await command('Runtime.enable');
  await command('Fetch.enable', {patterns: [{urlPattern: '*', requestStage: 'Request'}]});
  await command('Browser.grantPermissions', {origin: base, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite']}, true);
  await command('Emulation.setDeviceMetricsOverride', {width: 1000, height: 820, deviceScaleFactor: 1, mobile: false});
  await command('Page.navigate', {url: base});
  await waitFor('window.fixtureReady && document.querySelector(".qq-binding-status").textContent.includes("尚未绑定")');
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(issueSelector)}).disabled`), false);
  await click(issueSelector);
  await waitFor('!document.querySelector(".qq-binding-command").hidden && !!document.querySelector(".qq-binding-command input").value');
  const displayed = await evaluate(`(async()=>{
    const value=document.querySelector('.qq-binding-command input').value;
    const valid=/^\\/绑定\\+[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10}$/.test(value);
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value.slice('/绑定+'.length)));
    return {valid,hash:Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('')};
  })()`);
  assert.equal(displayed.valid, true, 'Browser should display a ten-character binding command');
  assert.equal(codeRequests.length, 1);
  assert.deepEqual(Object.keys(codeRequests[0]), ['codeHash']);
  assert.equal(codeRequests[0].codeHash, displayed.hash, 'Server receives only the displayed code SHA-256');
  assert.match(await evaluate('document.querySelector(".qq-binding-command p").textContent'), /剩余 10 分钟/);
  const initialCooldown = await evaluate(`parseInt(document.querySelector(${JSON.stringify(issueSelector)}).textContent,10)`);
  assert.ok(Number.isFinite(initialCooldown) && initialCooldown > 0, 'Cooldown should start');
  await waitFor(`parseInt(document.querySelector(${JSON.stringify(issueSelector)}).textContent,10)<${initialCooldown}`);
  await click('.qq-binding-command button');
  await waitFor('document.querySelector(".qq-binding-feedback").textContent.includes("已复制")');
  assert.equal(await evaluate('(async()=>await navigator.clipboard.readText()===document.querySelector(".qq-binding-command input").value)()'), true);

  bound = true;
  await click(refreshSelector);
  await waitFor('document.querySelector(".qq-binding-status").textContent.includes("已在 1 个群")');
  assert.equal(await evaluate('document.querySelector(".qq-binding-command").hidden && document.querySelector(".qq-binding-command input").value===""'), true);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(unbindSelector)}).hidden`), false);
  // The preview deliberately contains no binding code, account, cookie or secret.
  const image = await command('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false});
  writeFileSync(preview, Buffer.from(image.data, 'base64'));
  await command('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
  assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false, 'Mobile binding panel should not overflow');
  await click(unbindSelector);
  await waitFor('document.querySelector(".qq-binding-status").textContent.includes("尚未绑定")');
  assert.equal(dialogs, 1); assert.equal(deleteRequests, 1);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(unbindSelector)}).hidden`), true);

  // A delayed request from a previous fixture player must not populate the next one.
  await evaluate('window.mountFixturePlayer("fixture-player-two")');
  await waitFor(`!!document.querySelector(${JSON.stringify(issueSelector)}) && !document.querySelector(${JSON.stringify(issueSelector)}).disabled`);
  holdCode = true; await click(issueSelector);
  for (let i = 0; i < 40 && !heldCodeResponse; i++) await delay(25);
  assert.ok(heldCodeResponse, 'Delayed fixture request should start');
  await evaluate('window.mountFixturePlayer("fixture-player-three")');
  holdCode = false; respond(heldCodeResponse, {expiresAt: Date.now() + 600000}); heldCodeResponse = undefined;
  await waitFor('document.querySelector(".qq-binding-status").textContent.includes("尚未绑定")');
  await delay(100);
  assert.equal(await evaluate('document.querySelectorAll(".qq-binding-panel").length===1 && document.querySelector(".qq-binding-command").hidden && document.querySelector(".qq-binding-command input").value===""'), true);
  assert.ok(stateRequests >= 4);
  assert.equal(externalRequests, 0, 'Fixture must not request any external URL');
  assert.deepEqual(browserErrors, []);
  console.log('QQ binding browser smoke passed: local generation/hash-only POST, countdown, clipboard, refresh, unbind, mobile layout and account-switch isolation.');
  console.log('Code-free preview: ' + preview);
} finally {
  if (ws?.readyState === WebSocket.OPEN) {
    await Promise.race([command('Browser.close', {}, true).catch(() => {}), delay(3000)]);
    ws.close();
  }
  if (browser) {
    await Promise.race([browserExit, delay(3000)]);
    if (browser.exitCode === null) browser.kill();
    await Promise.race([browserExit, delay(3000)]);
  }
  for (const item of pending.values()) { clearTimeout(item.timeout); item.reject(Error('CDP test completed')); }
  pending.clear();
  if (heldCodeResponse) respond(heldCodeResponse, {error: 'Fixture closed'}, 503);
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  // Delete only this test's explicitly verified, newly-created profile directory.
  const resolved = path.resolve(temporary);
  if (!resolved.startsWith(path.resolve(runtimeRoot) + path.sep) || !path.basename(resolved).startsWith('qq-binding-browser-')) throw Error('Refusing to clean an unexpected test directory');
  rmSync(resolved, {recursive: true, force: true, maxRetries: 8, retryDelay: 200});
}
