import {$,esc,toast} from './common.js';

export function registrationImportPanel({host,event,locked,admin,busy,confirmAction,loadEvents,isCurrent}){
  const section=document.createElement('section');section.className='section-space';host.append(section);
  const source=event.registrationImport;
  section.innerHTML=`<h3>从报名站导入名单</h3><p>选择报名届次，直接导入管理员已保存并确认分队的正式成员，无需等待玩家确认邀请。替补、已退出和邀请已逾期的玩家不会导入。</p>${source?`<p class="inline-note">上次导入：${esc(source.title)} · ${source.players} 人 · ${esc(new Date(source.importedAt).toLocaleString())}</p>`:''}<p class="inline-note">导入为本次名单快照；不会发送邮件或代玩家确认邀请。报名分队更新后，可在绑定 MC 前再次导入。</p><button id="loadRegistrationRounds" class="button" ${locked?'disabled':''}>选择报名届次并导入</button>${locked?'<p>比赛开始或绑定 MC 后名单已锁定，无法替换。</p>':''}<div id="registrationImportBody" hidden></div>`;
  let preview=null;
  const alive=()=>section.isConnected&&isCurrent(event.id);
  const button=section.querySelector('#loadRegistrationRounds'),body=section.querySelector('#registrationImportBody');
  button.onclick=()=>busy(button,async()=>{
    preview=null;body.hidden=false;body.textContent='正在读取报名届次…';
    try{
      const data=await admin('/registration-rounds');if(!alive())return;
      if(!data.rounds?.length){body.textContent='报名站还没有活动，请先在报名后台创建活动并确认分队名单。';return;}
      body.innerHTML=`<label class="field section-space">报名届次<select id="registrationRoundSelect">${data.rounds.map(r=>`<option value="${esc(r.id)}" ${!r.ready?'disabled':''}>${esc(r.title)} · ${r.ready?r.players+' 位正式成员':'分队尚未确认'}</option>`).join('')}</select></label><div class="button-row"><button id="previewRegistrationRoster" class="button" ${data.rounds.some(r=>r.ready)?'':'disabled'}>预览名单</button><button id="commitRegistrationRoster" class="button primary" disabled>确认导入到本届 Live</button></div><div id="registrationRosterPreview" class="section-space" role="status"></div>`;
      const select=body.querySelector('select'),previewButton=body.querySelector('#previewRegistrationRoster'),commit=body.querySelector('#commitRegistrationRoster'),output=body.querySelector('#registrationRosterPreview');
      select.value=data.rounds.find(r=>r.ready)?.id||'';
      if(!select.value)output.textContent='请先到报名后台保存分队，再点击“确认分队名单”。';
      select.onchange=()=>{preview=null;commit.disabled=true;output.replaceChildren();};
      previewButton.onclick=()=>busy(previewButton,async()=>{
        preview=null;commit.disabled=true;const roundId=select.value;output.textContent='正在校验名单…';
        try{const result=await admin('/registration-roster?roundId='+encodeURIComponent(roundId)+'&eventId='+encodeURIComponent(event.id));if(!alive()||select.value!==roundId)return;preview=result;
          output.innerHTML=`<p>${esc(result.title)}：${result.players.length} 位正式成员，${new Set(result.players.map(p=>p.team)).size} 支队伍。</p><div class="table-wrap"><table><thead><tr><th>玩家</th><th>插件队伍</th></tr></thead><tbody>${result.players.map(p=>`<tr><td>${esc(p.name)}</td><td>${esc(p.team)}</td></tr>`).join('')}</tbody></table></div>`;commit.disabled=false;
        }catch(error){if(alive())output.textContent=error.message;throw error;}
      });
      commit.onclick=()=>busy(commit,async()=>{
        const selected=preview;if(!selected)return;
        if(!await confirmAction('导入报名分队名单',`将“${selected.title}”的 ${selected.players.length} 位正式成员及分队导入到“${event.name}”，替换当前 Live 名单。尚未确认邀请的正式成员也包含在内。导入后使用手动名单，后续报名改动需再次导入。确认继续？`))return;
        if(!alive())return;
        try{await admin('/events/'+encodeURIComponent(event.id)+'/registration-import',{method:'POST',body:JSON.stringify({roundId:selected.roundId,revision:selected.revision,confirm:true})});await loadEvents(event.id);toast('报名分队名单已导入');}
        catch(error){preview=null;output.textContent=error.message+'。请重新预览。';setTimeout(()=>{commit.disabled=true;},0);throw error;}
      });
    }catch(error){if(alive())body.textContent=error.message;throw error;}
  });
}
