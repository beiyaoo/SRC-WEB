(function(){
  'use strict';
  const params=new URLSearchParams(location.search);if(params.get('embed')!=='scores'||params.get('layout')!=='stadium')return;
  document.documentElement.classList.add('stadium-embed');let parentOrigin='';
  try{const url=new URL(params.get('parentOrigin'));if(['https:','http:'].includes(url.protocol))parentOrigin=url.origin;}catch{}
  const requested=params.get('theme');if(['light','dark'].includes(requested))window.SRCTheme?.setFrameTheme(requested);
  if(window.parent===window||!parentOrigin)return;
  window.addEventListener('message',event=>{if(event.source!==window.parent||event.origin!==parentOrigin||event.data?.type!=='src-live-embed-theme')return;if(['light','dark'].includes(event.data.theme))window.SRCTheme?.setFrameTheme(event.data.theme);});
  const main=document.getElementById('main');if(!main)return;let last=0;
   
  function measure(){const height=Math.ceil(main.getBoundingClientRect().height);if(height>=1&&height<=7000&&height!==last){last=height;window.parent.postMessage({type:'src-live-embed-size',height},parentOrigin);}}
  if('ResizeObserver'in window)new ResizeObserver(measure).observe(main);window.addEventListener('resize',measure);window.addEventListener('load',measure);document.fonts?.ready.then(measure);measure();
})();
