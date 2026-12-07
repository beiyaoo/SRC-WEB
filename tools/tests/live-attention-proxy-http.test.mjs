import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, mkdirSync, copyFileSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');

test('main and registration proxy only public Live attention while preserving registration CSP and dedicated template-host isolation', {timeout: 25000}, async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'src-live-attention-proxy-')), children = [], requests = [], allowedOrigins = new Set();
  const mock = http.createServer((req, res) => {
    requests.push({method: req.method, route: req.url, headers: req.headers});
    res.writeHead(req.url === '/api/v1/live-status' && req.method === 'GET' ? 200 : 404, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({ok: true, running: true, secret: '不可透出'}));
  });
  mock.listen(0, '127.0.0.1'); await once(mock, 'listening');
  const liveOrigin = 'http://127.0.0.1:' + mock.address().port; allowedOrigins.add(liveOrigin);
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (value, options) => {
    const target = new URL(value); assert.equal(target.hostname, '127.0.0.1'); assert.ok(allowedOrigins.has(target.origin), 'the proxy fixture cannot fetch an external service');
    return originalFetch(value, options);
  });
  t.after(async () => {
    for (const item of children) if (item.child.exitCode === null && item.child.signalCode === null) { const stopped = once(item.child, 'exit'); item.child.kill(); await stopped; }
    mock.closeAllConnections(); await new Promise(resolve => mock.close(resolve));
    const target = path.resolve(directory); assert.equal(path.dirname(target), path.resolve(os.tmpdir())); assert.ok(path.basename(target).startsWith('src-live-attention-proxy-'));
    try { for (const item of children) assert.ok(!item.logs.includes('UNEXPECTED_PROXY_OUTBOUND'), 'a proxy child attempted to access a service outside the fixture'); }
    finally { rmSync(target, {recursive: true, force: true}); }
  });
  const mainState = path.join(directory, 'main'); mkdirSync(path.join(mainState, 'config'), {recursive: true});
  copyFileSync(path.join(root, 'main/config/site.json'), path.join(mainState, 'config/site.json'));
  const baseEnv = {...process.env};
  for (const key of Object.keys(baseEnv)) if (/^(?:SRC_|QQ_BOT_)/i.test(key)) delete baseEnv[key];
  Object.assign(baseEnv, {ADMIN_PASSWORD: '', COOKIE_SECURE: 'true', HOST: '127.0.0.1', PORT: '0', SRC_LIVE_INTERNAL_URL: liveOrigin, QQ_BOT_ENABLED: 'false'});
  const preload = `import http from 'node:http';
    const realFetch=globalThis.fetch;globalThis.fetch=async(value,options)=>{const target=new URL(value);if(target.origin!==${JSON.stringify(liveOrigin)}||target.pathname!=='/api/v1/live-status'){process.stderr.write('UNEXPECTED_PROXY_OUTBOUND\\n');throw Error('Isolated proxy test forbids this request');}return realFetch(value,options);};
    const listen=http.Server.prototype.listen;http.Server.prototype.listen=function(...args){this.once('listening',()=>process.send({port:this.address().port}));return listen.apply(this,args);};`;
  async function start(script, settings) {
    const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), script], {
      cwd: root, env: {...baseEnv, ...settings}, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    const item = {child, logs: ''}; children.push(item);
    child.stdout.on('data', chunk => { item.logs += String(chunk); }); child.stderr.on('data', chunk => { item.logs += String(chunk); });
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Isolated proxy server startup timed out')), 10000);
      child.once('message', value => { clearTimeout(timer); resolve(value); });
      child.once('error', () => { clearTimeout(timer); reject(Error('Could not start isolated proxy server')); });
      child.once('exit', () => { clearTimeout(timer); reject(Error('Isolated proxy server exited during startup')); });
    });
    item.origin = 'http://127.0.0.1:' + ready.port; allowedOrigins.add(item.origin); return item;
  }
  const main = await start('main/server.js', {SRC_STATE_DIR: mainState, SRC_TMLST_PUBLIC_ORIGIN: 'https://tmlst.example.test'});
  const registration = await start('registration/server.mjs', {DATA_DIR: path.join(directory, 'registration')});
  assert.equal(requests.length, 0, 'creating the proxy must not probe Live before a visitor asks for status');
  for (const item of [main, registration]) {
    const response = await fetch(item.origin + '/api/live-status');
    assert.equal(response.status, 200); assert.deepEqual(await response.json(), {ok: true, running: true});
    assert.equal(response.headers.get('cache-control'), 'no-store'); assert.equal(response.headers.get('set-cookie'), null);
    if (item === registration) {
      const csp = response.headers.get('content-security-policy'); assert.ok(csp.includes("connect-src 'self'")); assert.ok(csp.includes("frame-ancestors 'self'")); assert.ok(!csp.includes(liveOrigin));
      assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000'); assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    }
    const rejected = await fetch(item.origin + '/api/live-status', {method: 'POST'});
    assert.equal(rejected.status, 405); assert.equal(rejected.headers.get('allow'), 'GET');
  }
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.method, 'GET'); assert.equal(request.route, '/api/v1/live-status');
    for (const name of ['cookie', 'authorization', 'x-src-site-bridge', 'x-src-bridge']) assert.equal(request.headers[name], undefined);
  }
  const dedicated = await new Promise((resolve, reject) => {
    const target = new URL(main.origin); assert.equal(target.hostname, '127.0.0.1');
    const request = http.request({hostname: target.hostname, port: target.port, path: '/api/live-status', headers: {Host: 'tmlst.example.test'}}, response => {
      const chunks = []; response.on('data', bytes => chunks.push(bytes)); response.on('end', () => resolve({status: response.statusCode, body: Buffer.concat(chunks).toString('utf8')}));
    });
    request.on('error', reject); request.end();
  });
  assert.equal(dedicated.status, 404); assert.equal(Object.hasOwn(JSON.parse(dedicated.body), 'running'), false);
  assert.equal(requests.length, 2, 'the dedicated template host cannot bypass its route isolation to probe Live');
});
