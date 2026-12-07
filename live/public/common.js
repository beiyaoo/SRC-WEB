export const $ = id => document.getElementById(id);
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmt = n => new Intl.NumberFormat('zh-CN').format(Math.round(Number(n) || 0));
export const statuses = { upcoming: '即将开始', live: '正在进行', ended: '已结束' };
export function color(name = '') {
  const colors = [[/红|red/i, '#db505b'], [/橙|orange/i, '#d67a35'], [/黄|yellow/i, '#ad8914'], [/绿|green|lime/i, '#2c986b'], [/青|cyan|aqua/i, '#208f9d'], [/蓝|blue/i, '#4b77cc'], [/紫|purple|violet/i, '#8961bf'], [/粉|pink/i, '#c95693']];
  return colors.find(([re]) => re.test(name))?.[1] || ['#4b77cc', '#8961bf', '#208f9d', '#d67a35'][[...name].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 4];
}
export async function api(path, options = {}) {
  const response = await fetch(`/api/v1${path}`, { ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers }, signal: options.signal || AbortSignal.timeout(12000) });
  const body = await response.json();
  if (!response.ok) throw Object.assign(new Error(body.error || `请求失败 (${response.status})`), { status: response.status });
  return body;
}
export function toast(message, error = false) {
  const node = document.createElement('div'); node.className = `toast${error ? ' is-error' : ''}`; node.textContent = message;
  const stack = $('toasts');
  stack?.append(node);
  while (stack && stack.children.length > 2) stack.firstElementChild.remove();
  setTimeout(() => node.remove(), 4500);
}
export function setupDialog(dialog) {
  dialog.querySelector('[data-close]')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => { if (event.target === dialog) { const r = dialog.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close(); } });
}
