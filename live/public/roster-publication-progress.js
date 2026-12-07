export function publicationProgressText(state) {
  if (state?.managed !== true) return '';
  const total = Number.isInteger(state.totalTeams) && state.totalTeams > 0 ? state.totalTeams : 8;
  const count = Math.min(total, Math.max(0, Number.isInteger(state.publishedCount) ? state.publishedCount : 0));
  if (!count) return `分队尚未公布 · 0 / ${total} 队。参赛阵容将由管理员分批公布。`;
  if (count < total) return `分队公布中 · 已公布 ${count} / ${total} 队。其余队伍敬请期待。`;
  return `分队已全部公布 · ${count} / ${total} 队。可在“参赛阵容”查看完整名单。`;
}

export function renderPublicationProgress(state, anchor) {
  let notice = document.getElementById('rosterPublicationProgress');
  const text = publicationProgressText(state);
  if (!text) {notice?.remove(); return;}
  if (!notice && anchor) {
    notice = document.createElement('p'); notice.id = 'rosterPublicationProgress'; notice.className = 'notice'; notice.setAttribute('role','status');
    anchor.insertAdjacentElement('afterend',notice);
  }
  if (notice) notice.textContent = text;
}
