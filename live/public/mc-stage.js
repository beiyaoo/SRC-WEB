 
export function votingStageTitle(tournament) {
  return tournament?.authority === 'minecraft' && tournament?.remoteClock?.label
    ? tournament.remoteClock.label : '游戏投票';
}

export function remoteSeconds(t, now) {
  const timer=t?.remoteClock;if(!timer)return 0;
  const elapsed=timer.running&&!t.pause?Math.floor(Math.min(10000,Math.max(0,now-timer.receivedAt))/1000):0;
  return Math.max(0,timer.seconds-elapsed);
}

 
export function scheduledStart(event, now) {
  if (event?.tournament?.phase !== 'setup' || event.tournament.rounds?.length) return null;
  const at = event.scheduledAt ? Date.parse(event.scheduledAt) : NaN;
  const seconds = Number.isFinite(at) ? Math.max(0, Math.ceil((at - now) / 1000)) : 0;
  const days = Math.floor(seconds / 86400);
  const h = Math.floor(seconds / 3600) % 24;
  const m = Math.floor(seconds / 60) % 60;
  const s = seconds % 60;
  return {
    seconds,
    waiting: seconds === 0,
    text: seconds ? [days, h, m, s].map(n => String(n).padStart(2, '0')).join(':') : '等待开始',
  };
}
