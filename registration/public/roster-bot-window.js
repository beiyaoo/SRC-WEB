let currentWindow=null;
const STORAGE_KEY='src-roster-bot-window-v1';
const GAP=12;
const MIN_WIDTH=320,MIN_HEIGHT=360;
const point=value=>value&&Number.isFinite(value.x)&&Number.isFinite(value.y)?{x:value.x,y:value.y}:null;
const dimensions=value=>value&&Number.isFinite(value.width)&&value.width>0&&Number.isFinite(value.height)&&value.height>0?{width:value.width,height:value.height}:null;

export function clampBotPosition(position,size,viewport,gap=GAP){
  const left=Number.isFinite(viewport.left)?viewport.left:0,top=Number.isFinite(viewport.top)?viewport.top:0;
  const width=Math.max(0,Number(viewport.width)||0),height=Math.max(0,Number(viewport.height)||0);
  const xMin=left+Math.min(gap,width/2),yMin=top+Math.min(gap,height/2);
  const xMax=Math.max(xMin,left+width-gap-Math.max(0,Number(size.width)||0));
  const yMax=Math.max(yMin,top+height-gap-Math.max(0,Number(size.height)||0));
  return {x:Math.min(xMax,Math.max(xMin,Number.isFinite(position?.x)?position.x:xMax)),y:Math.min(yMax,Math.max(yMin,Number.isFinite(position?.y)?position.y:yMax))};
}

