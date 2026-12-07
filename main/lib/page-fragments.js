'use strict';
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function unavailable(settings) {
  return `<section class="page-unavailable" aria-label="页面提示"><div class="page-unavailable-card"><span class="page-unavailable-symbol" aria-hidden="true">↗</span><p class="page-unavailable-label">SRC 联赛</p><h1>${escape(settings.title)}</h1><p class="page-unavailable-message">${escape(settings.message)}</p><a class="page-unavailable-home" href="/">${escape(settings.button)} <span aria-hidden="true">→</span></a></div></section>`;
}
function embed(key,settings) {
  return `<div class="embedded-browser" data-embed-key="${escape(key)}"><div class="browser-toolbar"><span class="browser-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="browser-address" data-embed-address>尚未连接</span><span class="browser-state" data-embed-state>暂未连接</span></div><div class="browser-viewport"><div data-embed-fallback>${unavailable(settings)}</div><iframe title="实时页面" hidden referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms allow-popups" data-embed-frame></iframe></div><div class="browser-actions"><button type="button" data-embed-retry>重新检查</button><a data-embed-open hidden target="_blank" rel="noopener noreferrer">在新窗口完整访问 ↗</a></div></div>`;
}
function divider(name='') {
  return `<div class="section-divider forest-divider ${name}" aria-hidden="true"><span></span><i></i><span></span></div>`;
}
module.exports={escape,unavailable,embed,divider};
