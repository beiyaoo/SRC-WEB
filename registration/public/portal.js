import {$,esc,api,toast,dateTime} from './shared.js';
import {wireRoundCards} from './round-card.js';
import {showQuestionnaireDialog,answerList} from './questionnaire-dialog.js';
import {clearWithdrawnEditDraft,confirmWithdrawal,requestWithdrawal,withdrawalCountText,withdrawalResultText} from './withdraw-submission.js';
let player=null,view=location.hash==='#mine'?'mine':'all',items=[],rounds=[],generation=0;
let withdrawing=false;
const stateClass=s=>s==='正在报名'?'open':s==='即将开始'?'upcoming':'';
const error=e=>`<div class="portal-error"><h2>暂时无法加载</h2><p>${esc(e.message)}</p><button class="button subtle" id="retry">重试</button></div>`;
const applyUrl=id=>player?'/apply?round='+encodeURIComponent(id):'/login?next='+encodeURIComponent('/apply?round='+encodeURIComponent(id));
const closedMessage=status=>status==='即将开始'?'开放后即可填写问卷':status==='已暂停'?'报名已暂停，请等待管理组重新开放':'请在「我的报名信息」查看报名进度';
const withdrawAction=record=>record.canWithdraw?'<button class="button subtle small" type="button" data-withdraw-submission>撤回报名</button>':'';

function wireWithdrawal(container, record) {
  const button=container.querySelector('[data-withdraw-submission]');
  if (!button) return;
  button.onclick=async()=>{
    if (withdrawing || !confirmWithdrawal(record)) return;
    withdrawing=true;
    ++generation;
    button.disabled=true;
    try {
      const result=await requestWithdrawal(record.id);
      clearWithdrawnEditDraft(player.uuid,result.roundId,record.id);
      if ($('#submission-dialog').open) $('#submission-dialog').close();
      toast(withdrawalResultText(result));
    } catch (error) {
      toast(error.message);
    } finally {
      withdrawing=false;
      button.disabled=false;
      await load();
    }
  };
}

