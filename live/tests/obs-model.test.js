import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlayTimer, parseOverlayOptions } from '../public/obs-model.js';
import { newTournament } from '../public/tournament.js';
import { FINAL } from '../public/catalog.js';

const NOW = Date.parse('2026-11-15T12:00:00+08:00');
function event(phase, changes = {}) {
  return { name: '测试联赛', status: 'live', tournament: { ...newTournament(), phase, ...changes } };
}

test('overlay query defaults and validated custom options are stable', () => {
  assert.deepEqual(parseOverlayOptions(), { mode: 'full', theme: 'dark', accent: '#9dea73', opacity: 88, scale: 100, position: 'top-left', rows: 8, eventId: '' });
  assert.deepEqual(parseOverlayOptions('?mode=countdown&theme=light&accent=%23ABCDEF&opacity=0&scale=150&position=bottom-center&rows=2&event=test-event_1'), {
    mode: 'countdown', theme: 'light', accent: '#abcdef', opacity: 0, scale: 150, position: 'bottom-center', rows: 2, eventId: 'test-event_1',
  });
  for (const mode of ['full', 'countdown', 'teams', 'final']) assert.equal(parseOverlayOptions(`?mode=${mode}`).mode, mode);
  for (const position of ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right']) assert.equal(parseOverlayOptions(`?position=${position}`).position, position);
});

test('overlay options reject CSS injection, unsupported layouts and malformed numbers', () => {
  const options = parseOverlayOptions('?mode=%22%3E%3Cscript%3E&theme=auto&accent=red%3Bbackground%3Aurl(https%3A%2F%2Fevil)&opacity=NaN&scale=100px&position=fixed&rows=Infinity&event=..%2Fadmin');
  assert.deepEqual(options, parseOverlayOptions());
  assert.equal(parseOverlayOptions(`?event=${'a'.repeat(129)}`).eventId, '');
  assert.equal(parseOverlayOptions('?accent=fff').accent, '#9dea73');
  assert.equal(parseOverlayOptions('?accent=00FF00').accent, '#00ff00');
  assert.equal(parseOverlayOptions('?opacity=-1&scale=9999&rows=1').opacity, 0);
  assert.equal(parseOverlayOptions('?opacity=999&scale=-1&rows=99').opacity, 100);
  assert.equal(parseOverlayOptions('?scale=-1').scale, 50);
  assert.equal(parseOverlayOptions('?rows=99').rows, 8);
  assert.equal(parseOverlayOptions('?rows=1').rows, 2);
  assert.equal(parseOverlayOptions('?opacity=42.6').opacity, 43);
  for (const malformed of ['', '1e2', '0x50', '50%', '12garbage']) assert.equal(parseOverlayOptions(`?opacity=${malformed}`).opacity, 88);
});

test('scheduled countdown waits at zero and never starts or changes a tournament', () => {
  const scheduled = { ...event('setup'), scheduledAt: new Date(NOW + 90061000).toISOString() };
  const before = structuredClone(scheduled);
  const timer = overlayTimer(scheduled, NOW);
  assert.equal(timer.label, '开赛倒计时'); assert.equal(timer.value, '01:01:01:01'); assert.equal(timer.seconds, 90061);
  assert.equal(overlayTimer(scheduled, NOW + 90061000).value, '等待开始');
  assert.equal(overlayTimer(scheduled, NOW + 90061000).seconds, null);
  assert.deepEqual(scheduled, before);
  assert.equal(overlayTimer({ ...event('setup'), scheduledAt: 'invalid' }, NOW).value, '等待开始');
});

test('manual voting, rest and final timers freeze on pause and wait for real transitions', () => {
  const vote = event('voting', { voting: { endsAt: NOW + 61000 } });
  assert.equal(overlayTimer(vote, NOW).value, '01:01');
  assert.equal(overlayTimer(vote, NOW + 1).seconds, 61);
  assert.equal(overlayTimer(vote, NOW + 61000).value, '00:00');
  assert.equal(overlayTimer(vote, NOW + 61000).hint, '投票结束，等待结果');
  assert.equal(overlayTimer(vote, NOW + 999999).phase, 'voting');
  vote.tournament.pause = { startedAt: NOW + 1000, reason: '裁判暂停' };
  for (const now of [NOW + 1000, NOW + 999999]) {
    const frozen = overlayTimer(vote, now);
    assert.equal(frozen.value, '01:00'); assert.equal(frozen.paused, true); assert.equal(frozen.label, '比赛已暂停');
    assert.equal(frozen.hint, '裁判暂停 · 倒计时已冻结');
  }
  for (const [afterRound, label] of [[3, '局间休息'], [4, '中场休息'], [8, '决赛前休息']]) {
    const rest = event('between', { rest: { afterRound, endsAt: NOW + 300000 } });
    assert.equal(overlayTimer(rest, NOW).label, label); assert.equal(overlayTimer(rest, NOW).value, '05:00');
    assert.equal(overlayTimer(rest, NOW + 300000).hint, '休息结束，等待下一阶段');
  }
  const final = event('final', { final: { endsAt: NOW + 180000 } });
  assert.equal(overlayTimer(final, NOW).value, '03:00');
  assert.equal(overlayTimer(final, NOW).gameName, FINAL.name);
  assert.equal(overlayTimer(final, NOW + 180000).phase, 'final');
});

test('MC timers reuse bounded extrapolation, pause and non-running clocks', () => {
  const mc = event('playing', { authority: 'minecraft', remoteClock: { seconds: 30, receivedAt: NOW, running: true, label: '游戏剩余时间' } });
  assert.equal(overlayTimer(mc, NOW).value, '00:30'); assert.equal(overlayTimer(mc, NOW + 2000).value, '00:28');
  assert.equal(overlayTimer(mc, NOW - 1000).value, '00:30');
  const stale = overlayTimer(mc, NOW + 60000);
  assert.equal(stale.value, '00:20'); assert.equal(stale.seconds, 20); assert.match(stale.hint, /同步中断/);
  mc.tournament.pause = { startedAt: NOW + 1000 };
  assert.equal(overlayTimer(mc, NOW + 9000).value, '00:30');
  assert.equal(overlayTimer(mc, NOW + 9000).paused, true);
  delete mc.tournament.pause; mc.tournament.remoteClock.running = false;
  assert.equal(overlayTimer(mc, NOW + 9000).value, '00:30');
  mc.tournament.remoteClock.seconds = 0;
  assert.equal(overlayTimer(mc, NOW + 1000).value, '进行中');
  assert.equal(overlayTimer(mc, NOW + 1000).seconds, null);
  mc.tournament.remoteClock.running = true;
  assert.equal(overlayTimer(mc, NOW + 60000).value, '等待同步');
});

test('overtime and finished status take priority over residual MC clocks', () => {
  const changes = { authority: 'minecraft', remoteClock: { seconds: 25, receivedAt: NOW, running: true }, final: { winner: '红队' } };
  assert.equal(overlayTimer(event('overtime', changes), NOW).value, '加时赛');
  assert.equal(overlayTimer(event('overtime', changes), NOW).seconds, null);
  for (const phase of ['finished', 'archived']) {
    const timer = overlayTimer(event(phase, { ...changes, pause: { startedAt: NOW } }), NOW);
    assert.equal(timer.value, '比赛结束'); assert.equal(timer.hint, '冠军 · 红队'); assert.equal(timer.paused, false);
  }
});

test('untimed and missing data never manufacture a 00:00 clock', () => {
  assert.equal(overlayTimer(undefined, NOW).value, '等待开始');
  assert.equal(overlayTimer({ status: 'ended' }, NOW).value, '比赛结束');
  assert.equal(overlayTimer(event('playing'), NOW).value, '进行中');
  assert.equal(overlayTimer(event('final-ready'), NOW).value, '即将开始');
  assert.equal(overlayTimer(event('qualification'), NOW).value, '资格确认');
  for (const phase of ['voting', 'between', 'final']) {
    for (const endsAt of [undefined, null, NaN, '123']) {
      const timer = overlayTimer(event(phase, { voting: { endsAt }, rest: { endsAt }, final: { endsAt } }), NOW);
      assert.equal(timer.value, '等待计时'); assert.equal(timer.seconds, null);
    }
  }
});

test('preview game names and round labels follow actual selected and final games', () => {
  const preview = event('preparing', { upcomingGame: { number: 2, gameId: 'bunny-run' }, rounds: [{ number: 1, gameId: 'cave-quest' }] });
  const timer = overlayTimer(preview, NOW);
  assert.equal(timer.gameName, '小兔快跑'); assert.equal(timer.roundLabel, '第 2 / 8 局');
  assert.equal(overlayTimer(event('voting', { rounds: [{ number: 1, gameId: 'cave-quest' }] }), NOW).gameName, '');
  assert.equal(overlayTimer(event('final'), NOW).roundLabel, '冠军决赛');
  const finished = event('finished', { rounds: [{ number: 8, gameId: 'bunny-run' }], final: { teams: ['红队', '蓝队'], goals: { '红队': 2, '蓝队': 1 }, winner: '红队' } });
  assert.equal(overlayTimer(finished, NOW).gameName, FINAL.name);
  assert.equal(overlayTimer(finished, NOW).roundLabel, '最终成绩');
});
