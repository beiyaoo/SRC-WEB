import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function openObsBrowser() {
  const root = path.resolve(import.meta.dirname, '..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'src-obs-scenes-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('SRC_')));
  const adminKey = 'obs-scenes-isolated-admin-only';
  let server, browser, ws;
  async function stop(handle) {
    if (!handle || handle.exitCode !== null) return;
    const done = once(handle, 'exit'); handle.kill(); await done;
  }
  async function close() {
    ws?.close(); await stop(browser); await stop(server);
    const target = path.resolve(temp);
    if (path.dirname(target) === path.resolve(os.tmpdir()) && path.basename(target).startsWith('src-obs-scenes-')) {
      try { fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
    }
  }
  try {
    server = spawn(process.execPath, ['server/server.js'], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env,
      SRC_HOST: '127.0.0.1', SRC_PORT: '0', SRC_SEED: 'empty', SRC_DISABLE_AUTH: 'false',
      SRC_DATA_FILE: path.join(temp, 'leaderboard.json'), SRC_ADMIN_KEY: adminKey,
    } });
    const origin = await new Promise((resolve, reject) => {
      let output = ''; const timer = setTimeout(() => reject(Error('Isolated Live startup timed out')), 10000);
      server.stdout.on('data', chunk => { output += chunk; const match = output.match(/SRC Live (http:\/\/127\.0\.0\.1:\d+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
      server.on('error', error => { clearTimeout(timer); reject(error); });
      server.on('exit', code => { clearTimeout(timer); reject(Error('Isolated Live exited ' + code)); });
      server.stderr.on('data', () => {});
    });
    const executable = [process.env.SRC_OBS_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(file => file && fs.existsSync(file));
    if (!executable) throw Error('Edge/Chromium not found; set SRC_OBS_BROWSER');
    const profile = path.join(temp, 'browser'); fs.mkdirSync(profile);
    browser = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-background-networking', '--remote-debugging-port=0', '--remote-allow-origins=http://localhost', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await delay(100);
    if (!fs.existsSync(portFile)) throw Error('Browser debugging startup timed out');
    const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
    const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    ws = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
    let serial = 0; const pending = new Map(), errors = [];
    ws.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.id) { const call = pending.get(message.id); if (!call) return; pending.delete(message.id); clearTimeout(call.timer); message.error ? call.reject(Error(JSON.stringify(message.error))) : call.resolve(message.result); }
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++serial, timer = setTimeout(() => { pending.delete(id); reject(Error('Browser timeout: ' + method)); }, 15000);
      pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const waitFor = async (expression, label, timeout = 10000) => {
      const until = Date.now() + timeout;
      while (Date.now() < until) { if (await evaluate(expression)) return; await delay(100); }
      throw Error('UI timeout: ' + label);
    };
    const navigate = async route => {
      await send('Page.navigate', { url: origin + route });
      await waitFor(`performance.getEntriesByType('navigation')[0]?.name === ${JSON.stringify(origin + route)} && document.readyState === "complete"`, route);
      await evaluate('document.fonts.ready.then(() => true)');
    };
    const screenshot = async (file, fullPage = false) => {
      await evaluate('scrollTo(0,0);new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      const metrics = await send('Page.getLayoutMetrics');
      const size = fullPage ? metrics.cssContentSize : metrics.cssLayoutViewport;
      const clip = { x: 0, y: 0, width: size.width ?? size.clientWidth, height: size.height ?? size.clientHeight, scale: 1 };
      const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: true, clip });
      fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    };
    const api = async (route, body, method = body ? 'POST' : 'GET', expected = 200) => {
      const response = await fetch(origin + '/api/v1' + route, { method, headers: { Authorization: `Bearer ${adminKey}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000) });
      const json = await response.json(); if (response.status !== expected) throw Error(`${route}: ${response.status} ${JSON.stringify(json)}`); return json;
    };
    await send('Runtime.enable'); await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    return { origin, temp, send, evaluate, navigate, waitFor, screenshot, api, errors, close, delay };
  } catch (error) { await close(); throw error; }
}
