import { scoresHidden } from './score-privacy.js';
import { votingStageTitle, remoteSeconds, scheduledStart } from './mc-stage.js';
import { $, esc, fmt, api, setupDialog, color } from './common.js';
import { avatar } from './avatars.js';
import { FINAL, TEAMS, PHASES, gameById, gameIcon, displayGameIcon, catalogGames } from './catalog.js';
import { teamByName } from './teams.js';
import { scoreboard, newTournament, teamSize, participantLimit, hasFinalScores } from './tournament.js';
import { WinnerFireworks } from './fireworks.js';
import { LeaguePicker } from './league-picker.js';
import { defaultRules, renderRules } from './rules.js';
import { scoreHistory, gamePlayerScores, isEndedEvent, scoreHistoryVisible } from './score-history.js';
import { ScoreHistoryView } from './score-history-view.js';
import { PlayerStreamsView } from './player-streams.js';
import { bilibiliRoom } from './bilibili.js';
import { renderPublicationProgress } from './roster-publication-progress.js';

 
const TEAM_BAR_MAX = 35000;
let data, stream, selectedGame = null, boardMode = 'total';
const historyView = new ScoreHistoryView($('scoreHistory'), id => {
  if (id) selectedGame = id;
  boardMode = id ? 'game' : 'total';
  render();
}, () => $('allPlayersDialog').showModal());
const playerStreamsView = new PlayerStreamsView($('playerStreams'), { clock: () => clock() });
let rules = defaultRules;
function refreshRules() {
  const t = data?.event.tournament;
  renderRules($('rulesDialog'), rules, { teamSize: teamSize(t), playerLimit: participantLimit(t), gameCount: catalogGames(t).filter(game => game.id !== FINAL.id).length });
}
async function loadRules() {
  const result = await api('/rules'); rules = result.rules; refreshRules();
}
let eventId = new URLSearchParams(location.search).get('event') || '', request = 0, serverOffset = 0, emptyRetry;
let activeEventId = null, leagueEvents = [];
function setLeagues(list) {
  activeEventId = list.activeEventId;
  leagueEvents = list.events;
  playerStreamsView.setCurrentEvent(activeEventId);
  leaguePicker.set(list.events, eventId, false, { activeEventId, now: clock() });
}
const currentScoreGame = tournament => hasFinalScores(tournament) ? FINAL.id : tournament?.upcomingGame?.gameId || tournament?.rounds?.at(-1)?.gameId || null;
function receiveSnapshot(snapshot, resetSelection = false) {
  const previousGame = currentScoreGame(data?.event.tournament);
  data = snapshot;
  const currentGame = currentScoreGame(data.event.tournament);
  if (resetSelection || currentGame !== previousGame) selectedGame = currentGame;
  if (data.serverTime) serverOffset = data.serverTime - Date.now();
  const entry = leagueEvents.find(event => event.id === data.event.id);
  if (entry && (entry.status !== data.event.status || entry.scheduledAt !== data.event.scheduledAt
    || entry.tournament?.phase !== data.event.tournament?.phase || entry.tournament?.final?.finishedAt !== data.event.tournament?.final?.finishedAt)) {
    leagueEvents = leagueEvents.map(event => event.id === data.event.id ? { ...event, ...data.event } : event);
    leaguePicker.set(leagueEvents, eventId, false, { activeEventId, now: clock() });
  }
  playerStreamsView.setEvent(data.event, data.players);
  render();
}
const leaguePicker = new LeaguePicker($('leaguePicker'), id => {
  eventId = id;
  const url = new URL(location.href); url.searchParams.set('event', eventId); history.replaceState(null, '', url);
  connect();
});
const clock = () => Date.now() + serverOffset;
const fireworks = new WinnerFireworks(clock);
function abnormalEnding(tournament) {
  const result = tournament?.manualResult;
  if (result?.reasonType === 'system-fault') return { label: '技术性故障' };
  if (result?.reasonType === 'custom') return { label: '自定义结束', note: result.publicEndNote };
  return null;
}
function celebrate() {
  const t = data?.event.tournament;
  if (t?.phase !== 'finished' || !t.final.winner || abnormalEnding(t)) { fireworks.stop(); return; }
  const key = `live:${data.event.id}:${t.manualResult?.revision || t.final.startedAt}:${t.final.winner}`;
   
  const finishedAt = t.manualResult?.updatedAt ?? t.final.finishedAt ?? t.log.find(item => item.message.includes(t.final.winner) && /冠军|获胜/.test(item.message))?.at;
  const endsAt = Number(finishedAt) + 60000;
  fireworks.show({ key, color: color(t.final.winner), endsAt });
}
const timerNow = () => data?.event.tournament?.pause?.startedAt ?? clock();
const clockText = seconds => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
const timeLeft = end => clockText(Math.max(0, Math.ceil((end - timerNow()) / 1000)));
const finalStages = { 'final-ready': '决赛即将开始', final: '决赛进行中', overtime: '决赛加时' };
function matchPhaseText(t) {
  if (t.manualResult) return '赛事已结束';
  if (t.pause) return '游戏已暂停';
  if (Object.hasOwn(finalStages, t.phase)) return `${gameById(FINAL.id, t).name} · ${finalStages[t.phase]}`;
  if (t.authority === 'minecraft' && t.remoteClock?.label && ['voting','preparing'].includes(t.phase)) return votingStageTitle(t);
  if (t.phase === 'between' && t.rest) return restTitle(t);
  return PHASES[t.phase];
}
function restTitle(t) {
  const after = t.rest.afterRound ?? t.rounds.length;
  return after === 8 ? '决赛前休息' : after === 4 ? '中场休息' : '局间休息';
}
const emblem = team => {
   
  const id = teamByName(team)?.id;
  return `<span class="team-emblem" style="--team:${color(team)}" aria-hidden="true">${id ? `<img src="/assets/team-icons/${id}.png" alt="" width="32" height="32" loading="lazy" decoding="async" draggable="false">` : esc(team.slice(0, 1))}</span>`;
};
const empty = text => `<div class="empty-state"><p>${esc(text)}</p></div>`;
function image(id) { return `<img src="${esc(displayGameIcon(id, data?.event.tournament))}" data-game-icon="${esc(id)}" alt="${esc(gameById(id, data?.event.tournament)?.name || '')}" fetchpriority="high" referrerpolicy="no-referrer">`; }
function fixImages() { document.querySelectorAll('img[data-game-icon]').forEach(img => { img.onerror = () => { img.onerror = null; img.src = gameIcon(img.dataset.gameIcon); }; }); }
function profile(player) {
  $('playerDetail').innerHTML = `<div class="profile-head"><div><h2>${esc(player.name)}</h2><p class="muted">${player.historical ? '历史选手 · 仅保留玩家 ID，当前名单中无此选手' : esc(player.team)}</p></div></div><div class="profile-stats"><div><strong>${player.historical ? player.gameScore === null ? '未记录' : fmt(player.gameScore) : fmt(player.score)}</strong><span>${player.historical ? '本局原始分（未乘倍率）' : data.event.tournament.personalScoresNeedReview ? '历史个人分（口径待核对）' : '个人总积分（未乘倍率）'}</span></div><div><strong>${player.rank || '—'}</strong><span>${player.historical ? '本局排名' : '个人排名'}</span></div></div>`;
  $('playerDetail').querySelector('.profile-head').prepend(avatar(player, 'large'));
  const playerRoom = bilibiliRoom(player.streamUrl);
  if (playerRoom) { const link = document.createElement('a'); link.className = 'button'; link.textContent = '观看直播 ↗'; link.href = playerRoom.streamUrl; link.target = '_blank'; link.rel = 'noopener noreferrer'; $('playerDetail').append(link); }
  $('playerDialog').showModal();
}
function playerRow(player, gameScore = false) {
  const row = document.createElement('button'); row.className = 'individual-player';
  row.innerHTML = `<span class="rank">${player.rank ?? '—'}</span><span class="player-name">${esc(player.name)}<small>${esc(player.team)}</small></span><span class="player-points">${gameScore && player.gameScore === null ? '未记录' : fmt(gameScore ? player.gameScore : player.score)}</span>`;
  row.insertBefore(avatar(player, 'small'), row.children[1]); row.onclick = () => profile(scoreboard(data.event.tournament, data.players).players.find(item => item.id === player.id) || player); return row;
}
function renderWinnerCard(tournament, ending) {
  const host = $('gameSpotlight'), winner = tournament.final.winner;
  host.hidden = false;
  host.classList.remove('scheduled-start', 'remote-game-clock');
  if (ending) {
    host.innerHTML = `<p class="winner-card-heading">比赛已结束</p><h3 class="winner-team-name">${ending.label}</h3>${ending.note ? `<p class="winner-card-note">${esc(ending.note)}</p>` : ''}${winner ? `<p class="winner-card-note">已确认冠军 · ${esc(winner)}</p>` : ''}`;
    return;
  }
  host.innerHTML = `<p class="winner-card-heading">比赛已结束</p><p class="winner-title">${winner ? '本届冠军' : '最终结果'}</p>${winner ? '<div class="winner-identity"><span class="winner-team-logo" aria-hidden="true"></span><div class="winner-members" aria-label="获胜队参赛选手"></div></div>' : ''}<h3 class="winner-team-name">${winner ? esc(winner) : '冠军待确认'}</h3>`;
  if (!winner) return;
  const logo = host.querySelector('.winner-team-logo'), team = teamByName(winner);
  if (team) logo.innerHTML = `<img src="/assets/team-icons/${team.id}.png" alt="" width="64" height="64">`;
  else logo.textContent = winner.slice(0, 1);
  const members = host.querySelector('.winner-members');
  for (const player of data.players.filter(player => player.team === winner)) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'avatar-button';
    button.setAttribute('aria-label', `查看 ${player.name}`);
    button.append(avatar(player)); button.onclick = () => profile(player); members.append(button);
  }
  members.hidden = !members.children.length;
}
function rosterTeams(t, players) {
  const teams = scoreboard(t, players).teams;
  const names = new Set(teams.map(x => x.name));
  for (const team of TEAMS) if (teams.length < 8 && !names.has(team.name)) teams.push({ ...team, rank: teams.length + 1, score: 0, members: [], pending: true });
  if (!t.rounds.length && t.phase !== 'archived') {
    const positions = new Map(TEAMS.map((team, index) => [team.name, index]));
    teams.sort((a, b) => (positions.get(a.name) ?? TEAMS.length) - (positions.get(b.name) ?? TEAMS.length));
    teams.forEach((team, index) => { team.rank = index + 1; });
  }
  return teams;
}
function renderBoard() {
  if (!data) return;
  const t = data.event.tournament || newTournament(), game = gameById(selectedGame, t), round = t.rounds.find(r => r.gameId === selectedGame);
  const finalMode = boardMode === 'game' && selectedGame === FINAL.id && hasFinalScores(t);
  const waitingToStart = boardMode === 'game' && !round && t.upcomingGame?.gameId === selectedGame;
  const players = scoreboard(t, data.players).players;
  const history = isEndedEvent(data.event) ? scoreHistory(data.event, data.players) : null;
  const historyIndex = history?.games.findIndex(item => item.id === selectedGame) ?? -1;
  let standings = boardMode === 'game' ? scoreboard(t, data.players, selectedGame).teams : rosterTeams(t, data.players);
  if (boardMode === 'game' && historyIndex >= 0) {
    const currentTeams = new Map(standings.map(team => [team.name, team]));
    standings = history.teams.map(team => ({ ...team, ...(currentTeams.get(team.name) || { members: [] }), score: team.values[historyIndex], scorePending: team.values[historyIndex] === null }))
      .sort((a, b) => (a.score === null) - (b.score === null) || b.score - a.score);
    standings.forEach((team, index) => { team.rank = team.score === null ? null : index && team.score === standings[index - 1].score ? standings[index - 1].rank : index + 1; });
  }
  const query = $('teamSearch').value.trim().toLowerCase();
  $('teamBoard').replaceChildren(...standings.filter(team => `${team.name} ${team.members.map(p => p.name).join(' ')}`.toLowerCase().includes(query)).map(team => {
    const row = document.createElement('div'); row.className = 'team-row'; row.dataset.teamSize = teamSize(t); row.style.setProperty('--team', team.color || color(team.name));
    const barValue = (boardMode === 'game' && scoresHidden(round)) || team.pending || team.scorePending ? NaN : Number(team.score);
    row.style.setProperty('--team-fill', `${Number.isFinite(barValue) && barValue > 0 ? Math.min(100, (barValue / (finalMode ? Math.max(1, ...standings.map(team => team.score)) : TEAM_BAR_MAX)) * 100).toFixed(2) : 0}%`);
    row.innerHTML = `<span class="rank">${team.rank ?? '—'}</span>${emblem(team.name)}<div class="team-row-copy"><strong>${esc(team.name)}</strong><div class="team-total">${waitingToStart?'0':boardMode==='game'&&scoresHidden(round)?'待公布':team.pending ? '—' : team.scorePending ? '待补齐' : fmt(team.score)}${finalMode ? '<small class="goal-unit">球</small>' : '<i class="coin"></i>'}</div></div><div class="team-avatars"></div>`;
    const faces = row.querySelector('.team-avatars');
    team.members.forEach(p => { const button = document.createElement('button'); button.className = 'avatar-button'; button.setAttribute('aria-label', `查看 ${p.name}`); button.append(avatar(p)); button.onclick = () => profile(players.find(x => x.id === p.id)); faces.append(button); });
    for (let i = team.members.length; i < teamSize(t); i++) { const slot = document.createElement('span'); slot.className = 'avatar-empty'; slot.textContent = '?'; slot.title = '等待选手'; faces.append(slot); }
    return row;
  }));
  if (!$('teamBoard').children.length) $('teamBoard').innerHTML = empty(query ? '没有匹配的队伍' : '本项目尚无成绩');
  $('boardCaption').textContent = finalMode ? `${game.name} · 决赛比分` : boardMode === 'game' ? (game?.name || round?.name || selectedGame || '请选择小游戏') : t.phase === 'archived' ? '往届联赛 · 最终积分榜' : '总积分前二晋级决赛';
  $('scoreNote').textContent = finalMode ? '决赛按进球数计分，不计入赛事总积分' : waitingToStart?'本游戏已选出，尚未开始计分':boardMode==='game'&&scoresHidden(round)?'本游戏结束后公布最终得分':standings.some(team => team.scorePending) ? '队伍成绩待补齐；个人积分不乘倍率' : boardMode === 'game' ? `队伍该游戏得分已含 ×${round?.multiplier || 1} 倍率` : t.phase === 'archived' ? '队伍最终分已含倍率；个人积分不乘倍率' : '队伍总积分包含各局倍率；个人积分不乘倍率';
  $('gameTab').textContent = selectedGame === FINAL.id && hasFinalScores(t) ? '决赛比分' : '该游戏得分';
  document.querySelector('.coin-label').hidden = finalMode;
  document.querySelectorAll('[data-board]').forEach(b => { const active = b.dataset.board === boardMode; b.classList.toggle('active', active); b.setAttribute('aria-pressed', active); });
  const personalGame = isEndedEvent(data.event) && boardMode === 'game' && !!round && selectedGame !== FINAL.id;
  const personalPlayers = personalGame ? gamePlayerScores(t, data.players, selectedGame).map(row => ({ ...row, gameScore: row.score, score: players.find(player => player.id === row.id)?.score || 0 })) : players;
  document.querySelector('.individual-head').lastElementChild.textContent = personalGame ? '本局原始分' : t.personalScoresNeedReview ? '历史分 · 待核对' : '个人总分 · 无倍率';
  document.querySelector('.individual-head').firstElementChild.textContent = personalGame ? (game?.name || round.name || selectedGame) : '选手';
  $('allPlayersTitle').textContent = personalGame ? `${game?.name || round.name || selectedGame} · 个人原始分` : '个人总积分榜';
  $('individualList').replaceChildren(...personalPlayers.slice(0, 8).map(player => playerRow(player, personalGame)));
  if (!personalPlayers.length) $('individualList').innerHTML = empty(personalGame ? '本游戏暂无个人成绩记录' : '等待公布参赛名单');
  $('allPlayersList').replaceChildren(...personalPlayers.map(player => playerRow(player, personalGame)));
  $('allPlayersBtn').textContent = `${personalGame ? '本局全部选手' : '全部选手'} (${personalPlayers.length} / ${participantLimit(t)}) ↗`;
  historyView.update(data.event, data.players, boardMode === 'game' ? selectedGame : null);
  $('rosterCount').textContent = `${players.length} / ${participantLimit(t)} 位选手`;
  $('rosterGrid').replaceChildren(...rosterTeams(t, players).map(team => {
    const card = document.createElement('article'); card.className = 'panel roster-card'; card.style.setProperty('--team', team.color || color(team.name));
    card.innerHTML = `<div class="roster-head">${emblem(team.name)}<div><h3>${esc(team.name)}</h3><small>${team.members.length} / ${teamSize(t)} 位选手</small></div></div>`;
    team.members.forEach(p => { const row = document.createElement('button'); row.className = 'roster-player'; row.innerHTML = `<strong>${esc(p.name)}</strong><small>${fmt(p.score)}</small>`; row.prepend(avatar(p)); row.onclick = () => profile(p); card.append(row); });
    if (!team.members.length) card.insertAdjacentHTML('beforeend', empty('等待选手')); return card;
  }));
}
function render() {
  if (!data) return;
  const t = data.event.tournament || newTournament(), round = t.rounds.at(-1);
  const archived = t.phase === 'archived';
  const ending = abnormalEnding(t);
  const showResultCard = t.phase === 'finished' || (archived && !!ending);
  const hasGameHistory = isEndedEvent(data.event) && scoreHistory(data.event, data.players).games.length > 0;
  const isFinal = hasFinalScores(t);
  const inFinal = Object.hasOwn(finalStages, t.phase);
  const showFinal = inFinal || isFinal;
  const upcoming = t.upcomingGame;
  $('gameRail').hidden = false;
  $('gameTab').hidden = archived && !isFinal && !hasGameHistory;
  document.querySelector('.match-column').hidden = archived && !isFinal && !ending;
  $('liveView').classList.toggle('archive-board', archived && !isFinal && !ending);
  const result = $('eventResult'); result.hidden = !['finished', 'archived'].includes(t.phase);
  const outcome = ending?.label || (t.final.winner ? `冠军：${t.final.winner}` : '冠军待确认');
  result.textContent = `赛事已结束 · ${outcome}`;
  if (scoreHistoryVisible(data.event)) { const chartLink = document.createElement('a'); chartLink.href = '#scoreHistory'; chartLink.textContent = '查看赛后图表 ↓'; chartLink.className = 'history-jump'; result.append(' · ', chartLink); }
  const currentGame = showFinal ? FINAL.id : t.manualResult ? null : currentScoreGame(t);
  const finale = gameById(FINAL.id, t);
  const finalHint = showFinal || isEndedEvent(data.event) ? '暂无决赛比分记录' : '决赛尚未开始';
  if (!t.rounds.some(r => r.gameId === selectedGame) && selectedGame !== upcoming?.gameId && !(isFinal && selectedGame === FINAL.id)) selectedGame = currentScoreGame(t);
  if ((!round && !upcoming && !isFinal) || (archived && !hasGameHistory && selectedGame !== FINAL.id)) boardMode = 'total';
  $('gameTab').disabled = !round && !upcoming && !isFinal;
  $('pageError').hidden = true;
  $('phaseText').textContent = matchPhaseText(t); $('roundLabel').textContent = archived ? '最终成绩' : `${t.rounds.filter(r => r.completedAt).length} / 8 场已完成`;
  $('pauseBanner').hidden = !t.pause;
  $('pauseReason').textContent = t.pause?.reason || '等待服务器恢复比赛';
  $('registeredCount').textContent = data.players.length;
  $('participantLimit').textContent = participantLimit(t);
  refreshRules();
  const schedule=$('eventSchedule');if(schedule){const event=data.event,fmtDate=value=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'待公布';schedule.hidden=!event.scheduledAt;schedule.textContent=event.name+' · 活动时间：'+fmtDate(event.scheduledAt)+'（北京时间）'+(event.registration?' · 报名：'+fmtDate(event.registration.opensAt)+' 至 '+fmtDate(event.registration.closesAt):'');}
  renderPublicationProgress(data.event.rosterPublication, schedule);
  const streamLink=$('streamLink');if(streamLink){const room=bilibiliRoom(data.event.streamUrl);streamLink.hidden=!room;if(room)streamLink.href=room.streamUrl;else streamLink.removeAttribute('href');}
  $('gameRail').innerHTML = (archived && !hasGameHistory ? '' : Array.from({ length: 8 }, (_, i) => {
    const revealed = t.rounds.find(r => r.number === i + 1) || (upcoming?.number === i + 1 ? upcoming : null);
    if (!revealed) return `<button class="game-pill game-unknown" disabled aria-label="第 ${i + 1} 局，待揭晓" title="第 ${i + 1} 局 · 待揭晓"><img class="unknown-game-icon" src="/assets/games/unknown-game.png" alt="" aria-hidden="true" width="32" height="32"><small class="round-number">${i + 1}</small></button>`;
    const name = gameById(revealed.gameId, t)?.name || '';
    const currentClass = revealed.gameId === currentGame ? ' game-current' : '';
    if (revealed === upcoming) return `<button class="game-pill${currentClass}${revealed.gameId === selectedGame ? ' selected' : ''}" data-game="${revealed.gameId}" data-upcoming title="${esc(name)} · 即将开始" aria-label="${esc(name)} · 即将开始" aria-current="${revealed.gameId === currentGame ? 'step' : 'false'}" aria-pressed="${revealed.gameId === selectedGame}">${image(revealed.gameId)}<small class="round-number">${revealed.number}</small></button>`;
    return `<button class="game-pill${currentClass}${revealed.gameId === selectedGame ? ' selected' : ''}${revealed.completedAt ? ' completed' : ''}" data-game="${revealed.gameId}" title="第 ${revealed.number} 局 · ${esc(name)}" aria-label="第 ${revealed.number} 局 · ${esc(name)}" aria-current="${revealed.gameId === currentGame ? 'step' : 'false'}" aria-pressed="${revealed.gameId === selectedGame}">${image(revealed.gameId)}<small class="round-number">${revealed.number}</small></button>`;
  }).join('')) + `<button class="game-pill finale${showFinal ? ' game-current' : ''}${selectedGame === FINAL.id ? ' selected' : ''}" data-game="${FINAL.id}" title="${esc(finale.name)} · ${isFinal ? '比分' : finalHint}" aria-label="${isFinal ? '查看决赛比分' : `${esc(finale.name)} · ${finalHint}`}" aria-current="${showFinal ? 'step' : 'false'}" aria-pressed="${selectedGame === FINAL.id}"${isFinal ? '' : ' disabled'}>${image(FINAL.id)}</button>`;
  $('gameRail').querySelectorAll('[data-game]').forEach(b => b.onclick = () => { selectedGame = b.dataset.game; boardMode = 'game'; render(); });
  $('votePanel').hidden = t.phase !== 'voting' || !!upcoming;
  $('votePanel').innerHTML = t.phase === 'voting' ? `<span class="muted">第 ${t.rounds.length + 1} 轮 · ${esc(votingStageTitle(t))}</span><div class="vote-countdown" id="voteCountdown"></div><p class="muted" id="voteHint"></p>` : '';
  const resting = t.rest && ['between', 'qualification'].includes(t.phase);
  $('restPanel').hidden = !resting;
  $('restPanel').innerHTML = resting ? `<span class="muted">${restTitle(t)}</span><div class="vote-countdown" id="restCountdown"></div><p class="muted" id="restHint"></p>` : '';
  $('gameSpotlight').hidden = archived || inFinal || !!resting || (t.phase === 'voting' && !upcoming);
  $('gameSpotlight').classList.toggle('winner-card', showResultCard);
  const current = gameById(round?.gameId, t);
  $('gameSpotlight').innerHTML = current ? `<div class="current-game">${image(current.id)}<div><span class="muted">游戏 ${round.number} / 8</span><h3>${esc(current.name)}</h3></div></div><div class="spotlight-details"><div><small>积分倍率</small><strong class="multiplier">×${round.multiplier.toFixed(1)}</strong></div><span class="game-state">${esc(t.pause ? '游戏已暂停' : PHASES[t.phase])}</span></div>` : empty('等待比赛开始');
  const preStart = scheduledStart(data.event, clock());
  if(upcoming){const game=gameById(upcoming.gameId,t);$('gameSpotlight').innerHTML=`<div class="current-game">${image(game.id)}<div><span class="muted">游戏 ${upcoming.number} / 8 · 已选出</span><h3>${esc(game.name)}</h3></div></div>`;}
  $('gameSpotlight').classList.toggle('scheduled-start', !!preStart);
  $('gameSpotlight').classList.toggle('remote-game-clock', !preStart && t.authority==='minecraft' && !!t.remoteClock && !showFinal);
  if (preStart) $('gameSpotlight').innerHTML = '<span class="muted" id="scheduledStartLabel">活动即将开始</span><div class="vote-countdown" id="scheduledStartCountdown" role="timer" aria-label="活动即将开始"></div><p class="muted" id="scheduledStartHint"></p>';
  if(!preStart&&t.authority==='minecraft'&&t.remoteClock&&!showFinal&&(t.phase!=='setup'||t.remoteClock.seconds>0))
    $('gameSpotlight').insertAdjacentHTML('beforeend','<div class="vote-countdown" id="gameCountdown"></div><p class="muted" id="gameClockLabel"></p>');
  $('finalPanel').hidden = !showFinal;
  const finalScores = isFinal ? `<div class="final-versus">${t.final.teams.map((name, i) => `${i ? '<span class="versus">:</span>' : ''}<div class="final-contender">${emblem(name)}<span>${esc(name)}</span><strong>${t.final.goals[name]}</strong></div>`).join('')}</div>` : '<p class="final-rules">决赛比分待同步</p>';
  $('finalPanel').innerHTML = showFinal ? `<div class="final-title">${image(FINAL.id)}<h3>${esc(finale.name)}</h3></div>${finalScores}
    <p class="final-rules" id="finalClockLabel" hidden></p><div class="final-clock" id="finalCountdown"></div>${t.final.winner ? `<div class="champion-callout">冠军 · ${esc(t.final.winner)}</div>` : ''}` : '';
  if (showResultCard) renderWinnerCard(t, ending);
  renderBoard(); tick(); fixImages(); celebrate();
}
function updateFinalCountdown(t, remoteTime = null, stale = false) {
  const countdown = $('finalCountdown');
  if (!countdown) return;
  const label = $('finalClockLabel');
  const clockLabel = t.remoteClock?.label;
  const restarting = ['进球暂停', '重新开球倒计时'].includes(clockLabel);
  let text = '', value = '比赛结束';
  if (t.phase === 'final-ready') {
    const remaining = remoteTime ?? (t.rest ? timeLeft(t.rest.endsAt) : null);
    text = remaining && remaining !== '00:00' ? '距决赛开始' : '';
    value = text ? remaining : '等待开赛';
  } else if (t.phase === 'final' || (t.phase === 'overtime' && restarting && remoteTime && remoteTime !== '00:00')) {
    text = restarting ? clockLabel : '剩余时间';
    value = remoteTime ?? timeLeft(t.final.endsAt);
  } else if (t.phase === 'overtime') {
    text = '加时';
    value = '下一球制胜';
  }
  if (Object.hasOwn(finalStages, t.phase)) {
    if (stale) text = '等待游戏服务器同步';
    else if (t.pause) text = '决赛已暂停';
  }
  label.textContent = text;
  label.hidden = !text;
  countdown.textContent = value;
  countdown.classList.toggle('final-status', !/^\d+:\d{2}$/.test(value));
}
function tick() {
  if (playerStreamsView.tick()) leaguePicker.set(leagueEvents, eventId, false, { activeEventId, now: clock() });
  const t = data?.event.tournament; if (!t) return;
  const preStart = scheduledStart(data.event, clock());
  if (preStart && $('scheduledStartCountdown')) {
    $('scheduledStartCountdown').textContent = preStart.text;
    $('scheduledStartCountdown').classList.toggle('waiting', preStart.waiting);
    $('scheduledStartCountdown').setAttribute('aria-label', preStart.waiting ? '等待开始' : '活动即将开始');
    $('scheduledStartLabel').textContent = preStart.waiting ? '活动即将开始' : '活动即将开始';
    $('scheduledStartHint').textContent = preStart.waiting ? '活动开始后将显示实时赛况' : '以实际开赛时间为准';
    $('phaseText').textContent = preStart.waiting ? '等待开始' : '即将开始';
    return;
  }
  if (t.authority === 'minecraft' && t.remoteClock) {
    const rem=remoteSeconds(t,clock());
    const stale=clock()-t.remoteClock.receivedAt>10000;
    const label=stale?'同步中断 · 等待游戏服务器':t.pause?'游戏已暂停':t.remoteClock.label||'游戏服务器计时';
    const time=clockText(rem);
    const ended = ['finished', 'archived'].includes(t.phase);
    const displayTime = ended ? '比赛结束' : time;
    for (const id of ['voteCountdown','restCountdown','gameCountdown']) if ($(id)) $(id).textContent = displayTime;
    updateFinalCountdown(t, time, stale);
    for (const id of ['voteHint','restHint','gameClockLabel']) if ($(id)) $(id).textContent=label;
    $('phaseText').textContent=stale&&!ended&&!Object.hasOwn(finalStages, t.phase)?label:matchPhaseText(t);
    return;
  }
  if ($('voteCountdown')) { $('voteCountdown').textContent = timeLeft(t.voting.endsAt); $('voteHint').textContent = t.pause ? '比赛暂停，倒计时已冻结' : clock() < t.voting.endsAt ? '投票进行中' : '投票结束，等待结果'; }
  if ($('restCountdown')) { $('restCountdown').textContent = timeLeft(t.rest.endsAt); $('restHint').textContent = t.pause ? '比赛暂停，倒计时已冻结' : clock() < t.rest.endsAt ? '稍作休息，比赛即将继续' : '休息结束，等待下一阶段'; }
  updateFinalCountdown(t);
}
async function connect() {
  clearTimeout(emptyRetry);
  fireworks.stop();
  const token = ++request; stream?.close(); $('connectionText').textContent = '连接中…';
  try {
    const list = await api('/events'); if (token !== request) return;
    if (!list.events.some(e => e.id === eventId)) eventId = list.activeEventId;
    if (!list.events.some(e=>e.id===eventId)) eventId=list.events[0]?.id||'';
    setLeagues(list);
    $('noEvents').hidden=!!list.events.length;
    if(!list.events.length){ data=null; playerStreamsView.setEvent(null); renderPublicationProgress(null); $('gameRail').replaceChildren(); $('eventSchedule').hidden=true; $('streamLink').hidden=true; $('pauseBanner').hidden=true; $('pageError').hidden=true; $('liveView').hidden=true; $('teamsView').hidden=true; document.querySelector('.match-meta').hidden=true; $('connectionText').textContent='等待赛事公布'; emptyRetry=setTimeout(connect,5000); return; }
    document.querySelector('.match-meta').hidden=false;
    const showTeams=document.querySelector('[data-view="teams"]').classList.contains('active'); $('liveView').hidden=showTeams; $('teamsView').hidden=!showTeams;
    const snapshot = await api(`/leaderboard?eventId=${encodeURIComponent(eventId)}&limit=100`); if (token !== request) return;
    receiveSnapshot(snapshot, true);
    stream = new EventSource(`/api/v1/stream?eventId=${encodeURIComponent(eventId)}`);
    stream.addEventListener('hello', e => { serverOffset = JSON.parse(e.data).serverTime - Date.now(); playerStreamsView.tick(); $('connectionText').textContent = '实时连接'; });
    stream.addEventListener('snapshot', e => { if (token !== request) return; receiveSnapshot(JSON.parse(e.data)); });
    stream.addEventListener('streams', e => { if (token !== request) return; playerStreamsView.setStreams(JSON.parse(e.data)); });
    stream.addEventListener('rules', e => { if (token !== request) return; rules = JSON.parse(e.data).rules; refreshRules(); });
    stream.addEventListener('update', async () => { try { const snapshot = await api(`/leaderboard?eventId=${encodeURIComponent(eventId)}&limit=100`); if (token !== request || snapshot.version < data.version) return; receiveSnapshot(snapshot); } catch { $('connectionText').textContent = '数据更新失败，正在重连'; } });
    stream.addEventListener('events', e => { if (token !== request) return; const list = JSON.parse(e.data);setLeagues(list);if(!list.events.some(event=>event.id===eventId)||(!new URLSearchParams(location.search).has('event')&&list.activeEventId!==eventId)){eventId=list.activeEventId;connect();return;} });
    stream.onerror = () => { $('connectionText').textContent = '连接中断，正在重连…'; };
  } catch (error) { if (token !== request) return; $('pageError').hidden = false; $('pageError').textContent = `载入失败：${error.message}。请点击刷新重试。`; $('connectionText').textContent = '未连接'; }
}
document.querySelectorAll('dialog').forEach(setupDialog);
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => {
  const teams = b.dataset.view === 'teams';
  if(!data)return;
  $('liveView').hidden = teams; $('teamsView').hidden = !teams;
  playerStreamsView.setActive(!teams);
  document.querySelectorAll('[data-view]').forEach(n => {
    const active = n === b;
    n.classList.toggle('active', active); n.classList.toggle('is-active', active);
    n.setAttribute('aria-pressed', String(active));
  });
});
document.querySelectorAll('[data-board]').forEach(b => b.onclick = () => { boardMode = b.dataset.board; renderBoard(); });
$('teamSearch').oninput = renderBoard; $('rulesBtn').onclick = () => { refreshRules(); $('rulesDialog').showModal(); loadRules().catch(() => {}); }; $('allPlayersBtn').onclick = () => $('allPlayersDialog').showModal();
$('refreshBtn').onclick = connect;
 
 
const cleanUrl=new URL(location.href); cleanUrl.searchParams.delete('debug'); history.replaceState(null,'',cleanUrl);
sessionStorage.removeItem('src-debug-v4');
refreshRules(); loadRules().catch(() => {});
setInterval(tick,250); connect();
