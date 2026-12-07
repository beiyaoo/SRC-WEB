import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { FORMAT, TEAMS } from '../public/catalog.js';
import { normalizeTeam } from '../public/teams.js';
import { validPublicEndNote } from '../public/score-privacy.js';
import { object, fail } from './validation.js';

const END_REASON_TYPES = ['normal', 'system-fault', 'custom'];
const ROSTER_STARTED_PHASES = new Set(['voting', 'preparing', 'playing', 'between', 'qualification', 'final-ready', 'final', 'overtime']);
const recordedStart = value => Number.isSafeInteger(value) && value > 0;

export function resultState(store) {
  const t = store.event.tournament;
  if (store.event.format !== FORMAT || !t) fail('此赛事不支持手动冠军设置', 409);
  const ended = ['finished', 'archived'].includes(t.phase);
  const names = new Set([
    ...[...store.players.values()].map(player => player.team),
    ...t.rounds.flatMap(round => Object.keys(round.teamScores || {})),
    ...Object.keys(t.archivedTeamScores || {}), ...(t.final.teams || []),
  ].filter(Boolean));
  const order = new Map(TEAMS.map((team, index) => [team.name, index]));
  const teams = [...names].sort((a, b) => (order.get(a) ?? 8) - (order.get(b) ?? 8) || a.localeCompare(b, 'zh-CN'));
  const winner = t.final.winner || null;
  const revision = createHash('sha256').update(JSON.stringify({ ended, winner, manual: t.manualResult || null })).digest('hex');
  const reasonType = t.manualResult?.reasonType || 'normal';
  const hideScoreHistory = t.manualResult?.hideScoreHistory === true || ['system-fault', 'custom'].includes(reasonType);
  const publicEndNote = reasonType === 'custom' && validPublicEndNote(t.manualResult?.publicEndNote) ? t.manualResult.publicEndNote.trim() : '';
  return { ended, winner, teams, revision, name: store.event.name, manual: !!t.manualResult, reasonType, hideScoreHistory, publicEndNote };
}

export function saveManualResult(store, input, actor = { type: 'independent-admin' }, now = Date.now()) {
  object(input);
  if (Object.keys(input).some(key => !['action', 'confirmName', 'revision', 'winner', 'reason', 'endReasonType', 'publicEndNote'].includes(key))) fail('结果设置包含未知字段');
  const state = resultState(store);
  if (!['finish', 'champion'].includes(input.action)) fail('结果操作无效');
  if (Object.hasOwn(input, 'endReasonType') && !END_REASON_TYPES.includes(input.endReasonType)) fail('结束类型无效');
  if (input.confirmName !== store.event.name) fail('请输入完整赛事名称确认');
  if (input.revision !== state.revision) fail('赛事结果已改变，请重新打开后再操作', 409);
  if (input.action === 'champion' && !state.ended) fail('请先结束赛事，再修改冠军', 409);
  if (typeof input.reason !== 'string' || !input.reason.trim() || input.reason.trim().length > 300 || /[\u0000-\u001f]/.test(input.reason)) fail('请填写 1–300 字的操作原因');
  if (input.winner !== null && typeof input.winner !== 'string') fail('冠军队伍无效');
  const winner = input.winner === null ? null : normalizeTeam(input.winner);
  if (winner !== null && !state.teams.includes(winner)) fail('冠军须为本届参赛队伍');
  const previous = structuredClone(store.event.tournament), next = structuredClone(previous);
  const revision = randomUUID();
  const reasonType = input.endReasonType || (state.ended ? state.reasonType : 'normal');
  if (Object.hasOwn(input, 'publicEndNote') && reasonType !== 'custom') fail('仅自定义结束可填写公开结束说明');
  if (Object.hasOwn(input, 'publicEndNote') && !validPublicEndNote(input.publicEndNote)) fail('公开结束说明须为 0–120 字的单行纯文本');
  const publicEndNote = reasonType === 'custom' ? (Object.hasOwn(input, 'publicEndNote') ? input.publicEndNote.trim() : state.publicEndNote) : '';
  // Preserve actual play evidence before a correction replaces its phase. A prior
  // manual finish cannot prove kickoff merely by having changed setup to finished.
  const rosterStarted = previous.manualResult?.rosterStarted === true
    || recordedStart(previous.final?.startedAt)
    || previous.rounds.some(round => typeof round?.gameId === 'string' && !!round.gameId && recordedStart(round.startedAt))
    || (!previous.manualResult && (ROSTER_STARTED_PHASES.has(previous.phase) || previous.phase === 'finished'));
  // An explicit correction updates the chart policy together with the reason type.
  // Older champion-only clients omit the field and retain the saved policy.
  const hideScoreHistory = Object.hasOwn(input, 'endReasonType') || !state.ended ? reasonType !== 'normal' : state.hideScoreHistory;
  next.phase = previous.phase === 'archived' ? 'archived' : 'finished';
  next.final.winner = winner;
  if (!state.ended) next.final.finishedAt ||= now;
  next.final.endsAt = null;
  next.voting = next.rest = next.pause = next.upcomingGame = next.remoteClock = null;
  next.authority = 'manual'; next.manualResult = { revision, updatedAt: now, reasonType, hideScoreHistory, rosterStarted };
  if (publicEndNote) next.manualResult.publicEndNote = publicEndNote;
  next.log ||= [];
  const summary = reasonType === 'normal' ? (winner ? `冠军为 ${winner}` : '冠军待确认')
    : `${reasonType === 'system-fault' ? '技术性故障' : '自定义结束'}${winner ? `，冠军为 ${winner}` : ''}`;
  next.log.unshift({ at: now, message: `${state.ended ? '管理员修正赛事结果' : '管理员手动结束赛事'}：${summary}` });
  let patch;
  try {
    store.storage.transaction(() => {
      store.deferredUpdates = [];
      store.storage.write(path.join(store.storage.directory, 'manual-results', store.event.id, revision + '.json'), {
        at: now, action: input.action, reasonType, reason: input.reason.trim(), actor, previous, winner,
        ...(publicEndNote ? {publicEndNote} : {}),
      });
      store.event.tournament = next; store.event.status = 'ended';
      store.applyIngest({ players: [] }); store.saveNow();
      patch = store.deferredUpdates.at(-1);
    });
  } catch (error) { store.load(); store._dirty = false; throw error; }
  finally { store.deferredUpdates = null; }
  if (patch) store.emit('update', patch);
  return store.event;
}
