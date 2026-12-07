(function () {
  'use strict';
  const root=document.querySelector('[data-preparation]');if(!root)return;
  const notes=root.querySelector('[data-preparation-notes]'),teams=['red','orange','yellow','green','cyan','blue','purple','pink'];
  const motion=matchMedia('(prefers-reduced-motion: reduce)'),visible=new Set();
  function syncVideo(video) {
    if(document.hidden||motion.matches||!visible.has(video)||video.dataset.failed){video.pause();return;}
    if(!video.src)video.src=video.dataset.src;
    video.play()?.catch(()=>{video.hidden=true;});
  }
  const observer='IntersectionObserver'in window?new IntersectionObserver(entries=>entries.forEach(entry=>{if(entry.isIntersecting)visible.add(entry.target);else visible.delete(entry.target);syncVideo(entry.target);}),{threshold:.1}):null;
  function watchVideos() {
    visible.clear();observer?.disconnect();
    notes.querySelectorAll('video').forEach(video=>{
      video.addEventListener('playing',()=>video.hidden=false);
      video.addEventListener('error',()=>{video.hidden=true;video.dataset.failed='true';});
      if(observer)observer.observe(video);else {visible.add(video);syncVideo(video);}
    });
  }
  function node(tag,className,text){const element=document.createElement(tag);element.className=className;if(text!==undefined)element.textContent=text;return element;}
  function render(items) {
    if(!Array.isArray(items)||!items.length)return;
    notes.querySelectorAll('video').forEach(video=>video.pause());
    notes.replaceChildren(...items.map((item,index)=>{
      const note=node('article','prep-note'),heading=node('div','prep-note-heading'),icon=node('img','');
      icon.src=item.icon||'/assets/stadium/'+teams[index%teams.length]+'.png';icon.alt='';icon.width=40;icon.height=40;
      const title=node('h3','');
      if(item.url){const link=node('a','',item.title),arrow=node('span','','↗');link.href=item.url;arrow.setAttribute('aria-hidden','true');link.append(arrow);title.append(link);}else title.textContent=item.title;
      heading.append(icon,title);note.append(heading,node('p','',item.body));
      if(item.image||item.loopVideo){
        const media=node('figure','prep-media');
        if(item.image){const image=node('img','');image.src=item.image;image.alt='';image.loading='lazy';media.append(image);}
        if(item.loopVideo){const video=node('video','');video.muted=true;video.playsInline=true;video.loop=true;video.preload='none';video.dataset.src=item.loopVideo;if(item.image)video.poster=item.image;media.append(video);}
        note.append(media);
      }
      return note;
    }));watchVideos();
  }
  function syncAll(){notes.querySelectorAll('video').forEach(syncVideo);}
  function renderCopy(copy){
    if(!copy)return;
    for(const [key,selector] of [['eyebrow','.prep-eyebrow'],['title','#preparation-title'],['lead','.prep-lead']]){
      const element=root.querySelector(selector);element.textContent=copy[key];element.hidden=!copy[key];
    }
    root.querySelector('.prep-links').setAttribute('aria-label',copy.title);
    root.querySelectorAll('[data-preparation-label]').forEach(element=>{element.textContent=copy[element.dataset.preparationLabel];});
    document.querySelectorAll('[data-preparation-cue]').forEach(element=>{element.textContent=copy.title;});
  }
  document.addEventListener('visibilitychange',syncAll);motion.addEventListener('change',syncAll);
  window.addEventListener('pagehide',()=>notes.querySelectorAll('video').forEach(video=>video.pause()));
  window.addEventListener('pageshow',syncAll);
  watchVideos();window.siteDataPromise?.then(data=>{renderCopy(data.preparation);render(data.eventFlow);}).catch(()=>{});
})();
