import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { openObsBrowser } from './obs-browser-harness.mjs';
import { BROADCAST_SCENES, buildSceneCollection } from '../public/obs-collection.js';
import { TEAMS } from '../public/catalog.js';

const root = path.resolve(import.meta.dirname, '..');
const art = path.join(root, '..', '.runtime', 'reports', 'live');
const assets = path.join(root, 'public/assets/obs');
fs.mkdirSync(assets, { recursive: true }); fs.mkdirSync(art, { recursive: true });
const checks = [];
let motionProbe = null;
const check = (value, label) => { assert.ok(value, label); checks.push(label); };
function alphaAt(file, x, y) {
  const png = fs.readFileSync(file), width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  assert.equal(width, 1920); assert.equal(height, 1080);
  const type = png[25], channels = type === 6 ? 4 : type === 2 ? 3 : 0;
  assert.ok(channels, 'PNG uses RGB or RGBA');
  const chunks = [];
  for (let at = 8; at < png.length;) { const size = png.readUInt32BE(at); if (png.toString('ascii', at + 4, at + 8) === 'IDAT') chunks.push(png.subarray(at + 8, at + 8 + size)); at += size + 12; }
  const raw = inflateSync(Buffer.concat(chunks)), stride = width * channels;
  let previous = Buffer.alloc(stride);
  const paeth = (a, b, c) => { const p = a + b - c, da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c); return da <= db && da <= dc ? a : db <= dc ? b : c; };
  for (let row = 0; row <= y; row++) {
    const at = row * (stride + 1), filter = raw[at], current = Buffer.alloc(stride);
    for (let col = 0; col < stride; col++) {
      const left = col >= channels ? current[col - channels] : 0, up = previous[col], upperLeft = col >= channels ? previous[col - channels] : 0;
      const extra = [0, left, up, Math.floor((left + up) / 2), paeth(left, up, upperLeft)][filter];
      assert.notEqual(extra, undefined, 'valid PNG filter'); current[col] = (raw[at + 1 + col] + extra) & 255;
    }
    previous = current;
  }
  return channels === 4 ? previous[x * 4 + 3] : 255;
}

