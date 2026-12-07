(function () {
  'use strict';
  const root = document.documentElement;
  const key = 'src-theme', cookieName = 'src_theme';
  const valid = value => ['light', 'dark', 'system'].includes(value);
  const system = matchMedia('(prefers-color-scheme: dark)');
  const params = new URLSearchParams(location.search);
  const embedded = params.get('embed') === 'scores';
  let frameTheme = embedded && ['light', 'dark'].includes(params.get('theme')) ? params.get('theme') : null;
  const icons = {
    light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"/>',
    dark: '<path d="M20.5 14.1A8.5 8.5 0 0 1 9.9 3.5a8.5 8.5 0 1 0 10.6 10.6Z"/>'
  };
  function readCookie() {
    try { const value = document.cookie.split(';').map(item => item.trim()).find(item => item.startsWith(cookieName + '='))?.slice(cookieName.length + 1); return valid(value) ? value : null; } catch { return null; }
  }
  function localPreference() { try { const value = localStorage.getItem(key); return valid(value) ? value : 'system'; } catch { return 'system'; } }
  let preference = readCookie() || localPreference();
  if (['light', 'dark'].includes(params.get('srcTheme')) && !embedded) preference = params.get('srcTheme');
  function persist() {
    try { localStorage.setItem(key, preference); } catch {}
    try {
      const sharedDomain = location.hostname === 'mcsrc.cn' || location.hostname.endsWith('.mcsrc.cn') ? '; Domain=mcsrc.cn' : '';
      document.cookie = cookieName + '=' + preference + '; Path=/; Max-Age=31536000; SameSite=Lax' + sharedDomain + (location.protocol === 'https:' ? '; Secure' : '');
    } catch {}
  }
  function apply() {
    const theme = frameTheme || (preference === 'system' ? (system.matches ? 'dark' : 'light') : preference);
    root.dataset.theme = theme; root.dataset.themePreference = preference; root.style.colorScheme = theme;
    const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.content = theme === 'dark' ? '#080d17' : '#f2f6fb';
    document.querySelectorAll('[data-theme-toggle],#themeToggle').forEach(button => {
      const label = theme === 'dark' ? '切换到白天模式' : '切换到黑夜模式';
      button.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[theme] + '</svg>';
      button.title = label; button.setAttribute('aria-label', label);
    });
  }
  function mount() {
    (document.body.classList.contains('src-admin') ? [] : document.querySelectorAll('.topbar-actions,.top-actions,.login-card')).forEach(container => {
      if (container.querySelector('[data-theme-toggle],#themeToggle')) return;
      const button = document.createElement('button'); button.type = 'button'; button.className = 'theme-toggle'; button.dataset.themeToggle = ''; container.append(button);
    });
    document.querySelectorAll('[data-theme-toggle],#themeToggle').forEach(button => {
      if (button.dataset.themeBound) return; button.dataset.themeBound = 'true';
      button.addEventListener('click', () => { preference = root.dataset.theme === 'dark' ? 'light' : 'dark'; frameTheme = embedded ? preference : null; if (!embedded) persist(); apply(); });
    }); apply();
  }
  function reconcile() {
    if (embedded) return;
    const shared = readCookie(); if (shared && shared !== preference) { preference = shared; persist(); apply(); }
  }
   
   
  function transfer(event) {
    const anchor = event.target.closest?.('a[href]'); if (!anchor || embedded) return;
    try {
      const url = new URL(anchor.href, location.href);
      const known = ['www.mcsrc.cn','mcsrc.cn','live.mcsrc.cn','signup.mcsrc.cn','127.0.0.1','localhost','[::1]'].includes(url.hostname);
      if (!known || !['http:', 'https:'].includes(url.protocol) || url.origin === location.origin) return;
      url.searchParams.set('srcTheme', root.dataset.theme); anchor.href = url.href;
    } catch {}
  }
  if (!embedded) persist(); apply();
  if (params.has('srcTheme') && !embedded) { const clean = new URL(location.href); clean.searchParams.delete('srcTheme'); history.replaceState(null, '', clean); }
  document.addEventListener('click', transfer, true); document.addEventListener('auxclick', transfer, true);
  window.addEventListener('focus', reconcile); window.addEventListener('pageshow', reconcile);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reconcile(); });
  window.addEventListener('storage', event => { if (event.key === key && valid(event.newValue) && !embedded) { preference = event.newValue; persist(); apply(); } });
  system.addEventListener('change', () => { if (preference === 'system') apply(); });
  setInterval(() => { if (document.visibilityState === 'visible') reconcile(); }, 1500);
  window.SRCTheme = Object.freeze({setFrameTheme(theme) { if (embedded && ['light', 'dark'].includes(theme)) { frameTheme = theme; apply(); } }});
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
