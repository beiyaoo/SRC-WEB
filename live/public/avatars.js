import { createPixelAvatar, skinFacePixels, paintPixelAvatar } from './pixel-avatar.js';
import { setupAvatarTooltip } from './avatar-tooltip.js';

const avatars = new Map();
function loadAvatar(url) {
  if (!url || url === '/black-avatar.svg') return Promise.resolve(null);
   
  if (!url.startsWith('/api/v1/avatar/')) return Promise.resolve(null);
  if (avatars.has(url)) return avatars.get(url);
  const task = new Promise(resolve => {
    const image = new Image();
    let done = false;
    const finish = result => { if (done) return; done = true; clearTimeout(timer); resolve(result); };
    const timer = setTimeout(() => finish(null), 8000);
    image.onerror = () => finish(null);
    image.onload = () => {
      try { finish(skinFacePixels(image)); } catch { finish(null); }
    };
    image.src = url;
  });
  if (avatars.size > 1000) avatars.delete(avatars.keys().next().value);
  avatars.set(url, task);
  task.then(result => { if (!result) setTimeout(() => avatars.delete(url), 60000); });
  return task;
}
export function avatar(player, size = '') {
  setupAvatarTooltip();
  const svg = createPixelAvatar(`${player.name} 的头像`, `avatar ${size}`);
  svg.dataset.playerName = player.name;
  loadAvatar(player.avatar).then(pixels => {
    if (pixels) paintPixelAvatar(svg, pixels);
    else svg.setAttribute('aria-label', `${player.name}：皮肤不可用，黑色头像`);
  });
  return svg;
}