function eventInfo(id){
  const round=rounds.find(item=>item.id===id);if(!round)return;
  showQuestionnaireDialog($('#submission-dialog'),{
    title:round.title,subtitle:round.status,closeLabel:'关闭赛事详情',
    body:`<p>${esc(round.description)}</p><dl class="edition-meta"><dt>比赛时间</dt><dd>${round.events.map(event=>`${esc(event.name)} · ${esc(event.date.replace('T',' '))}（北京时间）`).join('<br>')||'比赛时间待公布'}</dd><dt>报名开始</dt><dd>${round.start?esc(round.start.replace('T',' '))+'（北京时间）':'待公布'}</dd><dt>报名截止</dt><dd>${round.deadline?esc(round.deadline.replace('T',' '))+'（北京时间）':'待公布'}</dd><dt>已提交报名</dt><dd>${round.total} 人</dd></dl>`,
    footer:round.status==='正在报名'?`<a class="button primary" href="${applyUrl(round.id)}">填写报名问卷 →</a>`:`<p class="note-muted">${closedMessage(round.status)}</p>`
  });
}
async function load(){if(withdrawing)return;const current=++generation;
  document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===view));
  try{
    if(view==='all'){
      const data=await api('/api/rounds');if(current!==generation)return;rounds=data.items;
      $('#portal-content').innerHTML=rounds.length?`<div class="edition-grid">${rounds.map(r=>`<article class="edition-card" data-round-card="${esc(r.id)}" role="button" aria-haspopup="dialog" tabindex="0" aria-label="查看 ${esc(r.title)} 的赛事信息"><span class="edition-state ${stateClass(r.status)}">${esc(r.status)}</span><h2>${esc(r.title)}</h2><p>${esc(r.description)}</p><div class="edition-meta">${r.events.map(e=>`${esc(e.name)} · ${esc(e.date.replace('T',' '))}（北京时间）`).join('<br>')}<br>${r.total} 人已提交${r.start?`<br>报名开始：${esc(r.start.replace('T',' '))}`:''}${r.deadline?`<br>报名截止：${esc(r.deadline.replace('T',' '))}`:''}</div><div class="button-row"><button class="button subtle small" data-event-info="${esc(r.id)}">查看赛事信息</button>${r.status==='正在报名'?`<a class="button primary" href="${applyUrl(r.id)}">填写报名问卷 →</a>`:`<span class="note-muted">${closedMessage(r.status)}</span>`}</div></article>`).join('')}</div>`:'<div class="empty-state"><h2>活动正在筹备中</h2><p>新一届报名会在这里公布。</p></div>';
      wireRoundCards($('#portal-content'),eventInfo);
      document.querySelectorAll('[data-event-info]').forEach(button=>button.onclick=()=>eventInfo(button.dataset.eventInfo));
    }else{
      if(!player){$('#portal-content').innerHTML='<div class="empty-state"><h2>登录后查看你的报名</h2><a class="button primary" href="/login?next=%2F%23mine">玩家登录 →</a></div>';return;}
      const data=await api('/api/player/submissions');if(current!==generation)return;items=data.items;
      $('#portal-content').innerHTML=items.length?`<div class="edition-grid">${items.map(r=>`<article class="edition-card"><span class="edition-state ${stateClass(r.roundStatus)}">${esc(r.roundStatus)}</span><h2>${esc(r.title)}</h2><p class="edition-meta">${esc(r.player)} · ${dateTime(r.createdAt)} 提交</p><div class="offer-progress"><strong>${esc(r.label)}</strong>${r.offer?.team?`队伍：${esc(r.offer.team)}<br>`:''}${r.offer?.state==='queued'?'邀请邮件待发送，成功发送后开始确认倒计时。':r.offer?.state==='sent'?`请在 <span class="offer-deadline">${dateTime(new Date(r.offer.deadline).toISOString())}</span>（北京时间）前确认。`:r.offer?.state==='confirmed'?'你的确认已保存。':r.label==='已提交'?'管理组正在处理报名，请留意本站和邮箱。':r.label.startsWith('报名成功')?'已入选，等待管理组发送确认邀请。':''}</div><div class="button-row"><button class="button subtle small" data-detail="${esc(r.id)}">查看问卷</button>${r.canEdit?`<a class="button subtle small" href="/apply?round=${encodeURIComponent(r.roundId)}&edit=${encodeURIComponent(r.id)}">修改问卷</a>`:''}${r.offer?.state==='sent'?`<button class="button primary small" data-confirm="${esc(r.id)}">${r.offer.role==='substitute'?'确认替补资格':'确认参赛'}</button>`:''}</div></article>`).join('')}</div>`:'<div class="empty-state"><h2>还没有报名记录</h2><p>去「所有报名信息」选择正在报名的活动。</p></div>';
      document.querySelectorAll('[data-detail]').forEach(b=>b.onclick=()=>detail(b.dataset.detail));
      $('#portal-content').querySelectorAll('article.edition-card').forEach((card,index)=>{
        const record=items[index];
        if (!record?.canWithdraw) return;
        const actions=card.querySelector('.button-row');
        actions.insertAdjacentHTML('beforeend',withdrawAction(record));
        const count=document.createElement('p');
        count.className='note-muted';
        count.textContent=withdrawalCountText(record);
        actions.after(count);
        wireWithdrawal(card,record);
      });
      document.querySelectorAll('[data-confirm]').forEach(b=>b.onclick=async()=>{if(!confirm('确认接受本届邀请？'))return;b.disabled=true;try{await api('/api/player/confirm-offer',{method:'POST',body:JSON.stringify({submissionId:b.dataset.confirm})});toast('确认成功');await load();}catch(e){toast(e.message);b.disabled=false;}});
    }
  }catch(e){if(current===generation){$('#portal-content').innerHTML=error(e);$('#retry').onclick=load;}}
}
async function detail(id) {
  try {
    const record=await api('/api/submissions/'+encodeURIComponent(id));
    const dialog=$('#submission-dialog');
    const edit=record.canEdit?`<a class="button primary" href="/apply?round=${encodeURIComponent(record.roundId)}&edit=${encodeURIComponent(record.id)}">修改问卷</a>`:'';
    showQuestionnaireDialog(dialog,{
      title:'我的报名问卷',subtitle:`${record.player} · ${record.label}`,
      body:answerList(record.questions,record.answers),
      footer:edit+withdrawAction(record)
    });
    wireWithdrawal(dialog,record);
  } catch (error) { toast(error.message); }
}
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{view=b.dataset.view;history.replaceState(null,'',view==='mine'?'#mine':'#all');load();});
window.addEventListener('hashchange',()=>{view=location.hash==='#mine'?'mine':'all';load();});
try{player=(await api('/api/player/session')).player;$('#welcome').innerHTML=player?`<strong>欢迎，${esc(player.name)}</strong><div class="button-row"><a href="/login" class="text-link">切换账号</a><button id="logout-player" class="text-button">退出登录</button></div>`:'<span>注册并验证邮箱后，即可开始报名。</span><a class="button primary small" href="/login">玩家登录 →</a>';if(player){$('#account-link').textContent=player.name;const accountAvatar=$('#account-avatar');if(accountAvatar&&player.avatarUrl){accountAvatar.src=player.avatarUrl;accountAvatar.hidden=false;accountAvatar.onerror=()=>{accountAvatar.hidden=true;};}$('#logout-player').onclick=async()=>{try{await api('/api/player/logout',{method:'POST',body:'{}'});location.reload();}catch(e){toast(e.message);}};}await load();}catch(e){$('#portal-content').innerHTML=error(e);$('#retry').onclick=()=>location.reload();}
setInterval(()=>{if(document.visibilityState==='visible'&&!$('#submission-dialog').open)load();},3000);
