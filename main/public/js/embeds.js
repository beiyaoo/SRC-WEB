(function(){
  'use strict';
  const theme=()=>document.documentElement.dataset.theme==='dark'?'dark':'light';
  document.querySelectorAll('[data-embed-key]').forEach(box=>{
    const frame=box.querySelector('[data-embed-frame]'),fallback=box.querySelector('[data-embed-fallback]'),status=box.querySelector('[data-embed-state]'),address=box.querySelector('[data-embed-address]'),open=box.querySelector('[data-embed-open]'),stadium=box.dataset.scoreLayout==='stadium';
    let generation=0,controller,timer,started=false,frameOrigin='';
    function themeMessage(){if(stadium&&frameOrigin)frame.contentWindow?.postMessage({type:'src-live-embed-theme',theme:theme()},frameOrigin);}
    function unavailable(){clearTimeout(timer);frame.hidden=true;frame.removeAttribute('src');frameOrigin='';fallback.hidden=false;status.textContent=stadium?'赛况暂未连接':'暂未连接';box.dataset.state='unavailable';if(stadium){fallback.querySelector('h3').textContent='赛况暂未连接';fallback.querySelector('p').textContent='稍后可以重新连接，也可以进入 Live 查看完整赛况。';}}
    async function check(){
      const current=++generation;controller?.abort();controller=new AbortController();clearTimeout(timer);frame.hidden=true;frame.removeAttribute('src');frameOrigin='';fallback.hidden=false;open.hidden=true;status.textContent='连接中';box.dataset.state='loading';
      if(stadium){fallback.querySelector('h3').textContent='正在连接实时赛况';fallback.querySelector('p').textContent='队伍积分、选手表现与比赛阶段将在这里显示。';}
      const deadline=setTimeout(()=>controller.abort(),10000);
      try{
        const response=await fetch('/api/embed-status?key='+encodeURIComponent(box.dataset.embedKey),{signal:controller.signal,cache:'no-store'});if(!response.ok)throw Error('Unavailable');
        const result=await response.json();if(current!==generation)return;if(!result.available){unavailable();return;}
        const url=new URL(result.url);if(url.protocol!=='https:')throw Error('Invalid URL');address.textContent=url.host+url.pathname;open.href=url.href;open.hidden=false;
        if(box.dataset.embedKey==='live'){open.textContent='前往 Live 查看完整赛况 ↗';const link=document.querySelector('.live-main-link');if(link){link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';link.removeAttribute('aria-disabled');link.title='';if(!stadium)link.textContent='前往 Live ↗';}url.searchParams.set('embed','scores');if(stadium){url.searchParams.set('layout','stadium');url.searchParams.set('theme',theme());url.searchParams.set('parentOrigin',location.origin);}}
        frameOrigin=url.origin;
        frame.onload=()=>{if(current!==generation||!frame.getAttribute('src'))return;clearTimeout(timer);fallback.hidden=true;frame.hidden=false;status.textContent=stadium?'LIVE / 实时赛况':'LIVE';box.dataset.state='live';themeMessage();};
        frame.onerror=()=>{if(current===generation)unavailable();};timer=setTimeout(()=>{if(current===generation)unavailable();},14000);frame.src=url.href;
      }catch(error){if(current===generation)unavailable();}finally{clearTimeout(deadline);}
    }
    if(stadium){window.addEventListener('message',event=>{if(!frameOrigin||event.source!==frame.contentWindow||event.origin!==frameOrigin||event.data?.type!=='src-live-embed-size')return;const height=event.data.height;if(typeof height==='number'&&Number.isFinite(height)&&height>=1&&height<=7000)box.style.setProperty('--live-frame-height',Math.max(200,Math.ceil(height))+'px');});new MutationObserver(themeMessage).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});}
    box.querySelector('[data-embed-retry]').addEventListener('click',check);window.addEventListener('offline',()=>{generation++;controller?.abort();unavailable();});window.addEventListener('online',()=>{if(started)check();});
    if('IntersectionObserver'in window){const observer=new IntersectionObserver(entries=>{if(entries[0].isIntersecting){started=true;check();observer.disconnect();}},{rootMargin:'250px'});observer.observe(box);}else{started=true;check();}
  });
   
  if('serviceWorker'in navigator)navigator.serviceWorker.getRegistrations().then(registrations=>Promise.all(registrations.filter(registration=>[registration.active,registration.waiting,registration.installing].some(worker=>worker&&worker.scriptURL===new URL('/sw.js',location.origin).href)).map(registration=>registration.update().catch(()=>{})))).catch(()=>{});
})();
