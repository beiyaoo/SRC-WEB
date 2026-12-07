import { LiveFeed } from './obs-feed.js';
import { scoreboardView } from './obs-scoreboard-model.js';
import { parseOverlayOptions } from './obs-model.js';
import { TEAMS, teamByName } from './teams.js';
import { FORMAT, defaultGames } from './catalog.js';
import { guardObsPage } from './obs-auth.js';

await guardObsPage();

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const views = ['round', 'teams', 'top10'];
let view = views.includes(query.get('view')) ? query.get('view') : 'teams';
const position = ['left', 'right', 'center'].includes(query.get('position')) ? query.get('position') : 'right';
const roundType = query.get('roundType') === 'players' ? 'players' : 'teams';
const demo = query.get('demo') === '1';
const motion = query.get('motion') !== 'off' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
const stage = $('scoreboardStage'), panel = $('scoreboardPanel');
stage.dataset.position = position;
stage.dataset.controls = String(query.get('controls') !== '0');
$('scoreboardControls').hidden = stage.dataset.controls === 'false';
const number = new Intl.NumberFormat('zh-CN');
const nodeById = new Map();
const pageSize = 10;
let snapshot = null, status = { state: 'connecting', message: '连接 Live…' }, page = 0, lastView = '', currentModel = null, closed = false;

function fit() { stage.style.setProperty('--scoreboard-scale', Math.min(innerWidth / 1920, innerHeight / 1080)); }
addEventListener('resize', fit);
fit();
function text(node, value) { const next = String(value ?? ''); if (node.textContent !== next) node.textContent = next; }
function syncUrl() {
  const url = new URL(location.href); url.searchParams.set('view', view); history.replaceState(null, '', url);
}
function selectView(next) {
  if (!views.includes(next) || next === view) return;
  view = next; page = 0; syncUrl(); render();
}
for (const button of document.querySelectorAll('[data-score-view]')) button.addEventListener('click', () => selectView(button.dataset.scoreView));
addEventListener('keydown', event => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.target?.closest?.('input,textarea,select,[contenteditable=true]')) return;
  const index = ['1', '2', '3'].indexOf(event.key);
  if (index !== -1) { event.preventDefault(); selectView(views[index]); }
});
$('scoreboardPagePrevious').addEventListener('click', () => { page = Math.max(0, page - 1); render(); });
$('scoreboardPageNext').addEventListener('click', () => { page++; render(); });

