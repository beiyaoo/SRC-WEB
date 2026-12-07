import { LiveFeed } from './obs-feed.js';
import { overlayTimer, parseOverlayOptions } from './obs-model.js';
import { teamByName } from './teams.js';
import { guardObsPage } from './obs-auth.js';

await guardObsPage();

const query = new URLSearchParams(location.search);
const still = query.get('still') === '1';
const scene = ['starting', 'live', 'break', 'ending'].includes(query.get('scene')) ? query.get('scene') : 'starting';
const $ = id => document.getElementById(id);
const canvas = $('sceneCanvas');
canvas.dataset.scene = scene;
canvas.dataset.motion = still || query.get('motion') === 'off' ? 'off' : 'on';
const camera = scene === 'live' && query.get('camera') === '1';
canvas.dataset.camera = String(camera);
$('cameraFrame').hidden = !camera;
$('liveHud').hidden = scene !== 'live';
$('liveLower').hidden = scene !== 'live';
$('endingResult').hidden = scene !== 'ending';
$('sceneInfo').hidden = scene === 'ending';

const copy = {
  starting: { title: ['赛事即将开始'], eyebrow: 'SUPER RABBIT COMPETITION', intro: '和队友一起，把每一局玩出精彩', note: '齐聚赛场，期待每一次默契配合。', footer: '赛事即将开始', number: '01 / STARTING' },
  live: { title: ['比赛直播'], eyebrow: 'SUPER RABBIT COMPETITION', intro: '和队友一起，把每一局玩出精彩', note: '即是参与比赛，更是享受游戏。', footer: '赛事直播中', number: '02 / LIVE' },
  break: { title: ['稍作休息'], eyebrow: 'SUPER RABBIT COMPETITION', intro: '和队友一起，把每一局玩出精彩', note: '精彩仍在继续，我们稍后回来。', footer: '稍作休息', number: '03 / INTERMISSION' },
  ending: { title: ['感谢观看'], eyebrow: 'SUPER RABBIT COMPETITION', intro: '和队友一起，把每一局玩出精彩', note: '感谢每一位参赛者，也感谢一路相伴的你。', footer: '感谢观看', number: '04 / ENDING' },
}[scene];
const title = $('sceneTitle');
title.replaceChildren(...copy.title.map(line => {
  const span = document.createElement('span'); span.textContent = line;
  return span;
}));
$('sceneEyebrow').textContent = copy.eyebrow;
$('sceneIntro').textContent = copy.intro;
$('sceneNote').textContent = copy.note;
$('footerScene').textContent = copy.footer;
$('footerNumber').textContent = copy.number;
document.title = `SRC Live · ${copy.footer}`;
function fit() { canvas.style.setProperty('--scene-scale', Math.min(innerWidth / 1920, innerHeight / 1080)); }
addEventListener('resize', fit);
fit();

