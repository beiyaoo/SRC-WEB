import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';

// Brand graphics are rendered locally. Encoder tools and intermediate frames are not deliverables.
const root = path.resolve(import.meta.dirname, '..');
const publicDir = path.join(root, 'public');
const output = path.join(publicDir, 'assets', 'obs');
const artifacts = path.join(root, '..', '.runtime', 'reports', 'live');
fs.mkdirSync(output, { recursive: true });
fs.mkdirSync(artifacts, { recursive: true });
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'src-stinger-render-'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let browser, ws, serial = 0;
const pending = new Map();
const fps = 60, durationMs = 2000, frameCount = fps * durationMs / 1000, width = 1920, height = 1080;
const transitionPointMs = 1000, fullCoverRangeMs = [900, 1100];
const transitionFrame = transitionPointMs * fps / 1000;
const fullCoverFrames = fullCoverRangeMs.map(time => time * fps / 1000);
const alphaCheckFrames = [0, fullCoverFrames[0], transitionFrame, fullCoverFrames[1], frameCount - 1];

function findEncoder() {
  if (process.env.SRC_FFMPEG) return process.env.SRC_FFMPEG;
  const tools = path.join(root, '..', '.runtime', 'obs-render-tools', 'ffmpeg');
  if (fs.existsSync(tools)) {
    for (const name of fs.readdirSync(tools)) {
      const binary = path.join(tools, name, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
      if (fs.existsSync(binary)) return binary;
    }
  }
  return 'ffmpeg';
}
const ffmpeg = findEncoder();
const ffprobe = path.dirname(ffmpeg) === '.' ? 'ffprobe' : path.join(path.dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
const run = (binary, args, options = {}) => execFileSync(binary, args, { windowsHide: true, maxBuffer: 24 * 1024 * 1024, ...options });
const encoderVersion = run(ffmpeg, ['-version'], { encoding: 'utf8' }).split(/\r?\n/)[0];
const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
  catch { return res.writeHead(400).end(); }
  if (pathname === '/') pathname = '/obs-transition.html';
  const target = path.resolve(publicDir, '.' + pathname);
  if (!target.startsWith(publicDir + path.sep) || !['.html', '.js', '.png', '.ttf', '.otf'].includes(path.extname(target))) return res.writeHead(404).end();
  try {
    const data = fs.readFileSync(target);
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.ttf': 'font/ttf', '.otf': 'font/otf' };
    res.writeHead(200, { 'Content-Type': mime[path.extname(target)], 'Cache-Control': 'no-store' }); res.end(data);
  } catch { res.writeHead(404).end(); }
});
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => { pending.delete(id); reject(Error('Browser command timed out: ' + method)); }, 15000);
    pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
