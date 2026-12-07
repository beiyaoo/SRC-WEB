import {createHash} from 'node:crypto';
import {FORMAT} from '../public/catalog.js';
import {TEAMS, teamByName} from '../public/teams.js';
import {teamSize} from '../public/tournament.js';
import {publicEvent} from '../public/score-privacy.js';
import {fail} from './validation.js';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const rosterKey = player => [String(player.id || '').replaceAll('-', '').toLowerCase(), String(player.name || '').toLowerCase()];
const signature = players => digest(players.map(rosterKey).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), 'en')));
const canonicalTeam = player => teamByName(player.team)?.id;
const liveRosterPhases = new Set(['voting', 'preparing', 'playing', 'between', 'qualification', 'final-ready', 'final', 'overtime']);
const timestamp = value => Number.isSafeInteger(value) && value > 0;

function followsCurrentRoster(event) {
  const tournament = event.tournament;
  // Setup and malformed status-only transitions cannot disclose a changed draft.
  if (event.format !== FORMAT || !tournament || tournament.phase === 'setup') return false;
  if (tournament.manualResult || tournament.phase === 'archived') {
    const played = tournament.manualResult?.rosterStarted === true || timestamp(tournament.final?.startedAt) || (Array.isArray(tournament.rounds) && tournament.rounds.some(round => typeof round?.gameId === 'string' && timestamp(round.startedAt)));
    return ['finished', 'archived'].includes(tournament.phase) && event.status === 'ended' && !!played && timestamp(tournament.final?.finishedAt);
  }
  if (tournament.phase === 'finished') return event.status === 'ended' && timestamp(tournament.final?.finishedAt);
  return liveRosterPhases.has(tournament.phase);
}

function validRelease(saved) {
  return !!saved && !Array.isArray(saved) && typeof saved.signature === 'string' && /^[a-f0-9]{64}$/.test(saved.signature) && timestamp(saved.publishedAt);
}

export function hasRosterPublication(store) {
  return Object.hasOwn(store.event, 'rosterPublication');
}

// Only new events and existing, not-yet-started linked events acquire a gate.
// The gate remains during matches: only teams with an explicit release can follow live roster edits.
export function initializeRosterPublication(store, {newEvent = false} = {}) {
  if (hasRosterPublication(store) || store.event.format !== FORMAT) return false;
  if (!newEvent && !(store.event.siteLink && store.event.tournament?.phase === 'setup' && store.event.status !== 'ended')) return false;
  if (['finished', 'archived'].includes(store.event.tournament?.phase) || store.event.status === 'ended') return false;
  store.event.rosterPublication = {version: 1, released: {}, updatedAt: null};
  store.markDirty();
  return true;
}

function rows(store) {
  const state = store.event.rosterPublication;
  const released = state?.version === 1 && state.released && typeof state.released === 'object' && !Array.isArray(state.released) ? state.released : {};
  const size = teamSize(store.event.tournament);
  const currentRoster = followsCurrentRoster(store.event);
  return TEAMS.map(team => {
    const players = [...store.players.values()].filter(player => canonicalTeam(player) === team.id);
    const identities = players.map(rosterKey);
    const ready = players.length === size && new Set(identities.map(value => value[0])).size === size && new Set(identities.map(value => value[1])).size === size;
    const saved = Object.hasOwn(released, team.id) ? released[team.id] : null;
    const published = !hasRosterPublication(store) || (validRelease(saved) && (currentRoster || (ready && saved.signature === signature(players))));
    return {id: team.id, name: team.name, size: players.length, expectedSize: size, ready, published, publishedAt: published ? saved?.publishedAt || null : null,
      players: players.map(player => ({id: player.id, name: player.name}))};
  });
}

export function rosterPublication(store) {
  const teams = rows(store);
  return {eventId: store.event.id, managed: hasRosterPublication(store), revision: digest({eventId: store.event.id, state: store.event.rosterPublication || null, teamSize: teamSize(store.event.tournament), teams}),
    teams, publishedCount: teams.filter(team => team.published).length, totalTeams: TEAMS.length};
}