function color(row) { return /^#[a-f\d]{6}$/i.test(row.color || '') ? row.color : teamByName(row.team || row.name)?.color || '#bded9a'; }
function createRow(row) {
  const node = document.createElement('li'); node.className = 'scoreboard-row';
  const rank = document.createElement('span'); rank.className = 'scoreboard-rank';
  const icon = document.createElement('span'); icon.className = 'scoreboard-icon'; icon.setAttribute('aria-hidden', 'true');
  const copy = document.createElement('div'); copy.className = 'scoreboard-copy';
  const name = document.createElement('div'); name.className = 'scoreboard-name';
  const team = document.createElement('div'); team.className = 'scoreboard-team';
  const score = document.createElement('strong'); score.className = 'scoreboard-score';
  copy.append(name, team); node.append(rank, icon, copy, score);
  node.parts = { rank, icon, name, team, score };
  return node;
}
function paintRow(node, row, model) {
  const { rank, icon, name, team, score } = node.parts;
  node.dataset.entryId = String(row.id);
  node.dataset.entryKind = row.kind;
  node.dataset.podium = String(row.rank !== null && row.rank > 0 && row.rank <= 3);
  node.style.setProperty('--team', color(row));
  text(rank, row.rank ?? '—');
  text(name, row.name); name.title = String(row.name || '');
  const showTeam = row.kind === 'player' && !!row.team;
  team.hidden = !showTeam; text(team, showTeam ? row.team : '');
  const known = teamByName(row.team || row.name);
  const identity = row.kind === 'team' && known ? known.id : `${row.kind}:${row.name}`;
  if (icon.dataset.identity !== identity) {
    icon.dataset.identity = identity; icon.replaceChildren();
    if (row.kind === 'team' && known) {
      const image = new Image(28, 28); image.src = `/assets/team-icons/${known.id}.png`; image.alt = ''; icon.append(image);
    } else {
      const initials = document.createElement('span'); initials.className = 'scoreboard-initials'; initials.textContent = [...String(row.name || '?')].slice(0, 2).join('').toUpperCase(); icon.append(initials);
    }
  }
  const pending = row.score === null || !Number.isFinite(row.score);
  const value = pending ? model.status === 'hidden' ? '未公开' : model.status === 'waiting' ? '待公布' : '待补齐' : number.format(row.score);
  const previous = score.textContent; text(score, value);
  score.classList.toggle('is-pending', pending);
  score.classList.toggle('is-wide', !pending && value.length > 10);
  node.setAttribute('aria-label', `${row.rank === null ? '待排名' : `第 ${row.rank} 名`}，${row.name}，${value}${pending ? '' : model.unit || '积分'}`);
  if (motion && previous && previous !== value && !pending && lastView === view) score.animate([{ opacity: .5 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
}
function paintRows(rows, model) {
  const previousPositions = new Map();
  if (motion && lastView === view) for (const node of $('scoreboardRows').children) previousPositions.set(node.dataset.entryId, node.getBoundingClientRect().top);
  const visible = rows.slice(page * pageSize, (page + 1) * pageSize);
  const activeIds = new Set(rows.map(row => `${row.kind}:${row.id}`));
  for (const key of nodeById.keys()) if (!activeIds.has(key)) nodeById.delete(key);
  const nodes = visible.map(row => {
    const key = `${row.kind}:${row.id}`;
    let node = nodeById.get(key);
    if (!node) { node = createRow(row); nodeById.set(key, node); }
    paintRow(node, row, model); return node;
  });
  $('scoreboardRows').replaceChildren(...nodes);
  panel.dataset.rowCount = String(nodes.length);
  if (motion && lastView === view) {
    for (const node of nodes) {
      const before = previousPositions.get(node.dataset.entryId);
      const delta = before === undefined ? 0 : before - node.getBoundingClientRect().top;
      if (Math.abs(delta) > .5) { for (const animation of node.getAnimations()) animation.cancel(); node.animate([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }], { duration: 260, easing: 'cubic-bezier(.2,.7,.2,1)' }); }
    }
  } else if (motion && lastView) $('scoreboardRows').animate([{ opacity: .2, transform: 'translateY(5px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 180, easing: 'ease-out' });
}
function paintConnection() {
  const paused = !!snapshot?.event?.tournament?.pause;
  stage.classList.toggle('is-paused', paused);
  const connected = status.state === 'live';
  text($('scoreboardConnection'), demo ? '演示预览' : connected && paused ? '比赛已暂停' : status.message || '等待同步');
  $('scoreboardConnection').classList.toggle('is-live', connected && !paused && !demo);
  $('scoreboardConnection').classList.toggle('is-demo', demo);
  const base = currentModel?.note || '分数以公开赛事记录为准';
  const extra = !demo && status.state === 'offline' && snapshot ? ' · 当前展示最近同步数据' : '';
  text($('scoreboardNote'), base + extra);
}
function render() {
  const model = currentModel = scoreboardView(snapshot, { view, roundType });
  const rows = Array.isArray(model.rows) ? model.rows : [];
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  page = Math.max(0, Math.min(page, pages - 1));
  stage.dataset.view = view;
  stage.dataset.status = model.status;
  document.querySelectorAll('[data-score-view]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.scoreView === view)));
  text($('scoreboardTitle'), model.title || ({ round: '本局积分', teams: '队伍积分', top10: '前十积分' }[view]));
  text($('scoreboardIndex'), { round: '01 / ROUND', teams: '02 / TEAMS', top10: '03 / TOP 10' }[view]);
  text($('scoreboardSubtitle'), model.subtitle || '等待赛事公布');
  text($('scoreboardEventName'), snapshot?.event?.name || '赛事信息即将公布');
  text($('scoreboardEntryLabel'), view === 'top10' || (view === 'round' && roundType === 'players' && rows.some(row => row.kind === 'player')) ? '选手' : '队伍');
  text($('scoreboardUnit'), model.unit || '积分');
  paintRows(rows, model);
  $('scoreboardEmpty').hidden = rows.length > 0;
  $('scoreboardColumns').hidden = rows.length === 0;
  text($('scoreboardEmptyTitle'), model.status === 'hidden' ? '成绩暂未公开' : model.status === 'empty' ? '暂无积分记录' : '等待赛况');
  text($('scoreboardEmptyText'), model.note || model.subtitle || '赛事公布后自动同步');
  $('scoreboardPagination').hidden = pages <= 1;
  $('scoreboardPagePrevious').disabled = page === 0;
  $('scoreboardPageNext').disabled = page >= pages - 1;
  text($('scoreboardPageStatus'), `${page + 1} / ${pages} · 共 ${rows.length} 位选手`);
  paintConnection(); lastView = view;
  document.documentElement.dataset.ready = 'false';
  const activeView = view;
  Promise.all([document.fonts.ready, ...[...document.images].map(image => image.decode().catch(() => {}))]).then(() => { if (!closed && activeView === view) document.documentElement.dataset.ready = 'true'; });
}
const feed = new LiveFeed({
  eventId: parseOverlayOptions(location.search).eventId,
  onStatus(next) { status = next; paintConnection(); },
  onData(data) {
    if (data?.event?.id !== snapshot?.event?.id) page = 0;
    snapshot = data;
    if (!data) { nodeById.clear(); text($('scoreboardUpdated'), 'SRC / LIVE SCORES'); }
    else text($('scoreboardUpdated'), `${new Date(feed.now()).toLocaleTimeString('zh-CN', { hour12: false, timeZone: 'Asia/Hong_Kong' })} 更新`);
    render();
  },
});
function demoSnapshot() {
  const names = ['MapleWing', 'MellowFox', 'EmberByte', 'CloudHop', 'MintLeaf', 'StarBun', 'EchoTrail', 'PineRunner', 'MoonVale', 'PixelFinch', 'CloverRush', 'SkyCarrot', 'LittleComet', 'CedarBloom', 'SilverLark', 'RiverStone', 'HazelJump', 'AquaNova', 'SolarBunny', 'FrostFern', 'BerryDrift', 'DawnRabbit', 'CoralStep', 'WillowDash'];
  const players = names.map((name, i) => ({ id: `demo-player-${i}`, name, team: TEAMS[Math.floor(i / 3)].name, score: 0 }));
  const round = (index, gameId, multiplier) => ({
    number: index, gameId, multiplier, startedAt: 1,
    ...(index === 1 ? { completedAt: 2, complete: true } : {}),
    scores: Object.fromEntries(players.map((player, i) => [player.id, index === 1 ? 160 + (23 - i) * 13 : 95 + ((i * 7 + 5) % 24) * 11])),
    teamScores: Object.fromEntries(TEAMS.map((team, i) => { const rawScore = (index === 1 ? 1050 : 750) + ((i * (index === 1 ? 3 : 5) + index) % 8) * 185; return [team.name, { rawScore, score: Math.round(rawScore * multiplier) }]; })),
  });
  return { event: { id: 'scoreboard-demo', name: 'SRC · 计分板演示', format: FORMAT, status: 'live', tournament: {
    format: FORMAT, teamSize: 3, scoreSchema: 2, phase: 'playing', rounds: [round(1, 'bunny-party', 1), round(2, 'carrot-clash', 1.5)], games: defaultGames(),
    pause: null, upcomingGame: null, qualifiedOrder: [], archivedTeamScores: {}, final: { teams: [], goals: {}, winner: null },
  } }, players, version: 1 };
}
syncUrl();
if (demo) { status = { state: 'live', message: '演示预览' }; snapshot = demoSnapshot(); text($('scoreboardUpdated'), '演示数据'); render(); }
else { render(); feed.start(); }
addEventListener('pagehide', () => { closed = true; feed.stop(); removeEventListener('resize', fit); });
addEventListener('src-obs-access-lost', () => { closed = true; feed.stop(); removeEventListener('resize', fit); });
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
