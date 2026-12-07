import {$,esc,api,toast} from './shared.js';

const categories={unselected:'未入选',substitute:'替补',confirmed:'已确认参赛成员'};
const roles={member:'参赛成员',substitute:'替补成员',pending:'待分配（稍后分队）'};
const pastConfirmed=row=>row.previousConfirmed===true||row.category==='confirmed';

export function mountCarryover({roundId,data,workspace,hasChanges,onSaved}){
  const panel=document.createElement('details');
  panel.className='roster-carryover';
  panel.id='roster-carryover';
  panel.innerHTML=`<summary><span><strong>调用往届参赛名单</strong><small>仅手动筛选 · 导入后另行确认</small></span></summary><div class="carryover-body"><p class="section-note">往届名单仅供管理员手动筛选。勾选、预览并确认导入后，才创建本届草稿；不自动关联本届报名，不沿用往届问卷、队伍或确认资格。新一届及所有未来赛事都需重新筛选和确认。</p><div class="carryover-fields"><label class="field"><span>来源届次</span><select class="input" id="carryover-source" disabled><option value="">正在读取往届名单…</option></select></label><label class="field"><span>来源身份</span><select class="input" id="carryover-category"><option value="">全部可调用身份</option><option value="unselected">仅未入选</option><option value="substitute">仅替补</option><option value="confirmed">往届已确认（含替补）</option></select></label><label class="field"><span>搜索玩家</span><input class="input" id="carryover-search" type="search" autocomplete="off" placeholder="输入 MC ID"></label></div><p class="carryover-status" id="carryover-status" role="status" aria-live="polite">展开后读取往届名单。</p><div class="carryover-candidates" id="carryover-candidates" role="group" aria-label="选择往届玩家"></div><div class="carryover-fields carryover-assignment"><label class="field"><span>导入后的本届身份</span><select class="input" id="carryover-role"><option value="member">参赛成员</option><option value="substitute">替补成员</option><option value="pending">待分配（稍后分队）</option></select></label><label class="field" id="carryover-team-field"><span>本届所属队伍</span><select class="input" id="carryover-team"><option value="">请选择本届队伍</option>${data.teams.map(team=>`<option value="${esc(team)}">${esc(team)}</option>`).join('')}</select></label></div><p class="note-muted">参赛成员须选择本届队伍；选择「待分配」可先导入，稍后分队再邀请。替补和待分配无需选择队伍。已在本届报名或名单中的玩家不会被覆盖。</p><div class="button-row"><button class="button subtle" id="carryover-reload" type="button">刷新往届名单</button><button class="button primary" id="carryover-preview-button" type="button" disabled>预览导入本届</button><span id="carryover-selected" class="note-muted">已选择 0 位</span></div><p id="carryover-error" class="field-error" role="alert" hidden></p><div id="carryover-preview" class="carryover-preview" hidden></div></div>`;
  $('#roster-board',workspace).before(panel);
  const source=$('#carryover-source',panel),category=$('#carryover-category',panel),search=$('#carryover-search',panel);
  const role=$('#carryover-role',panel),team=$('#carryover-team',panel),list=$('#carryover-candidates',panel);
  const status=$('#carryover-status',panel),errorBox=$('#carryover-error',panel),previewBox=$('#carryover-preview',panel);
  const previewButton=$('#carryover-preview-button',panel),reload=$('#carryover-reload',panel);
  let candidates=[],sources=[],selected=new Set(),preview=null,serial=0,controller=null,busy=false,loaded=false,confirmedOpen=false;
  const controls=[source,category,search,role,team,reload,previewButton];
  const connected=()=>panel.isConnected&&workspace.isConnected;
  const chosen=()=>candidates.filter(row=>row.eligible&&selected.has(row.id));
  const visible=()=>candidates.filter(row=>(!category.value||(category.value==='confirmed'?pastConfirmed(row):row.category===category.value))&&`${row.player} ${row.sourcePlayer||''}`.toLowerCase().includes(search.value.trim().toLowerCase()));

  function invalidate(message){
    const hadPreview=!!preview;
    preview=null;previewBox.hidden=true;previewBox.replaceChildren();
    if(hadPreview&&message)status.textContent=message;
  }
  function showError(error){errorBox.textContent=error.message;errorBox.hidden=false;}
  function refreshControls(){
    controls.forEach(control=>control.disabled=busy);
    source.disabled=busy||!sources.length;
    previewButton.disabled=busy||!data.registrationClosed||!source.value||!chosen().length||role.value==='member'&&!team.value;
    list.querySelectorAll('input').forEach(input=>{input.disabled=busy||!candidates.find(row=>row.id===input.value)?.eligible;});
    const shownIds=new Set(visible().map(row=>row.id)),hidden=chosen().filter(row=>!shownIds.has(row.id)).length;
    const pastGroup=$('#carryover-confirmed-candidates',list),collapsed=pastGroup&&!pastGroup.open?chosen().filter(row=>shownIds.has(row.id)&&pastConfirmed(row)).length:0;
    const hiddenNotes=[hidden?`${hidden} 位在当前筛选之外`:'',collapsed?`${collapsed} 位在已收起的往届已确认名单中`:''].filter(Boolean);
    $('#carryover-selected',panel).textContent=`已选择 ${chosen().length} 位${hiddenNotes.length?`（${hiddenNotes.join('；')}）`:''}`;
    $('#carryover-team-field',panel).hidden=role.value!=='member';
    team.disabled=busy||role.value!=='member';
    panel.setAttribute('aria-busy',String(busy));
  }
  function renderCandidates(){
    const rows=visible(),regular=rows.filter(row=>!pastConfirmed(row)),historical=rows.filter(pastConfirmed);
    const markup=row=>`<label class="carryover-candidate${row.eligible?'':' is-unavailable'}"><input type="checkbox" value="${esc(row.id)}" ${selected.has(row.id)?'checked':''} ${row.eligible?'':'disabled'} aria-label="选择 ${esc(row.player)}"><span><span class="carryover-player"><strong>${esc(row.player)}</strong><small>${esc(categories[row.category]||row.label)}</small></span>${row.sourcePlayer&&row.sourcePlayer!==row.player?`<small>往届 MC ID：${esc(row.sourcePlayer)}</small>`:''}<small>${esc(row.email||'未填写联系邮箱')}</small>${pastConfirmed(row)?'<small>往届已确认，仅供筛选参考；手动导入后仍需另行确认本届资格。</small>':''}${row.reason?`<small class="carryover-reason">${esc(row.reason)}</small>`:''}</span></label>`;
    list.innerHTML=regular.map(markup).join('')+(historical.length?`<details class="roster-carryover" id="carryover-confirmed-candidates" ${confirmedOpen?'open':''}><summary><span><strong>往届已确认（含替补）</strong><small>${historical.length} 位 · 单独查看，不自动导入</small></span></summary><div class="carryover-confirmed-list">${historical.map(markup).join('')}</div></details>`:'')||'<p class="note-muted carryover-empty">没有符合当前筛选条件的往届玩家。</p>';
    const pastGroup=$('#carryover-confirmed-candidates',list);
    pastGroup?.addEventListener('toggle',()=>{if(pastGroup.isConnected){confirmedOpen=pastGroup.open;refreshControls();}});
    refreshControls();
  }
  async function load(sourceRoundId){
    const ticket=++serial;controller?.abort();controller=new AbortController();
    confirmedOpen=category.value==='confirmed';
    busy=true;errorBox.hidden=true;invalidate();selected.clear();candidates=[];renderCandidates();
    status.textContent='正在读取往届名单…';
    try{
      const response=await api('/api/admin/roster/carryover?round='+encodeURIComponent(roundId)+(sourceRoundId?'&sourceRoundId='+encodeURIComponent(sourceRoundId):''),{signal:controller.signal});
      if(!connected()||ticket!==serial)return;
      sources=response.sources;candidates=response.candidates;loaded=true;
      source.innerHTML=sources.map(row=>`<option value="${esc(row.id)}">${esc(row.title)}</option>`).join('')||'<option value="">暂无可调用的往届名单</option>';
      source.value=response.sourceRoundId||response.defaultSourceRoundId||'';
      const eligible=candidates.filter(row=>row.eligible).length;
      status.textContent=!sources.length?'暂无已结束且可调用的往届名单。':!data.registrationClosed?'可查看往届名单；请先截止本届报名，再导入名单。':`共 ${candidates.length} 位往届玩家，其中 ${eligible} 位可导入。请手动选择本次需要调用的玩家。`;
      renderCandidates();
    }catch(error){if(connected()&&ticket===serial){status.textContent='往届名单暂时不可用，可点击刷新重试。';showError(error);}}
    finally{if(connected()&&ticket===serial){busy=false;refreshControls();}}
  }
  function ready(){
    errorBox.hidden=true;
    if(hasChanges()){invalidate('分队有未保存的修改，请先保存后重新预览。');throw Error('请先保存本届分队，再调用往届名单。');}
    if(!data.registrationClosed)throw Error('请先截止本届报名，再导入名单。');
  }
  async function makePreview(){
    try{ready();}catch(error){showError(error);return;}
    if(!chosen().length)return;
    const ticket=++serial,intent={sourceRoundId:source.value,items:chosen().map(row=>({id:row.id,role:role.value,team:role.value==='member'?team.value:''}))};
    busy=true;refreshControls();invalidate();
    try{
      const response=await api('/api/admin/roster/carryover-preview?round='+encodeURIComponent(roundId),{method:'POST',body:JSON.stringify(intent)});
      if(!connected()||ticket!==serial)return;
      ready();preview=response;
      const event=response.event;
      previewBox.innerHTML=`<h3>核对导入本届的名单</h3><p>${esc(response.source.title)} → ${esc(response.target.title)}</p><p>${event?`${esc(event.name)} · ${esc(event.date.replace('T',' '))}（北京时间）`:'本届尚未设置比赛时间；发送邀请前需在报名设置中完善。'}</p><p>共 ${response.items.length} 位，将按以下本届身份加入草稿。仅调用玩家身份和联系邮箱，不复制上届问卷或已确认资格；此步不会发送邮件。</p><ol class="invitation-list">${response.items.map(row=>`<li><strong>${esc(row.player)}</strong> · ${esc(roles[row.role])}${row.team?' · '+esc(row.team):''}<br>${esc(row.email)}</li>`).join('')}</ol><p class="note-muted">导入后，待分配玩家须先分队或设为替补，再选择确认方式：重新发送邀请时，玩家须在 ${esc(response.confirmHours??24)} 小时内确认；只有管理员在此手动选中并导入、且符合条件的玩家，才可再点击「管理员直接同意」确认本届资格；正常报名不会自动沿用往届确认。</p><form id="carryover-import-form"><label class="field"><span>输入「${esc(response.phrase)}」</span><input class="input" id="carryover-phrase" autocomplete="off" required placeholder="${esc(response.phrase)}"></label><div class="button-row"><button class="button subtle" id="carryover-cancel-preview" type="button">取消预览</button><button class="button primary" id="carryover-import-button" type="submit" disabled>确认导入草稿</button></div></form>`;
      previewBox.hidden=false;
      const phrase=$('#carryover-phrase',previewBox),button=$('#carryover-import-button',previewBox);
      phrase.oninput=()=>button.disabled=phrase.value!==response.phrase;
      $('#carryover-cancel-preview',previewBox).onclick=()=>invalidate();
      $('#carryover-import-form',previewBox).onsubmit=event=>{event.preventDefault();void importDraft(phrase.value);};
      previewBox.scrollIntoView({block:'nearest'});
    }catch(error){if(connected()&&ticket===serial)showError(error);}
    finally{if(connected()&&ticket===serial){busy=false;refreshControls();}}
  }
  async function importDraft(phrase){
    if(busy||!preview)return;
    try{ready();}catch(error){showError(error);return;}
    const token=preview.token;
    busy=true;refreshControls();
    previewBox.querySelectorAll('input,button').forEach(control=>control.disabled=true);
    const board=$('#roster-board',workspace),oldInert=board.inert;
    const outsideButtons=[...workspace.querySelectorAll('button')].filter(button=>!panel.contains(button));
    const oldDisabled=outsideButtons.map(button=>button.disabled);
    board.inert=true;outsideButtons.forEach(button=>button.disabled=true);
    try{
      const response=await api('/api/admin/roster/carryover-import?round='+encodeURIComponent(roundId),{method:'POST',body:JSON.stringify({token,phrase})});
      if(!connected())return;
      invalidate();
      toast(`已导入 ${response.imported} 位玩家到本届草稿。请先分队，再选择发送邀请或符合条件的管理员直接同意；尚未发送邮件。`);
      await onSaved?.();
    }catch(error){
      if(connected()){showError(error);if([409,410].includes(error.status))invalidate('名单或预览已变化，请刷新往届名单后重新预览。');}
    }finally{
      board.inert=oldInert;outsideButtons.forEach((button,index)=>button.disabled=oldDisabled[index]);
      if(connected()){
        busy=false;refreshControls();
        previewBox.querySelectorAll('input,button').forEach(control=>control.disabled=false);
        const submit=$('#carryover-import-button',previewBox),input=$('#carryover-phrase',previewBox);
        if(submit)submit.disabled=input.value!==preview?.phrase;
      }
    }
  }
  panel.addEventListener('toggle',()=>{if(panel.open&&!loaded&&!busy)void load();});
  source.onchange=()=>void load(source.value);
  category.onchange=()=>{invalidate();confirmedOpen=category.value==='confirmed';renderCandidates();};
  search.oninput=()=>{invalidate();const pastGroup=$('#carryover-confirmed-candidates',list);if(pastGroup)confirmedOpen=pastGroup.open;renderCandidates();};
  role.onchange=()=>{invalidate();refreshControls();};
  team.onchange=()=>{invalidate();refreshControls();};
  list.onchange=event=>{const input=event.target.closest('input[type=checkbox]');if(!input)return;invalidate();if(input.checked)selected.add(input.value);else selected.delete(input.value);refreshControls();};
  reload.onclick=()=>void load(source.value);
  previewButton.onclick=()=>void makePreview();
  refreshControls();
  return {invalidate:()=>invalidate('分队有未保存的修改，请先保存后重新预览。')};
}
