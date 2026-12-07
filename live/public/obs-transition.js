// Deterministic, smooth diagonal SRC sweep, shared by the browser and video export.
import { guardObsPage } from './obs-auth.js';

await guardObsPage();
const canvas = document.getElementById('transitionCanvas');
const ctx = canvas.getContext('2d', { alpha: true });
const W = 1920, H = 1080, DURATION = 2000;
const FRAME_RATE = 60, LAST_FRAME_MS = DURATION - 1000 / FRAME_RATE;
const SLOPE = .55, SPAN = W + SLOPE * H;
const IVORY = '#e3f4e8', GREEN = '#bded9a';
let animation = 0;
const clamp = value => Math.max(0, Math.min(1, value));
// Continuous velocity and acceleration, including the two ends of the safe cut.
const smooth = value => { const t = clamp(value); return t * t * t * (t * (t * 6 - 15) + 10); };
const logo = new Image();
logo.src = '/assets/src-main-logo.png';
const font = new FontFace('SRC Transition', 'url(/assets/fonts/oxanium-500.ttf)', { weight: '500' });
font.load().then(value => document.fonts.add(value)).catch(() => {});

function motionState(ms) {
  const entering = ms < 900, exiting = ms > 1100;
  const progress = entering ? smooth(ms / 900) : exiting ? smooth((ms - 1100) / (LAST_FRAME_MS - 1100)) : 1;
  const edgeAt = entering ? SPAN * progress : exiting ? SPAN * progress : SPAN;
  // Unwrap the second sweep so this scalar stays continuous through the safe cut.
  const boundary = exiting ? SPAN + edgeAt : edgeAt;
  return { entering, exiting, progress, edgeAt, boundary, span: SPAN, slope: SLOPE,
    coverage: entering ? progress : exiting ? 1 - progress : 1 };
}

function mask(ms) {
  const path = new Path2D();
  if (ms >= 900 && ms <= 1100) { path.rect(0, 0, W, H); return path; }
  const state = motionState(ms), lower = state.entering;
  const corners = [[0, 0], [W, 0], [W, H], [0, H]], polygon = [];
  let previous = corners.at(-1);
  let previousDistance = previous[0] + SLOPE * previous[1] - state.edgeAt;
  let previousInside = lower ? previousDistance <= 0 : previousDistance >= 0;
  // Clip the canvas rectangle against d=x+0.55y. No stepped bands or rounding.
  for (const point of corners) {
    const distance = point[0] + SLOPE * point[1] - state.edgeAt;
    const inside = lower ? distance <= 0 : distance >= 0;
    if (inside !== previousInside) {
      const amount = previousDistance / (previousDistance - distance);
      polygon.push([previous[0] + (point[0] - previous[0]) * amount, previous[1] + (point[1] - previous[1]) * amount]);
    }
    if (inside) polygon.push(point);
    previous = point; previousDistance = distance; previousInside = inside;
  }
  if (polygon.length) { path.moveTo(...polygon[0]); for (const point of polygon.slice(1)) path.lineTo(...point); path.closePath(); }
  return path;
}

function diagonalLine(distance) {
  const points = [[distance, 0], [distance - SLOPE * H, H], [0, distance / SLOPE], [W, (distance - W) / SLOPE]]
    .filter(([x,y]) => x >= 0 && x <= W && y >= 0 && y <= H);
  const path = new Path2D();
  if (points.length > 1) { path.moveTo(...points[0]); path.lineTo(...points.at(-1)); }
  return path;
}

