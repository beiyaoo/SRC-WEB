import { $, toast } from './common.js';

export function setupResultEditor({ admin, busy, getEvent, loadEvents, confirmAction }) {
  let state, eventId;
  const dialog = $('resultEditor'), form = $('resultForm');
  const updateTypeHint = () => {
    const custom = form.elements.endReasonType.value === 'custom';
    const hidden = form.elements.endReasonType.value !== 'normal';
    $('resultTypeHint').textContent = (hidden ? '保存后不展示本届赛后图表。' : '正常结束会展示本届赛后图表。')
      + '结束类型可再次修改；名单、积分、比分和原始结束时间保持不变。';
    $('resultPublicEndNoteField').hidden = !custom;
    form.elements.publicEndNote.disabled = !custom;
    form.elements.reason.placeholder = '例如：裁判确认最终结果（仅管理员留档）';
  };
  form.elements.endReasonType.onchange = updateTypeHint;
  $('manageResult').onclick = () => busy($('manageResult'), async () => {
    const event = getEvent(); if (!event) return;
    eventId = event.id; state = await admin(`/events/${encodeURIComponent(eventId)}/result`);
    $('resultEditorTitle').textContent = state.ended ? '修改赛事结果' : '手动结束赛事';
    $('resultEventName').textContent = state.name;
    $('resultEditorHint').textContent = state.ended
      ? '可修改结束类型和冠军；名单、积分与比分保留，游戏端后续推送继续保持锁定。'
      : '保存后保留本届名单和积分，以后台确认的结果为准；游戏端后续推送将停止更新本届赛事。';
    const select = form.elements.winner; select.replaceChildren(new Option('冠军待确认', ''));
    state.teams.forEach(team => select.add(new Option(team, team)));
    select.value = state.winner || ''; form.elements.reason.value = '';
    form.elements.endReasonType.value = state.reasonType || 'normal';
    form.elements.publicEndNote.value = state.reasonType === 'custom' ? state.publicEndNote || '' : '';
    form.elements.endReasonType.disabled = false;
    updateTypeHint();
    $('resultSave').textContent = state.ended ? '保存结果' : '结束赛事';
    $('resultError').hidden = true; dialog.showModal();
  });
  form.onsubmit = event => {
    event.preventDefault(); busy(event.submitter, async () => {
      const id = eventId, original = state;
      const winner = form.elements.winner.value || null, reason = form.elements.reason.value, endReasonType = form.elements.endReasonType.value;
      const publicEndNote = form.elements.publicEndNote.value.trim();
      if (!original.ended && !await confirmAction('确认结束赛事', `结束“${original.name}”后，名单与积分保留，后续比赛推送停止更新。${endReasonType !== 'normal' ? '本届不展示赛后图表。' : ''}${winner ? `冠军：${winner}。` : '冠军暂不指定，可稍后修改。'}`, original.name)) return;
      try {
        await admin(`/events/${encodeURIComponent(id)}/result`, { method: 'PATCH', body: JSON.stringify({
          action: original.ended ? 'champion' : 'finish', confirmName: original.name, revision: original.revision, winner, reason, endReasonType,
          ...(endReasonType === 'custom' ? { publicEndNote } : {}),
        }) });
        dialog.close(); await loadEvents(id); toast(original.ended ? '赛事结果已更新' : '赛事已结束');
      } catch (error) { $('resultError').textContent = error.message; $('resultError').hidden = false; throw error; }
    });
  };
  return { render(event) { $('manageResult').textContent = ['finished', 'archived'].includes(event.tournament.phase) ? '修改赛事结果' : '手动结束赛事'; } };
}
