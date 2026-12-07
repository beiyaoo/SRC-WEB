import fs from 'node:fs';
import path from 'node:path';
import { openObsBrowser } from './obs-browser-harness.mjs';
const root = path.resolve(import.meta.dirname, '..');
const assets = path.join(root,'public/assets/obs');
const browser = await openObsBrowser();
try {
  await browser.send('Emulation.setDeviceMetricsOverride',{width:1684,height:1010,deviceScaleFactor:1,mobile:false});
  await browser.send('Page.navigate',{url:'about:blank'});
  const tiles = [['round','本局队伍积分'],['teams','队伍总积分'],['top10','个人积分前十']].map(([view,label]) => {
    const data = fs.readFileSync(path.join(root,'..','.runtime','reports','live',`obs-scoreboard-${view}.png`)).toString('base64');
    return `<figure><figcaption>${label}</figcaption><div class="window"><img src="data:image/png;base64,${data}" alt="${label}演示"></div></figure>`;
  }).join('');
  const frame = (await browser.send('Page.getFrameTree')).frameTree.frame.id;
  await browser.send('Page.setDocumentContent',{frameId:frame,html:`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;background:#071c18;color:#eff7e9;font-family:'Microsoft YaHei',sans-serif;padding:38px}h1{font-size:29px;margin:0 0 12px}p{font-size:14px;color:#bdd9c4;margin:0 0 28px}.tiles{display:grid;grid-template-columns:repeat(3,520px);gap:24px}figure{margin:0}figcaption{font-size:15px;color:#c7edab;margin-bottom:13px}.window{position:relative;height:804px;overflow:hidden;background-color:#12291f;background-image:conic-gradient(#1c3527 25%,transparent 0 50%,#1c3527 0 75%,transparent 0);background-size:24px 24px;border-radius:8px}img{position:absolute;width:1574.4px;height:885.6px;left:-1013px;top:-29px;max-width:none}</style></head><body><h1>SRC LIVE · 三视图实时计分板</h1><p>本局队伍 / 队伍总分 / 个人前十 · OBS 交互窗口或数字键 1 / 2 / 3 切换 · 以下为独立演示赛事数据</p><div class="tiles">${tiles}</div></body></html>`});
  await browser.waitFor('[...document.images].every(image=>image.complete&&image.naturalWidth>0)','scoreboard preview images');
  const output=path.join(assets,'scoreboard-preview.png');await browser.screenshot(output,true);
  console.log(JSON.stringify({ok:true,output}));
} finally {await browser.close();}
