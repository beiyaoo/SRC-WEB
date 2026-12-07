 
(function () {
  'use strict';
  const hero=document.getElementById('home');
  if(!hero||!('IntersectionObserver' in window))return;
  const motion=matchMedia('(prefers-reduced-motion: reduce)');
  const groups=[
    ['#event-flow',['.prep-intro','.prep-note']],
    ['#games',['.section-heading','.game-ribbon-toolbar','.game-ribbon-window']],
    ['#champions',['.section-heading','#champion-display','.champion-fun-history']],
    ['#about',['.section-heading','[data-team-showcase]']],
    ['#site-footer',['.footer-hub','.footer-directory','.footer-bottom']]
  ];
  const elements=[];
  const observer=new IntersectionObserver(entries=>entries.forEach(entry=>{
    if(entry.isIntersecting){entry.target.classList.add('has-arrived');observer.unobserve(entry.target);}
  }),{rootMargin:'0px 0px -6% 0px',threshold:0});
  groups.forEach(([id,selectors])=>{
    const section=document.querySelector(id);if(!section)return;
    section.dataset.scrollSection='';
    section.querySelectorAll(selectors.join(',')).forEach((node,index)=>{
      node.classList.add('home-reveal');
      node.style.setProperty('--reveal-delay',Math.min(index*80,240)+'ms');
      if(node.id==='champion-display'||node.matches('[data-team-showcase],.game-ribbon-window'))node.classList.add('home-reveal-soft');
      elements.push(node);
       
      const box=node.getBoundingClientRect();
      if(motion.matches||(box.top<innerHeight&&box.bottom>0))node.classList.add('has-arrived');
      else observer.observe(node);
    });
  });
  document.addEventListener('focusin',event=>{event.target.closest('.home-reveal')?.classList.add('has-arrived');});
  motion.addEventListener('change',()=>{
    if(motion.matches){observer.disconnect();elements.forEach(node=>node.classList.add('has-arrived'));}
  });
})();

(function () {
  'use strict';
  const group=document.querySelector('.forest-hero-teams');if(!group)return;
  const hover=matchMedia('(hover:hover) and (pointer:fine)');
  let active=null,hovered=null,pinned=null;
  function close() {
    if(!active)return;
    active.setAttribute('aria-expanded','false');
    active.parentElement.classList.remove('is-speaking');
    document.getElementById(active.getAttribute('aria-controls')).hidden=true;
    active=null;
  }
  function speak(button) {
    if(active===button)return;
    close();active=button;
    button.setAttribute('aria-expanded','true');
    document.getElementById(button.getAttribute('aria-controls')).hidden=false;
    button.parentElement.classList.add('is-speaking');
  }
  group.querySelectorAll('.hero-team-button').forEach(button=>{
    button.parentElement.addEventListener('pointerenter',event=>{if(hover.matches&&event.pointerType!=='touch'){hovered=button;speak(button);}});
    button.parentElement.addEventListener('pointerleave',()=>{if(hovered===button)hovered=null;if(active===button&&pinned!==button&&document.activeElement!==button)close();});
    button.addEventListener('focus',()=>speak(button));
    button.addEventListener('blur',()=>{if(active===button&&hovered!==button){pinned=null;close();}});
    button.addEventListener('click',()=>{if(pinned===button){pinned=null;close();button.blur();}else{pinned=button;speak(button);}});
  });
  document.addEventListener('pointerdown',event=>{if(!group.contains(event.target)){pinned=null;close();}});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'){pinned=null;hovered=null;close();}});
  window.addEventListener('pagehide',()=>{pinned=null;hovered=null;close();});
})();
