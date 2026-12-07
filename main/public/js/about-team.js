(function () {
  'use strict';
  const root=document.querySelector('[data-team-showcase]');if(!root)return;
  const feature=root.querySelector('.team-feature'),stage=root.querySelector('.team-stage'),roster=root.querySelector('.team-roster');
  const fallbackSkin='/assets/default-player-skin.png',fallbackAvatar='/assets/default-player-avatar.svg';
  let members=[],selected=-1,generation=0,viewer,visible=false,library;
  const escape=value=>String(value||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function image(src) {
    return new Promise((resolve,reject)=>{
      const img=new Image();img.crossOrigin='anonymous';
      const timer=setTimeout(()=>{img.onload=img.onerror=null;reject(Error('timeout'));},8000);
      img.onload=()=>{clearTimeout(timer);resolve(img);};img.onerror=()=>{clearTimeout(timer);reject(Error('unavailable'));};img.src=src;
    });
  }
  function dispose(){if(viewer){viewer.dispose();viewer.renderer.forceContextLoss();viewer=null;}}
  async function select(index) {
    if(!members[index])return;
    selected=index;const current=++generation,member=members[index];dispose();
    root.querySelector('[data-member-id]').textContent=member.id;
    root.querySelector('[data-member-role]').textContent=member.role;
    root.querySelector('[data-member-bio]').textContent=member.bio;
    roster.querySelectorAll('button').forEach((button,i)=>button.setAttribute('aria-pressed',String(i===index)));
    stage.replaceChildren();delete stage.dataset.fallback;delete stage.dataset.renderer;stage.dataset.state='loading';
    const fallback=document.createElement('img');fallback.src=fallbackAvatar;fallback.alt='问号皮肤';fallback.className='team-fallback';stage.append(fallback);
    if(!visible)return;
    let currentViewer;
    try {
      library ||= import('/vendor/skin3d/skin3d.js').catch(error=>{library=null;throw error;});
      const lib=await library;if(current!==generation)return;
      const canvas=document.createElement('canvas');canvas.setAttribute('role','img');canvas.setAttribute('aria-label',member.id+' 的 Minecraft 角色');stage.append(canvas);
      currentViewer=new lib.Render({canvas,width:stage.clientWidth,height:stage.clientHeight,zoom:.93,fov:30,enableRotation:false,allowZoom:false,renderPaused:true,pixelRatio:Math.min(devicePixelRatio,2)});viewer=currentViewer;viewer.controls.enabled=false;canvas.style.touchAction="pan-y pinch-zoom";canvas.style.pointerEvents="none";
      try {
        const texture=await image(member.skin||fallbackSkin);if(current!==generation)return;
        await currentViewer.loadSkin(texture);
      }catch {
        if(current!==generation)return;
        const texture=await image(fallbackSkin);if(current!==generation)return;
        await currentViewer.loadSkin(texture);stage.dataset.fallback='true';
      }
      if(current!==generation)return;
      currentViewer.animation=null;currentViewer.autoRotate=false;currentViewer.renderPaused=true;
      const skin=currentViewer.playerObject.skin;
      const pose=member.pose||'fold';
      if(pose==='idle'){skin.leftArm.rotation.z=.07;skin.rightArm.rotation.z=-.07;}
      else if(pose==='wave'){skin.leftArm.rotation.set(-2.55,0,.22);skin.head.rotation.z=-.03;}
      else if(pose==='cheer'){skin.leftArm.rotation.z=2.6;skin.rightArm.rotation.z=-2.6;skin.head.rotation.x=-.12;}
      else if(pose==='salute'){skin.rightArm.rotation.set(-2.6,-.25,-.45);skin.head.rotation.y=-.08;}
      else if(pose==='run'){skin.leftArm.rotation.x=1;skin.rightArm.rotation.x=-1;skin.leftLeg.rotation.x=-.65;skin.rightLeg.rotation.x=.65;}
      else if(pose==='hero'){skin.rightArm.rotation.set(-.25,0,-.65);skin.leftArm.rotation.set(-.25,0,.65);skin.leftLeg.rotation.z=.1;skin.rightLeg.rotation.z=-.1;}
      else if(pose==='point'){skin.leftArm.rotation.set(-1.5,0,.45);skin.head.rotation.y=.18;}
      else {skin.rightArm.rotation.set(-1.22,.08,.86);skin.leftArm.rotation.set(-1.02,-.16,-1.1);skin.rightArm.position.set(-4.5,-2.5,1.8);skin.leftArm.position.set(4,-3.1,2.6);skin.head.rotation.set(.04,-.07,-.03);}
      stage.dataset.pose=pose;
      currentViewer.playerObject.rotation.set(-.04,.15,0);currentViewer.globalLight.intensity=3;currentViewer.cameraLight.intensity=.65;currentViewer.render();
      fallback.remove();stage.dataset.state='ready';stage.dataset.renderer='skin3d';
      feature.classList.remove('member-enter');requestAnimationFrame(()=>{if(current===generation)feature.classList.add('member-enter');});
    }catch {
      if(current!==generation)return;
      dispose();stage.querySelector('canvas')?.remove();stage.dataset.state='fallback';
    }
  }
  roster.addEventListener('click',event=>{const button=event.target.closest('[data-member-index]');if(button&&Number(button.dataset.memberIndex)!==selected)select(Number(button.dataset.memberIndex));});
  new ResizeObserver(()=>{if(viewer){viewer.setSize(stage.clientWidth,stage.clientHeight);viewer.render();}}).observe(stage);
  if('IntersectionObserver' in window){const observer=new IntersectionObserver(entries=>{if(entries[0].isIntersecting){visible=true;observer.disconnect();if(members.length)select(Math.max(0,selected));}},{rootMargin:'200px'});observer.observe(root);}else visible=true;
  window.siteDataPromise?.then(data=>{
    members=Array.isArray(data.members)?data.members:[];if(!members.length)return;
    roster.innerHTML=members.map((member,index)=>`<button type="button" class="team-member" data-member-index="${index}" aria-pressed="false"><img src="${escape(member.avatar)||fallbackAvatar}" alt="" width="48" height="48" loading="lazy"><span><strong>${escape(member.id)}</strong><small>${escape(member.role)}</small></span><span class="team-member-arrow" aria-hidden="true">↗</span></button>`).join('');
    roster.querySelectorAll('img').forEach(img=>img.addEventListener('error',()=>{if(!img.dataset.fallback){img.dataset.fallback='true';img.src=fallbackAvatar;}}));select(0);
  }).catch(()=>{});
})();