function panelArt(ms) {
  const drift = smooth(ms / DURATION);
  const background = ctx.createLinearGradient(0, 0, W, H);
  background.addColorStop(0, '#061c1a'); background.addColorStop(.55, '#0d332b'); background.addColorStop(1, '#071e1b');
  ctx.fillStyle = background; ctx.fillRect(0, 0, W, H);
  const mist = ctx.createRadialGradient(680 + 500 * drift, 400, 20, 680 + 500 * drift, 460, 880);
  mist.addColorStop(0, '#77d8b31c'); mist.addColorStop(.6, '#77d8b308'); mist.addColorStop(1, '#77d8b300');
  ctx.fillStyle = mist; ctx.fillRect(0, 0, W, H);
  // A diagonal light ribbon keeps the covered interval moving without a card.
  const lightAt = 450 + 1650 * drift, normal = 1 + SLOPE * SLOPE;
  const x = lightAt / normal, y = SLOPE * lightAt / normal;
  const light = ctx.createLinearGradient(x - 160, y - 88, x + 160, y + 88);
  light.addColorStop(0, '#bded9a00'); light.addColorStop(.5, '#bded9a0c'); light.addColorStop(1, '#bded9a00');
  ctx.fillStyle = light; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#77d8b31a'; ctx.lineWidth = 1;
  ctx.stroke(diagonalLine(260 + 90 * drift)); ctx.stroke(diagonalLine(2260 + 90 * drift));
  const titleAmount = smooth((ms - 290) / 500) * (1 - smooth((ms - 1240) / 620));
  ctx.save(); ctx.globalAlpha = titleAmount;
  // The original official bitmap uses high-quality sampling at a restrained size.
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  if (logo.complete && logo.naturalWidth) ctx.drawImage(logo, W / 2 - 80, 298, 160, 160);
  ctx.textAlign = 'center';
  ctx.font = '700 56px "Microsoft YaHei", sans-serif'; ctx.fillStyle = IVORY;
  ctx.fillText('超级兔子联赛', W / 2, 562);
  ctx.font = '500 25px "SRC Transition", Consolas, sans-serif'; ctx.fillStyle = GREEN;
  ctx.fillText('Super Rabbit Competition', W / 2, 614);
  ctx.font = '400 23px "Microsoft YaHei", sans-serif'; ctx.fillStyle = '#c2decd';
  ctx.fillText('和队友一起，把每一局玩出精彩', W / 2, 689);
  ctx.font = '500 14px "SRC Transition", Consolas, sans-serif'; ctx.fillStyle = '#96bbac';
  ctx.fillText('SRC · LIVE', W / 2, 752); ctx.restore();
}

function draw(ms = 0, { preview = false } = {}) {
  ms = Math.max(0, Math.min(DURATION, Number(ms) || 0));
  ctx.clearRect(0, 0, W, H);
  if (ms > 0 && ms < LAST_FRAME_MS) {
    ctx.save(); ctx.clip(mask(ms)); panelArt(ms);
    if (ms < 900 || ms > 1100) {
      ctx.strokeStyle = '#77d8b3a6'; ctx.lineWidth = 1.5;
      ctx.stroke(diagonalLine(motionState(ms).edgeAt));
    }
    ctx.restore();
  }
  if (preview) {
    ctx.save(); ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = ms < 1000 ? '#20382c' : '#24384b'; ctx.fillRect(0, 0, W, H); ctx.restore();
  }
  return canvas;
}
function play() {
  cancelAnimationFrame(animation); const started = performance.now();
  const frame = () => { const elapsed = performance.now() - started; draw(elapsed); if (elapsed < DURATION) animation = requestAnimationFrame(frame); };
  animation = requestAnimationFrame(frame);
}
window.srcTransition = Object.freeze({ play, draw, motionState, durationMs: DURATION, frameRate: FRAME_RATE, transitionPointMs: 1000,
  ready: Promise.all([font.loaded.catch(() => {}), logo.decode().catch(() => {})]) });
addEventListener('message', event => { if (event.origin === location.origin && event.data?.type === 'src:transition:play') play(); });
addEventListener('pagehide', () => cancelAnimationFrame(animation));
addEventListener('src-obs-access-lost', () => { cancelAnimationFrame(animation); delete window.srcTransition; });
draw(1000);
window.srcTransition.ready.then(() => new URLSearchParams(location.search).get('autoplay') === '1' ? play() : draw(1000));
