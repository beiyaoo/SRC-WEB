import { FINAL, PHASES, gameById } from './catalog.js';
import { remoteSeconds, scheduledStart, votingStageTitle } from './mc-stage.js';
import { hasFinalScores } from './tournament.js';

const MODES = ['full', 'countdown', 'teams', 'final'];
const POSITIONS = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'];
const choose = (value, values, fallback) => values.includes(value) ? value : fallback;
function bounded(value, min, max, fallback) {
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(value)) return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.round(number))) : fallback;
}

// Only validated values may be used for CSS variables or layout class names.
export function parseOverlayOptions(search = '') {
  const query = new URLSearchParams(search);
  const accent = query.get('accent') || '';
  const eventId = (query.get('event') || '').trim();
  return {
    mode: choose(query.get('mode'), MODES, 'full'),
    theme: choose(query.get('theme'), ['dark', 'light'], 'dark'),
    accent: /^#?[a-f\d]{6}$/i.test(accent) ? `#${accent.replace(/^#/, '').toLowerCase()}` : '#9dea73',
    opacity: bounded(query.get('opacity'), 0, 100, 88),
    scale: bounded(query.get('scale'), 50, 150, 100),
    position: choose(query.get('position'), POSITIONS, 'top-left'),
    rows: bounded(query.get('rows'), 2, 8, 8),
    eventId: /^[a-z\d][a-z\d_-]{0,127}$/i.test(eventId) ? eventId : '',
  };
}

const clockText = seconds => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
const finiteTime = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const REST_PHASES = ['between', 'qualification', 'final-ready'];

// Presentation only: reaching zero never advances a tournament or invents a result.
export function overlayTimer(event, now = Date.now()) {
  const t = event?.tournament;
  const phase = t?.phase || (event?.status === 'ended' ? 'finished' : 'setup');
  const rounds = Array.isArray(t?.rounds) ? t.rounds : [];
  const isFinal = ['final-ready', 'final', 'overtime'].includes(phase);
  const upcoming = t?.upcomingGame;
  const round = upcoming || rounds.at(-1);
  const finalResult = ['finished', 'archived'].includes(phase) && hasFinalScores(t);
  const gameId = isFinal || finalResult ? FINAL.id : ['voting', 'preparing'].includes(phase) ? upcoming?.gameId : round?.gameId;
  const gameName = gameById(gameId, t)?.name || (gameId ? event?.currentGame || '' : '');
  const roundNumber = ['voting', 'preparing'].includes(phase) ? upcoming?.number || rounds.length + 1 : round?.number;
  const roundLabel = isFinal ? '冠军决赛' : ['finished', 'archived'].includes(phase) ? '最终成绩' : roundNumber ? `第 ${roundNumber} / 8 局` : '等待比赛开始';
  const paused = !!t?.pause;
  const frozenNow = paused && finiteTime(t.pause.startedAt) ? t.pause.startedAt : now;
  const base = { label: PHASES[phase] || '赛事状态', value: '等待开始', hint: '等待服务器更新赛事', seconds: null, paused, phase, gameName, roundLabel };
  const result = (label, value, hint, seconds = null) => ({
    ...base, label: paused ? '比赛已暂停' : label, value,
    hint: paused ? `${t.pause.reason ? `${t.pause.reason} · ` : ''}倒计时已冻结` : hint, seconds,
  });

  if (['finished', 'archived'].includes(phase)) {
    return { ...base, label: '比赛已结束', value: '比赛结束', hint: t?.final?.winner ? `冠军 · ${t.final.winner}` : '最终成绩以赛事公布为准', paused: false };
  }
  if (phase === 'overtime') return result('决赛加时', '加时赛', '下一球制胜');

  const schedule = scheduledStart(event, now);
  if (schedule) return result('开赛倒计时', schedule.text, schedule.waiting ? '等待实际开赛' : '以实际开赛时间为准', schedule.waiting ? null : schedule.seconds);

  const remote = t?.authority === 'minecraft' ? t.remoteClock : null;
  if (remote && finiteTime(remote.seconds) && finiteTime(remote.receivedAt)) {
    const seconds = Math.max(0, Math.floor(remoteSeconds(t, now)));
    const stale = now - remote.receivedAt > 10000;
    const label = remote.label || (phase === 'voting' ? votingStageTitle(t) : base.label);
    if (stale) {
      return { ...result(label, seconds > 0 ? clockText(seconds) : '等待同步', '同步中断 · 等待游戏服务器', seconds), hint: '同步中断 · 等待游戏服务器' };
    }
    // MC sends a clock object even for stages that have no timed countdown.
    if (!remote.running && seconds === 0 && !paused) {
      const value = phase === 'playing' ? '进行中' : phase === 'voting' ? '等待结果' : phase === 'final' ? '等待判定' : '等待开始';
      return result(label, value, '以游戏服务器实际阶段为准');
    }
    return result(label, clockText(seconds), seconds ? '与游戏服务器实时同步' : '倒计时结束，等待下一阶段', seconds);
  }

  let timer, label, runningHint, finishedHint;
  if (phase === 'voting') {
    timer = t?.voting; label = votingStageTitle(t); runningHint = '投票进行中'; finishedHint = '投票结束，等待结果';
  } else if (REST_PHASES.includes(phase) && t?.rest) {
    timer = t.rest; label = timer.afterRound === 4 ? '中场休息' : timer.afterRound === 8 ? '决赛前休息' : '局间休息';
    runningHint = '稍作休息，比赛即将继续'; finishedHint = '休息结束，等待下一阶段';
  } else if (phase === 'final') {
    timer = t?.final; label = '决赛倒计时'; runningHint = '决赛进行中'; finishedHint = '常规时间结束，等待服务器判定';
  }
  if (timer && finiteTime(timer.endsAt)) {
    const seconds = Math.max(0, Math.ceil((timer.endsAt - frozenNow) / 1000));
    return result(label, clockText(seconds), seconds > 0 ? runningHint : finishedHint, seconds);
  }
  if (phase === 'playing') return result(base.label, '进行中', '等待游戏服务器同步计时');
  if (phase === 'final-ready') return result(base.label, '即将开始', '决赛开始后同步计时');
  if (phase === 'qualification') return result(base.label, '资格确认', '等待裁判确认决赛队伍');
  if (phase === 'voting' || phase === 'final' || phase === 'between') return result(base.label, '等待计时', '等待服务器下发倒计时');
  return result(base.label, '等待开始', phase === 'preparing' ? '游戏已选出，等待服务器开始' : base.hint);
}