function alphaStats(buffer) {
  let min = 255, max = 0, opaque = 0, transparent = 0;
  for (const value of buffer) { min = Math.min(min, value); max = Math.max(max, value); if (value === 255) opaque++; if (value === 0) transparent++; }
  return { min, max, opaque, transparent, pixels: buffer.length };
}
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
try {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const executable = [process.env.SRC_OBS_BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome',
  ].find(value => value && fs.existsSync(value));
  assert.ok(executable, 'Edge/Chromium is required, or set SRC_OBS_BROWSER');
  const profile = path.join(temp, 'browser'); fs.mkdirSync(profile);
  browser = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-background-networking', '--remote-debugging-port=0', '--remote-allow-origins=http://localhost', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await delay(100);
  assert.ok(fs.existsSync(portFile), 'Browser did not start');
  const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data), item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id); clearTimeout(item.timer);
    message.error ? item.reject(Error(JSON.stringify(message.error))) : item.resolve(message.result);
  });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: origin + '/obs-transition.html?autoplay=0' });
  for (let i = 0; i < 80 && !await evaluate('!!window.srcTransition'); i++) await delay(100);
  await evaluate('window.srcTransition.ready');
  assert.equal(await evaluate('window.srcTransition.frameRate'), fps);
  const sourceAlpha = {}, frameHashes = [], motionSamples = [];
  let diagonalValidation;
  for (let frame = 0; frame < frameCount; frame++) {
    const time = frame * 1000 / fps;
    const encoded = await evaluate(`(() => { window.srcTransition.draw(${time}); return document.querySelector('canvas').toDataURL('image/png').split(',')[1]; })()`);
    const frameBytes = Buffer.from(encoded, 'base64');
    fs.writeFileSync(path.join(temp, `frame-${String(frame).padStart(3, '0')}.png`), frameBytes);
    frameHashes.push(createHash('sha256').update(frameBytes).digest('hex'));
    motionSamples.push(await evaluate(`window.srcTransition.motionState(${time})`));
    if (alphaCheckFrames.includes(frame)) {
      sourceAlpha[frame] = await evaluate(`(() => { const d=document.querySelector('canvas').getContext('2d').getImageData(0,0,1920,1080).data; let min=255,max=0;for(let i=3;i<d.length;i+=4){min=Math.min(min,d[i]);max=Math.max(max,d[i]);} return {min,max}; })()`);
    }
    if (frame === fps * .45) {
      diagonalValidation = await evaluate(`(() => {const c=document.querySelector('canvas').getContext('2d');return {upper:c.getImageData(900,100,1,1).data[3],lower:c.getImageData(900,980,1,1).data[3]};})()`);
      assert.deepEqual(diagonalValidation, { upper:255, lower:0 }, 'The entering sweep must have a diagonal edge');
    }
  }
  assert.deepEqual(sourceAlpha[0], { min: 0, max: 0 });
  assert.deepEqual(sourceAlpha[frameCount - 1], { min: 0, max: 0 });
  for (const frame of [fullCoverFrames[0], transitionFrame, fullCoverFrames[1]]) assert.deepEqual(sourceAlpha[frame], { min: 255, max: 255 });
  const boundaryDeltas = motionSamples.slice(1).map((sample, i) => sample.boundary - motionSamples[i].boundary);
  const accelerationDeltas = boundaryDeltas.slice(1).map((delta, i) => delta - boundaryDeltas[i]);
  let identicalFrameRun = 1, longestIdenticalFrameRun = 1;
  for (let frame = 1; frame < frameCount; frame++) {
    identicalFrameRun = frameHashes[frame] === frameHashes[frame - 1] ? identicalFrameRun + 1 : 1;
    longestIdenticalFrameRun = Math.max(longestIdenticalFrameRun, identicalFrameRun);
  }
  const sweepSpan = motionSamples[transitionFrame].span;
  const stepRatio = (1000 / fps) / Math.min(fullCoverRangeMs[0], durationMs - 1000 / fps - fullCoverRangeMs[1]);
  const maxDisplacementRatio = Math.max(...boundaryDeltas.map(Math.abs)) / sweepSpan;
  const maxAccelerationRatio = Math.max(...accelerationDeltas.map(Math.abs)) / sweepSpan;
  const motionValidation = {
    uniqueSourceFrames: new Set(frameHashes).size, frames: frameCount,
    longestIdenticalFrameRun, longestIdenticalFrameMs: longestIdenticalFrameRun * 1000 / fps,
    fullCoverFramesAllDifferent: frameHashes.slice(fullCoverFrames[0], fullCoverFrames[1] + 1).every((hash, i) => i === 0 || hash !== frameHashes[fullCoverFrames[0] + i - 1]),
    maxBoundaryDisplacementPxPerFrame: Math.max(...boundaryDeltas.map(Math.abs)),
    maxBoundaryAccelerationPxPerFrameSquared: Math.max(...accelerationDeltas.map(Math.abs)),
    diagonalValidation, sweepSpanPx:sweepSpan,
    maxNormalizedBoundaryDisplacement:maxDisplacementRatio, maxNormalizedBoundaryAcceleration:maxAccelerationRatio,
    easing: 'quintic smootherstep, continuous velocity and acceleration; unwrapped single diagonal sweep without coordinate rounding',
  };
  assert.ok(longestIdenticalFrameRun <= 3, 'No repeated-image freeze longer than 50 ms');
  assert.equal(motionValidation.fullCoverFramesAllDifferent, true, 'Light motion must continue throughout the fully covered cut');
  assert.ok(maxDisplacementRatio <= 1.875 * stepRatio + 1e-8, 'Boundary speed must remain within the theoretical quintic bound');
  assert.ok(maxAccelerationRatio <= 10 / Math.sqrt(3) * stepRatio ** 2 + 1e-8, 'Boundary acceleration must remain within the theoretical quintic bound');
  for (const frame of [fps * .4, transitionFrame, fps * 1.5]) fs.copyFileSync(path.join(temp, `frame-${String(frame).padStart(3, '0')}.png`), path.join(artifacts, `obs-transition-${frame}.png`));
  const video = path.join(output, 'src-pixel-stinger.webm');
  run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(fps), '-i', path.join(temp, 'frame-%03d.png'), '-an', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-lossless', '1', '-auto-alt-ref', '0', '-deadline', 'good', '-cpu-used', '4', '-row-mt', '1', video]);
  const info = JSON.parse(run(ffprobe, ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', video], { encoding: 'utf8' }));
  assert.equal(info.streams.filter(stream => stream.codec_type === 'audio').length, 0);
  assert.equal(info.streams[0].codec_name, 'vp9'); assert.equal(info.streams[0].width, width); assert.equal(info.streams[0].height, height);
  assert.equal(info.streams[0].tags.alpha_mode, '1');
  assert.equal(info.streams[0].r_frame_rate, `${fps}/1`);
  assert.equal(Number(info.streams[0].nb_read_frames), frameCount);
  assert.equal(Number(info.format.duration), 2);
  // Force libvpx decoding: FFmpeg's native VP9 decoder may intentionally omit the alpha plane.
  const selectFrames = [0, transitionFrame, frameCount - 1].map(frame => `eq(n\\,${frame})`).join('+');
  const decoded = run(ffmpeg, ['-v', 'error', '-c:v', 'libvpx-vp9', '-i', video, '-vf', `select=${selectFrames},alphaextract`, '-fps_mode', 'passthrough', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1']);
  const pixels = width * height;
  assert.equal(decoded.length, pixels * 3);
  const decodedAlpha = {
    start: alphaStats(decoded.subarray(0, pixels)),
    transitionPoint: alphaStats(decoded.subarray(pixels, pixels * 2)),
    end: alphaStats(decoded.subarray(pixels * 2)),
  };
  assert.equal(decodedAlpha.start.max, 0); assert.equal(decodedAlpha.end.max, 0);
  assert.equal(decodedAlpha.transitionPoint.min, 255);
  const preview = path.join(output, 'src-pixel-stinger-preview.mp4');
  run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(fps), '-i', path.join(temp, 'frame-%03d.png'), '-f', 'lavfi', '-i', `color=c=0x20382c:s=1920x1080:r=${fps}:d=2`, '-filter_complex', "[1:v]drawbox=x=0:y=0:w=iw:h=ih:color=0x24384b:t=fill:enable='gte(t,1)'[background];[background][0:v]overlay=format=auto,scale=960:540,format=yuv420p[out]", '-map', '[out]', '-an', '-c:v', 'libx264', '-crf', '21', '-preset', 'fast', '-movflags', '+faststart', '-t', '2', preview]);
  const previewInfo = JSON.parse(run(ffprobe, ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', preview], { encoding: 'utf8' }));
  assert.equal(previewInfo.streams[0].r_frame_rate, `${fps}/1`);
  assert.equal(Number(previewInfo.streams[0].nb_read_frames), frameCount);
  assert.equal(Number(previewInfo.streams[0].duration), durationMs / 1000);
  const decodedFrameHashes = run(ffmpeg, ['-v', 'error', '-c:v', 'libvpx-vp9', '-i', video, '-f', 'framemd5', 'pipe:1'], { encoding: 'utf8' }).split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => line.split(',').at(-1).trim());
  assert.equal(decodedFrameHashes.length, frameCount);
  // Near a quintic endpoint a diagonal triangle can fall below 8-bit alpha precision.
  // These independently rendered samples may be empty; no visible frame may be duplicated.
  const emptyHash = decodedFrameHashes[0];
  const blankFrames = decodedFrameHashes.flatMap((hash, frame) => hash === emptyHash ? [frame] : []);
  assert.ok(blankFrames.every(frame => frame <= 1 || frame >= frameCount - 2), 'Only the two endpoint samples may be fully transparent');
  const endpointAlpha = run(ffmpeg, ['-v','error','-c:v','libvpx-vp9','-i',video,'-vf',`select=eq(n\\,1)+eq(n\\,${frameCount-2}),alphaextract`,'-fps_mode','passthrough','-pix_fmt','gray','-f','rawvideo','pipe:1']);
  assert.equal(endpointAlpha.length, pixels * 2);
  assert.equal(alphaStats(endpointAlpha.subarray(0,pixels)).max, 0);
  assert.equal(alphaStats(endpointAlpha.subarray(pixels)).max, 0);
  const visibleDecodedFrameHashes = decodedFrameHashes.filter(hash => hash !== emptyHash);
  assert.ok(visibleDecodedFrameHashes.length >= frameCount - 4);
  assert.equal(new Set(visibleDecodedFrameHashes).size, visibleDecodedFrameHashes.length, 'Every visible encoded frame must be distinct, without frame duplication');
  const activeDecodedFrameHashes = decodedFrameHashes.slice(1,-1);
  motionValidation.uniqueDecodedFrames = new Set(decodedFrameHashes).size;
  motionValidation.uniqueActiveDecodedFrames = new Set(activeDecodedFrameHashes).size;
  motionValidation.visibleDecodedFrames = visibleDecodedFrameHashes.length;
  motionValidation.uniqueVisibleDecodedFrames = new Set(visibleDecodedFrameHashes).size;
  motionValidation.fullyTransparentFrameIndices = blankFrames;
  motionValidation.identicalEndpointReason = 'At most two samples per end are fully transparent: the quintic diagonal triangle is below 8-bit alpha precision; every sample is independently rendered.';
  const metadata = {
    title: 'SRC Diagonal Sweep Stinger', version: 4, width, height, frameRate: fps, frames: frameCount,
    durationMs, transitionPointMs, fullCoverRangeMs, audioTracks: 0,
    codec: 'VP9', pixelFormat: 'yuva420p', alphaMode: 1, premultipliedAlpha: false,
    video: { file: path.basename(video), bytes: fs.statSync(video).size, sha256: digest(video) },
    preview: { file: path.basename(preview), bytes: fs.statSync(preview).size, sha256: digest(preview), alpha: false, note: 'Viewing preview only; use the WebM as the OBS Stinger.' },
    validation: { sourceFrameAlpha: sourceAlpha, decodedVideoAlpha: decodedAlpha, motion: motionValidation, encoder: encoderVersion, generatedAt: new Date().toISOString() },
    rights: 'Original smooth diagonal motion graphics for SRC using the existing official SRC logo supplied by this project. No external music or stock footage.',
    sources: { obs: 'https://docs.elgato.com/obs/transitions/stinger-transitions/', encoder: 'https://ffmpeg.org/download.html', build: 'https://www.gyan.dev/ffmpeg/builds/' },
    design: { identity:'Official SRC logo', logo:'/assets/src-main-logo.png', logoSizePx:160, logoSampling:'high-quality smooth', palette:['#071e1b','#092e29','#bded9a','#77d8b3'], style:'Single left-to-right diagonal sweep, d=x+0.55y, quintic easing and gentle light ribbon; clean typography without card frames or pixel bands', tagline:'和队友一起，把每一局玩出精彩' },
  };
  fs.writeFileSync(path.join(output, 'src-pixel-stinger.json'), JSON.stringify(metadata, null, 2) + '\n');
  fs.writeFileSync(path.join(output, 'TRANSITION-NOTICE.txt'), 'SRC diagonal sweep stinger — version 4\n\nOriginal smooth diagonal animation and render code created for SRC. A single diagonal edge sweeps left to right, following d=x+0.55y. There are no rectangular card frames, stepped bands or pixel-grid motion. The unmodified official SRC logo uses high-quality sampling at 160px; no replacement mascot or replacement SRC lettering is used. No third-party stock footage, music or sound effects are included.\n\nOfficial identity: 超级兔子联赛 / Super Rabbit Competition\nWebsite tagline: 和队友一起，把每一局玩出精彩\n\n1920×1080, true 60 FPS / 120 rendered frames, 2 seconds, VP9 alpha, no audio. Every visible frame is independently rendered and distinct. Up to two fully transparent samples at each endpoint may be identical because the quintic diagonal triangle falls below 8-bit alpha precision. Actual indices are recorded in the metadata. Quintic easing preserves continuous velocity and acceleration, and subtle mist and diagonal light continue during the safe cut.\n\nUse a 1000 ms transition point in OBS. The entire frame is opaque from 900 to 1100 ms. The first frame at 0 ms and last frame at 1983.333 ms are fully transparent. The MP4 is an opaque 60 FPS preview, not the Stinger source.\n\nEncoded using FFmpeg; the development encoder is not included in this asset package.\nFFmpeg: https://ffmpeg.org/\nBuild: https://www.gyan.dev/ffmpeg/builds/\n');
  console.log(JSON.stringify({ ok: true, video, preview, bytes: fs.statSync(video).size, decodedAlpha, motionValidation, encoderVersion }, null, 2));
} finally {
  ws?.close();
  for (const item of pending.values()) { clearTimeout(item.timer); item.reject(Error('Renderer closed')); }
  if (browser && browser.exitCode === null) { const done = once(browser, 'exit'); browser.kill(); await done; }
  if (server.listening) await new Promise(resolve => server.close(resolve));
  const resolved = path.resolve(temp);
  if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('src-stinger-render-')) {
    try { fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Browser profile handles may close shortly after exit. */ }
  }
}
