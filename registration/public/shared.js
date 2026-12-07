export const $ = (selector, root = document) => root.querySelector(selector);
export const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export async function api(path, options = {}) {
  let response;
  try { response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } }); }
  catch { throw new Error('无法连接服务器，请检查网络后重试'); }
  const data = await response.json();
  if (!response.ok) { const error = new Error(data.error || '操作失败，请重试'); error.fields = data.fields; error.status = response.status; throw error; }
  return data;
}
let toastTimer;
export function toast(message, options = {}) { const el = $('#toast'); el.textContent = message; el.classList.toggle('mail-feedback-toast',options.kind==='mail'); el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => el.hidden = true, options.duration??(options.kind==='mail'?8000:4200)); }
export const dateTime = value => new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Shanghai' }).format(new Date(value));
export const statusLabels = { pending: '待审核', approved: '已通过', waitlist: '候补', rejected: '未通过' };
export const badge = status => `<span class="badge ${esc(status)}">${esc(statusLabels[status] || status)}</span>`;
export function pretty(value) { return value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length) ? '未填写' : Array.isArray(value) ? value.join(' / ') : String(value); }
export function confirmDelete(message) {
  const dialog = $('#confirm-dialog'); $('#confirm-message').textContent = message; dialog.returnValue = ''; dialog.showModal();
  return new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true }));
}