export function createRosterBotWindow(owner,{isCurrent=()=>owner.isConnected,onDestroy=()=>{}}={}){
  currentWindow?.destroy();
  const doc=owner.ownerDocument,win=doc.defaultView;
  let saved={};try{saved=JSON.parse(win.sessionStorage.getItem(STORAGE_KEY)||'{}')||{};}catch{}
  const positions={panel:point(saved.panel),launcher:point(saved.launcher),mobilePanel:point(saved.mobilePanel),mobileLauncher:point(saved.mobileLauncher)};
  let panelSize=dimensions(saved.size),mobileSize=dimensions(saved.mobileSize);
  let expanded=saved.expanded===true,destroyed=false,drag=null,frame=0,suppressClick=false;
  const cleanup=[];
  const host=doc.createElement('div');host.className='roster-bot-widget';
  host.innerHTML=`<button type="button" class="roster-bot-launcher" data-roster-bot-launcher aria-controls="roster-bot-window" aria-expanded="false" aria-label="打开放大分队建议 Bot"><svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-6 3v-3a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/><path d="M7 9h10M7 13h6"/></svg><span>分队助手</span></button><section id="roster-bot-window" class="roster-bot-window" data-roster-bot-window role="dialog" aria-modal="false" aria-labelledby="roster-bot-title" hidden><header class="roster-bot-titlebar" data-roster-bot-drag-handle tabindex="0" aria-label="拖动分队助手窗口，也可用方向键移动，Home键复位"><div class="roster-bot-title-copy"><strong id="roster-bot-title">分队建议 Bot</strong><small>拖动标题栏移动</small></div><div class="roster-bot-window-actions"><button type="button" data-roster-bot-reset aria-label="重置分队助手窗口位置" title="重置位置">复位</button><button type="button" data-roster-bot-minimize aria-label="收起分队建议 Bot" title="收起">收起</button></div></header><div class="roster-bot-window-content" data-roster-bot-window-content></div></section>`;
  const launcher=host.querySelector('[data-roster-bot-launcher]'),panel=host.querySelector('[data-roster-bot-window]'),handle=host.querySelector('[data-roster-bot-drag-handle]'),content=host.querySelector('[data-roster-bot-window-content]');
  const edges=['n','ne','e','se','s','sw','w','nw'];
  for(const edge of edges){
    const grip=doc.createElement(edge==='se'?'button':'span');
    grip.className='roster-bot-resize-handle roster-bot-resize-'+edge;grip.dataset.rosterBotResize=edge;
    if(edge==='se'){grip.type='button';grip.setAttribute('aria-label','调整分队助手大小，可拖动或用方向键微调，Home键复位');grip.title='拖动调整大小；方向键微调，Home键复位';}
    else grip.setAttribute('aria-hidden','true');
    panel.append(grip);
  }
  panel.setAttribute('aria-labelledby','roster-bot-window-title');
  handle.querySelector('strong').id='roster-bot-window-title';
  launcher.setAttribute('aria-label','打开分队建议 Bot');
  handle.querySelector('strong').textContent='分队助手';
  handle.querySelector('small').textContent='拖动移动 · 边角缩放';
  doc.body.append(host);
  const viewport=()=>({left:win.visualViewport?.offsetLeft||0,top:win.visualViewport?.offsetTop||0,width:win.visualViewport?.width||win.innerWidth,height:win.visualViewport?.height||win.innerHeight});
  const mobile=()=>viewport().width<=600;
  const panelKey=()=>mobile()?'mobilePanel':'panel',launcherKey=()=>mobile()?'mobileLauncher':'launcher';
  function remember(){try{win.sessionStorage.setItem(STORAGE_KEY,JSON.stringify({...positions,expanded,size:panelSize,mobileSize}));}catch{}}
  function applySize(){
    const view=viewport(),maxWidth=Math.max(0,view.width-GAP*2),maxHeight=Math.max(0,view.height-GAP*2);
    const compact=mobile(),size=compact?mobileSize:panelSize;
    const width=Math.min(maxWidth,Math.max(Math.min(MIN_WIDTH,maxWidth),size?.width||(compact?320:430)));
    const height=Math.min(maxHeight,Math.max(Math.min(compact?300:MIN_HEIGHT,maxHeight),size?.height||(compact?Math.min(420,Math.round(view.height*.58)):680)));
    host.style.setProperty('--roster-bot-visible-width',view.width+'px');
    host.style.setProperty('--roster-bot-visible-height',view.height+'px');
    host.style.setProperty('--roster-bot-panel-height',height+'px');
    panel.style.width=width+'px';panel.style.height=height+'px';
  }
  function position(node,key,desired=positions[key]){
    const box=node.getBoundingClientRect(),next=clampBotPosition(desired,{width:box.width,height:box.height},viewport());
    node.style.left=next.x+'px';node.style.top=next.y+'px';positions[key]=next;
  }
  function layout(){
    if(destroyed)return;
    applySize();
    position(expanded?panel:launcher,expanded?panelKey():launcherKey());
  }
  function queueLayout(){finishDrag();if(!frame)frame=win.requestAnimationFrame(()=>{frame=0;layout();});}
  function finishDrag(){
    if(!drag)return;
    const previous=drag;drag=null;host.classList.remove('is-dragging','is-resizing');
    try{if(previous.handle.hasPointerCapture(previous.id))previous.handle.releasePointerCapture(previous.id);}catch{}
    if(previous.moved){suppressClick=true;win.setTimeout(()=>{suppressClick=false;},0);remember();}
  }
  function setOpen(value,{focus=true}={}){
    if(destroyed)return;
    finishDrag();expanded=!!value;panel.hidden=!expanded;launcher.hidden=expanded;
    launcher.setAttribute('aria-expanded',String(expanded));layout();remember();
    if(focus){if(expanded){const input=content.querySelector('[data-bot-input]');input?.focus({preventScroll:true});const messages=content.querySelector('[data-bot-messages]');if(messages)messages.scrollTop=messages.scrollHeight;}else launcher.focus({preventScroll:true});}
  }
  function reset(){finishDrag();positions[panelKey()]=null;positions[launcherKey()]=null;if(mobile())mobileSize=null;else panelSize=null;layout();remember();}
  function resizePanel(rect,edge,dx,dy){
    const view=viewport(),left=view.left+GAP,top=view.top+GAP,right=view.left+view.width-GAP,bottom=view.top+view.height-GAP;
    let width=rect.width,height=rect.height,x=rect.left,y=rect.top;
    if(edge.includes('e')||edge.includes('w')){
      const west=edge.includes('w'),maxWidth=Math.max(0,west?rect.right-left:right-rect.left);
      width=Math.min(maxWidth,Math.max(Math.min(MIN_WIDTH,maxWidth),rect.width+(west?-dx:dx)));
      if(west)x=rect.right-width;
    }
    if(edge.includes('n')||edge.includes('s')){
      const north=edge.includes('n'),maxHeight=Math.max(0,north?rect.bottom-top:bottom-rect.top);
      height=Math.min(maxHeight,Math.max(Math.min(mobile()?300:MIN_HEIGHT,maxHeight),rect.height+(north?-dy:dy)));
      if(north)y=rect.bottom-height;
    }
    if(mobile())mobileSize={width,height};else panelSize={width,height};applySize();position(panel,panelKey(),{x,y});
  }
  function bind(target,type,fn,options){target.addEventListener(type,fn,options);cleanup.push(()=>target.removeEventListener(type,fn,options));}
  function draggable(node,dragHandle,key,button=false){
    bind(dragHandle,'pointerdown',event=>{
      if(destroyed||event.isPrimary===false||event.button!==0)return;
      if(!button&&event.target.closest('button,a,input,textarea,select,summary'))return;
      const rect=node.getBoundingClientRect();drag={id:event.pointerId,handle:dragHandle,node,key:typeof key==='function'?key():key,startX:event.clientX,startY:event.clientY,x:rect.left,y:rect.top,moved:false};
      try{dragHandle.setPointerCapture(event.pointerId);}catch{}
    });
    bind(dragHandle,'pointermove',event=>{
      if(!drag||drag.handle!==dragHandle||drag.id!==event.pointerId)return;
      const dx=event.clientX-drag.startX,dy=event.clientY-drag.startY;
      if(!drag.moved&&Math.hypot(dx,dy)<5)return;
      drag.moved=true;host.classList.add('is-dragging');event.preventDefault();
      position(node,drag.key,{x:drag.x+dx,y:drag.y+dy});
    },{passive:false});
    for(const type of ['pointerup','pointercancel','lostpointercapture'])bind(dragHandle,type,event=>{if(drag?.id===event.pointerId)finishDrag();});
  }
  draggable(panel,handle,panelKey);draggable(launcher,launcher,launcherKey,true);
  for(const grip of panel.querySelectorAll('[data-roster-bot-resize]')){
    bind(grip,'pointerdown',event=>{
      if(destroyed||event.isPrimary===false||event.button!==0)return;
      finishDrag();event.preventDefault();event.stopPropagation();
      if(grip.tagName==='BUTTON')grip.focus({preventScroll:true});
      drag={id:event.pointerId,handle:grip,rect:panel.getBoundingClientRect(),edge:grip.dataset.rosterBotResize,startX:event.clientX,startY:event.clientY,moved:false};
      try{grip.setPointerCapture(event.pointerId);}catch{}
    });
    bind(grip,'pointermove',event=>{
      if(!drag||drag.handle!==grip||drag.id!==event.pointerId)return;
      const dx=event.clientX-drag.startX,dy=event.clientY-drag.startY;
      if(!drag.moved&&Math.hypot(dx,dy)<3)return;
      drag.moved=true;host.classList.add('is-resizing');event.preventDefault();
      resizePanel(drag.rect,drag.edge,dx,dy);
    },{passive:false});
    for(const type of ['pointerup','pointercancel','lostpointercapture'])bind(grip,type,event=>{if(drag?.id===event.pointerId)finishDrag();});
  }
  bind(panel.querySelector('[data-roster-bot-resize="se"]'),'keydown',event=>{
    if(event.key==='Home'){event.preventDefault();reset();return;}
    const steps={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]},step=steps[event.key];
    if(!step)return;
    event.preventDefault();const distance=event.shiftKey?40:16;
    resizePanel(panel.getBoundingClientRect(),'se',step[0]*distance,step[1]*distance);remember();
  });
  bind(launcher,'click',event=>{if(suppressClick){event.preventDefault();return;}setOpen(true);});
  bind(host.querySelector('[data-roster-bot-minimize]'),'click',()=>setOpen(false));
  bind(host.querySelector('[data-roster-bot-reset]'),'click',reset);
  bind(handle,'keydown',event=>{
    if(event.target!==handle)return;
    if(event.key==='Home'){event.preventDefault();reset();return;}
    const steps={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]},step=steps[event.key];
    if(!step)return;
    event.preventDefault();const rect=panel.getBoundingClientRect(),distance=event.shiftKey?40:16;
    position(panel,panelKey(),{x:rect.left+step[0]*distance,y:rect.top+step[1]*distance});remember();
  });
  bind(panel,'keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setOpen(false);}});
  bind(win,'resize',queueLayout);bind(win,'blur',finishDrag);
  if(win.visualViewport){bind(win.visualViewport,'resize',queueLayout);bind(win.visualViewport,'scroll',queueLayout);}
  const observer=new win.MutationObserver(()=>{if(!owner.isConnected||!isCurrent())destroy();});
  observer.observe(doc.body,{childList:true,subtree:true});
  function destroy(){
    if(destroyed)return;
    finishDrag();remember();destroyed=true;observer.disconnect();cleanup.splice(0).forEach(remove=>remove());
    if(frame)win.cancelAnimationFrame(frame);host.remove();if(currentWindow===controller)currentWindow=null;onDestroy();
  }
  const controller={content,setOpen,reset,destroy};currentWindow=controller;
  setOpen(expanded,{focus:false});
  return controller;
}
