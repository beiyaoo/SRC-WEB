import {esc,api} from './shared.js';
import {mailFailureInfo} from './mail-failures.js';

const hasRetry=mail=>mail?.status==='pending'&&typeof mail.error==='string'&&!!mail.error.trim();
const hasFailure=mail=>mail?.status==='failed'||hasRetry(mail);
const attempts=mail=>Number.isInteger(mail?.attempts)&&mail.attempts>=0?Math.min(mail.attempts,999):0;

const jobsFor=items=>items.flatMap(row=>[...(row.mail?[{...row,mail:row.mail,directConfirmation:false}]:[]),...(row.directMail?[{...row,mail:row.directMail,directConfirmation:true}]:[])]);
const inFlight=items=>jobsFor(items).some(({mail})=>['pending','sending'].includes(mail.status));

export function renderMailCard(mail,{directConfirmation=false}={}){
  if(!hasFailure(mail))return '';
  const info=mailFailureInfo(mail.error),retry=hasRetry(mail);
  return `<div class="mail-delivery-alert${retry?' is-retrying':''}"><strong>${retry?'上次发件失败，等待自动重试':'邮件发送失败'} · ${esc(info.title)}</strong><p><b>原因：</b>${esc(info.reason)}</p><p><b>处理建议：</b>${esc(info.action)}</p><p class="mail-delivery-attempts">已尝试 ${attempts(mail)} 次。${retry?'系统会自动重试，可刷新查看状态。':directConfirmation?'自动重试已停止；处理原因后，可点击此玩家的「重试邮件」，原有资格不变。':'自动重试已停止；处理原因后，可点击此玩家的「重试邮件」。'}</p></div>`;
}

export function renderPlayerMail(row){
  return renderMailCard(row.directMail||row.mail,{directConfirmation:!!row.directMail})+
    (row.mail?.status==='failed'||row.directMail?.status==='failed'?`<button type="button" class="text-button" data-retry="${esc(row.id)}">重试邮件</button>`:'');
}

export function watchMailStatus({roundId,workspace,items,onUpdate=()=>{}}){
  let current=items,timer=null,controller=null,stopped=false;
  const parent=workspace.parentNode;
  const observer=new MutationObserver(()=>{if(!workspace.isConnected)stop();});
  if(parent)observer.observe(parent,{childList:true});
  function stop(){stopped=true;clearTimeout(timer);controller?.abort();observer.disconnect();}
  function schedule(){
    if(stopped||!workspace.isConnected)return stop();
    if(inFlight(current))timer=setTimeout(read,5000);
    else observer.disconnect();
  }
  async function read(){
    if(stopped||!workspace.isConnected)return stop();
    controller=new AbortController();
    const deadline=setTimeout(()=>controller.abort(),7000);
    try{
      const response=await api('/api/admin/roster?round='+encodeURIComponent(roundId),{signal:controller.signal});
      if(stopped||!workspace.isConnected)return;
      current=response.items;
      onUpdate(current);
    }catch(error){
      if([401,403].includes(error.status))return stop();
      // Retain the last known state while the network recovers; never touch edits.
    }finally{clearTimeout(deadline);controller=null;schedule();}
  }
  schedule();
  return stop;
}
