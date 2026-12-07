import { test } from 'node:test';
import assert from 'node:assert/strict';
import { streamWindow, streamsAvailable } from '../public/bilibili.js';

const minute = 60_000;
const start = Date.parse('2026-11-08T12:00:00.000Z');
const finish = start + 120 * minute;
function event(overrides = {}) {
  return {
    id: 'current-league', status: 'upcoming', scheduledAt: new Date(start).toISOString(),
    tournament: { phase: 'setup', rounds: [], final: { finishedAt: null } },
    ...overrides,
  };
}

test('the current league opens exactly twenty minutes before its schedule and stays open while waiting for actual kickoff', () => {
  const current = event();
  assert.equal(streamsAvailable(current, start - 20 * minute - 1), false);
  const opened = streamWindow(current, start - 20 * minute);
  assert.equal(opened.visible, true);
  assert.equal(opened.phase, 'pre-match');
  assert.equal(opened.opensAt, start - 20 * minute);
  assert.equal(opened.closesAt, null);
  assert.equal(streamsAvailable(current, start), true);
  assert.equal(streamsAvailable(current, start + 45 * minute), true, 'a delayed match must not lose its pre-match player');
  assert.deepEqual(current, event(), 'checking the window cannot change event data');
});

test('upcoming leagues need a valid schedule but actual competition phases remain available independently of the schedule', () => {
  for (const scheduledAt of [null, '', 'not-a-date']) {
    const current = event({ scheduledAt });
    assert.equal(streamsAvailable(current, start), false);
    current.status = 'live'; current.tournament.phase = 'playing';
    assert.equal(streamsAvailable(current, start), true);
    assert.equal(streamWindow(current, start).phase, 'live');
  }
  for (const phase of ['voting', 'preparing', 'playing', 'between', 'qualification', 'final-ready', 'final', 'overtime']) {
    const current = event({ scheduledAt: null });
    current.tournament.phase = phase;
    assert.equal(streamsAvailable(current, start), true, phase + ' indicates real competition progress');
  }
});

test('post-match viewing lasts exactly thirty minutes after the recorded actual finish', () => {
  const current = event({ status: 'ended' });
  current.tournament.phase = 'finished';
  current.tournament.final.finishedAt = finish;
  assert.equal(streamsAvailable(current, finish - 1), false, 'a future finish timestamp cannot open the post-match window');
  const opened = streamWindow(current, finish);
  assert.equal(opened.visible, true);
  assert.equal(opened.phase, 'post-match');
  assert.equal(opened.closesAt, finish + 30 * minute);
  assert.equal(streamsAvailable(current, finish + 30 * minute - 1), true);
  assert.equal(streamsAvailable(current, finish + 30 * minute), false);
  assert.equal(streamsAvailable(current, finish + 45 * minute), false);
});

test('the original finish controls expiry even after champion corrections or other metadata updates', () => {
  const current = event({ status: 'ended', updatedAt: finish + 60 * minute });
  Object.assign(current.tournament, {
    phase: 'finished', final: { finishedAt: finish },
    manualResult: { updatedAt: finish + 60 * minute, revision: 'later-champion-correction' },
    log: [{ at: finish + 60 * minute, message: '管理员修正赛事结果' }],
  });
  assert.equal(streamsAvailable(current, finish + 31 * minute), false);
  assert.equal(streamsAvailable(current, finish + 20 * minute), true);
  current.tournament.final.finishedAt = new Date(finish).toISOString();
  assert.equal(streamsAvailable(current, finish + 20 * minute), true, 'ISO finish timestamps follow the same window');
  assert.equal(streamsAvailable(current, finish + 30 * minute), false);
});

test('ended events without a trustworthy finish timestamp stay hidden and never fall back to mutable metadata', () => {
  for (const finishedAt of [null, undefined, '', 0, -1, NaN, Infinity, 'not-a-date']) {
    const current = event({ status: 'ended', updatedAt: finish });
    current.tournament.phase = 'finished';
    current.tournament.final.finishedAt = finishedAt;
    current.tournament.manualResult = { updatedAt: finish };
    current.tournament.log = [{ at: finish, message: '冠军已诞生' }];
    assert.equal(streamsAvailable(current, finish), false, String(finishedAt));
  }
});

test('archive views and any league other than the current active league never expose a stream window', () => {
  const current = event({ status: 'live' }); current.tournament.phase = 'playing';
  assert.equal(streamsAvailable(current, start, 'another-league'), false);
  assert.equal(streamsAvailable(current, start, null), false);
  assert.equal(streamsAvailable(current, start, ''), false);
  assert.equal(streamsAvailable(current, start, current.id), true);
  current.tournament.phase = 'archived';
  current.tournament.final.finishedAt = start;
  assert.equal(streamsAvailable(current, start, current.id), false);
  current.status = 'ended';
  assert.equal(streamsAvailable(current, start, current.id), false);
  assert.equal(streamsAvailable({ ...current, id: '' }, start, ''), false);
  assert.equal(streamsAvailable(null, start), false);
});

