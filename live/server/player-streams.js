import bridge from './site-bridge.cjs';
import { bilibiliRoom, streamWindow } from '../public/bilibili.js';
import { accountKey, createStreamVisibility } from './stream-visibility.js';
import { syncProfileNames, validProfileName } from './profile-name-sync.js';
import { fail, object } from './validation.js';
import { createStreamGameRules } from './stream-game-rules.js';
import {rosterPlayerVisible} from './roster-publication.js';

export function createPlayerStreams(leagues, {
  fetchProfiles = ids => bridge.request(process.env.SRC_REGISTRATION_INTERNAL_URL, '/api/internal/player-streams', { ids }),
  now = Date.now,
  visibility = createStreamVisibility(leagues),
  gameRules = createStreamGameRules(leagues),
  fetchStreamRoster = query => bridge.request(process.env.SRC_REGISTRATION_INTERNAL_URL, '/api/internal/site-stream-roster?' + new URLSearchParams(query)),
} = {}) {
  let profiles = new Map(), pending, stopped = false;
  const substitutes = new Map();
  const rosterSource = store => {
    if (store.event.siteLink?.missing) return null;
    const roundId = store.event.registrationImport?.roundId, sourceId = store.event.siteLink?.sourceId;
    if (typeof roundId === 'string' && roundId && roundId.length <= 100) return { roundId };
    return typeof sourceId === 'string' && sourceId && sourceId.length <= 100 ? { sourceId } : null;
  };
  const sourceKey = store => JSON.stringify(rosterSource(store));
  const currentSubstitutes = store => substitutes.get(store.event.id)?.sourceKey === sourceKey(store) ? substitutes.get(store.event.id).players : [];
  function streamRoster(store) {
    const members = [...store.players.values()], ids = new Set(members.map(accountKey));
    return [...members, ...currentSubstitutes(store).filter(player => !ids.has(accountKey(player)))];
  }
  function validatedSubstitutes(value, query) {
    if (!value || typeof value.ready !== 'boolean' || typeof value.roundId !== 'string' || !value.roundId || value.roundId.length > 100
      || (query.roundId && value.roundId !== query.roundId) || (query.sourceId && value.sourceId !== query.sourceId)) throw Error('直播替补名单的届次不匹配');
    if (!value.ready) return [];
    if (!Array.isArray(value.players) || value.players.length > 2000) throw Error('直播替补名单格式不正确');
    const ids = new Set(), names = new Set();
    return value.players.flatMap(player => {
      const id = accountKey(player);
      if (!id?.includes('-') || !validProfileName(player?.name) || !['member', 'substitute'].includes(player.role)
        || typeof player.team !== 'string' || player.team.length > 60 || /[\u0000-\u001f]/.test(player.team)
        || ids.has(id) || names.has(player.name.toLowerCase())) throw Error('直播替补名单身份、角色或重复记录无效');
      ids.add(id); names.add(player.name.toLowerCase());
      return player.role === 'substitute' ? [{ id, name: player.name, team: player.team.trim() || '替补', role: 'substitute' }] : [];
    });
  }
  async function syncSubstitutes() {
    let error;
    for (const id of substitutes.keys()) if (!leagues.stores.has(id)) substitutes.delete(id);
    const stores = [...leagues.stores.values()];
    for (let offset = 0; offset < stores.length; offset += 8) await Promise.all(stores.slice(offset, offset + 8).map(async store => {
      const query = rosterSource(store), key = sourceKey(store), id = store.event.id;
      if (!query) { substitutes.delete(id); return; }
      try {
        const value = await fetchStreamRoster(query);
        if (stopped || leagues.stores.get(id) !== store || sourceKey(store) !== key) return;
        substitutes.set(id, { sourceKey: key, players: validatedSubstitutes(value, query) });
      } catch (cause) {
        if (leagues.stores.get(id) === store && sourceKey(store) === key) substitutes.delete(id);
        error ||= cause;
      }
    }));
    if (!stopped) eventsChanged();
    return error;
  }
  const fingerprints = new Map();
  const state = { enabled: !!process.env.SRC_REGISTRATION_INTERNAL_URL, lastSuccess: null, error: '' };
  function list(store) {
    const window = streamWindow(store.event, now(), leagues.activeId);
    const official = window.visible && bilibiliRoom(store.event.streamUrl);
    const players = window.visible ? streamRoster(store).flatMap(player => {
      if (official && player.id === 'official') return [];
      if (!rosterPlayerVisible(store,player)) return [];
      if (!visibility.effectiveVisible(store.event, player)) return [];
      const room = profiles.get(accountKey(player));
      return room ? [{ id: player.id, name: player.name, team: player.team, ...(player.role === 'substitute' ? { role: 'substitute' } : {}), ...room }] : [];
    }) : [];
    if (official) players.unshift({ id: 'official', kind: 'official', name: '官方视角', team: '', ...official });
    return { eventId: store.event.id, activeEventId: leagues.activeId, window, players, suspension: gameRules.suspension(store) };
  }
  function notify(store) {
    if (!store || !leagues.isPublic(store.event.id) || stopped) return;
    const value = list(store), fingerprint = JSON.stringify(value);
    if (fingerprints.get(store.event.id) === fingerprint) return;
    fingerprints.set(store.event.id, fingerprint);
    leagues.emit('streams', value);
  }
  const changed = patch => notify(leagues.stores.get(patch.eventId));
  const eventsChanged = () => {
    for (const id of fingerprints.keys()) if (!leagues.isPublic(id)) fingerprints.delete(id);
    for (const store of leagues.stores.values()) notify(store);
  };
  leagues.on('update', changed);
  leagues.on('events', eventsChanged);
  function adminList(store) {
    const roster = streamRoster(store), rosterKeys = new Set(roster.map(accountKey).filter(Boolean));
    const players = [
      ...roster.map(player => ({ ...player, inRoster: true })),
      ...visibility.known().filter(player => !rosterKeys.has(accountKey(player))).map(player => ({ ...player, inRoster: false })),
    ].map(player => ({
      id: player.id, name: player.name, team: player.team || '',
      role: player.role === 'substitute' ? 'substitute' : 'member',
      streamUrl: profiles.get(accountKey(player))?.streamUrl || '', inRoster: player.inRoster,
      eventVisible: visibility.visible(store.event, player), futureVisible: visibility.futureVisible(player),
      participantEventVisible: visibility.participantVisible(store.event, player),
      participantFutureVisible: visibility.participantFutureVisible(player),
      effectiveEventVisible: visibility.effectiveVisible(store.event, player),
    }));
    return { eventId: store.event.id, officialStreamUrl: bilibiliRoom(store.event.streamUrl)?.streamUrl || '', players, ...gameRules.adminList(store) };
  }
  function setVisibility(store, input) {
    if (visibility.save(store, input, currentSubstitutes(store))) eventsChanged();
    return adminList(store);
  }
  function setGameRules(store, input) { gameRules.save(store, input); eventsChanged(); return adminList(store); }
  function playerVisibility(account, eventId) {
    const uuid = accountKey({ id: account?.uuid, name: account?.name });
    if (!uuid?.includes('-') || !validProfileName(account?.name)) fail('请先登录玩家账号', 401);
    if (eventId !== undefined && (typeof eventId !== 'string' || !eventId || eventId.length > 100)) fail('赛事编号无效');
    const id = eventId ?? leagues.activeId;
    const store = id && leagues.isPublic(id) ? leagues.stores.get(id) : null;
    if (eventId !== undefined && !store) fail('联赛不存在或尚未发布', 404);
    const player = { id: uuid, name: account.name };
    const rosterPlayer = store && streamRoster(store).find(value => accountKey(value) === uuid);
    const inRoster = !!rosterPlayer;
    const editable = inRoster && store.event.status !== 'ended' && !store.event.tournament?.manualResult
      && !['finished', 'archived'].includes(store.event.tournament?.phase);
    const eventVisible = store ? visibility.participantVisible(store.event, player) : true;
    const adminEventVisible = store ? visibility.visible(store.event, player) : true;
    return { ok: true, player: { uuid, name: account.name },
      event: store ? { id: store.event.id, name: store.event.name, status: store.event.status, inRoster, editable } : null,
      eventVisible, futureVisible: visibility.participantFutureVisible(player), adminEventVisible,
      effectiveEventVisible: eventVisible && adminEventVisible };
  }
  function setPlayerVisibility(account, input) {
    object(input);
    if (Object.keys(input).some(key => !['eventId', 'eventVisible', 'futureVisible'].includes(key))) fail('直播展示设置包含未知字段');
    const { eventId, ...fields } = input;
    const current = playerVisibility(account, eventId);
    if (Object.hasOwn(fields, 'eventVisible') && !current.event?.editable) fail('仅本届名单中的选手可修改尚未结束赛事的展示设置', 409);
    const store = current.event && leagues.stores.get(current.event.id);
    if (visibility.saveParticipant(store, current.player, fields)) eventsChanged();
    return playerVisibility(account, eventId);
  }
  async function sync() {
    if (pending) return pending;
    pending = (async () => {
      const rosterError = await syncSubstitutes();
      const ids = [...new Set([
        ...[...leagues.stores.values()].flatMap(store => streamRoster(store).map(accountKey)),
        ...visibility.known().map(accountKey),
      ].filter(Boolean))];
      const next = new Map(), names = new Map(), nameOwners = new Map();
      for (let offset = 0; offset < ids.length; offset += 64) {
        const batch = ids.slice(offset, offset + 64), expected = new Set(batch), seen = new Set();
        const result = await fetchProfiles(batch);
        if (!Array.isArray(result?.players) || result.players.length > batch.length) throw Error('账号直播资料格式不正确');
        for (const player of result.players) {
          if (!expected.has(player?.id) || seen.has(player.id) || typeof player.streamUrl !== 'string') throw Error('账号直播资料身份不匹配');
          seen.add(player.id);
          if (Object.hasOwn(player, 'name')) {
            if (!validProfileName(player.name)) throw Error('账号 MC 名称格式不正确');
            // Legacy name keys remain exact lookups; they cannot prove a renamed UUID identity.
            if (player.id.includes('-')) {
              const key = player.name.toLowerCase(), owner = nameOwners.get(key);
              if (owner && owner !== player.id) throw Error('账号 MC 名称重复');
              nameOwners.set(key, player.id);
              names.set(player.id, player.name);
            }
          }
          if (!player.streamUrl) continue;
          const room = bilibiliRoom(player.streamUrl);
          if (!room) throw Error('账号直播间地址无效');
          next.set(player.id, room);
        }
      }
      if (stopped) return;
      const renamed = syncProfileNames(leagues, names, now());
      for (const cached of substitutes.values()) for (const player of cached.players) if (names.has(player.id)) player.name = names.get(player.id);
      profiles = next;
      Object.assign(state, { lastSuccess: Date.now(), error: '' });
      for (const { store, patch } of renamed) store.emit('update', patch);
      eventsChanged();
      if (rosterError) { Object.assign(state, { error: rosterError.message }); return { ...state }; }
      return { ...state };
    })().catch(error => { state.error = error.message; substitutes.clear(); eventsChanged(); throw error; }).finally(() => { pending = null; });
    return pending;
  }
  return { sync, list, adminList, setVisibility, setGameRules, playerVisibility, setPlayerVisibility, tick: eventsChanged, view: () => ({ ...state }), stop() { stopped = true; leagues.off('update', changed); leagues.off('events', eventsChanged); } };
}