let snapshot = null, connection = 'connecting', closed = false, lastTimerKey = '', lastTeamsKey = '';
function receiveStatus(status) {
  connection = status.state;
  $('sceneConnection').textContent = status.message || (status.state === 'live' ? '实时同步' : '正在连接 Live');
  $('sceneConnection').classList.toggle('is-live', status.state === 'live');
  $('liveConnection').classList.toggle('is-live', status.state === 'live');
  $('liveConnection').title = status.message || status.state;
  if (status.state === 'waiting') {
    snapshot = null;
    lastTimerKey = '';
    lastTeamsKey = '';
    canvas.classList.remove('is-paused');
    $('sceneEventName').textContent = '赛事信息即将公布';
    $('liveEventName').textContent = '赛事信息即将公布';
    $('scenePhase').textContent = '实时赛事';
    $('sceneRound').textContent = '等待比赛开始';
    $('sceneClock').textContent = '等待赛事';
    $('sceneClock').className = 'scene-clock is-text';
    $('sceneClockLegend').hidden = true;
    $('sceneHint').textContent = status.message || '主联赛公布后自动同步';
    $('liveClock').textContent = '等待赛事';
    $('liveClock').className = 'live-clock is-text';
    $('livePhase').textContent = '实时赛况';
    $('liveRound').textContent = '等待比赛开始';
    $('liveGameName').textContent = '和队友一起，把每一局玩出精彩';
    $('liveHint').textContent = status.message || '主联赛公布后自动同步';
    $('sceneTeams').replaceChildren();
    renderResult(null);
  }
  tick();
}
function renderResult(event) {
  const t = event?.tournament;
  const finished = event?.status === 'ended' || ['finished', 'archived'].includes(t?.phase);
  const winner = finished && typeof t?.final?.winner === 'string' ? t.final.winner : '';
  $('endingResult').classList.toggle('has-winner', !!winner);
  $('resultLabel').textContent = winner ? '本场冠军 · CHAMPIONS' : '感谢每一位参赛者';
  $('resultWinner').textContent = winner || '期待下次相聚';
  $('resultWinner').style.color = winner ? teamByName(winner)?.color || 'var(--ink)' : '';
  $('resultHint').textContent = winner ? '和队友一起，把每一局玩出精彩。' : event && !finished ? '当前赛事仍在进行，实时赛况以 Live 为准。' : '最终结果以赛事公布为准。';
}
function receiveData(data) {
  if (!data?.event) {
    receiveStatus({ state: 'waiting', message: '等待最新赛事数据' });
    return;
  }
  snapshot = data;
  const name = String(data.event.name || 'SRC 超级兔子联赛');
  $('sceneEventName').textContent = name; $('sceneEventName').title = name;
  $('liveEventName').textContent = name; $('liveEventName').title = name;
  const names = [...new Set((data.players || []).map(p => p.team).filter(Boolean))].slice(0, 8);
  const teamsKey = JSON.stringify(names);
  if (teamsKey !== lastTeamsKey) {
    lastTeamsKey = teamsKey;
    $('sceneTeams').replaceChildren(...names.map(name => {
      const chip = document.createElement('span');
      const team = teamByName(name);
      chip.style.setProperty('--team', team?.color || '#a7cf99');
      if (team) { const img = document.createElement('img'); img.src = `/assets/team-icons/${team.id}.png`; img.alt = ''; chip.append(img); }
      chip.title = name; chip.setAttribute('aria-label', name);
      return chip;
    }));
  }
  renderResult(data.event);
  tick();
}
const feed = new LiveFeed({ eventId: parseOverlayOptions(location.search).eventId, onData: receiveData, onStatus: receiveStatus });
function tick() {
  if (!snapshot) return;
  const timer = overlayTimer(snapshot.event, feed.now());
  const timerKey = JSON.stringify([timer.label, timer.roundLabel, timer.value, timer.paused, timer.hint, timer.gameName, connection]);
  if (timerKey === lastTimerKey) return;
  lastTimerKey = timerKey;
  const numeric = /^\d+(?::\d+)+$/.test(timer.value);
  const clock = $('sceneClock'), liveClock = $('liveClock');
  canvas.classList.toggle('is-paused', timer.paused);
  $('scenePhase').textContent = timer.label;
  $('sceneRound').textContent = timer.roundLabel;
  $('sceneClockLegend').hidden = !numeric || timer.value.split(':').length !== 4;
  for (const element of [clock, liveClock]) {
    element.textContent = timer.value;
    element.classList.toggle('is-text', !numeric);
    element.classList.toggle('is-long', numeric && timer.value.length > 8);
  }
  const hint = connection === 'live' ? timer.hint : '连接中断，计时已冻结 · 正在重连';
  $('sceneHint').textContent = hint;
  $('sceneHint').title = hint;
  $('livePhase').textContent = timer.label;
  $('liveRound').textContent = timer.roundLabel;
  $('liveGameName').textContent = timer.gameName || '和队友一起，把每一局玩出精彩';
  $('liveHint').textContent = timer.gameName ? `${timer.gameName} · ${hint}` : hint;
}
const ticker = still ? null : setInterval(tick, 250);
if (still) {
  $('sceneConnection').textContent = 'SRC BROADCAST';
  $('liveConnection').title = 'SRC BROADCAST';
  $('sceneEventName').textContent = '超级兔子联赛';
  $('liveEventName').textContent = '超级兔子联赛';
  $('scenePhase').textContent = scene === 'break' ? '稍作休息' : '赛事直播';
  $('sceneRound').textContent = 'SRC LIVE';
  $('sceneClock').textContent = scene === 'break' ? '马上回来' : '等待开始';
  $('liveClock').textContent = 'LIVE';
  $('livePhase').textContent = '赛事直播';
  $('liveRound').textContent = 'SRC LIVE';
  $('sceneHint').textContent = 'SUPER RABBIT COMPETITION';
  $('liveHint').textContent = '和队友一起，把每一局玩出精彩';
} else feed.start();
Promise.all([document.fonts.ready, ...[...document.images].map(img => img.decode().catch(() => {}))])
  .then(() => { document.documentElement.dataset.ready = 'true'; });
addEventListener('pagehide', () => { if (closed) return; closed = true; clearInterval(ticker); feed.stop(); });
addEventListener('src-obs-access-lost', () => { closed = true; clearInterval(ticker); feed.stop(); });
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
