(() => {
  'use strict';
  const nav = document.querySelector('.src-site-navigation');
  if (!nav) return;
  const site=document.body.dataset.srcSite;
  document.querySelectorAll('.src-site-navigation a[data-src-site]').forEach(anchor=>{
    if(anchor.dataset.srcSite===site)anchor.setAttribute('aria-current','page');
    else anchor.removeAttribute('aria-current');
  });
   
   
  fetch('/site-links.json', {cache: 'no-store'})
    .then(response => { if (!response.ok) throw new Error('Navigation config unavailable'); return response.json(); })
    .then(config => {
      const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
      const links = local ? config.local : config.public;
      for (const anchor of document.querySelectorAll('a[data-src-site]')) {
        try {
          const url = new URL(links?.[anchor.dataset.srcSite]);
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
          anchor.href = url.href;
        } catch {   }
      }
    })
    .catch(() => {});

  const liveLinks = [...document.querySelectorAll('.src-site-navigation a[data-src-site="live"]')];
  const original = new Map(liveLinks.map(anchor => [anchor, {
    title: anchor.getAttribute('title'), label: anchor.getAttribute('aria-label'),
    name: anchor.textContent.trim().replace(/\s+/g, ' ') || 'Live 赛况',
  }]));
  let pollTimer, pending;
  function restore(anchor, attribute, value) {
    if (value === null) anchor.removeAttribute(attribute);
    else anchor.setAttribute(attribute, value);
  }
  function showRunning(running) {
    running = running === true && !document.hidden;
    for (const anchor of liveLinks) {
      anchor.classList.toggle('is-live-match', running);
      const saved = original.get(anchor);
      if (running) {
        if (!anchor.querySelector('.src-live-orbit')) {
          const orbit = document.createElement('span');
          orbit.className = 'src-live-orbit'; orbit.setAttribute('aria-hidden', 'true');
          // Keep the existing label last: the sidebar uses its own last-child rule.
          anchor.prepend(orbit);
        }
        anchor.setAttribute('title', (saved.title || saved.name) + '，比赛进行中');
        anchor.setAttribute('aria-label', (saved.label || saved.name) + '，比赛进行中');
      } else {
        restore(anchor, 'title', saved.title); restore(anchor, 'aria-label', saved.label);
      }
    }
  }
  function pause() {
    clearTimeout(pollTimer); pollTimer = undefined;
    const request = pending; pending = null;
    request?.cancel(); showRunning(false);
  }
  async function refreshStatus() {
    if (document.hidden) { pause(); return; }
    if (pending || !liveLinks.length) return;
    clearTimeout(pollTimer);
    const controller = new AbortController();
    let deadline;
    const request = {cancel: null};
    const timeout = new Promise((resolve, reject) => {
      request.cancel = () => { controller.abort(); reject(new Error('Navigation status request cancelled')); };
      deadline = setTimeout(request.cancel, 3000);
    });
    pending = request;
    try {
      const value = await Promise.race([timeout, (async () => {
        const response = await fetch('/api/live-status', {
          credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal,
        });
        if (!response.ok) throw new Error('Live status unavailable');
        return response.json();
      })()]);
      if (pending !== request || document.hidden) return;
      if (!value || typeof value !== 'object' || Array.isArray(value) || value.ok !== true || typeof value.running !== 'boolean') throw new Error('Invalid live status');
      showRunning(value.running);
    } catch {
      if (pending === request) showRunning(false);
    } finally {
      clearTimeout(deadline);
      if (pending === request) {
        pending = null;
        if (!document.hidden) pollTimer = setTimeout(refreshStatus, 10000);
      }
    }
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); else void refreshStatus(); });
  window.addEventListener('focus', () => { void refreshStatus(); });
  window.addEventListener('pageshow', () => { void refreshStatus(); });
  window.addEventListener('pagehide', pause);
  void refreshStatus();
})();
