

'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = process.env.EDGE_PATH ||
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

function arg(name) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitForDevtools(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return await res.json();
    } catch {   }
    await sleep(150);
  }
  throw new Error('DevTools 端口未就绪');
}

 
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const listeners = [];

    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
      } else if (msg.method) {
        listeners.forEach((fn) => fn(msg));
      }
    });
    ws.addEventListener('error', reject);
    ws.addEventListener('close', () => {
      const error = new Error('DevTools 连接已关闭');
      pending.forEach(({ rej }) => rej(error));
      pending.clear();
      reject(error);
    });
    ws.addEventListener('open', () => {
      resolve({
        send(method, params) {
          return new Promise((res, rej) => {
            const mid = ++id;
            pending.set(mid, { res, rej });
            ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
          });
        },
        on(fn) { listeners.push(fn); },
        close() { try { ws.close(); } catch {   } },
      });
    });
  });
}

async function main() {
  const url = process.argv[2];
  const out = process.argv[3];
  const width = Number(process.argv[4] || 1440);
  const height = Number(process.argv[5] || 900);
  const waitMs = Number(arg('wait') || 900);
  const clickId = arg('click');
  const clickSel = arg('selector');

  if (!url || !out) {
    console.error('用法: node tools/screenshot.js <url> <out.png> [宽] [高] [--wait=ms] [--click=id]');
    process.exit(1);
  }

  const port = 9333 + Math.floor(Math.random() * 400);
  const profile = path.join(os.tmpdir(), 'edge-cdp-' + Date.now());
  const browser = spawn(EDGE, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--hide-scrollbars',
    '--disable-extensions',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let client;
  try {
    await waitForDevtools(port);
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
    client = await connect(target.webSocketDebuggerUrl);

    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile: width < 700,
    });

    const cookieArg = arg('cookie');
    if (cookieArg) {
      const urlObj = new URL(url);
      for (const pair of cookieArg.split(';')) {
        const idx = pair.indexOf('=');
        if (idx < 0) continue;
        await client.send('Network.setCookie', {
          name: pair.slice(0, idx).trim(),
          value: pair.slice(idx + 1).trim(),
          domain: urlObj.hostname,
          path: '/',
        });
      }
    }

    const loaded = new Promise((resolve) => {
      const timer = setTimeout(resolve, 12000);
      client.on((msg) => {
        if (msg.method === 'Page.loadEventFired') { clearTimeout(timer); resolve(); }
      });
    });

    await client.send('Page.navigate', { url });
    await loaded;
    await sleep(waitMs);

    if (clickId || clickSel) {
      const expr = clickId
        ? `document.getElementById(${JSON.stringify(clickId)}).click()`
        : `document.querySelector(${JSON.stringify(clickSel)}).click()`;
      await client.send('Runtime.evaluate', { expression: expr });
      await sleep(700);
    }

    const evalFile = arg('eval-file');
    const evalCode = evalFile ? fs.readFileSync(evalFile, 'utf8') : arg('eval');
    if (evalCode) {
      const result = await client.send('Runtime.evaluate', {
        expression: evalCode, awaitPromise: true, returnByValue: true,
      });
      if (result.exceptionDetails) {
        throw new Error('--eval 执行出错: ' + JSON.stringify(result.exceptionDetails.exception));
      }
      if (result.result && result.result.value !== undefined) {
        console.log('eval →', JSON.stringify(result.result.value));
      }
      await sleep(600);
    }

    const shot = await client.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
    const kb = (fs.statSync(out).size / 1024).toFixed(0);
    console.log(`saved ${out} (${width}x${height}, ${kb} KB)`);
  } finally {
    if (client) client.close();
    browser.kill();
    spawn('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore' });
  }
}

module.exports = { connect, waitForDevtools };
if (require.main === module) {
  main().catch((err) => {
    console.error('截图失败:', err.message);
    process.exit(1);
  });
}
