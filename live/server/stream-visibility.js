import { fail, object } from './validation.js';

export function accountKey(player) {
  const id = String(player?.id || '').toLowerCase();
  if (/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.test(id)) {
    const raw = id.replaceAll('-', '');
    return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`;
  }
  return /^[a-z0-9_]{3,16}$/.test(id) && id === String(player?.name || '').toLowerCase() ? id : null;
}

function started(event) {
  const tournament = event.tournament;
  return ['live', 'ended'].includes(event.status) || !!tournament?.manualResult
    || !!tournament?.rounds?.length || (!!tournament?.phase && tournament.phase !== 'setup');
}

// Kept in a private SQLite document, separate from event snapshots and account data.
export function createStreamVisibility(leagues, { storage = leagues.storage, dataFile = leagues.dataFile } = {}) {
  const file = `${dataFile || 'leaderboard.json'}.stream-visibility.json`;
  const saved = storage?.read(file);
  let policies = new Map(), participantPolicies = new Map();
  if (saved) {
    if (saved.schemaVersion !== 1 || !Array.isArray(saved.players)) throw Error('直播展示设置存档无效');
    const load = (rows, target, participant = false) => {
     if (!Array.isArray(rows)) throw Error('直播展示设置存档无效');
     for (const player of rows) {
      if (!player || accountKey({ id: player.key, name: player.key }) !== player.key || target.has(player.key)
        || (participant && !player.key.includes('-'))
        || typeof player.name !== 'string' || typeof player.team !== 'string' || typeof player.futureVisible !== 'boolean'
        || !player.events || typeof player.events !== 'object' || Array.isArray(player.events)
        || Object.values(player.events).some(value => typeof value !== 'boolean')) throw Error('直播展示设置存档无效');
      target.set(player.key, structuredClone(player));
     }
    };
    load(saved.players, policies);
    load(saved.participants ?? [], participantPolicies, true);
  }
  const record = player => policies.get(accountKey(player));
  const policyVisible = (collection, event, player) => {
    const policy = collection.get(accountKey(player));
    return policy && Object.hasOwn(policy.events, event.id) ? policy.events[event.id] : policy?.futureVisible ?? true;
  };
  const visible = (event, player) => policyVisible(policies, event, player);
  const participantVisible = (event, player) => policyVisible(participantPolicies, event, player);
  function persist(admin, participants) {
    const document = { schemaVersion: 1, players: [...admin.values()], participants: [...participants.values()] };
    if (storage) storage.transaction(() => storage.write(file, document));
    policies = admin; participantPolicies = participants;
  }
  function known() { return [...policies.values()].map(player => ({ id: player.key, name: player.name, team: player.team })); }
  function resolve(store, playerId, verifiedPlayers) {
    const key = accountKey({ id: playerId, name: playerId });
    if (!key || key === 'official') fail('选手不存在或身份标识无效', 404);
    const verified = verifiedPlayers.find(player => accountKey(player) === key);
    if (verified) return { key, name: verified.name, team: String(verified.team || '') };
    const stores = [store, ...leagues.stores.values()].filter((value, index, all) => all.indexOf(value) === index);
    for (const current of stores) {
      const player = [...current.players.values()].find(value => accountKey(value) === key);
      if (player) return { key, name: player.name, team: String(player.team || '') };
    }
    const policy = policies.get(key);
    if (!policy) fail('选手不存在或身份标识无效', 404);
    return { key, name: policy.name, team: policy.team };
  }
  function save(store, input, verifiedPlayers = []) {
    object(input);
    if (Object.keys(input).some(key => !['playerId', 'eventVisible', 'futureVisible'].includes(key))) fail('直播展示设置包含未知字段');
    if (typeof input.playerId !== 'string' || input.playerId.length > 80 || !input.playerId) fail('请选择选手');
    const fields = ['eventVisible', 'futureVisible'].filter(key => Object.hasOwn(input, key));
    if (!fields.length || fields.some(key => typeof input[key] !== 'boolean')) fail('本届展示和未来展示须为布尔值，至少修改一项');
    const identity = resolve(store, input.playerId, verifiedPlayers), prior = policies.get(identity.key);
    const next = { ...identity, futureVisible: prior?.futureVisible ?? true, events: { ...prior?.events } };
    if (Object.hasOwn(input, 'futureVisible')) {
      // A future default never changes the selected edition or a match that has started.
      for (const current of leagues.stores.values()) {
        if (current.event.id === store.event.id || started(current.event)) {
          Object.defineProperty(next.events, current.event.id, {
            value: visible(current.event, { id: identity.key, name: identity.key }), enumerable: true, writable: true, configurable: true,
          });
        }
      }
      next.futureVisible = input.futureVisible;
    }
    if (Object.hasOwn(input, 'eventVisible')) Object.defineProperty(next.events, store.event.id, {
      value: input.eventVisible, enumerable: true, writable: true, configurable: true,
    });
    if (JSON.stringify(prior) === JSON.stringify(next)) return false;
    const updated = new Map(policies); updated.set(identity.key, next);
    persist(updated, participantPolicies);
    return true;
  }
  function saveParticipant(store, account, input) {
    object(input);
    if (Object.keys(input).some(key => !['eventVisible', 'futureVisible'].includes(key))) fail('直播展示设置包含未知字段');
    const fields = ['eventVisible', 'futureVisible'].filter(key => Object.hasOwn(input, key));
    if (!fields.length || fields.some(key => typeof input[key] !== 'boolean')) fail('本届展示和未来展示须为布尔值，至少修改一项');
    const key = accountKey({ id: account?.uuid, name: account?.name });
    if (!key?.includes('-') || !/^[A-Za-z0-9_]{3,16}$/.test(account?.name || '')) fail('请先登录玩家账号', 401);
    if (Object.hasOwn(input, 'eventVisible') && !store) fail('当前没有可设置的赛事', 409);
    const prior = participantPolicies.get(key);
    const next = { key, name: account.name, team: '', futureVisible: prior?.futureVisible ?? true, events: { ...prior?.events } };
    if (Object.hasOwn(input, 'futureVisible')) {
      for (const current of leagues.stores.values()) {
        // Preserve the selected/current edition and matches already underway in this policy scope.
        if (current === store || current.event.id === leagues.activeId || started(current.event)) {
          Object.defineProperty(next.events, current.event.id, {
            value: participantVisible(current.event, { id: key }), enumerable: true, writable: true, configurable: true,
          });
        }
      }
      next.futureVisible = input.futureVisible;
    }
    if (Object.hasOwn(input, 'eventVisible')) Object.defineProperty(next.events, store.event.id, {
      value: input.eventVisible, enumerable: true, writable: true, configurable: true,
    });
    if (JSON.stringify(prior) === JSON.stringify(next)) return false;
    const updated = new Map(participantPolicies); updated.set(key, next);
    persist(policies, updated);
    return true;
  }
  return { visible, futureVisible: player => record(player)?.futureVisible ?? true, known, save,
    participantVisible, participantFutureVisible: player => participantPolicies.get(accountKey(player))?.futureVisible ?? true,
    effectiveVisible: (event, player) => visible(event, player) && participantVisible(event, player), saveParticipant };
}
