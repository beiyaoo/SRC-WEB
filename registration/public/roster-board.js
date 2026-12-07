import {$,esc} from './shared.js';
import {createRosterDragScroll} from './roster-drag-scroll.js';
import {renderPlayerMail} from './mail-status.js';
import {renderPlayerInsights,renderTeamInsights} from './roster-insights.js';
import {validateSuggestion} from './roster-balance.js';

let currentBoard = null;
export const hasRosterChanges = () => !!currentBoard?.dirty();
export const discardRosterChanges = () => { currentBoard?.destroy(); currentBoard=null; };
export function mountRosterBoard(root, data, { onDirty,onChange } = {}) {
  currentBoard?.destroy();
  let items=structuredClone(data.items), teams=[...data.teams], selected=null, dragging=null, history=[];
  const dragScroll=createRosterDragScroll(root,{onStop:()=>{dragging=null;root.querySelectorAll('.dragging,.drag-over').forEach(el=>el.classList.remove('dragging','drag-over'));}});
  let search='',quickPlayer='',quickTeam='',newTeamName='',pastConfirmedOpen=false;
  let insights=null,pendingInsightRender=false;
  const baseline=JSON.stringify({items:items.map(({id,role,team})=>({id,role,team})),teams});
  const snapshot=()=>({items:items.map(({id,role,team})=>({id,role,team})),teams:[...teams]});
  const dirty=()=>root.isConnected&&JSON.stringify(snapshot())!==baseline;
  const editable=row=>data.registrationClosed&&!row.isDebug;
  const stateNames={queued:'等待发送邀请',sent:'等待确认',confirmed:'已确认',expired:'邀请已过期'};
  const teamZone=team=>'team:'+teams.indexOf(team);
  const zoneFor=row=>row.role==='member'?teamZone(row.team):row.role;
  const pastConfirmedPending=row=>row.role==='pending'&&row.carryoverApproval?.previousConfirmed===true;
  const locationFor=row=>pastConfirmedPending(row)?'往届已确认 · 待分配':row.role==='member'?row.team:({pending:'待分配',substitute:'替补',rejected:'未入选',withdrawn:'已移出'}[row.role]||row.role);
  function announce(text){$('[data-board-announcement]',root).textContent=text;}
  function remember(){history.push(snapshot());if(history.length>20)history.shift();}
  function changed(message){onDirty?.(dirty());pendingInsightRender=false;render();onChange?.();announce(message);}
  function move(id,zone){
    const row=items.find(r=>r.id===id);if(!row||!editable(row))return false;
    const role=zone.startsWith('team:')?'member':zone,team=role==='member'?teams[Number(zone.slice(5))]:'';
    if(!['member','pending','substitute','rejected'].includes(role)||role==='member'&&!team||row.role===role&&row.team===team)return false;
    remember();row.role=role;row.team=team;selected=null;
    changed(`${row.player} 已移入${team||{pending:'待分配',substitute:'替补',rejected:'未入选'}[role]}，请保存分队。`);
    return true;
  }
  function card(row,inSearch=false){
    const locked=!editable(row),offer=row.offer,detail=offer?.kind==='direct'?'管理员直接加入 · 已确认资格':offer?`${stateNames[offer.state]||offer.state}${offer.forced?' · 管理员代确认':''}`:row.isDebug?'测试报名，不参与正式分队':'尚未发出邀请';
    return `<article class="roster-player ${locked?'locked':''} ${selected===row.id?'selected':''}" data-player-id="${esc(row.id)}" draggable="${!locked}"><div class="roster-player-top"><button class="player-pick" type="button" data-pick="${esc(row.id)}" ${locked?'disabled':''} aria-pressed="${selected===row.id}" aria-label="选择 ${esc(row.player)} 以移动"><span class="board-avatar"><span>${esc(row.player.slice(0,1))}</span><img src="/api/admin/avatars/${encodeURIComponent(row.player)}.png" alt="" width="40" height="40" draggable="false" loading="lazy"></span><strong>${esc(row.player)}</strong></button><span class="drag-grip" aria-hidden="true">${locked?'▣':'⠿'}</span></div>${inSearch?`<small class="board-player-location">当前：${esc(locationFor(row))}</small>`:''}<small>${esc(detail)}</small>${row.carryoverApproval?.previousConfirmed===true&&row.role==='pending'?`<small>管理员已手动导入此玩家。分队保存后，仍需另行确认本届资格。</small>`:''}${offer?.deadline?`<small>确认截止 ${new Date(offer.deadline).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})}</small>`:''}${renderPlayerInsights(row,insights)}<div class="player-mail-status" data-player-mail="${esc(row.id)}">${renderPlayerMail(row)}</div><div class="card-actions"><button type="button" class="text-button" data-profile="${esc(row.id)}">查看问卷</button>${offer&&offer.state!=='confirmed'&&row.role!=='withdrawn'?`<button type="button" class="text-button" data-force="${esc(row.id)}">代确认</button>`:''}${row.carryoverApproval?.eligible?`<button type="button" class="text-button" data-approve-carryover="${esc(row.id)}">管理员直接同意</button>`:''}${offer?.kind==='direct'&&offer.state==='confirmed'&&['member','substitute'].includes(row.role)&&offer.role===row.role?`<button type="button" class="text-button" data-confirm-direct="${esc(row.id)}">发送确认邮件</button>`:''}${offer?.role==='substitute'&&offer.kind!=='direct'&&offer.state==='confirmed'&&row.role!=='withdrawn'?`<button type="button" class="text-button" data-promote="${esc(row.id)}">安排递补</button>`:''}</div></article>`;
  }
  function zone(key,title,description,color='neutral'){
    const pool=key==='pending',query=search.trim().toLowerCase(),searching=pool&&!!query;
    const rows=items.filter(row=>searching?row.player.toLowerCase().includes(query):zoneFor(row)===key&&(!pool||!pastConfirmedPending(row)));
    const history=pool&&!searching?items.filter(pastConfirmedPending):[];
    const historySection=history.length?`<details class="board-past-confirmed" data-past-confirmed-pending ${pastConfirmedOpen?'open':''}><summary data-past-confirmed-summary>往届已确认 · 已手动导入 <span class="zone-count">${history.length}</span></summary><div class="board-past-confirmed-players">${history.map(row=>card(row)).join('')}</div></details>`:'';
    const assignable=key!=='withdrawn';
    return `<section class="roster-zone zone-${color}" data-zone="${key}" tabindex="-1" aria-label="${esc(title)}区域"><header><div><h3>${searching?'玩家搜索':esc(title)} <span class="zone-count">${rows.length}</span></h3><p>${esc(description)}</p></div>${data.registrationClosed&&key.startsWith('team:')&&!rows.length?`<button type="button" class="text-button" data-remove-team="${key.slice(5)}" aria-label="移除空队伍 ${esc(title)}">×</button>`:''}</header>${key.startsWith('team:')?renderTeamInsights(rows,insights):''}${pool?`<div class="board-pool-tools"><label for="roster-player-search">搜索玩家</label><input type="search" class="input board-player-search" id="roster-player-search" data-board-search value="${esc(search)}" placeholder="输入 MC ID，搜索全部名单" autocomplete="off"><small>${searching?`找到 ${rows.length} 位玩家；清空搜索返回待分配。`:'可搜索已分队、替补和待分配玩家。'}</small></div>`:''}${assignable?`<button type="button" class="zone-place" data-place="${key}" ${!selected?'disabled':''}>${selected?(pool?'将选中的玩家移回待分配':'将选中的玩家放入这里'):'拖动整张玩家牌到这里，也可点击选择后移入'}</button>`:''}<div class="zone-players ${pool?'board-pool-list':''}" ${pool?'tabindex="0" aria-label="玩家列表，可上下滚动"':''}>${historySection}${rows.map(row=>card(row,searching)).join('')||`<p class="zone-empty">${searching?'没有匹配的玩家':history.length?'没有其他待分配玩家':'暂时没有玩家'}</p>`}</div></section>`;
  }
  const poolMarkup=()=>zone('pending','待分配','选择玩家后，拖动或点击目标队伍');
  function keepView(update,resetList=false){
    const historySection=$('[data-past-confirmed-pending]',root);
    if(historySection)pastConfirmedOpen=historySection.open;
    const list=$('.board-pool-list',root),top=resetList?0:list?.scrollTop||0,active=document.activeElement;
    const focusId=root.contains(active)?active.id:'',start=focusId?active.selectionStart:null,end=focusId?active.selectionEnd:null;
    const focusKey=!focusId&&root.contains(active)?['data-pick','data-place','data-profile','data-past-confirmed-summary','data-remove-team','data-quick-unassign','data-undo'].filter(name=>active.hasAttribute(name)).map(name=>[name,active.getAttribute(name)])[0]:null;
    const pageX=window.scrollX,pageY=window.scrollY;
    update();const next=$('.board-pool-list',root);if(next)next.scrollTop=top;
    if(focusId){const input=document.getElementById(focusId);if(input&&root.contains(input)){input.focus({preventScroll:true});if(typeof start==='number'&&typeof input.setSelectionRange==='function')input.setSelectionRange(start,end);}}
    else if(focusKey){const target=[...root.querySelectorAll('['+focusKey[0]+']')].find(element=>element.getAttribute(focusKey[0])===focusKey[1]);target?.focus({preventScroll:true});}
    if(window.scrollY!==pageY||window.scrollX!==pageX)window.scrollTo({left:pageX,top:pageY,behavior:'instant'});
    root.querySelectorAll('.board-avatar img').forEach(img=>{if(img.dataset.boardAvatarWired)return;img.dataset.boardAvatarWired='true';img.addEventListener('error',()=>img.remove(),{once:true});});
  }
  function render(){
    keepView(()=>{root.innerHTML=`<div class="board-toolbar"><div><strong>拖动玩家牌（头像＋MC 名字）分队</strong><p>${data.registrationClosed?'移入队伍即设为参赛成员；移入替补区即设为替补。确认名单、发送邀请后仍可调整。':'报名截止后可分队，请先在报名设置中截止本届报名。'}</p></div><div class="button-row"><button type="button" class="button subtle small" data-undo ${!history.length?'disabled':''}>撤销上一步</button><span class="board-save-state">${dirty()?'有未保存的分队修改':'分队已保存'}</span></div></div><form class="board-add-team"><label for="team-name">新增队伍</label><input ${!data.registrationClosed?'disabled':''} class="input" id="team-name" name="team" maxlength="60" value="${esc(newTeamName)}" placeholder="例如 粉队" required><button ${!data.registrationClosed?'disabled':''} class="button subtle" type="submit">＋ 添加队伍</button></form><form class="board-quick-move"><div class="board-quick-fields"><label for="roster-quick-player"><span>输入玩家 ID</span><input type="text" class="input" id="roster-quick-player" name="player" list="roster-player-options" value="${esc(quickPlayer)}" maxlength="16" placeholder="选择或输入完整 MC ID" autocomplete="off" required ${!data.registrationClosed?'disabled':''}></label><datalist id="roster-player-options">${items.filter(editable).map(row=>`<option value="${esc(row.player)}">${esc(locationFor(row))}</option>`).join('')}</datalist><label for="roster-quick-team"><span>目标队伍</span><input type="text" class="input" id="roster-quick-team" name="team" list="roster-team-options" value="${esc(quickTeam)}" maxlength="60" placeholder="选择或输入已有队伍名" autocomplete="off" required ${!data.registrationClosed?'disabled':''}></label><datalist id="roster-team-options">${teams.map(team=>`<option value="${esc(team)}"></option>`).join('')}</datalist><div class="button-row"><button type="submit" class="button primary small" data-quick-join ${!data.registrationClosed?'disabled':''}>加入队伍</button><button type="button" class="button subtle small" data-quick-unassign ${!data.registrationClosed?'disabled':''}>移回待分配</button></div></div><p class="note-muted">支持输入完整玩家 ID 与队伍名，也可先点击玩家牌填入。操作后请保存分队。</p></form><div class="board-announcement" data-board-announcement role="status" aria-live="polite"></div><div class="roster-board"><aside class="board-pool">${poolMarkup()}</aside><div class="board-teams">${teams.map((team,i)=>zone('team:'+i,team,'参赛成员',['red','orange','yellow','green','blue','purple'][i%6])).join('')}</div></div><div class="board-reserves">${zone('substitute','替补','邀请确认或管理员直接加入后保留替补资格','violet')}${zone('rejected','未入选','确认名单后显示未入选')}${items.some(r=>r.role==='withdrawn')?zone('withdrawn','已移出','已清理的过期邀请'):''}</div>`;});
  }
  function quickMove(unassign=false){
    if(!data.registrationClosed)return;
    const name=quickPlayer.trim().toLowerCase(),matches=items.filter(item=>item.player.toLowerCase()===name),row=matches.find(editable)||matches[0];
    if(!row){announce('未找到该玩家，请输入本届已报名的完整 MC ID。');$('#roster-quick-player',root).focus();return;}
    if(!editable(row)){announce('测试报名不能加入正式分队。');return;}
    let target='pending';
    if(!unassign){const typed=quickTeam.trim(),matches=teams.filter(value=>value.toLowerCase()===typed.toLowerCase()),team=teams.find(value=>value===typed)||(matches.length===1?matches[0]:null);if(!team){announce(matches.length>1?'队伍名称有大小写相近项，请从候选列表选择完整队伍名。':'队伍不存在，请选择已有队伍；也可以先在上方新增队伍。');$('#roster-quick-team',root).focus();return;}target=teamZone(team);}
    if(zoneFor(row)===target){announce(`${row.player} 已在${unassign?'待分配':locationFor(row)}，无需重复移动。`);return;}
    quickPlayer='';move(row.id,target);$('#roster-quick-player',root).focus({preventScroll:true});
  }
  root.addEventListener('input',event=>{
    if(event.target.matches('[data-board-search]')){search=event.target.value;keepView(()=>{$('.board-pool',root).innerHTML=poolMarkup();},true);return;}
    if(event.target.id==='roster-quick-player')quickPlayer=event.target.value;
    if(event.target.id==='roster-quick-team')quickTeam=event.target.value;
    if(event.target.id==='team-name')newTeamName=event.target.value;
  });
  root.addEventListener('search',event=>{if(event.target.matches('[data-board-search]')&&search!==event.target.value){search=event.target.value;keepView(()=>{$('.board-pool',root).innerHTML=poolMarkup();},true);}});
  root.addEventListener('dragstart',e=>{const el=e.target.closest('[data-player-id]'),row=items.find(r=>r.id===el?.dataset.playerId);if(!row||!editable(row)||!e.dataTransfer){e.preventDefault();return;}dragScroll.stop();dragging=row.id;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',row.id);const bounds=el.getBoundingClientRect();e.dataTransfer.setDragImage(el,e.clientX-bounds.left,e.clientY-bounds.top);el.classList.add('dragging');dragScroll.start(e);});
  root.addEventListener('dragenter',e=>{const zone=e.target.closest('[data-zone]');if(dragging&&zone&&zone.dataset.zone!=='withdrawn')e.preventDefault();});
  root.addEventListener('dragover',e=>{const zone=e.target.closest('[data-zone]');if(!dragging||!zone||zone.dataset.zone==='withdrawn')return;e.preventDefault();e.dataTransfer.dropEffect='move';root.querySelectorAll('.drag-over').forEach(el=>el.classList.remove('drag-over'));zone.classList.add('drag-over');});
  root.addEventListener('dragleave',e=>{const zone=e.target.closest('[data-zone]');if(zone&&!zone.contains(e.relatedTarget))zone.classList.remove('drag-over');});
  root.addEventListener('drop',e=>{if(!dragging)return;e.preventDefault();const zone=e.target.closest('[data-zone]'),id=dragging,valid=e.dataTransfer?.getData('text/plain')===id;dragScroll.stop();if(zone&&valid)move(id,zone.dataset.zone);});
  root.addEventListener('dragend',()=>{dragScroll.stop();if(pendingInsightRender){pendingInsightRender=false;render();}});
  function undoLast(){
    if(!history.length)return {ok:false,error:'没有可撤销的分队操作。'};
    const previous=history.pop();teams=previous.teams;for(const old of previous.items)Object.assign(items.find(row=>row.id===old.id),old);selected=null;if(!teams.includes(quickTeam))quickTeam='';changed('已撤销上一步分队操作。');return {ok:true};
  }
  root.addEventListener('click',e=>{
    const pick=e.target.closest('[data-pick]');if(pick){selected=selected===pick.dataset.pick?null:pick.dataset.pick;const row=items.find(item=>item.id===selected);if(row){quickPlayer=row.player;if(row.role==='member')quickTeam=row.team;}render();announce(selected?'已选择玩家，请点击目标区域的移入按钮，也可输入队伍名加入。':'已取消选择');root.querySelector(`[data-pick="${pick.dataset.pick}"]`)?.focus({preventScroll:true});return;}
    const place=e.target.closest('[data-place]');if(place&&selected){move(selected,place.dataset.place);root.querySelector(`[data-zone="${place.dataset.place}"]`)?.focus({preventScroll:true});return;}
    if(e.target.closest('[data-quick-unassign]')){quickMove(true);return;}
    if(e.target.closest('[data-undo]')){undoLast();return;}
    const remove=e.target.closest('[data-remove-team]');if(remove&&data.registrationClosed){const team=teams[Number(remove.dataset.removeTeam)];if(teams.length===1){announce('请至少保留一个队伍。');return;}if(items.some(r=>r.team===team&&r.role==='member'))return;remember();teams=teams.filter(t=>t!==team);if(quickTeam===team)quickTeam='';changed('已移除空队伍，请保存分队。');}
  });
  root.addEventListener('submit',e=>{if(e.target.matches('.board-quick-move')){e.preventDefault();quickMove();return;}if(!e.target.matches('.board-add-team'))return;e.preventDefault();if(!data.registrationClosed)return;const name=new FormData(e.target).get('team').trim();if(!name||name.length>60||teams.includes(name)||teams.length>=32){announce('队伍名称须唯一，最多32支队伍，每个名称最多60字。');return;}remember();teams.push(name);newTeamName='';changed(`已添加${name}，请保存分队。`);});
  function updateMailStatus(rows){
    if(!root.isConnected)return;
    const incoming=new Map(rows.map(row=>[row.id,row]));
    for(const row of items){const next=incoming.get(row.id);if(next){row.mail=next.mail;row.directMail=next.directMail;}}
    for(const host of root.querySelectorAll('[data-player-mail]')){
      const row=items.find(row=>row.id===host.dataset.playerMail);
      if(row){const html=renderPlayerMail(row);if(host.innerHTML!==html)host.innerHTML=html;}
    }
  }
  function applySuggestion(plan,context){
    if(!data.registrationClosed)return {ok:false,error:'请先截止报名，再导入分队建议。'};
    const error=validateSuggestion(plan,{...context,items,teams});if(error)return {ok:false,error};
    const changes=plan.items.filter(next=>{const row=items.find(row=>row.id===next.id);return row.role!==next.role||row.team!==next.team;});
    if(!changes.length){announce('建议与当前分队一致，无需重复导入。');return {ok:true,changed:0};}
    remember();for(const next of changes)Object.assign(items.find(row=>row.id===next.id),{role:next.role,team:next.team});selected=null;
    changed('已导入建议到分队草稿，可撤销或继续手动调整。尚未保存、确认或发送邀请。');return {ok:true,changed:changes.length};
  }
  function updateInsights(value){insights=value;if(dragging){pendingInsightRender=true;return;}render();}
  currentBoard={dirty,updateMailStatus,updateInsights,applySuggestion,undoLast,canUndo:()=>history.length>0,state:()=>structuredClone({version:data.version,items,teams}),destroy:()=>dragScroll.destroy(),payload:()=>({version:data.version,teams,items:items.filter(row=>editable(row)&&row.role!=='withdrawn').map(({id,role,team})=>({id,role,team}))})};
  render();return currentBoard;
}
