import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { TEAMS } from '../public/catalog.js';

// All writes target this isolated server and its temporary database.
const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, '..', '.runtime', 'reports', 'live');
fs.mkdirSync(output, { recursive: true });
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'src-obs-browser-'));
const adminKey = 'obs-browser-test-admin-only';
const ingestKey = 'obs-browser-test-ingest-only-32-characters';
const serverEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('SRC_')));
Object.assign(serverEnv, {
  SRC_HOST: '127.0.0.1', SRC_PORT: '0', SRC_SEED: 'empty', SRC_DISABLE_AUTH: 'false',
  SRC_DATA_FILE: path.join(temp, 'leaderboard.json'), SRC_ADMIN_KEY: adminKey, SRC_API_KEY: ingestKey,
});
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const checks = [], errors = [];
let origin, child, edge, ws;

async function startServer(port = '0') {
  child = spawn(process.execPath, ['server/server.js'], { cwd: root, env: { ...serverEnv, SRC_PORT: port }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(Error('OBS isolated server startup timed out: ' + output)), 10000);
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = output.match(/SRC Live (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('exit', code => { clearTimeout(timer); reject(Error(`OBS server exited ${code}: ${output}`)); });
  });
}

async function stop(handle) {
  if (!handle || handle.exitCode !== null) return;
  const done = once(handle, 'exit');
  handle.kill();
  await done;
}
function check(value, label) { assert.ok(value, label); checks.push(label); }
async function request(route, { method = 'GET', body, key, expected = 200 } = {}) {
  const response = await fetch(origin + route, {
    method, headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  assert.equal(response.status, expected, `${method} ${route}: ${JSON.stringify(result)}`);
  return result;
}
const write = (route, body, method = 'POST', expected = 200) => request('/api/v1' + route, { method, body, key: adminKey, expected });
const ingest = (route, body) => request('/api/v1' + route, { method: 'POST', body, key: ingestKey });
const roster = Array.from({ length: 24 }, (_, index) => ({
  id: randomUUID(), name: `ObsPlayer${index}`, team: TEAMS[Math.floor(index / 3)].name, avatar: 'black',
}));
async function createEvent(name, { publish = true, scheduledAt = new Date(Date.now() + 120000).toISOString() } = {}) {
  const event = (await write('/admin/events', { name, teamSize: 3, scheduledAt }, 'POST', 201)).event;
  await write(`/admin/events/${event.id}/import`, { players: roster });
  if (publish) await write(`/admin/events/${event.id}/publish`, {});
  return event;
}

try {
  origin = await startServer();
  const browser = [process.env.SRC_OBS_BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  ].find(file => file && fs.existsSync(file));
  assert.ok(browser, 'Install Edge/Chromium or set SRC_OBS_BROWSER to its executable');
  const profile = path.join(temp, 'browser');
  fs.mkdirSync(profile);
  edge = spawn(browser, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-background-networking',
    '--remote-debugging-port=0', '--remote-allow-origins=http://localhost', `--user-data-dir=${profile}`, 'about:blank'],
  { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await delay(100);
  assert.ok(fs.existsSync(portFile), 'Browser did not expose its isolated DevTools port');
  const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  let serial = 0;
  const pending = new Map();
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id); clearTimeout(item.timer);
      message.error ? item.reject(Error(JSON.stringify(message.error))) : item.resolve(message.result);
    }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout: ${method}`)); }, 10000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const waitFor = async (expression, label, timeout = 10000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) { if (await evaluate(expression)) return; await delay(100); }
    throw Error(`OBS browser check timed out: ${label}`);
  };
  const textOf = id => evaluate(`document.getElementById(${JSON.stringify(id)})?.textContent || ''`);
  const navigate = async route => {
    await send('Page.navigate', { url: origin + route });
    await waitFor('document.readyState === "complete"', 'page load');
  };
  const ready = async name => waitFor(`document.querySelector('#eventName')?.textContent === ${JSON.stringify(name)} && document.querySelector('#connectionStatus')?.classList.contains('is-live')`, name + ' SSE snapshot');
  const screenshot = async name => {
    await delay(250);
    let options = { format: 'png', captureBeyondViewport: false };
    if (name.startsWith('obs-setup-')) {
      const metrics = await send('Page.getLayoutMetrics');
      options = { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: metrics.cssContentSize.width, height: metrics.cssContentSize.height, scale: 1 } };
    }
    const result = await send('Page.captureScreenshot', options);
    fs.writeFileSync(path.join(output, name), Buffer.from(result.data, 'base64'));
  };
  const fill = (id, value) => evaluate(`{ const input=document.getElementById(${JSON.stringify(id)}); input.value=${JSON.stringify(value)}; input.dispatchEvent(new Event('input',{bubbles:true})); input.dispatchEvent(new Event('change',{bubbles:true})); }`);
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });

  for (const route of ['/obs', '/obs/', '/obs/setup', '/obs/setup/', '/obs.js', '/obs.css', '/obs-model.js', '/obs-setup.js', '/obs-setup.css']) {
    const response = await fetch(origin + route);
    const content = await response.text();
    check(response.status === 200 && content.length > 20, route + ' is available');
    if (route === '/obs') {
      check(response.headers.get('x-frame-options') === 'SAMEORIGIN', 'overlay permits same-origin setup preview');
      check((response.headers.get('content-security-policy') || '').includes("frame-ancestors 'self'"), 'preview framing stays same-origin');
    }
  }
  check((await request('/api/v1/health')).authRequired === true, 'formal authentication remains enabled');
  const malformedStatus = await new Promise((resolve, reject) => {
    const target = new URL(origin);
    const request = http.request({ hostname: target.hostname, port: target.port, path: 'http://[', method: 'GET' }, response => { response.resume(); resolve(response.statusCode); });
    request.setTimeout(5000, () => request.destroy(Error('Malformed URL response timed out')));
    request.on('error', reject); request.end();
  });
  check(malformedStatus === 400 && (await request('/api/v1/health')).ok, 'malformed request URLs return 400 and leave the server available');
  check((await fetch(origin + '/admin')).headers.get('x-frame-options') === 'DENY', 'administrative page keeps its frame protection');
  await request('/api/v1/admin/events', { method: 'POST', body: { name: 'Unauthorized OBS write' }, expected: 401 });
  checks.push('OBS viewing does not grant administrative write access');

  // Remove only fixtures created by this temporary server, to test recovery from no published events.
  for (const event of (await request('/api/v1/events')).events) await write(`/admin/events/${event.id}`, { confirmName: event.name }, 'DELETE');
  await navigate('/obs');
  await waitFor('document.querySelector("#timerValue")?.textContent === "等待赛事"', 'empty-event fallback');
  check((await textOf('eventName')).includes('公布'), 'empty event list shows a waiting message');
  await screenshot('obs-empty.png');
  const a = await createEvent('OBS 验证 · 主联赛 A');
  const b = await createEvent('OBS 验证 · 备用联赛 B');
  await write(`/admin/events/${a.id}/activate`, {});
  await ready(a.name);
  checks.push('empty overlay recovers when a main event is published');
  check(await evaluate(`getComputedStyle(document.body).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(document.documentElement).backgroundColor === 'rgba(0, 0, 0, 0)'`), 'page background is transparent');
  check(await evaluate('document.querySelectorAll("#teamRows .team-row").length === 8'), 'full overlay shows all eight teams');
  check(/^\d{2}:\d{2}:\d{2}:\d{2}$/.test(await textOf('timerValue')), 'scheduled start renders day/hour/minute/second countdown');
  await screenshot('obs-full.png');

  await ingest('/vote/start', { eventId: a.id, round: 1, durationSeconds: 5 });
  await waitFor('document.querySelector("#timerLabel")?.textContent.includes("投票")', 'voting update');
  check(/^00:0[1-5]$/.test(await textOf('timerValue')), 'real SSE update switches to the voting timer');
  await ingest('/match/pause', { eventId: a.id, pauseId: 'obs-pause', reason: 'OBS 暂停验证' });
  await waitFor('document.querySelector("#overlay")?.classList.contains("is-paused")', 'pause SSE update');
  const paused = await textOf('timerValue');
  await delay(1250);
  check((await textOf('timerValue')) === paused, 'countdown freezes for the whole pause');
  check((await textOf('timerHint')).includes('OBS 暂停验证'), 'pause reason is displayed');
  await screenshot('obs-paused.png');
  await ingest('/match/resume', { eventId: a.id, pauseId: 'obs-pause' });
  await waitFor('!document.querySelector("#overlay").classList.contains("is-paused")', 'resume SSE update');
  await waitFor(`document.querySelector('#timerValue')?.textContent !== ${JSON.stringify(paused)}`, 'resumed clock advances');
  await waitFor('document.querySelector("#timerValue")?.textContent === "00:00"', 'vote timeout');
  check((await textOf('timerHint')).includes('等待结果'), 'timer reaching zero waits for the authoritative result');
  await ingest('/vote/result', { eventId: a.id, round: 1, gameId: 'bunny-party', multiplier: 1.5 });
  await ingest('/ingest', {
    eventId: a.id, gameId: 'bunny-party', mode: 'set',
    players: roster.map((player, i) => ({ id: player.id, score: 100 + i })),
    teams: TEAMS.map((team, i) => ({ name: team.name, rawScore: 303 + 9 * i })),
  });
  await waitFor('document.querySelector("#teamRows")?.textContent.includes("549")', 'independent team totals');
  check((await textOf('gameName')).includes('兔叽轰趴'), 'selected game name follows the game result');
  check(await evaluate('document.querySelector("#teamRows .team-row:first-child .team-score").textContent === "549"'), 'team scores use their independent totals with the 1.5 multiplier');
  await ingest('/round/complete', { eventId: a.id, gameId: 'bunny-party', restSeconds: 60 });
  await waitFor('document.querySelector("#timerLabel")?.textContent === "局间休息"', 'break timer');
  checks.push('round completion switches automatically to the break countdown');

  // Network emulation does not close an already established SSE socket. Restart only our fixture server.
  await stop(child);
  await waitFor('document.querySelector("#connectionStatus")?.textContent.includes("重连")', 'network interruption');
  const disconnected = await textOf('timerValue');
  await delay(1250);
  check((await textOf('timerValue')) === disconnected, 'network disconnection freezes the displayed countdown');
  assert.equal(await startServer(new URL(origin).port), origin);
  await ready(a.name);
  check((await textOf('timerValue')) !== disconnected, 'automatic reconnect replaces the frozen countdown with live data');

  await write(`/admin/events/${b.id}/activate`, {});
  await ready(b.name);
  checks.push('default source follows a change of the main event');
  await navigate(`/obs?event=${a.id}`); await ready(a.name);
  await write(`/admin/events/${a.id}/activate`, {});
  await write(`/admin/events/${b.id}/activate`, {});
  await delay(350);
  check((await textOf('eventName')) === a.name, 'a fixed event source stays on its selected event');

  for (const [mode, timerVisible, teamsVisible, finalVisible] of [
    ['countdown', true, false, false], ['teams', false, true, false], ['final', true, false, true],
  ]) {
    await navigate(`/obs?event=${a.id}&mode=${mode}&rows=3&theme=light&accent=33aabb&opacity=63&scale=120&position=bottom-right`);
    await ready(a.name);
    check(await evaluate(`!document.querySelector('#timerPanel').hidden === ${timerVisible} && !document.querySelector('#teamsPanel').hidden === ${teamsVisible} && !document.querySelector('#finalPanel').hidden === ${finalVisible}`), mode + ' displays the selected panels');
    if (mode === 'teams') check(await evaluate('document.querySelectorAll("#teamRows .team-row").length === 3'), 'team row limit is applied');
    check(await evaluate(`document.documentElement.dataset.theme === 'light' && document.querySelector('#overlay').dataset.position === 'bottom-right' && document.querySelector('#overlay').style.getPropertyValue('--accent') === '#33aabb' && Number(document.querySelector('#overlay').style.getPropertyValue('--panel-alpha')) === .63 && Number(document.querySelector('#overlay').style.getPropertyValue('--scale')) === 1.2`), mode + ' applies validated appearance settings');
    await screenshot(`obs-${mode}.png`);
  }

  // Use the real MC snapshot API to cover remote clocks and final scores without a real Minecraft server.
  const mc = await createEvent('OBS 验证 · MC 实时决赛');
  await write(`/admin/events/${mc.id}/mc-sync`, { serverId: 'obs-browser', runId: 'obs-run' });
  let sequence = 0;
  const rounds = [{ number: 1, gameId: 'bunny-party', multiplier: 1.5, complete: true, startedAt: Date.now() - 60000, completedAt: Date.now() - 30000,
    players: roster.map((player, i) => ({ id: player.id, rawScore: 100 + i })),
    teams: TEAMS.map((team, i) => ({ id: team.id, rawScore: 300 + i, score: 450 + i })),
  }];
  const sync = async (phase, remainingSeconds, extra = {}) => request('/api/v2/sync', { method: 'POST', key: ingestKey, body: {
    schemaVersion: 1, eventId: mc.id, serverId: 'obs-browser', runId: 'obs-run', sequence: ++sequence,
    phase, remainingSeconds, clockRunning: true, players: roster.map(player => ({ id: player.id, online: true })), rounds, ...extra,
  } });
  await sync('final', 123, { final: { teams: ['red', 'blue'], goals: { red: 2, blue: 1 }, durationSeconds: 300 } });
  await navigate(`/obs?event=${mc.id}&mode=full`); await ready(mc.name);
  await waitFor('document.querySelectorAll("#finalTeams .final-contender").length === 2', 'MC final score');
  check(/^02:0[0-3]$/.test(await textOf('timerValue')), 'remote final countdown uses the game server clock');
  check(await evaluate('Array.from(document.querySelectorAll("#finalTeams strong"), node => node.textContent).join(":") === "2:1"'), 'final goals are separate from regular-season points');
  await screenshot('obs-final-live.png');
  await sync('final', 123, { paused: true, final: { teams: ['red', 'blue'], goals: { red: 2, blue: 1 }, durationSeconds: 300 } });
  await waitFor('document.querySelector("#overlay")?.classList.contains("is-paused")', 'remote final pause');
  const mcPaused = await textOf('timerValue');
  await delay(1200);
  check((await textOf('timerValue')) === mcPaused, 'MC paused clock remains frozen');
  await sync('overtime', 0, { clockRunning: false, final: { teams: ['red', 'blue'], goals: { red: 2, blue: 2 }, durationSeconds: 300 } });
  await waitFor('document.querySelector("#timerValue")?.textContent === "加时赛"', 'remote overtime');
  check((await textOf('timerHint')).includes('下一球'), 'overtime displays its authoritative stage');
  await sync('finished', 0, { clockRunning: false, final: { teams: ['red', 'blue'], goals: { red: 3, blue: 2 }, durationSeconds: 300, winner: 'red', finishedAt: Date.now() } });
  await waitFor('document.querySelector("#timerValue")?.textContent === "比赛结束"', 'remote winner');
  check((await textOf('finalWinner')).includes(TEAMS[0].name), 'winner follows the MC snapshot');
  await screenshot('obs-winner.png');

  const draft = await createEvent('OBS 验证 · 待发布赛事', { publish: false });
  await navigate(`/obs?event=${draft.id}`);
  await waitFor('document.querySelector("#eventName")?.textContent === "所选赛事暂不可用"', 'unpublished event fallback');
  check((await textOf('timerValue')) === '等待赛事', 'unpublished fixed event does not expose a private snapshot');
  await write(`/admin/events/${draft.id}/publish`, {});
  await ready(draft.name);
  checks.push('fixed-event source retries and recovers after publication');

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
  await navigate('/obs/setup');
  await waitFor('document.querySelector("#obsSourceUrl")?.value.includes("/obs?") && document.querySelectorAll("#obsEvent option").length > 2', 'setup events and generated URL');
  await waitFor('document.querySelector("#obsPreview").contentDocument?.querySelector("#overlay") !== null', 'live setup iframe');
  check(await evaluate('document.querySelector("#obsPreview").contentDocument?.querySelector("#overlay") !== null'), 'same-origin live iframe preview loads');
  await fill('obsMode', 'countdown'); await fill('obsRows', '3'); await fill('obsEvent', a.id);
  await waitFor(`(() => { const url=new URL(document.querySelector('#obsSourceUrl').value); return url.searchParams.get('mode') === 'countdown' && url.searchParams.get('event') === ${JSON.stringify(a.id)} && url.searchParams.get('rows') === '3'; })()`, 'setup URL controls');
  await waitFor('document.querySelector("#obsPreview").contentDocument?.querySelector("#overlay")?.dataset.mode === "countdown"', 'updated live iframe');
  check(await evaluate('document.querySelector("#openObsPreview").href === document.querySelector("#obsSourceUrl").value'), 'new-window preview uses the generated source URL');
  await send('Browser.grantPermissions', { origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  await send('Page.bringToFront');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await evaluate('document.querySelector("#copyObsUrl").click()');
  await waitFor('document.querySelector("#obsCopyStatus")?.textContent.length > 0', 'copy result');
  const clipboard = await evaluate('navigator.clipboard.readText()');
  check(clipboard === await evaluate('document.querySelector("#obsSourceUrl").value'), 'copy action puts the source URL on the clipboard');
  await evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { async writeText() { throw Error('Clipboard unavailable for fallback check'); } } }); document.querySelector('#copyObsUrl').click()`);
  await waitFor('document.querySelector("#obsCopyStatus")?.textContent.includes("Ctrl+C")', 'manual copy fallback');
  check(await evaluate('document.activeElement === document.querySelector("#obsSourceUrl") && document.activeElement.selectionStart === 0 && document.activeElement.selectionEnd === document.activeElement.value.length'), 'clipboard failure selects the URL and offers manual copying');
  await evaluate('document.activeElement.blur(); scrollTo(0, 0)');
  check(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'desktop setup has no horizontal overflow');
  await screenshot('obs-setup-desktop.png');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await delay(250);
  check(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'mobile setup has no horizontal overflow');
  await screenshot('obs-setup-mobile.png');

  check(errors.length === 0, 'no browser JavaScript exceptions: ' + errors.join('\n'));
  fs.writeFileSync(path.join(output, 'obs-browser-check.json'), JSON.stringify({ ok: true, checks: checks.length, results: checks, browser: path.basename(browser), verifiedAt: new Date().toISOString() }, null, 2) + '\n');
  console.log(JSON.stringify({ ok: true, checks: checks.length, screenshots: path.join(output, 'obs-*.png'), report: path.join(output, 'obs-browser-check.json') }));
} catch (error) {
  fs.writeFileSync(path.join(output, 'obs-browser-check.json'), JSON.stringify({ ok: false, checks: checks.length, results: checks, error: error.message, browserErrors: errors }, null, 2) + '\n');
  throw error;
} finally {
  ws?.close();
  await stop(edge);
  await stop(child);
  // Validate the absolute target before recursively removing this tool's temporary directory.
  const target = path.resolve(temp);
  if (path.dirname(target) === path.resolve(os.tmpdir()) && path.basename(target).startsWith('src-obs-browser-')) {
    try { fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* A browser crash may retain its temporary profile briefly. */ }
  }
}
