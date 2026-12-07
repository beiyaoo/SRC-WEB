 
(function () {
  'use strict';
  const selector='input[data-path="site.logo"],input[data-path="site.background"],input[data-flow-field="image"],input[data-flow-field="icon"],input[data-champion-field="skin"],input[data-champion-field="avatar"],input[data-cms-path]';
  const teams=['red','orange','yellow','green','cyan','blue','purple','pink'];
  function isImage(input) {
    return !input.dataset.cmsPath || /\.(logo|image|icon|skin|avatar)$/.test(input.dataset.cmsPath) || /^content\.media\./.test(input.dataset.cmsPath);
  }
  function fallback(input) {
    if(input.dataset.path==='site.logo')return '/assets/src-main-logo.png';
    if(input.dataset.path==='site.background'||input.dataset.flowField==='image'||input.dataset.cmsPath==='content.media.noticeScene')return '/assets/background.jpg';
    if(input.dataset.cmsPath==='content.media.liveFallbackIcon')return '/assets/stadium/blue.png';
    const heroTeam=input.dataset.cmsPath?.match(/^content\.media\.hero([A-Z][a-z]+)Icon$/);
    if(heroTeam)return '/assets/stadium/'+heroTeam[1].toLowerCase()+'.png';
    if(input.dataset.flowField==='icon')return '/assets/stadium/'+teams[Number(input.closest('[data-flow-edit]').dataset.flowEdit)%teams.length]+'.png';
    if(input.dataset.cmsPath?.endsWith('.icon')) {
      const slug=input.closest('[data-cms-card]')?.querySelector('[data-cms-path$=".slug"]')?.value;
      return '/assets/stadium/'+(slug==='registration'?'cyan':'green')+'.png';
    }
    return '';
  }
  function dataUrl(file) {
    return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('读取图片失败，请重新选择'));reader.readAsDataURL(file);});
  }
  function dimensions(url) {
    return new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve({width:img.naturalWidth,height:img.naturalHeight});img.onerror=()=>reject(new Error('图片无法打开，请选择有效图片'));img.src=url;});
  }
  function decorate(input) {
    if(input.dataset.imageEditor || !isImage(input))return;
    input.dataset.imageEditor='true';
    const editor=document.createElement('div');editor.className='admin-image-editor';
    const preview=document.createElement('img');preview.className='admin-image-preview';preview.alt='图片预览';preview.loading='lazy';preview.hidden=true;
    if(input.dataset.flowField==='icon'||input.dataset.championField||/\.(skin|avatar|icon)$/.test(input.dataset.cmsPath||'')||/Icon$/.test(input.dataset.cmsPath||''))preview.classList.add('admin-image-pixel');
    const controls=document.createElement('div');controls.className='admin-image-controls';
    const picker=document.createElement('input');picker.type='file';picker.hidden=true;
    const isSkin=input.dataset.championField==='skin'||input.dataset.cmsPath?.endsWith('.skin');
    picker.accept=isSkin?'image/png':'image/png,image/jpeg,image/webp,image/gif';picker.setAttribute('aria-label','选择本地图片');
    const upload=document.createElement('button');upload.type='button';upload.className='btn btn-ghost btn-sm';upload.textContent='上传本地图片';
    const status=document.createElement('span');status.className='admin-image-status';status.setAttribute('role','status');
    const hint=document.createElement('small');hint.className='admin-image-hint';hint.textContent=isSkin?'皮肤使用 64×64 或 64×32 的 PNG。上传后保存并生效。':'PNG / JPG / WebP / GIF，最多 8 MB。上传后保存并生效。';
    controls.append(upload,picker,hint,status);editor.append(preview,controls);input.after(editor);
    let timer;
    function showPreview() {
      const src=input.value.trim()||fallback(input);
      preview.hidden=!src;
      if(!src){preview.removeAttribute('src');return;}
      preview.onerror=()=>{preview.hidden=true;status.textContent='图片无法预览，请检查地址';};
      preview.onload=()=>{preview.hidden=false;};
      if(preview.getAttribute('src')!==src)preview.src=src;
    }
    input.addEventListener('input',()=>{clearTimeout(timer);status.textContent='';timer=setTimeout(showPreview,250);});
    upload.addEventListener('click',event=>{event.preventDefault();picker.click();});
    picker.addEventListener('change',async()=>{
      const file=picker.files[0];if(!file)return;
      const validTypes=isSkin?['image/png']:['image/png','image/jpeg','image/webp','image/gif'];
      if(!validTypes.includes(file.type)){status.textContent=isSkin?'皮肤请选择 PNG 图片':'请选择 PNG、JPG、WebP 或 GIF 图片';picker.value='';return;}
      if(file.size>8*1024*1024){status.textContent='图片不能超过 8 MB';picker.value='';return;}
      upload.disabled=true;input.disabled=true;status.textContent='正在上传…';
      try {
        const data=await dataUrl(file),size=await dimensions(data);
        if(isSkin&&(size.width!==64||![32,64].includes(size.height)))throw new Error('皮肤必须是 64×64 或 64×32 的 PNG');
        const res=await fetch('/api/admin/media',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mime:file.type,base64:data.slice(data.indexOf(',')+1)})});
        const result=await res.json();if(!res.ok||!result.ok)throw new Error(result.message||'图片上传失败，请重试');
        if(!input.isConnected)return;
        input.value=result.url;input.dispatchEvent(new Event('input',{bubbles:true}));clearTimeout(timer);showPreview();
        status.textContent='已上传，请点击“保存并生效”';
      } catch(error) {status.textContent=error.message||'图片上传失败，请重试';}
      finally {upload.disabled=false;input.disabled=false;picker.value='';}
    });
    showPreview();
  }
  function scan(){document.querySelectorAll(selector).forEach(decorate);}
  scan();new MutationObserver(scan).observe(document.getElementById('admin-main'),{childList:true,subtree:true});
})();
