(function () {
  'use strict';
  const motion=matchMedia('(prefers-reduced-motion: reduce)');
  const hover=matchMedia('(hover:hover)');
  document.querySelectorAll('[data-game-ribbon]').forEach(ribbon=>{
    const lanes=[...ribbon.querySelectorAll('.game-ribbon-lane')].map((element,index)=>({
      element,track:element.querySelector('.game-ribbon-track'),group:element.querySelector('.game-ribbon-group'),
      direction:Number(element.dataset.ribbonDirection)||1,index,unit:0,position:0,lastWritten:0,
      hovered:false,pressed:false,manualUntil:0
    }));
    let paused=motion.matches,visible=true,frame=0,lastTime=0,resizeFrame=0;
    function write(lane) {
      if(!lane.unit)return;
      const focusedCard=lane.element.contains(document.activeElement)&&document.activeElement.matches('.game-ribbon-card');
      if(!focusedCard)lane.position=((lane.position-lane.unit)%lane.unit+lane.unit)%lane.unit+lane.unit;
      lane.element.scrollLeft=lane.position;
      lane.lastWritten=lane.element.scrollLeft;
    }
    function measure() {
      resizeFrame=0;
      lanes.forEach(lane=>{
        const unit=lane.group.offsetWidth;
        if(!unit)return;
        const progress=lane.unit?(lane.position-lane.unit)/lane.unit:lane.index*0.12;
        lane.track.querySelectorAll('[data-ribbon-copy]').forEach(copy=>copy.remove());
        lane.unit=unit;
        const count=Math.ceil(lane.element.clientWidth/unit)+2;
        for(let i=0;i<count;i++) {
          const copy=lane.group.cloneNode(true);
          copy.dataset.ribbonCopy='';copy.setAttribute('aria-hidden','true');
          copy.querySelectorAll('a').forEach(link=>link.tabIndex=-1);
          if(i===0)lane.track.prepend(copy);else lane.track.append(copy);
        }
        lane.position=unit*(1+progress);write(lane);
      });
    }
    function animate(time) {
      frame=0;
      const elapsed=lastTime?Math.min(time-lastTime,50):0;
      lastTime=time;
      lanes.forEach(lane=>{
        if(lane.hovered||lane.pressed||lane.element.contains(document.activeElement)||time<lane.manualUntil)return;
        lane.position+=elapsed*0.03*lane.direction;write(lane);
      });
      schedule();
    }
    function schedule() {
      if(!paused&&visible&&!document.hidden&&!frame)frame=requestAnimationFrame(animate);
    }
    function update() {
      cancelAnimationFrame(frame);frame=0;lastTime=0;
      schedule();
    }
    lanes.forEach(lane=>{
      lane.element.addEventListener('pointerenter',event=>{if(hover.matches&&event.pointerType!=='touch')lane.hovered=true;});
      lane.element.addEventListener('pointerleave',()=>{lane.hovered=false;});
      lane.element.addEventListener('pointerdown',()=>{lane.pressed=true;});
      lane.element.addEventListener('wheel',()=>{lane.manualUntil=performance.now()+1500;},{passive:true});
      lane.element.addEventListener('scroll',()=>{
        if(Math.abs(lane.element.scrollLeft-lane.lastWritten)<=1)return;
        lane.position=lane.element.scrollLeft;
        lane.manualUntil=performance.now()+1500;write(lane);
      },{passive:true});
      lane.element.addEventListener('focusin',event=>{
        if(event.target.matches('.game-ribbon-card:focus-visible')) {
          lane.position=event.target.offsetLeft-(lane.element.clientWidth-event.target.offsetWidth)/2;
          write(lane);
        }
      });
      lane.element.addEventListener('keydown',event=>{
        if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
        event.preventDefault();
        lane.position=lane.element.scrollLeft+(event.key==='ArrowRight'?1:-1)*(lane.group.firstElementChild.offsetWidth+20);
        write(lane);
      });
    });
    function release() {
      lanes.forEach(lane=>{if(lane.pressed){lane.pressed=false;lane.manualUntil=performance.now()+1500;}});
    }
    document.addEventListener('pointerup',release);
    document.addEventListener('pointercancel',release);
    window.addEventListener('blur',()=>{release();lanes.forEach(lane=>{lane.hovered=false;});});
    document.addEventListener('visibilitychange',update);
    window.addEventListener('pagehide',()=>{cancelAnimationFrame(frame);frame=0;});
    window.addEventListener('pageshow',update);
    motion.addEventListener('change',()=>{paused=motion.matches;update();});
    if('ResizeObserver' in window)new ResizeObserver(()=>{
      if(!resizeFrame)resizeFrame=requestAnimationFrame(measure);
    }).observe(ribbon);
    else window.addEventListener('resize',measure);
    if('IntersectionObserver' in window)new IntersectionObserver(entries=>{
      visible=entries[0].isIntersecting;update();
    },{rootMargin:'100px'}).observe(ribbon);
    measure();update();
  });
})();
