 
(function () {
  'use strict';
  var header = document.getElementById('topbar');
  var nav = document.getElementById('section-nav');
  var indicator = document.getElementById('nav-indicator');
  var page = document.body.dataset.page || 'home';
  var motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var frame = null;
  var navigation = Array.from(nav.querySelectorAll('[data-nav]'), function (link) {
    var url = new URL(link.href, location.href);
    var id;
    try { id = decodeURIComponent(url.hash.slice(1)) || 'home'; } catch { id = ''; }
    return { link: link, url: url, section: page === 'home' && url.origin === location.origin && url.pathname === location.pathname ? document.getElementById(id) : null };
  });
  var sections = navigation.filter(function (entry) { return entry.section; });
  document.documentElement.classList.add('has-section-nav');

  function measureHeader() {
    var height = header.classList.contains('src-sidebar') ? '0px' : header.offsetHeight + 'px';
    if (document.documentElement.style.getPropertyValue('--header-height') !== height) document.documentElement.style.setProperty('--header-height', height);
  }
  function updateHeader() {
    frame = null;
    var current = null;
    var boundary = Math.min(160, innerHeight * .2);
    var atEnd = scrollY > 0 && scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
    var currentTop = -Infinity;
    sections.forEach(function (entry) {
      var top = entry.section.getBoundingClientRect().top;
      if ((top <= boundary || atEnd) && top > currentTop) { current = entry; currentTop = top; }
    });
    if (!current && sections.length) current = sections[0];
    navigation.forEach(function (entry) {
      var link = entry.link, destination = entry.url;
      var active = entry.section ? entry === current : !destination.hash && destination.origin === location.origin && destination.pathname !== '/' && location.pathname.startsWith(destination.pathname);
      if (entry.active !== active) {
        entry.active = active;
        link.classList.toggle('is-active', active);
        if (active) link.setAttribute('aria-current', entry.section ? 'location' : 'page');
        else link.removeAttribute('aria-current');
      }
      if (active && !indicator.hidden) {
        var width = link.offsetWidth + 'px', transform = 'translateX(' + link.offsetLeft + 'px)';
        if (indicator.style.width !== width) indicator.style.width = width;
        if (indicator.style.transform !== transform) indicator.style.transform = transform;
      }
    });
  }
  function queueHeader() { if (!frame) frame = requestAnimationFrame(updateHeader); }
  function resizeHeader() { measureHeader(); queueHeader(); }
  window.addEventListener('scroll', queueHeader, { passive: true });
  window.addEventListener('hashchange', queueHeader);
  window.addEventListener('popstate', queueHeader);
  window.addEventListener('resize', resizeHeader);
  window.addEventListener('load', resizeHeader);
  if ('ResizeObserver' in window) new ResizeObserver(resizeHeader).observe(header);
  measureHeader();
  updateHeader();
  if(nav.querySelectorAll('a').length>4)nav.classList.add('nav-expanded');

   
  var leaving = false;
  document.addEventListener('click', function (event) {
    var link = event.target.closest('a');
    if (!link || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || link.target || link.hasAttribute('download')) return;
    if (link.getAttribute('aria-disabled') === 'true') { event.preventDefault(); return; }
    var url = new URL(link.href, location.href);
    if (url.origin !== location.origin) return;
    if (url.pathname === location.pathname && (url.search === location.search || (!url.search && url.hash))) {
      var id;
      try { id = decodeURIComponent(url.hash.slice(1)) || (page === 'home' ? 'home' : 'page-title'); } catch { return; }
      var target = document.getElementById(id);
      if (target) {
        event.preventDefault();
        if (url.hash && location.hash !== url.hash) history.pushState(null, '', url.hash);
        target.scrollIntoView({ behavior: motion.matches ? 'instant' : 'smooth', block: 'start' });
        if (target.hasAttribute('tabindex')) target.focus({ preventScroll: true });
        queueHeader();
      }
      return;
    }
    if (motion.matches) return;
    event.preventDefault();
    if (leaving) return;
    leaving = true;
    if (link.dataset.nav) {
      if(!indicator.hidden){indicator.style.width = link.offsetWidth + 'px';indicator.style.transform = 'translateX(' + link.offsetLeft + 'px)';}
    }
    if (!window.pageTransition || !window.pageTransition.leave(url.href)) location.assign(url.href);
    setTimeout(function () { leaving = false; }, 6200);
  });
  window.addEventListener('pageshow', function () {
    leaving = false;
    measureHeader();
    updateHeader();
  });

  if (page !== 'home' && !motion.matches && 'IntersectionObserver' in window) {
    var reveals = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        reveals.unobserve(entry.target);
      });
    }, { threshold: .08 });
    document.querySelectorAll('[data-reveal], .game-detail-heading, .rule-section, .live-heading, .embedded-browser, .champion-fun-history, .footer-invitation, .footer-columns').forEach(function (node) {
      node.classList.add('will-reveal');
      reveals.observe(node);
    });
  }


  window.siteDataPromise = fetch('/api/site', { headers: { Accept: 'application/json' }, cache: 'no-store' })
    .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); });
  window.siteDataPromise.then(function (data) {
    var site = data.site || {};
    if (site.background) document.documentElement.style.setProperty('--site-background', 'url(' + JSON.stringify(site.background) + ')');
    if (site.logo) { var favicon=document.querySelector('link[rel=icon]');if(favicon){favicon.href=site.logo;favicon.removeAttribute('type');} }
    if (site.logo) document.querySelectorAll('.topbar-mark, .about-page-logo, .footer-logo, #logo, .loader-content img').forEach(function (img) { img.src = site.logo; });
    document.querySelectorAll('[data-site-tagline]').forEach(function (node) { node.textContent = site.tagline || ''; });
    var links = data.links || {};
    document.querySelectorAll('[data-footer-link]').forEach(function (node) {
      var url = links[node.dataset.footerLink] && links[node.dataset.footerLink].url;
      if (url && /^https?:\/\//i.test(url)) {
        node.href=url;node.target='_blank';node.rel='noopener noreferrer';node.removeAttribute('aria-disabled');
      } else if (url && /^\/(?!\/)/.test(url)) {node.href=url;node.removeAttribute('aria-disabled');}
      else {node.removeAttribute('href');node.setAttribute('aria-disabled','true');}
    });
    var targets = { 'btn-bilibili-top': links.bilibili, 'btn-live-top': links.live, 'btn-qq-top': links.qqGroup };
    Object.keys(targets).forEach(function (id) {
      var node = document.getElementById(id);
      var url = targets[id] && targets[id].url;
      if (url) { node.href = url; node.removeAttribute('aria-disabled'); }
      else node.setAttribute('aria-disabled', 'true');
    });
  }).catch(function () {
    ['btn-bilibili-top', 'btn-live-top', 'btn-qq-top'].forEach(function (id) { document.getElementById(id).setAttribute('aria-disabled', 'true'); });
  });
  document.querySelectorAll('[data-footer-year]').forEach(function (node) { node.textContent = new Date().getFullYear(); });
})();
