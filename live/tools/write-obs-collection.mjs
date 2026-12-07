import fs from 'node:fs';
import path from 'node:path';
import { buildSceneCollection, BROADCAST_SCENES } from '../public/obs-collection.js';

const origin = process.argv[2] || 'https://live.mcsrc.cn';
const collection = buildSceneCollection(origin);
const directory = path.resolve(import.meta.dirname, '../public/assets/obs');
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(directory, 'src-obs-scenes.json'), JSON.stringify(collection, null, 2) + '\n');
fs.writeFileSync(path.join(directory, 'browser-sources.json'), JSON.stringify({
  width: 1920, height: 1080, fps: 60, studio: new URL('/obs/studio', origin).href,
  note: '将地址添加为 OBS 浏览器源；比赛直播画面置于游戏捕获上方。网址不同时从自己的 Live 工具页重新导出场景集合。',
  scenes: BROADCAST_SCENES.map(scene => ({ ...scene, url: new URL('/obs/scenes?scene=' + scene.id, origin).href })),
  scoreboardSetup: new URL('/obs/scoreboard/setup', origin).href,
  scoreboards: ['round','teams','top10'].map(view => ({ view, url: new URL('/obs/scoreboard?view=' + view, origin).href })),
  stinger: { file: 'src-pixel-stinger.webm', transitionPointMs: 1000 },
}, null, 2) + '\n');
console.log(JSON.stringify({ ok: true, directory, origin: new URL(origin).origin }));
