// Official player: https://live.bilibili.com/p/html/bilibili-live-player/docs/player-activity.html
export function bilibiliRoom(value) {
  if (typeof value !== 'string' || value.length > 500 || /[\s\\\u0000-\u001f\u007f]/.test(value.trim())) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.hostname !== 'live.bilibili.com' || url.port || url.username || url.password) return null;
    const match = url.pathname.match(/^\/(?:blanc\/)?([1-9]\d{0,19})\/?$/);
    return match ? { roomId: match[1], streamUrl: `https://live.bilibili.com/${match[1]}` } : null;
  } catch { return null; }
}
// Official mobile iframe: https://live.bilibili.com/p/html/bilibili-live-player/docs/new-player-h5.html
// Device detection intentionally does not use viewport width: the mobile player
// is documented for mobile devices (desktop debugging requires Safari).
export function usesBilibiliMobilePlayer(device = globalThis.navigator) {
  return device?.userAgentData?.mobile === true || /Android|iPhone|iPad|iPod/i.test(device?.userAgent || '') ||
    (device?.platform === 'MacIntel' && Number(device.maxTouchPoints) > 1);
}
export function bilibiliPlayer(roomId, {mobile = false} = {}) {
  if (typeof roomId !== 'string' || !/^[1-9]\d{0,19}$/.test(roomId)) return null;
  const url = new URL(mobile === true ? 'https://www.bilibili.com/blackboard/live/live-mobile-playerV3.html' : 'https://www.bilibili.com/blackboard/live/live-activity-player.html');
  // The official mobile iframe HTML also forwards autoplay, mute and fullscreen
  // into MPlayer. Keep sound muted and retain its native full-screen control.
  const parameters = mobile === true ? {roomId, danmaku: '0', autoplay: '1', mute: '1', fullscreen: '1'}
    : {cid: roomId, mute: '1', recommend: '0', sendpanel: '0', danmaku: '0', logo: '1'};
  for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, value);
  return url.href;
}
export const STREAM_LEAD_MS = 20 * 60 * 1000;
export const STREAM_GRACE_MS = 30 * 60 * 1000;
export const STREAM_TIMEOUT_MS = 30 * 60 * 1000;
function timestamp(value) {
  const result = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Date.parse(value) : NaN;
  return Number.isFinite(result) && result > 0 ? result : null;
}
export function streamWindow(event, now = Date.now(), activeEventId = event?.id) {
  const hidden = (reason, opensAt = null, closesAt = null) => ({ visible: false, phase: 'hidden', opensAt, closesAt, reason });
  const tournament = event?.tournament;
  if (!event?.id || event.id !== activeEventId || !tournament || tournament.phase === 'archived') return hidden('historical');
  if (!Number.isFinite(now)) return hidden('invalid-clock');
  if (event.status === 'ended' || tournament.phase === 'finished' || tournament.manualResult) {
    const finishedAt = timestamp(tournament.final?.finishedAt);
    if (finishedAt === null) return hidden('missing-finish');
    const closesAt = finishedAt + STREAM_GRACE_MS;
    return now >= finishedAt && now < closesAt
      ? { visible: true, phase: 'post-match', opensAt: finishedAt, closesAt, reason: '' }
      : hidden('outside-grace', finishedAt, closesAt);
  }
  const pausedAt = timestamp(tournament.pause?.startedAt);
  if (pausedAt !== null && now >= pausedAt + STREAM_TIMEOUT_MS) return hidden('pause-timeout', null, pausedAt + STREAM_TIMEOUT_MS);
  if (event.status === 'live' || ['voting', 'preparing', 'playing', 'between', 'qualification', 'final-ready', 'final', 'overtime'].includes(tournament.phase)) {
    const binding = event.mcSync;
    if (binding?.serverId && binding.runId) {
      const receivedAt = timestamp(binding.receivedAt) ?? (tournament.authority === 'minecraft' ? timestamp(tournament.remoteClock?.receivedAt) : null);
      if (receivedAt !== null && now >= receivedAt + STREAM_TIMEOUT_MS) return hidden('sync-timeout', null, receivedAt + STREAM_TIMEOUT_MS);
    }
    return { visible: true, phase: 'live', opensAt: null, closesAt: null, reason: '' };
  }
  const scheduledAt = timestamp(event.scheduledAt);
  if (scheduledAt === null) return hidden('missing-schedule');
  const opensAt = scheduledAt - STREAM_LEAD_MS;
  return now >= opensAt
    ? { visible: true, phase: 'pre-match', opensAt, closesAt: null, reason: '' }
    : hidden('before-window', opensAt);
}
export function streamsAvailable(event, now = Date.now(), activeEventId = event?.id) {
  return streamWindow(event, now, activeEventId).visible;
}
