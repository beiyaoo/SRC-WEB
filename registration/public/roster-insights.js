import {rosterBotLayout} from './roster-bot-layout.js';
import {parseRosterBotCommand} from './roster-bot-commands.js';
import {createRosterBotWindow} from './roster-bot-window.js';
import {$,esc,api} from './shared.js';
import {suggestBalancedRoster,validateSuggestion,rosterFingerprint,assignmentConflicts,rosterStrengthSummary} from './roster-balance.js';
const number=value=>Number(value).toLocaleString('zh-CN',{maximumFractionDigits:1});
const historyFor=(insights,id)=>insights?.history?.bySubmissionId?.[id]||null;
const preferenceFor=(insights,id)=>insights?.preferences?.items?.find(row=>row.submissionId===id)||null;
const available=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
const isNewPlayer=(row,insights)=>insights?.history?.available===true&&!available(historyFor(insights,row.id)?.average);
const ratingFields=[['pvp','PVP'],['parkour','跑酷'],['strategy','协作']];
const validRating=value=>Number.isInteger(value)&&value>=0&&value<=10;
const ratingText=(row,insights)=>ratingFields.map(([key,label])=>{const value=insights?.selfRatings?.bySubmissionId?.[row.id]?.[key];return `${label} ${validRating(value)?value+'/10':'未填写'}`;}).join(' · ');
export function renderPlayerSelfRatings(row,insights){
  const values=insights?.selfRatings?.bySubmissionId?.[row.id]||{};
  return `<span class="roster-self-ratings" data-self-ratings aria-label="本届问卷自评分，满分10分">${ratingFields.map(([key,label])=>`<span data-self-rating="${key}" title="${key==='strategy'?'团队协作与策略制定':label}（问卷自评）">${label} <b>${validRating(values[key])?values[key]+'/10':'未填写'}</b></span>`).join('')}</span>`;
}
function playerLabel(row,insights){return `<span class="roster-plan-player-name">${esc(row.player)}${isNewPlayer(row,insights)?'<span class="roster-new-player" data-new-player title="暂无有效完整历史成绩">新玩家</span>':''}</span>`;}
export function renderPlayerInsights(row,insights){
  if(!insights)return '';
  const history=historyFor(insights,row.id),preference=preferenceFor(insights,row.id);
  const score=available(history?.average)?`${number(history.average)} 分/届（${history.eventCount} 届）`:insights.history?.available===false?'历史暂不可用':'新玩家';
  return `<div class="roster-player-reference"><span>历史个人均分：<strong ${isNewPlayer(row,insights)?'data-new-player':''}>${esc(score)}</strong></span>${renderPlayerSelfRatings(row,insights)}${history?.partialEventCount?`<small>未计入 ${history.partialEventCount} 届（不完整或待核对）</small>`:''}${preference?.strictChoice?`<span class="roster-required-teammates" title="${esc(insights.preferences.questionTitle)}：${esc(preference.choice)}">${preference.mutualWith?.length?`组不上就不来 · 与 ${preference.mutualWith.map(player=>esc(player.player)).join('、')} 互选`:'组不上就不来 · 暂无严格互选'}${preference.requestedNames?.length?`<small>填写队友：${preference.requestedNames.map(esc).join('、')}</small>`:''}${preference.requestWarning?`<small>${esc(preference.requestWarning)}</small>`:''}</span>`:''}</div>`;
}
export function renderTeamInsights(rows,insights){
  if(!insights)return '';
  rows=rows.filter(row=>!row.isDebug);
  const known=rows.map(row=>historyFor(insights,row.id)?.average).filter(available),missing=rows.length-known.length;
  return `<p class="roster-zone-reference">已知均分合计：${known.length?number(known.reduce((sum,value)=>sum+value,0)):'—'}<br>已知 ${known.length}/${rows.length} 人${missing?`，${insights.history?.available===false?'历史待读取':'新玩家'} ${missing} 人`:''}</p>`;
}
export function mountRosterInsights(root,{roundId,board,registrationClosed,isCurrent=()=>root.isConnected}){
  let reference=null,plan=null,importing=false,destroyed=false,importedFingerprint=null,loadError='',capacitySetByUser=false;
  const floating=createRosterBotWindow(root,{isCurrent,onDestroy:()=>{destroyed=true;}});
  root=floating.content;
  root.innerHTML=rosterBotLayout();
  const content=$('[data-insights-content]',root),status=$('[data-insights-status]',root),capacity=$('[data-team-capacity]',root),pending=$('[data-include-pending]',root),preview=$('[data-suggestion-preview]',root),error=$('[data-suggestion-error]',root),messages=$('[data-bot-messages]',root),input=$('[data-bot-input]',root);
  const settingCaption=()=>{ $('[data-setting-caption]',root).textContent=`${capacity.value?'每队 '+capacity.value+' 人':'人数待设置'} / ${pending.checked?'含待分配':'仅参赛成员'}`; };
  function say(role,message){
    const li=document.createElement('li');li.className='roster-bot-message';li.dataset.role=role;
    const label=document.createElement('strong');label.className='roster-bot-speaker';label.textContent=role==='user'?'你':'分队助手';
    const body=document.createElement('p');body.textContent=message;li.append(label,body);messages.append(li);
    while(messages.children.length>30)messages.firstElementChild.remove();messages.scrollTop=messages.scrollHeight;
  }
  const reply=message=>say('bot',message);
  const context=()=>{const state=board.state();return {...state,teamSize:Number(capacity.value),includePending:pending.checked,scores:Object.fromEntries(state.items.map(row=>[row.id,historyFor(reference,row.id)?.average??null])),groups:reference?.preferences?.mutualGroups||[]};};
  function setView(view,{focus=false}={}){
    const focusedPanel=document.activeElement?.closest('[data-bot-view]'),moveFocus=focus||focusedPanel&&focusedPanel.dataset.botView!==view;
    root.querySelectorAll('[data-bot-tab]').forEach(tab=>{const active=tab.dataset.botTab===view;tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;if(active&&moveFocus)tab.focus({preventScroll:true});});
    root.querySelectorAll('[data-bot-view]').forEach(panel=>panel.hidden=panel.dataset.botView!==view);
  }
  const emptyProposal=()=>'<div class="roster-bot-empty"><strong>先生成一份分队建议</strong><p>核对队友与分数后，再决定是否导入草稿。</p><button type="button" class="button primary small" data-generate-empty>生成建议</button></div>';
  preview.innerHTML=emptyProposal();
  const currentStrength=()=>{const state=board.state();return rosterStrengthSummary(state.items,state.teams,Object.fromEntries(state.items.map(row=>[row.id,historyFor(reference,row.id)?.average??null])));};
  function showError(message){error.textContent=message;error.hidden=!message;}
  function invalidate(message){if(!plan)return;plan=null;const button=$('[data-import-suggestion]',root);if(button)button.disabled=true;const heading=$('h4',preview);if(heading)heading.textContent='建议已失效';showError(message);reply(message);}
  function openData(kind,{activate=false}={}){if(activate)setView('data');const section=$(`[data-bot-section="${kind}"]`,root);if(section)section.open=true;}
  function summaries(){
    if(!reference)return;
    const state=board.state(),groups=reference.preferences?.mutualGroups||[],conflicts=assignmentConflicts(state.items,groups),conflicted=new Map(conflicts.map(row=>[row.id,row.message]));
    const strength=currentStrength();
    $('[data-current-summary]',root).innerHTML=strength.teams.map(team=>`<article class="roster-reference-team"><header><strong>${esc(team.name)}</strong><span>${team.count} 人</span></header><p>已知合计 <b>${team.knownCount?number(team.knownTotal):'暂无成绩'}</b></p><small>已知 ${team.knownCount}/${team.count} 人${team.newPlayerCount?` · ${reference.history?.available===false?'历史待读取':'新玩家'} ${team.newPlayerCount} 人`:''}</small>${state.items.filter(row=>row.role==='member'&&row.team===team.name&&isNewPlayer(row,reference)).map(row=>`<div class="roster-team-newcomer">${playerLabel(row,reference)}${renderPlayerSelfRatings(row,reference)}</div>`).join('')}</article>`).join('');
    $('[data-mutual-groups]',root).innerHTML=groups.map(group=>`<div class="roster-mutual-group ${conflicted.has(group.id)?'has-conflict':''}"><strong>${group.players.map(esc).join('、')}</strong><span>${conflicted.has(group.id)?esc(conflicted.get(group.id)):'当前已安排同队'}</span></div>`).join('')||'<p class="note-muted">本届暂无同时满足强组队选项且互填 MC ID 的玩家组。</p>';
  }
  function historyTable(){
    const rows=board.state().items.filter(row=>!row.isDebug);
    $('[data-history-table]',root).innerHTML=rows.map(row=>{const history=historyFor(reference,row.id);return `<div class="roster-reference-player"><div>${playerLabel(row,reference)}<small>${Number(history?.eventCount)||0} 届有效记录${history?.partialEventCount?' · '+Number(history.partialEventCount)+' 届未计入':''}</small>${renderPlayerSelfRatings(row,reference)}</div><span>${available(history?.average)?number(history.average)+' 分/届':reference.history?.available===false?'历史暂不可用':'无历史成绩'}</span></div>`;}).join('');
  }
  function updateState(){
    if(destroyed||!isCurrent())return;
    if(plan&&!importing&&plan.fingerprint!==rosterFingerprint(board.state().items,board.state().teams))invalidate('分队草稿已改变，旧建议已失效。请重新生成，避免覆盖新的手动安排。');
    if(importedFingerprint&&!importing&&importedFingerprint!==rosterFingerprint(board.state().items,board.state().teams)){const heading=$('h4',preview);if(heading)heading.textContent='已导入的建议（草稿之后有手动调整）';}
    root.querySelectorAll('[data-bot-undo]').forEach(button=>button.disabled=!board.canUndo());summaries();
  }
  function generate(){
    importedFingerprint=null;plan=null;preview.innerHTML=emptyProposal();showError('');
    if(!registrationClosed){reply('请先在报名设置中截止本届报名，再生成或导入分队建议；当前仍可查看参考。');return;}
    if(!reference){reply(loadError||'参考资料仍在加载，请稍后再生成建议。');return;}
    const state=context();
    if(!capacity.value||!Number.isInteger(state.teamSize)){const message='请先设置每队最多人数，例如“每队 4 人”。';showError(message);reply(message);openData('teams',{activate:true});capacity.focus({preventScroll:true});return;}
    const result=suggestBalancedRoster(state);
    if(!result.ok){const message=result.errors.join('；');showError(message);reply(message);setView('suggestion');return;}
    plan=result;
    const total=result.items.length,newPlayers=result.newPlayerCount;
    reply(`已生成 ${result.teams.length} 队、${total} 人的建议。${newPlayers?newPlayers+' 人无历史成绩；问卷自评仅供参考，不换算为成绩。':''}请在「分队建议」核对后导入草稿。`);
    const spread=result.hasHistory?Math.max(...result.teams.map(team=>team.knownTotal))-Math.min(...result.teams.map(team=>team.knownTotal)):null;
    const before=currentStrength(),samePopulation=before.count===total&&state.items.filter(row=>row.role==='member'&&!row.isDebug).every(row=>result.items.some(next=>next.id===row.id));
    const byId=new Map(state.items.map(row=>[row.id,row]));
    preview.innerHTML=`<div class="roster-bot-proposal"><div class="roster-proposal-scroll"><header class="roster-proposal-heading"><h4>建议预览（尚未导入）</h4><span>仅修改草稿</span></header><div class="roster-plan-summary"><div><strong>${total}</strong><span>位玩家</span></div><div><strong>${result.teams.length}</strong><span>支队伍</span></div><div><strong>${spread===null?'—':number(spread)}</strong><span>已知分差</span></div></div>${samePopulation&&before.spread!==null&&spread!==null?`<p class="roster-plan-comparison">已知历史合计分差 <strong>${number(before.spread)} → ${number(spread)}</strong></p>`:''}<div class="roster-plan-teams">${result.teams.map(team=>`<article class="roster-plan-team"><header><strong>${esc(team.name)}</strong><span>${team.count}/${result.teamSize} 人</span></header><div class="roster-plan-players">${result.items.filter(next=>next.team===team.name).map(next=>{const row=byId.get(next.id);return `<div class="roster-plan-player">${playerLabel(row,reference)}${isNewPlayer(row,reference)?renderPlayerSelfRatings(row,reference):''}</div>`;}).join('')||'暂无成员'}</div><p>已知历史合计 <b>${team.knownCount?number(team.knownTotal):'暂无成绩'}</b></p><small>已知 ${team.knownCount}/${team.count} 人${team.newPlayerCount?` · ${reference.history?.available===false?'历史待读取':'新玩家'} ${team.newPlayerCount} 人`:''}</small></article>`).join('')}</div>${result.warnings.length?`<details class="roster-plan-notes"><summary>分队参考说明</summary><p>${result.warnings.map(esc).join('<br>')}</p></details>`:''}</div><div class="roster-proposal-actions"><button class="button primary small" type="button" data-import-suggestion>导入到分队草稿</button><button class="button subtle small" type="button" data-bot-undo ${board.canUndo()?'':'disabled'}>撤销上一步</button></div></div>`;
    setView('suggestion');
  }
  function importPlan(){
    if(!plan){reply('目前没有可导入的有效建议。请先生成并核对建议，手动改动后需要重新生成。');return;}
    const message=validateSuggestion(plan,context());if(message){invalidate(message);return;}
    importing=true;const result=board.applySuggestion(plan,context());importing=false;
    if(!result.ok){invalidate(result.error);return;}
    plan=null;importedFingerprint=rosterFingerprint(board.state().items,board.state().teams);const button=$('[data-import-suggestion]',root);if(button)button.disabled=true;showError('');
    const heading=$('h4',preview);if(heading)heading.textContent=result.changed?'建议已导入到草稿':'建议与当前草稿一致';
    reply(result.changed?'建议已导入草稿。可以继续手动调整，或撤销上一步；尚未保存、确认或发送邮件。':'建议与当前草稿一致，无需重复导入；没有新增分队操作。');updateState();
  }
  function undo(){const result=board.undoLast();reply(result.ok?'已撤销上一步分队操作。尚未保存或发送邮件。':result.error);if(result.ok&&importedFingerprint){importedFingerprint=null;const heading=$('h4',preview);if(heading)heading.textContent='已撤销上一步 · 可重新生成';}updateState();}
  function help(){reply('我可以生成平衡分队建议、查看互选队友、查询历史个人均分和当前队伍。试试“帮我平衡一下”“每队 4 人，考虑待分配”“谁互选了”。建议需要核对后才能导入草稿；我不会保存名单、确认资格或发邮件。');}
  function handle(command,text){
    if(text)say('user',text);
    if(command.error){reply(command.error);return;}
    if(command.type==='help'||command.type==='unknown'){help();return;}
    if(['settings','generate'].includes(command.type)){
      if(command.teamSize!==undefined&&(!Number.isInteger(command.teamSize)||command.teamSize<1||command.teamSize>64)){reply('每队人数须为 1 至 64 的整数，当前设置未更改。');return;}
      const changed=command.teamSize!==undefined&&String(command.teamSize)!==capacity.value||command.includePending!==undefined&&command.includePending!==pending.checked;
      if(command.teamSize!==undefined){capacity.value=command.teamSize;capacitySetByUser=true;}
      if(typeof command.includePending==='boolean')pending.checked=command.includePending;
      if(changed)invalidate('建议设置已改变，旧建议已失效。请重新生成。');settingCaption();
    }
    if(command.type==='settings'){reply(`已设置为${capacity.value?'每队最多 '+capacity.value+' 人':'每队人数待填写'}，${pending.checked?'考虑全部待分配玩家':'仅安排当前参赛成员'}。要生成方案，请说“帮我平衡一下”。`);return;}
    if(command.type==='generate'){generate();return;}
    if(command.type==='import'){importPlan();return;}
    if(command.type==='undo'){undo();return;}
    if(command.type==='teams'){
      const strength=currentStrength(),state=board.state();reply(strength.teams.map(team=>`${team.name}：${team.count} 人，已知合计 ${team.knownCount?number(team.knownTotal):'暂无成绩'}（已知 ${team.knownCount}/${team.count}）。`+state.items.filter(row=>row.role==='member'&&row.team===team.name&&isNewPlayer(row,reference)).map(row=>`\n${row.player} · 新玩家；问卷自评：${ratingText(row,reference)}。`).join('')).join('\n'));if(reference)openData('teams');return;
    }
    if(!reference){reply(loadError||'参考资料仍在读取，请稍后再查；也可以继续使用下面的手动分队。');return;}
    if(command.type==='mutual'){
      const groups=reference.preferences?.mutualGroups||[],conflicts=assignmentConflicts(board.state().items,groups),ids=new Set(conflicts.map(group=>group.id));
      reply(groups.length?`本届有 ${groups.length} 组双方选择“组不上就不来了”且互填 MC ID 的玩家：\n`+groups.slice(0,8).map(group=>`${group.players.join('、')}：${ids.has(group.id)?'当前未全部同队':'当前已同队'}`).join('\n')+(groups.length>8?'\n其余玩家组可在详情查看。':''):'本届还没有双方同时选择强组队选项且互填 MC ID 的玩家组。单向填写不会强行合并。');openData('mutual');return;
    }
    if(command.type==='history'){
      if(reference.history?.available===false){reply(`历史成绩暂不可用：${reference.history.error||'读取失败'}。缺失不会按零分计算。`);return;}
      let rows=board.state().items.filter(row=>!row.isDebug);
      if(command.player)rows=rows.filter(row=>row.player.toLowerCase()===command.player.toLowerCase());
      if(!rows.length){reply('未在本届名单找到这个完整 MC ID，请使用当前名单中的玩家名称查询。');return;}
      reply(`历史个人均分按已结束完整赛事的个人原始总分计算，不含队伍倍率或决赛队分。\n`+rows.slice(0,8).map(row=>{const history=historyFor(reference,row.id);return `${row.player}：${available(history?.average)?number(history.average)+' 分/届（'+history.eventCount+' 届）':'新玩家'}；问卷自评：${ratingText(row,reference)}。`;}).join('\n')+(rows.length>8?'\n完整明细见「参考资料 → 历史个人均分」。':''));openData('history');return;
    }
    help();
  }
  $('[data-bot-form]',root).onsubmit=event=>{event.preventDefault();const text=input.value.trim();if(!text)return;input.value='';setView('chat');handle(parseRosterBotCommand(text),text);if(document.activeElement===input||!root.contains(document.activeElement))input.focus({preventScroll:true});};
  $('[data-generate-suggestion]',root).onclick=()=>handle({type:'generate'},'生成分队建议');
  root.addEventListener('click',event=>{
    const tab=event.target.closest('[data-bot-tab]');if(tab){setView(tab.dataset.botTab);return;}
    if(event.target.closest('[data-open-bot-settings]')){setView('data');return;}
    if(event.target.closest('[data-generate-empty]')){handle({type:'generate'},'生成分队建议');return;}
    const quick=event.target.closest('[data-bot-command]');if(quick){handle({type:quick.dataset.botCommand},quick.textContent.trim());return;}
    if(event.target.closest('[data-import-suggestion]')){handle({type:'import'},'导入当前分队建议');return;}
    if(event.target.closest('[data-bot-undo]'))handle({type:'undo'},'撤销上一步分队操作');
  });
  $('.roster-bot-tabs',root).addEventListener('keydown',event=>{const tab=event.target.closest('[data-bot-tab]');if(!tab)return;const tabs=[...root.querySelectorAll('[data-bot-tab]')],at=tabs.indexOf(tab);let next;if(event.key==='ArrowRight')next=(at+1)%tabs.length;else if(event.key==='ArrowLeft')next=(at+tabs.length-1)%tabs.length;else if(event.key==='Home')next=0;else if(event.key==='End')next=tabs.length-1;else return;event.preventDefault();setView(tabs[next].dataset.botTab,{focus:true});});
  root.addEventListener('change',event=>{if(event.target===capacity||event.target===pending){if(event.target===capacity)capacitySetByUser=true;invalidate('建议范围或每队人数已改变，请重新生成建议。');settingCaption();}});
  settingCaption();reply('告诉我每队人数和分队需求，或点「生成建议」。建议会放在单独一页，核对后再导入草稿。');
  api('/api/admin/roster/insights?round='+encodeURIComponent(roundId)).then(value=>{
    if(destroyed||!isCurrent())return;
    if(value.rosterVersion!==board.state().version)throw Error('参考资料与当前名单版本不一致，请刷新状态后重试。');
    reference=value;board.updateInsights(value);content.hidden=false;
    const known=Object.values(value.history?.bySubmissionId||{}).filter(row=>available(row.average));
    $('[data-insights-summary]',root).textContent=`${known.length} 位有历史成绩 / ${value.preferences?.mutualGroups?.length||0} 组互选`;
    $('[data-history-description]',root).textContent=value.history?.description||'按已结束完整赛事的个人原始总分计算，不含队伍倍率和决赛队分，缺失不按零分。';
    $('[data-preference-description]',root).textContent=`仅本届双方都选择“${value.preferences?.strictChoice||'是，并且组不上我就不来了'}”并互相填写 MC ID 的玩家组成必须同队组，单向填写不强行绑定。`;
    status.textContent=value.history?.available===false?`历史成绩暂不可用：${value.history.error||'读取失败'}。仍可按人数与互选约束生成建议。`:'每队人数和建议范围可调整；这些设置只影响建议，不改变比赛配置。';
    if(Number.isInteger(value.history?.teamSize)&&value.history.teamSize>0&&value.history.teamSize<=64){if(!capacitySetByUser)capacity.value=value.history.teamSize;$('[data-capacity-note]',root).textContent=`默认每队 ${value.history.teamSize} 人来自本届关联比赛配置，手动设置只影响建议。`;}
    else $('[data-capacity-note]',root).textContent=capacity.value?'没有明确的关联比赛容量，当前建议使用你指定的人数。':'没有明确的关联比赛容量，请填写每队最多人数，或在对话中告诉我。';
    settingCaption();summaries();historyTable();if(value.history?.available===false)reply(status.textContent);
  }).catch(cause=>{
    if(destroyed||!isCurrent())return;
    loadError=`参考读取失败：${cause.message}。请刷新状态重试；现有手动分队不受影响。`;$('[data-insights-summary]',root).textContent='参考暂不可用';status.textContent=loadError;reply(loadError);
  });
  return {updateState,destroy:()=>{destroyed=true;floating.destroy();}};
}
