import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { openObsBrowser } from './obs-browser-harness.mjs';
import { TEAMS } from '../public/catalog.js';

const root = path.resolve(import.meta.dirname, '..');
const artifacts = path.join(root, '..', '.runtime', 'reports', 'live');
fs.mkdirSync(artifacts, { recursive: true });
const checks = [];
const check = (value, label) => { assert.ok(value, label); checks.push(label); };

// Check the delivered PNG's alpha, not just a CSS background declaration.
function pngAlpha(file, x, y) {
  const png = fs.readFileSync(file), width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  assert.equal(width, 1920); assert.equal(height, 1080);
  const channels = png[25] === 6 ? 4 : png[25] === 2 ? 3 : 0;
  assert.ok(channels, 'screenshot PNG has RGB/RGBA channels');
  const compressed = [];
  for (let at = 8; at < png.length;) { const size = png.readUInt32BE(at); if (png.toString('ascii', at + 4, at + 8) === 'IDAT') compressed.push(png.subarray(at + 8, at + 8 + size)); at += size + 12; }
  const raw = inflateSync(Buffer.concat(compressed)), stride = width * channels;
  let previous = Buffer.alloc(stride);
  const paeth = (a, b, c) => { const p = a + b - c, da = Math.abs(p-a), db = Math.abs(p-b), dc = Math.abs(p-c); return da <= db && da <= dc ? a : db <= dc ? b : c; };
  for (let row = 0; row <= y; row++) {
    const at = row * (stride + 1), filter = raw[at], current = Buffer.alloc(stride);
    for (let col = 0; col < stride; col++) {
      const left = col >= channels ? current[col - channels] : 0, up = previous[col], upperLeft = col >= channels ? previous[col - channels] : 0;
      const extra = [0, left, up, Math.floor((left + up) / 2), paeth(left,up,upperLeft)][filter];
      assert.notEqual(extra, undefined); current[col] = (raw[at + 1 + col] + extra) & 255;
    }
    previous = current;
  }
  return channels === 4 ? previous[x * channels + 3] : 255;
}

