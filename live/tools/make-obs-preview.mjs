import fs from 'node:fs';
import path from 'node:path';
import { openObsBrowser } from './obs-browser-harness.mjs';
import { BROADCAST_SCENES } from '../public/obs-collection.js';
const assets = path.resolve(import.meta.dirname, '../public/assets/obs');
const names = { starting: 'src-starting.png', live: 'src-live-overlay.png', break: 'src-break.png', ending: 'src-ending.png' };
const browser = await openObsBrowser();
try {
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1120, deviceScaleFactor: 1, mobile: false });
  await browser.send('Page.navigate', { url: 'about:blank' });
  const tiles = BROADCAST_SCENES.map(scene => `<figure><figcaption>${scene.name}</figcaption><div><img src="data:image/png;base64,${fs.readFileSync(path.join(assets, names[scene.id])).toString('base64')}" alt="${scene.name}"></div></figure>`).join('');
  const frame = (await browser.send('Page.getFrameTree')).frameTree.frame.id;
  await browser.send('Page.setDocumentContent', { frameId: frame, html: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;background:#071e1b;color:#e3f4e8;font-family:'Microsoft YaHei',sans-serif;padding:36px}h1{margin:0 0 10px;font-size:28px}p{margin:0 0 22px;color:#bded9a;font-size:13px}.tiles{display:grid;grid-template-columns:1fr 1fr;gap:22px}figure{margin:0}figcaption{font-size:14px;margin-bottom:9px}figure>div{background-color:#18251e;background-image:conic-gradient(#23352a 25%,transparent 0 50%,#23352a 0 75%,transparent 0);background-size:24px 24px;border:1px solid #324c36;border-radius:8px;overflow:hidden}img{display:block;width:100%;aspect-ratio:16/9}</style></head><body><h1>SRC LIVE · 简洁直播场景包 / 60 FPS</h1><p>1920 × 1080 / 四套动态浏览器场景 / 透明游戏叠加层 / 官方 Logo 品牌转场</p><div class="tiles">${tiles}</div></body></html>` });
  await browser.waitFor('[...document.images].every(image => image.complete && image.naturalWidth > 0)', 'contact sheet images');
  const output = path.join(assets, 'SRC-OBS-preview.png'); await browser.screenshot(output, true);
  console.log(JSON.stringify({ ok: true, output }));
} finally { await browser.close(); }
