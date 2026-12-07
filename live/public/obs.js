import { esc, fmt, color } from './common.js';
import { FORMAT, FINAL, gameById } from './catalog.js';
import { teamByName } from './teams.js';
import { scoreboard, hasFinalScores } from './tournament.js';
import { overlayTimer, parseOverlayOptions } from './obs-model.js';
import { guardObsPage } from './obs-auth.js';

await guardObsPage();

const options = parseOverlayOptions(location.search);
const $ = id => document.getElementById(id);
const root = $('overlay');
document.documentElement.dataset.theme = options.theme;
root.dataset.mode = options.mode;
root.dataset.position = options.position;
root.style.setProperty('--accent', options.accent);
root.style.setProperty('--panel-alpha', options.opacity / 100);
root.style.setProperty('--scale', options.scale / 100);
let data = null, source, retry, generation = 0, stopped = false;
let serverAt = Date.now(), monotonicAt = performance.now(), frozenAt = null, live = false;
const now = () => serverAt + performance.now() - monotonicAt;
const clock = () => frozenAt ?? now();

function status(text, connected = false) {
  live = connected;
  $('connectionStatus').textContent = text;
  $('connectionStatus').classList.toggle('is-live', connected);
}
function waiting(title, hint) {
  data = null;
  root.classList.remove('is-paused');
  $('eventName').textContent = title;
  $('timerPanel').hidden = false;
  $('timerLabel').textContent = 'SRC 实时赛况';
  $('roundLabel').textContent = '';
  $('timerValue').textContent = '等待赛事';
  $('timerValue').className = 'timer-value is-text';
  $('timerHint').textContent = hint;
  $('gameName').hidden = true;
  $('teamsPanel').hidden = true;
  $('finalPanel').hidden = true;
}
function tick() {
  if (!data) return;
  const timer = overlayTimer(data.event, clock());
  root.classList.toggle('is-paused', timer.paused);
  $('timerLabel').textContent = timer.label;
  $('roundLabel').textContent = timer.roundLabel;
  $('timerValue').textContent = timer.value;
  $('timerValue').classList.toggle('is-text', !/^\d+(?::\d+)+$/.test(timer.value));
  $('timerValue').classList.toggle('is-long', timer.value.length > 8);
  $('timerHint').textContent = live ? timer.hint : '连接中断，已冻结显示 · 正在重连';
  $('gameName').textContent = timer.gameName;
  $('gameName').hidden = !timer.gameName;
}
function teamColor(name) { return teamByName(name)?.color || color(name); }
function render() {
  if (!data) return;
  const event = data.event, tournament = event.tournament;
  $('eventName').textContent = event.name;
  $('timerPanel').hidden = options.mode === 'teams';
  $('teamsPanel').hidden = !['full', 'teams'].includes(options.mode);
  if (!$('teamsPanel').hidden) {
    let teams;
    if (event.format === FORMAT) teams = scoreboard(tournament, data.players).teams;
    else {
      const grouped = new Map();
      for (const player of data.players) {
        const name = player.team || '未分队';
        grouped.set(name, (grouped.get(name) || 0) + (Number(player.score) || 0));
      }
      teams = [...grouped].map(([name, score]) => ({ name, score })).sort((a, b) => b.score - a.score).map((t, i) => ({ ...t, rank: i + 1 }));
    }
    $('teamRows').innerHTML = teams.slice(0, options.rows).map(team => {
      const known = teamByName(team.name);
      const icon = known ? `<img src="/assets/team-icons/${known.id}.png" alt="">` : '<span class="team-dot" aria-hidden="true"></span>';
      return `<li class="team-row" style="--team:${teamColor(team.name)}"><span class="team-rank">${team.rank ?? '—'}</span>${icon}<span class="team-title">${esc(team.name)}</span><span class="team-score${team.scorePending ? ' is-pending' : ''}">${team.scorePending ? '待补齐' : fmt(team.score)}</span></li>`;
    }).join('');
    $('teamsEmpty').hidden = teams.length > 0;
  }
  const finalReady = hasFinalScores(tournament);
  $('finalPanel').hidden = !(options.mode === 'final' || (options.mode === 'full' && finalReady));
  if (!$('finalPanel').hidden) {
    $('finalGameName').textContent = gameById(FINAL.id, tournament)?.name || FINAL.name;
    $('finalTeams').innerHTML = finalReady ? tournament.final.teams.map((name, index) => `${index ? '<span class="versus">:</span>' : ''}<div class="final-contender" style="--team:${teamColor(name)}"><span>${esc(name)}</span><strong>${fmt(tournament.final.goals[name])}</strong></div>`).join('') : '<p class="empty">决赛对阵待公布</p>';
    const winner = tournament?.final?.winner;
    $('finalWinner').hidden = !winner;
    $('finalWinner').textContent = winner ? `冠军 · ${winner}` : '';
  }
  tick();
}
function receiveSnapshot(snapshot) {
  if (!snapshot?.event || !Array.isArray(snapshot.players)) return;
  if (options.eventId && snapshot.event.id !== options.eventId) return;
  if (Number.isFinite(snapshot.serverTime)) {
    serverAt = snapshot.serverTime;
    monotonicAt = performance.now();
  }
  data = snapshot;
  frozenAt = null;
  status('实时同步', true);
  render();
}
function receiveUpdate(patch) {
  if (!data || patch.event?.id !== data.event.id || patch.version < data.version) return;
  const players = new Map(data.players.map(p => [p.id, p]));
  for (const id of patch.removed || []) players.delete(id);
  for (const player of patch.players || []) players.set(player.id, player);
  data = { ...data, ...patch, players: [...players.values()] };
  render();
}
function later() {
  clearTimeout(retry);
  if (!stopped) retry = setTimeout(connect, 5000);
}
async function connect() {
  const token = ++generation;
  clearTimeout(retry);
  source?.close();
  status('连接中');
  try {
    const response = await fetch('/api/v1/events', { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw Error('赛事列表暂时不可用');
    const list = await response.json();
    if (token !== generation || stopped) return;
    const target = options.eventId || list.activeEventId;
    if (!list.events.some(event => event.id === target)) {
      waiting(options.eventId ? '所选赛事暂不可用' : '赛事信息即将公布', options.eventId ? '请在设置页选择已发布赛事；系统也会自动重试' : '公布主联赛后将自动显示实时赛况');
      status('等待赛事');
      later();
      return;
    }
    const url = new URL('/api/v1/stream', location.origin);
    if (options.eventId) url.searchParams.set('eventId', options.eventId);
    const current = source = new EventSource(url);
    const on = (name, handler) => current.addEventListener(name, event => {
      if (token !== generation || stopped) return;
      try { handler(JSON.parse(event.data)); }
      catch { frozenAt ??= now(); status('数据更新失败 · 正在重连'); current.close(); later(); }
    });
    on('hello', hello => {
      if (Number.isFinite(hello.serverTime)) { serverAt = hello.serverTime; monotonicAt = performance.now(); }
    });
    on('snapshot', receiveSnapshot);
    on('update', receiveUpdate);
    on('events', list => {
      const selected = options.eventId || list.activeEventId;
      if (!list.events.some(event => event.id === selected)) {
        waiting(options.eventId ? '所选赛事暂不可用' : '赛事信息即将公布', '等待已发布赛事，系统会自动重试');
        status('等待赛事');
        current.close();
        later();
      } else if (!options.eventId && data?.event.id !== selected) {
        waiting('正在切换主联赛…', '正在读取最新赛事数据');
      }
    });
    current.onerror = () => {
      if (token !== generation || stopped) return;
      frozenAt ??= now();
      status('连接中断 · 正在重连');
      tick();
      // Re-read the public list too: deleted events and unpublished events cannot reopen SSE.
      current.close();
      later();
    };
  } catch {
    if (token !== generation || stopped) return;
    frozenAt ??= now();
    if (!data) waiting('暂时无法连接 Live', '请检查网络和 Live 服务，系统会自动重试');
    status('连接失败 · 正在重连');
    tick();
    later();
  }
}
const ticker = setInterval(tick, 250);
addEventListener('pagehide', () => { stopped = true; clearInterval(ticker); clearTimeout(retry); source?.close(); });
addEventListener('src-obs-access-lost', () => { stopped = true; clearInterval(ticker); clearTimeout(retry); source?.close(); });
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
connect();