const browser = await openObsBrowser();
try {
  const { origin } = browser;
  for (const route of ['/obs/scoreboard', '/obs/scoreboard/', '/obs-scoreboard.js', '/obs-scoreboard.css', '/obs-scoreboard-model.js']) {
    const response = await fetch(origin + route);
    check(response.status === 200, route + ' is publicly readable');
    if (route === '/obs/scoreboard') check(response.headers.get('x-frame-options') === 'SAMEORIGIN', 'scoreboard preview permits same-origin framing');
  }
  check((await browser.api('/health')).authRequired === true, 'formal authentication remains enabled');
  const unauthorized = await fetch(origin + '/api/v1/admin/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'unauthorized scoreboard write' }) });
  check(unauthorized.status === 401, 'viewing the scoreboard grants no administrative write access');
  for (const event of (await browser.api('/events')).events) await browser.api(`/admin/events/${event.id}`, { confirmName: event.name }, 'DELETE');
  await browser.navigate('/obs/scoreboard?view=round');
  await browser.waitFor('document.querySelector("#scoreboardConnection")?.textContent.includes("等待")', 'empty scoreboard waiting');
  check(await browser.evaluate('document.querySelectorAll("#scoreboardRows .scoreboard-row").length === 0'), 'empty event list does not fabricate scores');

  const roster = Array.from({ length: 24 }, (_, i) => ({ id: randomUUID(), name: `Rabbit${String(i+1).padStart(2,'0')}`, team: TEAMS[Math.floor(i/3)].name, avatar: 'black' }));
  const create = async name => {
    const event = (await browser.api('/admin/events', { name, teamSize: 3 }, 'POST', 201)).event;
    await browser.api(`/admin/events/${event.id}/import`, { players: roster });
    await browser.api(`/admin/events/${event.id}/publish`, {});
    return event;
  };
  const event = await create('SRC 计分板演示赛');
  await browser.api(`/admin/events/${event.id}/activate`, {});
  const action = body => browser.api(`/admin/events/${event.id}/tournament`, body);
  const roundOneScores = roster.map((p,i) => ({ id: p.id, score: 100 + (i === 22 ? 23 : i) * 10 }));
  const roundTwoScores = roster.map((p,i) => ({ id: p.id, score: 20 + (i === 22 ? 23 : i) * 5 }));
  const openRound = async (round, gameId, multiplier) => {
    await action({ type: 'open-vote', round, durationSeconds: 1 }); await browser.delay(1050);
    await action({ type: 'close-vote', round, gameId, multiplier });
  };
  await openRound(1, 'bunny-party', 1.5);
  await action({ type: 'score', gameId: 'bunny-party', players: roundOneScores, teams: TEAMS.map((team,i) => ({ name: team.name, rawScore: [1000,1200,1400,1600,1800,2000,2200,2200][i] })) });
  await action({ type: 'complete-round', gameId: 'bunny-party', restSeconds: 0 });
  await openRound(2, 'bunny-run', 2);
  await action({ type: 'score', gameId: 'bunny-run', players: roundTwoScores, teams: TEAMS.map((team,i) => ({ name: team.name, rawScore: [900,1100,1300,1500,1700,1900,2100,2100][i] })) });
  await browser.waitFor('document.querySelector("#scoreboardEventName")?.textContent === "SRC 计分板演示赛"', 'scoreboard receives the active event');
  const scores = () => browser.evaluate('[...document.querySelectorAll("#scoreboardRows .scoreboard-score")].map(node => node.textContent.replace(/[,，\\s]/g,""))');
  const ranks = () => browser.evaluate('[...document.querySelectorAll("#scoreboardRows .scoreboard-rank")].map(node => node.textContent.trim())');
  const select = async view => {
    await browser.evaluate(`document.querySelector('[data-score-view="${view}"]').click()`);
    await browser.waitFor(`document.querySelector('[data-score-view="${view}"]').getAttribute('aria-pressed') === 'true'`, view + ' is selected');
  };
  await browser.waitFor('document.querySelector("#scoreboardRows .scoreboard-score")?.textContent.replace(/[,，\\s]/g,"") === "4200"', 'real current-round scores');
  check((await scores())[0] === '4200', 'round uses independent team points with the 2x multiplier');
  check((await ranks()).slice(0,2).join(',') === '1,1', 'round preserves tied first places');
  check(await browser.evaluate('document.querySelectorAll("#scoreboardRows .scoreboard-row").length === 8'), 'round shows all eight teams');
  const connectionCount = (await browser.api('/health')).sseClients;
  await browser.screenshot(path.join(artifacts, 'obs-scoreboard-round.png'));

  await select('teams'); await browser.waitFor('document.querySelector("#scoreboardRows .scoreboard-score")?.textContent.replace(/[,，\\s]/g,"") === "7500"', 'team total scores');
  check((await scores())[0] === '7500', 'team view sums authoritative team points across rounds');
  check((await ranks()).slice(0,2).join(',') === '1,1', 'team totals preserve tied first places');
  await browser.screenshot(path.join(artifacts, 'obs-scoreboard-teams.png'));
  await select('top10'); await browser.waitFor('document.querySelectorAll("#scoreboardRows .scoreboard-row").length === 10', 'top ten rows');
  check((await scores())[0] === '465', 'personal total stays raw rather than inheriting team multipliers');
  check((await ranks()).slice(0,2).join(',') === '1,1', 'personal top ten preserves ties');
  check(await browser.evaluate('document.querySelectorAll("#scoreboardRows .scoreboard-row").length === 10'), 'personal view contains at most ten players');
  check((await browser.api('/health')).sseClients === connectionCount, 'switching score tabs reuses the existing SSE connection');
  await browser.screenshot(path.join(artifacts, 'obs-scoreboard-top10.png'));
  check(pngAlpha(path.join(artifacts, 'obs-scoreboard-top10.png'), 960, 540) === 0, 'center of the 1080p source remains transparent');
  check(await browser.evaluate('getComputedStyle(document.body).backgroundColor === "rgba(0, 0, 0, 0)"'), 'page background is transparent');
  check(await browser.evaluate('(() => { const r=document.querySelector("#scoreboardPanel").getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=1920&&r.bottom<=1080;})()'), 'top-ten panel fits within the 1080p canvas');
  await browser.evaluate('dispatchEvent(new KeyboardEvent("keydown",{key:"1",bubbles:true}))');
  await browser.waitFor('document.querySelector("#scoreboardStage").dataset.view === "round"', 'keyboard shortcut');
  check(new URL(await browser.evaluate('location.href')).searchParams.get('view') === 'round', 'interactive view selection is reflected in the source URL');

  await action({ type: 'pause', pauseId: 'scoreboard-pause', reason: '计分板暂停验证' });
  await browser.waitFor('document.querySelector("#scoreboardStage")?.classList.contains("is-paused")', 'pause indicator');
  check((await scores())[0] === '4200', 'pausing retains the received score snapshot');
  await action({ type: 'resume', pauseId: 'scoreboard-pause' });
  await browser.waitFor('!document.querySelector("#scoreboardStage")?.classList.contains("is-paused")', 'resume indicator');

  await action({ type: 'complete-round', gameId: 'bunny-run', restSeconds: 0 });
  await openRound(3, 'cave-quest', 3);
  await action({ type: 'score', gameId: 'cave-quest', players: roster.map(p => ({ id:p.id, score:99999 })), teams: TEAMS.map(t => ({ name:t.name, rawScore:99999 })) });
  await browser.waitFor('!document.querySelector("#scoreboardRows")?.textContent.includes("4200")', 'hidden game replaces previous round');
  check((await scores()).every(value => !/\d/.test(value)), 'uncompleted exploration round does not publish numeric scores');
  check(await browser.evaluate('!document.querySelector("#scoreboardRows").textContent.includes("99999")'), 'hidden raw points are not exposed');
  await select('teams'); await browser.waitFor('document.querySelector("#scoreboardRows .scoreboard-score")?.textContent.replace(/[,，\\s]/g,"") === "7500"', 'hidden round excluded from totals');
  check((await scores())[0] === '7500', 'unpublished exploration scores are excluded from team totals');
  await select('top10'); check((await scores())[0] === '465', 'unpublished exploration scores are excluded from personal totals');

  const next = await create('SRC 后续赛'); await browser.api(`/admin/events/${next.id}/activate`, {});
  await browser.waitFor('document.querySelector("#scoreboardEventName")?.textContent === "SRC 后续赛"', 'follow active event');
  check(!(await scores()).includes('465') && !(await scores()).includes('7500'), 'changing main event removes the previous event scores');
  await browser.navigate(`/obs/scoreboard?event=${event.id}&view=teams&controls=0`);
  await browser.waitFor('document.querySelector("#scoreboardEventName")?.textContent === "SRC 计分板演示赛"', 'fixed event source');
  await browser.api(`/admin/events/${next.id}/activate`, {}); await browser.delay(150);
  check((await scores())[0] === '7500', 'fixed event selection stays isolated from the main-event switch');
  check(await browser.evaluate('[...document.querySelectorAll("[data-score-view]")].every(node => !node.getClientRects().length)'), 'controls=0 hides view labels for a clean broadcast source');
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name:'prefers-reduced-motion', value:'reduce' }] });
  check(await browser.evaluate('document.getAnimations().filter(a=>a.playState==="running").every(a=>a.effect.getComputedTiming().duration<=1)'), 'reduced-motion preference stops nonessential row animations');
  await browser.api(`/admin/events/${event.id}`, { confirmName:event.name, confirmInProgress:true }, 'DELETE');
  await browser.waitFor('document.querySelector("#scoreboardConnection")?.textContent.includes("暂不可用")', 'fixed deleted event clears');
  check(await browser.evaluate('document.querySelectorAll("#scoreboardRows .scoreboard-row").length === 0'), 'deleted fixed event clears its last score rows');

  await browser.send('Emulation.setDeviceMetricsOverride', { width:1440, height:1100, deviceScaleFactor:1, mobile:false });
  await browser.navigate('/obs/scoreboard/setup');
  await browser.waitFor('document.querySelector("#boardSourceUrl")?.value.includes("/obs/scoreboard?") && document.querySelector("#boardPreview")?.contentDocument?.querySelector("#scoreboardPanel")', 'scoreboard setup and preview');
  for (const view of ['round','teams','top10']) {
    await browser.evaluate(`document.querySelector('[data-board-view="${view}"]').click()`);
    await browser.waitFor(`new URL(document.querySelector('#boardSourceUrl').value).searchParams.get('view') === '${view}' && document.querySelector('#boardPreview')?.contentDocument?.querySelector('#scoreboardStage')?.dataset.view === '${view}'`, 'setup selects ' + view);
  }
  check(await browser.evaluate('document.querySelector("#boardOpen").href === document.querySelector("#boardSourceUrl").value'), 'setup preview link uses the generated source address');
  await browser.evaluate(`Object.defineProperty(navigator,'clipboard',{configurable:true,value:{async writeText(){throw Error('test fallback');}}});document.querySelector('#boardCopy').click()`);
  await browser.waitFor('document.querySelector("#boardCopyStatus")?.textContent.includes("Ctrl+C")', 'manual source copy fallback');
  check(await browser.evaluate('document.activeElement === document.querySelector("#boardSourceUrl") && document.activeElement.selectionEnd === document.activeElement.value.length'), 'setup copy fallback selects the complete source address');
  await browser.evaluate('document.activeElement.blur()');
  check(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'desktop scoreboard setup has no horizontal overflow');
  await browser.screenshot(path.join(artifacts,'obs-scoreboard-setup-desktop.png'),true);
  await browser.send('Emulation.setDeviceMetricsOverride', { width:390, height:844, deviceScaleFactor:1, mobile:true });
  await browser.delay(150);
  check(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'mobile scoreboard setup has no horizontal overflow');
  await browser.screenshot(path.join(artifacts,'obs-scoreboard-setup-mobile.png'),true);

  check(browser.errors.length === 0, 'no browser JavaScript exceptions');
  const report = path.join(artifacts, 'obs-scoreboard-check.json');
  fs.writeFileSync(report, JSON.stringify({ ok:true, checks:checks.length, results:checks, verifiedAt:new Date().toISOString() },null,2)+'\n');
  console.log(JSON.stringify({ ok:true, checks:checks.length, report }));
} catch (error) {
  fs.writeFileSync(path.join(artifacts, 'obs-scoreboard-check.json'),JSON.stringify({ok:false,checks:checks.length,results:checks,error:error.message,browserErrors:browser.errors},null,2)+'\n');
  throw error;
} finally { await browser.close(); }
