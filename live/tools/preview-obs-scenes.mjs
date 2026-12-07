import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { openObsBrowser } from './obs-browser-harness.mjs';

const root = path.resolve(import.meta.dirname, '..');
const assets = path.join(root, 'public/assets/obs');
const artifacts = path.join(root, '..', '.runtime', 'reports', 'live');
fs.mkdirSync(assets, { recursive: true });
fs.mkdirSync(artifacts, { recursive: true });
const scenes = { starting: 'src-starting.png', live: 'src-live-overlay.png', break: 'src-break.png', ending: 'src-ending.png' };
const results = [];
const browser = await openObsBrowser();
try {
  for (const [scene, filename] of Object.entries(scenes)) {
    await browser.navigate(`/obs/scenes?scene=${scene}&still=1`);
    await browser.waitFor('document.documentElement.dataset.ready === "true"', `${scene} assets ready`);
    assert.ok(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight'), `${scene} fits 1080p`);
    await browser.screenshot(path.join(assets, filename));
    results.push({ scene, file: path.join(assets, filename) });
  }
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
  await browser.navigate('/obs/studio');
  await browser.waitFor('document.querySelector("#studioScenePreview")?.contentDocument?.documentElement.dataset.ready === "true"', 'studio scene preview ready');
  assert.ok(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'desktop studio fits viewport');
  await browser.screenshot(path.join(artifacts, 'obs-studio-desktop.png'), true);
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await browser.delay(180);
  assert.ok(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'mobile studio fits viewport');
  await browser.screenshot(path.join(artifacts, 'obs-studio-mobile.png'), true);
  assert.equal(browser.errors.length, 0, 'no browser JavaScript exceptions');
  console.log(JSON.stringify({ ok: true, scenes: results, desktop: path.join(artifacts, 'obs-studio-desktop.png'), mobile: path.join(artifacts, 'obs-studio-mobile.png') }, null, 2));
} finally { await browser.close(); }
