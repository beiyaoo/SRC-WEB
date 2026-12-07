// OBS pages use the same administrator player session as the website. They
// never put a session token, password or a special access token in source URLs.
export function createObsSessionMonitor({fetcher = (...args) => fetch(...args), onDenied = () => {},
  schedule = callback => setInterval(callback, 30000), cancel = timer => clearInterval(timer)} = {}) {
  let stopped = false, generation = 0, timer;
  async function check() {
    if (stopped) return false;
    const current = ++generation;
    let allowed = false;
    try {
      const response = await fetcher('/api/v1/obs/session', {credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(6000)});
      const data = await response.json();
      allowed = response.ok && data.player?.admin === true;
    } catch { /* A failed account check cannot keep the broadcast authorized. */ }
    if (current !== generation || stopped) return false;
    if (!allowed) {
      stop(); onDenied(); return false;
    }
    return true;
  }
  function stop() { stopped = true; generation++; cancel(timer); }
  async function start() {
    if (!await check()) return false;
    timer = schedule(check); return true;
  }
  return {start, check, stop};
}

export async function guardObsPage() {
  const monitor = createObsSessionMonitor({onDenied: () => {
    // Stop feeds and animations before navigating to the server-rendered login
    // notice. An old tab must not retain the last authorized broadcast screen.
    dispatchEvent(new Event('src-obs-access-lost'));
    document.body.replaceChildren();
    location.reload();
  }});
  if (!await monitor.start()) throw Error('OBS 需要管理员玩家账号');
  addEventListener('focus', monitor.check);
  const visible = () => { if (document.visibilityState === 'visible') void monitor.check(); };
  document.addEventListener('visibilitychange', visible);
  addEventListener('pagehide', () => {
    monitor.stop(); removeEventListener('focus', monitor.check);
    document.removeEventListener('visibilitychange', visible);
  }, {once: true});
}
