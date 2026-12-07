(() => {
  'use strict';
  let generation=0;
  function host(){
    let node=document.querySelector('[data-site-filing]');
    if(node)return node;
    let footer=document.querySelector('footer.site-footer,footer.footer');
    if(!footer){footer=document.createElement('footer');footer.className='src-filing-footer src-credit-footer';document.body.append(footer);}
    node=document.createElement('nav');node.className='src-site-filing';node.dataset.siteFiling='';node.setAttribute('aria-label','网站备案信息');node.hidden=true;footer.append(node);return node;
  }
  function safeUrl(value){try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password?url.href:'';}catch{return '';}}
  function credit(node){
    const parent=node.parentElement;if(parent.querySelector('[data-site-credit]'))return;
    const text=document.createElement('small');text.className='src-site-credit';text.dataset.siteCredit='';text.lang='en';text.textContent='Made by Beiyao and Codex';parent.append(text);
  }
  async function refresh(){
    const current=++generation;
    credit(host());
    try{
      const response=await fetch('/api/site-footer',{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(5000)});
      if(!response.ok)return;
      const filing=(await response.json()).filing;if(current!==generation||!filing)return;
      const nodes=[];
      for(const [number,link] of [['icpNumber','icpUrl'],['policeNumber','policeUrl']]){
        if(typeof filing[number]!=='string'||!filing[number].trim())continue;
        const url=safeUrl(filing[link]),item=document.createElement(url?'a':'span');item.textContent=filing[number];
        if(url){item.href=url;item.target='_blank';item.rel='noopener noreferrer';}
        nodes.push(item);
      }
      const node=host();node.replaceChildren(...nodes);node.hidden=nodes.length===0;
    }catch{}
  }
  refresh();
  window.addEventListener('pageshow',refresh);
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refresh();});
  setInterval(()=>{if(document.visibilityState==='visible')refresh();},30000);
})();