export function publishRosterTeams(store, input, now = Date.now()) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['revision', 'batchSize', 'teamIds'].includes(key))) fail('公布分队包含未知或无效字段');
  if (store.event.format !== FORMAT) fail('只支持 SRC 八队联赛', 409);
  if (!hasRosterPublication(store)) fail('本届为已有公开名单，无需再次公布', 409);
  if (store.event.rosterPublication?.version !== 1) fail('分队公布状态版本不受支持', 409);
  const view = rosterPublication(store);
  if (typeof input.revision !== 'string' || input.revision !== view.revision) fail('分队名单或公布状态已更新，请刷新后重新选择', 409);
  if (![1, 4, 8].includes(input.batchSize)) fail('每次可公布 1、4 或 8 支队伍');
  let selected;
  if (input.teamIds !== undefined) {
    if (!Array.isArray(input.teamIds) || input.teamIds.length !== input.batchSize || new Set(input.teamIds).size !== input.teamIds.length || !input.teamIds.every(id => typeof id === 'string' && view.teams.some(team => team.id === id))) fail('选中的队伍数量须与本次公布数量一致');
    selected = view.teams.filter(team => input.teamIds.includes(team.id));
  } else selected = view.teams.filter(team => team.ready && !team.published).slice(0, input.batchSize);
  if (selected.length !== input.batchSize) fail('符合公布条件的未公布队伍不足，请调整公布数量或等待邀请确认', 409);
  if (selected.some(team => !team.ready)) fail('所选队伍的已确认成员尚未达到本届每队人数，请等待邀请确认后再公布', 409);
  const pending = selected.filter(team => !team.published);
  if (!pending.length) return view;
  const previous = structuredClone(store.event.rosterPublication);
  const state = store.event.rosterPublication;
  state.released = {...state.released};
  for (const team of pending) {
    const players = [...store.players.values()].filter(player => canonicalTeam(player) === team.id);
    state.released[team.id] = {signature: signature(players), publishedAt: now};
  }
  state.updatedAt = now;
  try { store.applyIngest({players: []}); store.saveNow(); }
  catch (error) { store.event.rosterPublication = previous; throw error; }
  return rosterPublication(store);
}

export function publicRosterPlayers(store) {
  const players = [...store.players.values()];
  if (!hasRosterPublication(store)) return players;
  const released = new Set(rows(store).filter(team => team.published).map(team => team.id));
  return players.filter(player => released.has(canonicalTeam(player)));
}

export function rosterPlayerVisible(store, player) {
  if (!hasRosterPublication(store)) return true;
  const identity = rosterKey(player)[0];
  return !!identity && publicRosterPlayers(store).some(member => rosterKey(member)[0] === identity);
}

export function publicRosterEvent(store) {
  if (!hasRosterPublication(store)) return publicEvent(store.event);
  const event = structuredClone(publicEvent(store.event));
  const view = rosterPublication(store), visible = publicRosterPlayers(store);
  const ids = new Set(visible.map(player => player.id)), names = new Set(view.teams.filter(team => team.published).map(team => team.name));
  // Private bridge identifiers, roster hashes and publication fingerprints must never reach viewers.
  delete event.siteLink; delete event.registrationImport; delete event.streamVisibility; delete event.streamGameRules;
  event.rosterPublication = {managed: true, publishedCount: view.publishedCount, totalTeams: view.totalTeams};
  const tournament = event.tournament;
  if (tournament) {
    for (const round of tournament.rounds || []) {
      if (round.scores) round.scores = Object.fromEntries(Object.entries(round.scores).filter(([id]) => ids.has(id)));
      if (round.teamScores) round.teamScores = Object.fromEntries(Object.entries(round.teamScores).filter(([name]) => names.has(name)));
      if (Array.isArray(round.subRounds)) round.subRounds=round.subRounds.map(subRound=>({number:subRound?.number,
        teamScores:Object.fromEntries(Object.entries(subRound?.teamScores&&typeof subRound.teamScores==='object'?subRound.teamScores:{}).filter(([name])=>names.has(name)))}));
      else if (Object.hasOwn(round,'subRounds')) delete round.subRounds;
    }
    if (tournament.archivedTeamScores) tournament.archivedTeamScores = Object.fromEntries(Object.entries(tournament.archivedTeamScores).filter(([name]) => names.has(name)));
    if (Array.isArray(tournament.qualifiedOrder)) tournament.qualifiedOrder = tournament.qualifiedOrder.filter(name => names.has(name));
    if (tournament.final) {
      tournament.final.teams = (tournament.final.teams || []).filter(name => names.has(name));
      tournament.final.goals = Object.fromEntries(Object.entries(tournament.final.goals || {}).filter(([name]) => names.has(name)));
      if (tournament.final.winner && !names.has(tournament.final.winner)) tournament.final.winner = null;
      // Goal receipt IDs are internal identifiers, not public match content.
      delete tournament.final.goalIds;
    }
    if (view.publishedCount < TEAMS.length) {tournament.log = []; tournament.pauseHistory = [];}
  }
  return event;
}
