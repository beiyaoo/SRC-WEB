 
(function () {
  'use strict';
  var header = document.querySelector('#topbar.src-sidebar');
  if (!header || document.documentElement.classList.contains('scores-embed')) return;
  var menuButton = header.querySelector('.masthead-menu-toggle');
  var menuPanel = document.getElementById('masthead-panel');
  if (!menuButton || !menuPanel) return;
  document.body.classList.add('has-src-sidebar');
  var mobile = window.matchMedia('(max-width: 1023px)');
  var backdrop = document.createElement('button');
  backdrop.type = 'button';
  backdrop.className = 'masthead-backdrop';
  backdrop.tabIndex = -1;
  backdrop.setAttribute('aria-label', '关闭导航');
  header.insertAdjacentElement('afterend', backdrop);
  function close(restoreFocus) {
    header.classList.remove('is-menu-open');
    document.body.classList.remove('src-menu-open');
    menuButton.setAttribute('aria-expanded', 'false');
    menuButton.setAttribute('aria-label', '展开导航');
    if (restoreFocus) menuButton.focus({ preventScroll: true });
  }
  header.classList.add('has-header-menu');
  document.documentElement.style.setProperty('--header-height', '0px');
  menuButton.addEventListener('click', function () {
    var open = menuButton.getAttribute('aria-expanded') !== 'true';
    header.classList.toggle('is-menu-open', open);
    document.body.classList.toggle('src-menu-open', open);
    menuButton.setAttribute('aria-expanded', String(open));
    menuButton.setAttribute('aria-label', open ? '收起导航' : '展开导航');
  });
  backdrop.addEventListener('click', function () { close(true); });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && header.classList.contains('is-menu-open')) close(true);
  });
  document.addEventListener('click', function (event) {
     
    if (!event.composedPath().includes(header)) close(false);
  });
  document.addEventListener('focusin', function (event) {
    if (!header.contains(event.target)) close(false);
  });
  menuPanel.addEventListener('click', function (event) {
    if (!mobile.matches) return;
    var target = event.target.closest('a[href], .section-nav [data-view], #rulesBtn');
    if (target) close(target.matches('button[data-view]'));
  });
  mobile.addEventListener('change', function () { close(false); });
  window.addEventListener('pageshow', function () { close(false); });
})();