const browser = await openObsBrowser();
try {
  const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  check(hash(path.join(root, 'public/assets/src-main-logo.png')) === hash(path.join(root, '../main/public/assets/src-main-logo.png')), 'broadcast uses the unmodified official website logo');
  check(hash(path.join(assets, 'src-official-forest.jpg')) === hash(path.join(root, '../main/public/assets/background.jpg')), 'broadcast reuses the actual official website forest background');
  for (const route of ['/obs/studio', '/obs/scenes', '/obs/transition']) {
    const response = await fetch(browser.origin + route); check(response.status === 200, route + ' serves successfully');
    if (route !== '/obs/studio') check(response.headers.get('x-frame-options') === 'SAMEORIGIN', route + ' supports the same-origin preview');
  }
  // A new Live database includes an announcement; remove only this test server's seed.
  const initial = await browser.api('/events');
  for (const event of initial.events) await browser.api(`/admin/events/${event.id}`, { confirmName: event.name }, 'DELETE');
  await browser.navigate('/obs/scenes?scene=starting');
  await browser.waitFor('document.querySelector("#sceneConnection")?.textContent.includes("等待赛事")', 'empty event waiting');
  check(await browser.evaluate('document.querySelector("#sceneClock").textContent === "等待赛事"'), 'empty scene has no invented countdown');
  const roster = Array.from({ length: 24 }, (_, index) => ({ name: `ScenePlayer${index}`, team: TEAMS[Math.floor(index / 3)].name, avatar: 'black' }));
  const event = (await browser.api('/admin/events', { name: 'SRC 场景实时验证', teamSize: 3, scheduledAt: new Date(Date.now() + 120000).toISOString() }, 'POST', 201)).event;
  await browser.api(`/admin/events/${event.id}/import`, { players: roster });
  await browser.api(`/admin/events/${event.id}/publish`, {}); await browser.api(`/admin/events/${event.id}/activate`, {});
  await browser.waitFor('document.querySelector("#sceneEventName")?.textContent === "SRC 场景实时验证"', 'empty scene automatically picks up a published league');
  check(await browser.evaluate('/^\\d\\d:\\d\\d:\\d\\d:\\d\\d$/.test(document.querySelector("#sceneClock").textContent)'), 'starting scene uses the real scheduled countdown');
  check(await browser.evaluate('document.querySelector("#sceneClock").scrollWidth <= document.querySelector("#sceneClock").clientWidth'), 'scheduled countdown fits its official-style card');
  await browser.api(`/admin/events/${event.id}/tournament`, { type: 'open-vote', durationSeconds: 30 });
  await browser.waitFor('document.querySelector("#scenePhase")?.textContent === "游戏投票"', 'vote timer update');
  await browser.api(`/admin/events/${event.id}/tournament`, { type: 'pause', pauseId: 'scene-check', reason: '裁判暂停' });
  await browser.waitFor('document.querySelector("#sceneCanvas")?.classList.contains("is-paused")', 'pause reflected');
  const paused = await browser.evaluate('document.querySelector("#sceneClock").textContent'); await browser.delay(1100);
  check(await browser.evaluate('document.querySelector("#sceneClock").textContent') === paused, 'scene countdown freezes during pause');
  await browser.api(`/admin/events/${event.id}/tournament`, { type: 'resume', pauseId: 'scene-check' });
  await browser.waitFor('!document.querySelector("#sceneCanvas")?.classList.contains("is-paused")', 'resume reflected');
  checks.push('public SSE delivers countdown pause and resume without scene controls writing data');

  const filenames = { starting: 'src-starting.png', live: 'src-live-overlay.png', break: 'src-break.png', ending: 'src-ending.png' };
  for (const scene of BROADCAST_SCENES) {
    await browser.navigate(`/obs/scenes?scene=${scene.id}&still=1`);
    await browser.waitFor('document.documentElement.dataset.ready === "true"', 'scene ready for export');
    check(await browser.evaluate(`document.querySelector('#sceneCanvas').dataset.scene === ${JSON.stringify(scene.id)}`), scene.id + ' layout selected');
    if (scene.id !== 'live') {
      const panel = scene.id === 'ending' ? 'endingResult' : 'sceneInfo';
      check(await browser.evaluate(`(() => { const node=document.getElementById(${JSON.stringify(panel)}),style=getComputedStyle(node); return style.backgroundColor==='rgba(0, 0, 0, 0)' && style.backgroundImage==='none' && style.borderTopWidth==='0px' && style.boxShadow==='none' && getComputedStyle(node,'::before').content==='none' && getComputedStyle(node,'::after').content==='none'; })()`), scene.id + ' shows floating information without a card or corner frame');
      if (scene.id === 'ending') {
        check(await browser.evaluate(`(() => { const node=document.querySelector('#endingResult');node.classList.add('has-winner');const style=getComputedStyle(node);const clear=style.backgroundColor==='rgba(0, 0, 0, 0)'&&style.backgroundImage==='none';node.classList.remove('has-winner');return clear; })()`), 'champion state does not restore the removed card');
      }
    }
    check(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight'), scene.id + ' fits the 1080p canvas');
    const file = path.join(assets, filenames[scene.id]); await browser.screenshot(file);
    check(alphaAt(file, 960, 540) === (scene.id === 'live' ? 0 : 255), scene.id + ' has the correct opaque/transparent center');
  }
  await browser.navigate(`/obs/scenes?scene=live&event=${event.id}&camera=1`);
  await browser.waitFor('document.querySelector("#liveEventName")?.textContent === "SRC 场景实时验证"', 'live HUD');
  check(await browser.evaluate('!document.querySelector("#cameraFrame").hidden'), 'optional camera border can be enabled');
  await browser.screenshot(path.join(art, 'obs-scene-live-realtime.png'));

  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
  await browser.navigate('/obs/studio');
  await browser.waitFor('document.querySelector("#studioSceneUrl")?.value.includes("/obs/scenes")', 'studio generated URL');
  await browser.waitFor('document.querySelector("#studioScenePreview")?.contentDocument?.querySelector("#sceneCanvas")', 'scene iframe loads');
  await browser.evaluate('document.querySelector("[data-scene=live]").click()');
  await browser.waitFor('document.querySelector("#studioScenePreview")?.contentDocument?.querySelector("#sceneCanvas")?.dataset.scene === "live"', 'studio scene picker updates the browser preview');
  check(await browser.evaluate('new URL(document.querySelector("#studioSceneUrl").value).searchParams.get("scene") === "live"'), 'studio picker generates the corresponding scene URL');
  await browser.waitFor('document.querySelector("#studioTransitionPreview")?.contentWindow?.srcTransition', 'transition preview API');
  const alpha = await browser.evaluate(`(async () => {
    const view = document.querySelector('#studioTransitionPreview').contentWindow;
    await view.srcTransition.ready;
    const result = [];
    for (const ms of [0, 1000, 1999]) {
      view.srcTransition.draw(ms);
      const pixels = view.document.querySelector('canvas').getContext('2d').getImageData(0,0,1920,1080).data;
      let min=255,max=0;
      for(let i=3;i<pixels.length;i+=4){min=Math.min(min,pixels[i]);max=Math.max(max,pixels[i]);}
      result.push({ms,min,max});
    }
    view.srcTransition.draw(1000);
    return result;
  })()`);
  check(alpha[0].max === 0 && alpha[2].max === 0, 'transition starts and ends completely transparent');
  check(alpha[1].min === 255, 'transition fully covers every pixel at the 1000ms cut point');
  motionProbe = await browser.evaluate(`(async () => {
    const view = document.querySelector('#studioTransitionPreview').contentWindow;
    const drawTimes = [];
    for (let frame = 12; frame < 108; frame += 6) {
      const start = performance.now(); view.srcTransition.draw(frame * 1000 / 60); drawTimes.push(performance.now() - start);
    }
    view.srcTransition.draw(1000);
    const intervals = await new Promise(resolve => {
      const values = []; let previous;
      const sample = time => { if (previous !== undefined) values.push(time - previous); previous = time; values.length < 60 ? requestAnimationFrame(sample) : resolve(values); };
      requestAnimationFrame(sample);
    });
    const percentile = (values, fraction) => [...values].sort((a,b) => a-b)[Math.min(values.length-1, Math.floor(values.length*fraction))];
    return { rafSamples: intervals.length, medianRafIntervalMs: percentile(intervals,.5), p95RafIntervalMs: percentile(intervals,.95), medianDrawCallMs: percentile(drawTimes,.5), p95DrawCallMs: percentile(drawTimes,.95), note: 'Hidden Edge diagnostic only; not an OBS performance guarantee.' };
  })()`);
  await browser.evaluate(`Object.defineProperty(navigator,'clipboard',{configurable:true,value:{async writeText(){throw Error('test fallback');}}});document.querySelector('#studioCopyUrl').click()`);
  await browser.waitFor('document.querySelector("#studioCopyStatus")?.textContent.includes("Ctrl+C")', 'studio manual copy fallback');
  check(await browser.evaluate('document.activeElement === document.querySelector("#studioSceneUrl") && document.activeElement.selectionEnd === document.activeElement.value.length'), 'copy fallback selects the complete scene address');
  await browser.evaluate('document.activeElement.blur();document.querySelector("[data-scene=starting]").click()');
  await browser.waitFor('document.querySelector("#studioScenePreview")?.contentDocument?.querySelector("#sceneCanvas")?.dataset.scene === "starting"', 'restore starting preview');
  check(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'desktop studio has no horizontal overflow');
  await browser.screenshot(path.join(art, 'obs-studio-desktop.png'), true);
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await browser.delay(150);
  check(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'mobile studio has no horizontal overflow');
  await browser.screenshot(path.join(art, 'obs-studio-mobile.png'), true);

  // A clean contact sheet is a deliverable preview; static exports contain no test league data.
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1040, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: 'about:blank' });
  await browser.waitFor('location.href === "about:blank" && document.readyState === "complete"', 'clean contact sheet document');
  const tiles = BROADCAST_SCENES.map(scene => {
    const data = fs.readFileSync(path.join(assets, filenames[scene.id])).toString('base64');
    return `<figure><figcaption>${scene.name}</figcaption><div><img src="data:image/png;base64,${data}" alt="${scene.name}"></div></figure>`;
  }).join('');
  await browser.send('Page.setDocumentContent', { frameId: (await browser.send('Page.getFrameTree')).frameTree.frame.id,
    html: `<!doctype html><html><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;background:#071e1b;color:#e3f4e8;font-family:'Microsoft YaHei',sans-serif;padding:36px}h1{margin:0 0 10px;font-size:28px}p{margin:0 0 22px;color:#bded9a;font-size:13px}.tiles{display:grid;grid-template-columns:1fr 1fr;gap:22px}figure{margin:0}figcaption{font-size:14px;margin-bottom:9px}figure>div{background-color:#18251e;background-image:conic-gradient(#23352a 25%,transparent 0 50%,#23352a 0 75%,transparent 0);background-size:24px 24px;border:1px solid #324c36;border-radius:8px;overflow:hidden}img{display:block;width:100%;aspect-ratio:16/9}</style></head><body><h1>SRC LIVE · 简洁直播场景包 / 60 FPS</h1><p>1920 × 1080 / 四套动态浏览器场景 / 透明游戏叠加层 / 官方 Logo 品牌转场</p><div class="tiles">${tiles}</div></body></html>` });
  await browser.waitFor('[...document.images].every(image => image.complete && image.naturalWidth > 0)', 'contact sheet assets');
  await browser.screenshot(path.join(assets, 'SRC-OBS-preview.png'), true);
  fs.writeFileSync(path.join(assets, 'src-obs-scenes.json'), JSON.stringify(buildSceneCollection('https://live.mcsrc.cn'), null, 2) + '\n');
  check(browser.errors.length === 0, 'no JavaScript exceptions');
  fs.writeFileSync(path.join(art, 'obs-scenes-check.json'), JSON.stringify({ ok: true, checks: checks.length, results: checks, motionProbe, verifiedAt: new Date().toISOString() }, null, 2) + '\n');
  console.log(JSON.stringify({ ok: true, checks: checks.length, preview: path.join(assets, 'SRC-OBS-preview.png') }));
} catch (error) {
  fs.writeFileSync(path.join(art, 'obs-scenes-check.json'), JSON.stringify({ ok: false, checks: checks.length, results: checks, error: error.message, browserErrors: browser.errors }, null, 2) + '\n');
  throw error;
} finally { await browser.close(); }