test('a continuous pause expires after thirty minutes even while MC heartbeats continue, and resuming restores viewing', () => {
  const current = event({ status: 'live', mcSync: { serverId: 'mc-main', runId: 'run1', receivedAt: start } });
  Object.assign(current.tournament, { phase: 'playing', pause: { id: 'mc-pause', startedAt: start } });
  assert.equal(streamsAvailable(current, start + 30 * minute - 1), true);
  current.mcSync.receivedAt = start + 30 * minute;
  assert.equal(streamWindow(current, start + 30 * minute).reason, 'pause-timeout');
  assert.equal(streamWindow(current, start + 45 * minute).visible, false);
  current.tournament.pause = null;
  assert.equal(streamsAvailable(current, start + 45 * minute), true);
  current.tournament.pause = { id: 'mc-pause', startedAt: start + 45 * minute };
  current.mcSync.receivedAt = start + 60 * minute;
  assert.equal(streamsAvailable(current, start + 60 * minute), true, 'a later pause has its own timeout');

  delete current.mcSync;
  current.tournament.pause = { id: 'manual-pause', startedAt: start };
  assert.equal(streamWindow(current, start + 30 * minute).reason, 'pause-timeout', 'manual pauses use the same limit');
});

test('a bound live server that stops sending snapshots expires without using mutable event metadata', () => {
  const current = event({ status: 'live', updatedAt: start + 40 * minute, mcSync: { serverId: 'mc-main', runId: 'run1', receivedAt: start } });
  Object.assign(current.tournament, { phase: 'between', authority: 'minecraft', remoteClock: { receivedAt: start + 40 * minute, running: false } });
  assert.equal(streamsAvailable(current, start + 30 * minute - 1), true, 'a normal intermission is not an explicit pause');
  assert.equal(streamWindow(current, start + 30 * minute).reason, 'sync-timeout');
  assert.equal(streamWindow(current, start + 40 * minute).closesAt, start + 30 * minute);
  current.mcSync.receivedAt = start + 40 * minute;
  assert.equal(streamsAvailable(current, start + 40 * minute), true, 'a fresh authoritative snapshot restores viewing');
  delete current.mcSync.receivedAt;
  assert.equal(streamsAvailable(current, start + 69 * minute), true, 'older MC records can use their own remote clock receipt');
  assert.equal(streamWindow(current, start + 70 * minute).reason, 'sync-timeout');
});

test('unbound and not-yet-started leagues keep their viewing rules and never invent an inactivity start', () => {
  const current = event({ mcSync: { serverId: 'mc-main', runId: 'run1', receivedAt: start - 120 * minute } });
  assert.equal(streamsAvailable(current, start - 20 * minute), true, 'an idle setup server cannot block pre-match viewing');
  assert.equal(streamsAvailable(current, start + 45 * minute), true, 'delayed kickoff still keeps its pre-match window');
  current.status = 'live'; current.tournament.phase = 'playing';
  delete current.mcSync;
  Object.assign(current.tournament, { pause: { startedAt: 'invalid' }, remoteClock: { receivedAt: start - 120 * minute, running: false } });
  assert.equal(streamsAvailable(current, start + 45 * minute), true, 'an old manual clock is not a bound MC heartbeat');
  current.mcSync = { serverId: 'mc-main', runId: 'run1', receivedAt: null };
  assert.equal(streamsAvailable(current, start + 45 * minute), true, 'missing MC timestamps cannot fall back to event updates');
  current.mcSync.receivedAt = start + 60 * minute;
  assert.equal(streamsAvailable(current, start + 45 * minute), true, 'future timestamps must not expire early');
});

test('old pause and heartbeat timestamps cannot replace the actual finish cutoff or revive a historical league', () => {
  const current = event({ status: 'ended', mcSync: { serverId: 'mc-main', runId: 'run1', receivedAt: start } });
  Object.assign(current.tournament, { phase: 'finished', pause: { id: 'mc-pause', startedAt: start }, final: { finishedAt: finish } });
  assert.equal(streamWindow(current, finish + 29 * minute).phase, 'post-match');
  assert.equal(streamWindow(current, finish + 30 * minute).reason, 'outside-grace');
  current.mcSync.receivedAt = finish + 40 * minute; current.tournament.pause = null;
  assert.equal(streamsAvailable(current, finish + 40 * minute), false, 'restored MC connectivity cannot extend post-match viewing');
  assert.equal(streamWindow(current, finish, 'another-event').reason, 'historical');
});
