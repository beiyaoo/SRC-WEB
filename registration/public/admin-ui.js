(() => {
  'use strict';
  const header=document.querySelector('[data-admin-header]');if(!header)return;
  const savebar=document.querySelector('.savebar');
  const measure=()=>{document.body.style.setProperty('--admin-header-height',header.getBoundingClientRect().height+'px');if(savebar&&!savebar.closest('[hidden]'))document.body.style.setProperty('--admin-savebar-height',savebar.getBoundingClientRect().height+'px');};
  const observer=new ResizeObserver(measure);observer.observe(header);if(savebar)observer.observe(savebar);measure();window.addEventListener('pageshow',measure);
  fetch('/site-links.json',{cache:'no-store'}).then(response=>{if(!response.ok)throw Error('Navigation unavailable');return response.json();}).then(config=>{
    const links=['127.0.0.1','localhost','[::1]'].includes(location.hostname)?config.local:config.public;
    for(const link of header.querySelectorAll('[data-admin-site]')){try{const base=new URL(links?.[link.dataset.adminSite]);if(!['http:','https:'].includes(base.protocol)||base.username||base.password)continue;link.href=new URL('/admin',base).href;}catch{}}
  }).catch(()=>{});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'){const menu=header.querySelector('.src-account[open]');if(menu){menu.open=false;menu.querySelector('summary')?.focus({preventScroll:true});}}});
  document.addEventListener('click',event=>{const menu=header.querySelector('.src-account[open]');if(menu&&!menu.contains(event.target))menu.open=false;});
  document.addEventListener('focusin',event=>{const menu=header.querySelector('.src-account[open]');if(menu&&!menu.contains(event.target))menu.open=false;});
  window.addEventListener('src-admin-state',()=>window.dispatchEvent(new Event('src-account-change')));
})();
