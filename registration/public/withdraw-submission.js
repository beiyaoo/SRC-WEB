import { api } from './shared.js';

export function withdrawalCountText(record) {
  if (record.withdrawalCounted === false) return '撤回测试报名不计次数。';
  if (!Number.isSafeInteger(record.withdrawalCount) || record.withdrawalCount < 0) return '';
  return `本届已撤回 ${record.withdrawalCount} 次。`;
}

export function confirmWithdrawal(record) {
  const count = Number.isSafeInteger(record.withdrawalCount) ? record.withdrawalCount : 0;
  const consequence = record.withdrawalCounted === false
    ? '撤回测试报名不计次数。'
    : count >= 3
      ? `撤回后，本届累计 ${count + 1} 次。超过 3 次后，本届无法再次报名。`
      : `撤回后，本届累计 ${count + 1} 次。报名开放期间可以重新填写。`;
  return window.confirm(`确定撤回这份报名吗？\n\n${consequence}`);
}

export function requestWithdrawal(submissionId) {
  return api('/api/player/withdraw-submission', {
    method: 'POST',
    body: JSON.stringify({ submissionId })
  });
}

export function withdrawalResultText(result) {
  const countText = withdrawalCountText(result);
  return `报名已撤回。${countText}${result.blocked ? '本届无法再次报名。' : '报名开放期间可以重新填写。'}`;
}

export function clearWithdrawnEditDraft(uuid, roundId, submissionId) {
  for (const key of new Set([roundId, 'current'])) {
    const storageKey = `src-registration-draft-v3:${uuid}:${key}`;
    try {
      const draft = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (draft?.roundId === roundId && draft.editing?.id === submissionId) {
        localStorage.removeItem(storageKey);
      }
    } catch { /* Storage may be unavailable. */ }
  }
}
