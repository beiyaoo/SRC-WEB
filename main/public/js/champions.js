(function () {
  'use strict';
  const section = document.getElementById('champions');
  if (!section) return;
  const display = document.getElementById('champion-display');
  const select = document.getElementById('champion-season');
  const funDisplay=document.getElementById('champion-fun-display'),funSelect=document.getElementById('champion-fun-season');
  const emptyFunMarkup=funDisplay.innerHTML;
  let funRecords=[];
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const fallbackSkin='/assets/default-player-skin.png', fallbackAvatar='/assets/default-player-avatar.svg';
  function skinImage(src) {
    return new Promise((resolve,reject)=>{
      const img=new Image();img.crossOrigin='anonymous';
      const timer=setTimeout(()=>{img.onload=img.onerror=null;reject(new Error('Skin timed out'));},8000);
      img.onload=()=>{clearTimeout(timer);resolve(img);};
      img.onerror=()=>{clearTimeout(timer);reject(new Error('Skin unavailable'));};
      img.src=src;
    });
  }
  function fireworks(card) {
    let last=-Infinity;
    const launch=()=>{
      if(motion.matches || document.hidden || performance.now()-last<1800)return;
      last=performance.now();
      const layer=document.createElement('div');layer.className='champion-fireworks';layer.setAttribute('aria-hidden','true');
      for(let burst=0;burst<3;burst++)for(let i=0;i<18;i++) {
        const spark=document.createElement('i'),angle=i*Math.PI/9,distance=35+Math.random()*55;
        spark.style.cssText=`left:${20+burst*30}%;top:${25+(burst%2)*25}%;--x:${Math.cos(angle)*distance}px;--y:${Math.sin(angle)*distance}px;--delay:${burst*140}ms;--spark:${['#fff7de','#b56630','#fff','#da8642'][i%4]}`;
        layer.append(spark);
      }
      card.append(layer);setTimeout(()=>layer.remove(),1700);
    };
    card.addEventListener('pointerenter',launch);card.addEventListener('focus',launch);card.addEventListener('click',launch);
    card.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();launch();}});
  }
  let records = [], viewers = [], visible = false, generation = 0, library;
  let entryObserver, ready=false, entered=false;
  const escape = value => String(value || '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function loadLibrary() {
    if (!library) library = import('/vendor/skin3d/skin3d.js').catch(error=>{library=null;throw error;});
    return library;
  }
  function dispose() {
    viewers.forEach(viewer=>{viewer.dispose();viewer.renderer.forceContextLoss();});
    viewers=[];
  }
  function sync() {
    viewers.forEach(viewer=>{viewer.renderPaused=true;});
    reveal();
  }
  function reveal() {
    if(!ready || (!entered && !motion.matches))return;
    const team=display.querySelector('.champion-team'), current=generation;
     
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if(current===generation && team?.isConnected){team.classList.add('is-entered');display.querySelector('.champion-season-backdrop')?.classList.add('is-entered');}
    }));
  }
  function watchEntry() {
    entryObserver?.disconnect();ready=false;entered=false;
    const team=display.querySelector('.champion-team');if(!team)return;
    team.classList.add('is-staged');
    if('IntersectionObserver' in window) {
      entryObserver=new IntersectionObserver(entries=>{
        if(entries[0].isIntersecting){entered=true;reveal();entryObserver.disconnect();}
      },{threshold:.15,rootMargin:'0px 0px -5% 0px'});
      entryObserver.observe(team);
    } else entered=true;
  }
  function setPose(viewer, pose, facing) {
    const skin=viewer.playerObject.skin;
    viewer.animation=null;
    viewer.autoRotate=false;
    viewer.renderPaused=true;
    if(pose === 'wave') {
      skin.leftArm.rotation.set(-2.55,0,.22);
      skin.rightArm.rotation.z=-.08;
      skin.head.rotation.set(.04,-.08,-.03);
    } else if(pose === 'idle') {
      skin.leftArm.rotation.z=.07;
      skin.rightArm.rotation.z=-.07;
    } else if(pose==='cheer') {
      skin.leftArm.rotation.set(0,0,2.6);skin.rightArm.rotation.set(0,0,-2.6);
      skin.head.rotation.x=-.12;
    } else if(pose==='salute') {
      skin.rightArm.rotation.set(-2.6,-.25,-.45);skin.head.rotation.y=-.08;
    } else if(pose==='run') {
      skin.leftArm.rotation.x=1;skin.rightArm.rotation.x=-1;
      skin.leftLeg.rotation.x=-.65;skin.rightLeg.rotation.x=.65;
    } else if(pose==='hero') {
      skin.rightArm.rotation.set(-.25,0,-.65);skin.leftArm.rotation.set(-.25,0,.65);
      skin.leftLeg.rotation.z=.1;skin.rightLeg.rotation.z=-.1;
    } else if(pose==='point') {
      skin.leftArm.rotation.set(-1.5,0,.45);skin.head.rotation.y=.18;
    } else {
      skin.rightArm.rotation.set(-1.22,.08,.86);
      skin.leftArm.rotation.set(-1.02,-.16,-1.1);
      skin.rightArm.position.set(-4.5,-2.5,1.8);
      skin.leftArm.position.set(4,-3.1,2.6);
      skin.body.rotation.y=-.08;
      skin.head.rotation.set(.04,-.07,-.03);
      skin.leftLeg.rotation.set(-.06,.04,.05);
      skin.rightLeg.rotation.set(.12,-.03,-.08);
    }
    viewer.playerObject.rotation.set(-.04,Number(facing)||0,0);
    viewer.globalLight.intensity=3;
    viewer.cameraLight.intensity=.65;
  }
  async function mount() {
    if(!visible) return;
    const current=generation;
    const nodes=Array.from(display.querySelectorAll('[data-skin]')).filter(node=>!node.dataset.started);
    if(!nodes.length) {if(!display.querySelector('[data-skin]')){ready=true;reveal();}return;}
    nodes.forEach(node=>{node.dataset.started='true';});
    await Promise.all(nodes.map(async node=>{
      let viewer;
      try {
        if(current!==generation || !node.dataset.skin)return;
        const lib=await loadLibrary();
        if(current!==generation)return;
        const canvas=document.createElement('canvas');
        canvas.setAttribute('aria-label',(node.dataset.id||'待公布队员')+' 的 Minecraft 角色');canvas.setAttribute('role','img');
        node.append(canvas);
        viewer=new lib.Render({canvas,width:Math.max(1,node.clientWidth),height:node.clientHeight,zoom:.97,fov:30,enableRotation:false,allowZoom:false,renderPaused:true,preserveDrawingBuffer:true,pixelRatio:Math.min(devicePixelRatio,2)});
        viewer.controls.enabled=false;
        canvas.style.touchAction='pan-y pinch-zoom';canvas.style.pointerEvents='none';
        viewers.push(viewer);
        try {
          const image=await skinImage(node.dataset.skin);
          if(current!==generation || viewer.disposed)return;
          await viewer.loadSkin(image);
        } catch {
          if(current!==generation || viewer.disposed)return;
          const image=await skinImage(fallbackSkin);
          if(current!==generation || viewer.disposed)return;
          await viewer.loadSkin(image);node.dataset.fallback='true';
        }
        if(current!==generation || viewer.disposed) return;
        setPose(viewer,node.dataset.pose,node.dataset.facing);
        viewer.render();
        node.classList.add('has-skin');
        node.dataset.skinReady='true';
        node.dataset.renderer='skin3d';
        sync();
      } catch {
        if(viewer && !viewer.disposed) {viewers=viewers.filter(item=>item!==viewer);viewer.dispose();}
        node.querySelector('canvas')?.remove();
        node.classList.add('skin-unavailable');
        node.setAttribute('aria-label','皮肤暂未加载，队员 '+node.dataset.id);
        const img=document.createElement('img');img.src=fallbackAvatar;img.alt='默认玩家头像';img.className='champion-render-fallback';node.append(img);
      }
    }));
    if(current===generation){ready=true;reveal();}
  }
  function render() {
    generation++;dispose();
    const record=records[Number(select.value)||0] || {season:'资料待填写',players:[]};
    const players=record.players.length?record.players:Array.from({length:4},()=>({id:'',skin:'',pose:'idle'}));
    const facing=players.length===4?[-.55,-.18,.18,.55]:[-.55,0,.55];
    display.innerHTML=`<article class="champion-main" tabindex="0" aria-label="正赛冠军，悬停或点击庆祝"><div class="champion-card-heading"><div><p class="section-eyebrow">CHAMPIONS</p><h3>正赛</h3></div><span class="champion-season-label">${escape(record.season)}</span></div><span class="champion-season-backdrop" aria-hidden="true">${escape(records.length?record.season:"待公布")}</span><div class="champion-team" data-team-size="${players.length}">${players.map((player,index)=>{const reserved=!player.id&&!player.skin;return `<div class="champion-player${reserved?' is-reserved':''}"><span class="champion-id">${escape(player.id)||'待公布'}</span><div class="champion-model"${reserved?'':` data-skin="${escape(player.skin)||fallbackSkin}"`} data-id="${escape(player.id)}" data-pose="${escape(player.pose)}" data-facing="${facing[index]}"><div class="player-placeholder" aria-label="${reserved?'冠军队员预留位置':player.skin?'皮肤加载中':'皮肤待填写'}"><i></i><span></span><b></b></div></div></div>`;}).join('')}</div></article>`;
    fireworks(display.querySelector('.champion-main'));
    watchEntry();
    mount();
    mainPager?.sync();
  }
  function renderFun() {
    funPager?.sync();
    const record=funRecords[Number(funSelect.value)||0];
    if(!record){funDisplay.innerHTML=emptyFunMarkup;return;}
    funDisplay.innerHTML=`<article class="champion-fun"><span class="champion-season-label">${escape(record.season)}</span><div class="champion-avatars" data-team-size="${record.players.length}">${record.players.length?record.players.map(player=>`<div class="champion-avatar"><span class="avatar-frame"><span class="avatar-placeholder" aria-hidden="true"></span><img src="${escape(player.avatar)||fallbackAvatar}" alt="" loading="lazy"></span><span>${escape(player.id)||'—'}</span></div>`).join(''):'<span class="champion-empty">资料待填写</span>'}</div></article>`;
    funDisplay.querySelectorAll('img').forEach(img=>img.addEventListener('error',()=>{if(!img.dataset.fallback){img.dataset.fallback='true';img.src=fallbackAvatar;}}));
    funDisplay.querySelectorAll('.avatar-frame img').forEach(async img=>{
      const match=/^\/api\/player-avatars\/([a-f\d]{64})\.svg$/.exec(img.getAttribute('src'));
      if(!match)return;
      try {
        const skin=await skinImage('/api/player-skins/'+match[1]+'.png');
        if(!img.isConnected || skin.naturalWidth!==64 || ![32,64].includes(skin.naturalHeight))return;
        const {createPixelAvatar,skinFacePixels,paintPixelAvatar}=await import('/js/pixel-avatar.js');
        if(!img.isConnected)return;
        const svg=createPixelAvatar('玩家头像','');svg.setAttribute('aria-hidden','true');
        paintPixelAvatar(svg,skinFacePixels(skin));img.replaceWith(svg);
      } catch {}
    });
  }
   
  function pager(host, control, list, title) {
    const nav=document.createElement('div');nav.className='champion-pager';nav.setAttribute('aria-label',title+'届次切换');
    const back=document.createElement('button'),forward=document.createElement('button'),rail=document.createElement('div'),status=document.createElement('span');
    back.type=forward.type='button';back.textContent='←';forward.textContent='→';
    back.setAttribute('aria-label',title+'上一届');forward.setAttribute('aria-label',title+'下一届');
    back.setAttribute('aria-controls',host.id);forward.setAttribute('aria-controls',host.id);
    rail.className='champion-season-rail';status.className='champion-page-status';status.setAttribute('aria-live','polite');
    nav.append(back,rail,forward,status);
    const wrap=document.createElement('div');wrap.className='champion-carousel'+(host===funDisplay?' champion-carousel-fun':'');host.before(wrap);wrap.append(host,nav);
    host.tabIndex=0;host.setAttribute('role','region');host.setAttribute('aria-label',title+'往届冠军，可左右滑动或使用左右方向键切换届次');
    let pointer=null,lastWheel=0,swipedAt=0;
    function change(index) {
      const count=list().length,previous=Number(control.value)||0;
      index=Math.max(0,Math.min(count-1,index));if(!count||index===previous)return;
      control.value=String(index);control.dispatchEvent(new Event('change'));
      if(host===funDisplay&&!motion.matches)host.animate([{opacity:0,transform:'translateY(18px)'},{opacity:1,transform:'translateY(0)'}],{duration:850,easing:'ease-out'});
    }
     
    back.onclick=()=>change(Number(control.value)+1);forward.onclick=()=>change(Number(control.value)-1);
    host.style.touchAction='pan-y pinch-zoom';
    host.addEventListener('pointerdown',event=>{if(event.button!==0||event.target.closest('a,button,select'))return;pointer={x:event.clientX,y:event.clientY,id:event.pointerId};host.setPointerCapture(event.pointerId);});
    host.addEventListener('pointerup',event=>{
      if(!pointer||pointer.id!==event.pointerId)return;
      const dx=event.clientX-pointer.x,dy=event.clientY-pointer.y;pointer=null;
      if(Math.abs(dx)>45&&Math.abs(dx)>Math.abs(dy)*1.3){swipedAt=performance.now();change(Number(control.value)+(dx<0?1:-1));}
    });
    host.addEventListener('pointercancel',()=>{pointer=null;});
    host.addEventListener('click',event=>{if(performance.now()-swipedAt<400){event.preventDefault();event.stopPropagation();}},true);
    host.addEventListener('wheel',event=>{
      if(event.ctrlKey||Math.abs(event.deltaX)<8||Math.abs(event.deltaX)<=Math.abs(event.deltaY))return;
      const index=Number(control.value)||0,direction=event.deltaX>0?1:-1;
      if(index+direction<0||index+direction>=list().length)return;
      event.preventDefault();if(performance.now()-lastWheel<480)return;
      lastWheel=performance.now();change(index+direction);
    },{passive:false});
    host.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight'].includes(event.key)||event.target.closest('select,input,button'))return;event.preventDefault();change(Number(control.value)+(event.key==='ArrowLeft'?1:-1));});
    return {sync(){
      const records=list(),index=Number(control.value)||0;
      back.disabled=records.length<2||index>=records.length-1;forward.disabled=records.length<2||index===0;
      status.textContent=records.length?`${index+1} / ${records.length}`:'';
      if(rail.children.length!==records.length){rail.replaceChildren(...records.map((record,i)=>{const button=document.createElement('button');button.type='button';button.textContent=record.season;button.onclick=()=>change(i);return button;}));}
      Array.from(rail.children).forEach((button,i)=>button.setAttribute('aria-pressed',String(i===index)));
      const active=rail.children[index];if(active)rail.scrollTo({left:active.offsetLeft-rail.children[0].offsetLeft,behavior:motion.matches?'instant':'smooth'});
    }};
  }
  const mainPager=pager(display,select,()=>records,'正赛'),funPager=pager(funDisplay,funSelect,()=>funRecords,'B 系列赛');
  select.addEventListener('change',render);
  funSelect.addEventListener('change',renderFun);
  new ResizeObserver(()=>viewers.forEach(viewer=>{
    const node=viewer.canvas.parentElement;if(!node)return;
    viewer.setSize(Math.max(1,node.clientWidth),node.clientHeight);viewer.render();
  })).observe(display);
  if('IntersectionObserver' in window) new IntersectionObserver(entries=>{
    visible=entries[0].isIntersecting;sync();if(visible)mount();
  },{rootMargin:'400px'}).observe(section);
  else visible=true;
  document.addEventListener('visibilitychange',sync);
  motion.addEventListener('change',sync);
  window.addEventListener('pagehide',()=>viewers.forEach(viewer=>{viewer.renderPaused=true;}));
  window.addEventListener('pageshow',sync);
  if(window.siteDataPromise) window.siteDataPromise.then(data=>{
    records=Array.isArray(data.champions?.main)?data.champions.main:[];
    funRecords=Array.isArray(data.champions?.fun)?data.champions.fun:[];
    for(const [control,list] of [[select,records],[funSelect,funRecords]]) {
      control.parentElement.hidden=!list.length;
      control.replaceChildren(...list.map((record,index)=>{
        const option=document.createElement('option');option.value=index;option.textContent=record.season;return option;
      }));
    }
    render();renderFun();
  }).catch(()=>{render();renderFun();});
})();
