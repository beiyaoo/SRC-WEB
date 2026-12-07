 
(function () {
  'use strict';
  var root = document.documentElement;
  var motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var started = performance.now();
  var hideTimer, enterTimer, fallbackTimer;

  function setLoading(active) {
    root.classList.toggle('is-page-loading', active);
    var loader = document.getElementById('page-loader');
    if (loader) loader.setAttribute('aria-hidden', String(!active));
  }
  function finish(animate) {
    clearTimeout(hideTimer);
    clearTimeout(fallbackTimer);
    root.classList.remove('is-page-leaving');
    setLoading(false);
    if (animate && !motion.matches) {
      root.classList.add('is-page-entering');
      enterTimer = setTimeout(function () { root.classList.remove('is-page-entering'); }, 650);
    }
  }

  if (!motion.matches) {
    setLoading(true);
    fallbackTimer = setTimeout(function () { finish(true); }, 5000);
  }
  document.addEventListener('DOMContentLoaded', function () {
    setLoading(root.classList.contains('is-page-loading'));
  });
  window.addEventListener('load', function () {
    if (!root.classList.contains('is-page-loading')) return;
    hideTimer = setTimeout(function () { finish(true); }, Math.max(0, 520 - (performance.now() - started)));
  });
  window.addEventListener('pageshow', function (event) {
    if (event.persisted) finish(false);
  });
  motion.addEventListener('change', function () { if (motion.matches) finish(false); });

  window.pageTransition = {
    leave: function (url) {
      if (motion.matches) return false;
      clearTimeout(hideTimer);
      clearTimeout(enterTimer);
      clearTimeout(fallbackTimer);
      root.classList.remove('is-page-entering');
      root.classList.add('is-page-leaving');
      setLoading(true);
      setTimeout(function () { location.assign(url); }, 240);
       
      fallbackTimer = setTimeout(function () { finish(false); }, 6000);
      return true;
    }
  };
})();
