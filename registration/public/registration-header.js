(() => {
  const links = document.querySelectorAll('[data-registration-nav]');
  if (!links.length) return;

  function updateCurrentPage() {
    const page = document.body.dataset.registrationPage;
    const current = page === 'portal' ? (location.hash === '#mine' ? 'mine' : 'all') : page;
    links.forEach(link => {
      const active = link.dataset.registrationNav === current;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  }

  window.addEventListener('hashchange', updateCurrentPage);
  window.addEventListener('pageshow', updateCurrentPage);
  document.addEventListener('click', event => {
    if (event.target.closest('[data-view]')) updateCurrentPage();
  });
  updateCurrentPage();
})();
