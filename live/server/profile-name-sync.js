import { accountKey } from './stream-visibility.js';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const validProfileName = value => typeof value === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(value);

// Account UUIDs identify contestants. Refreshing a name never edits a locked roster or a result.
export function syncProfileNames(leagues, names, now = Date.now()) {
  const plans = [];
  for (const store of leagues.stores.values()) {
    const event = store.event;
    if (event.status === 'ended' || event.tournament?.manualResult || ['finished', 'archived'].includes(event.tournament?.phase)) continue;
    const changes = [...store.players.values()].flatMap(player => {
      const key = accountKey(player), name = key && uuid.test(key) && names.get(key);
      return name && name !== player.name ? [{ player, name, previous: player.name }] : [];
    });
    if (!changes.length) continue;
    const proposed = new Map(changes.map(change => [change.player, change.name.toLowerCase()]));
    const seen = new Map();
    for (const player of store.players.values()) {
      const name = proposed.get(player) || player.name.toLowerCase();
      const prior = seen.get(name);
      if (prior && (proposed.has(prior) || proposed.has(player))) throw Error('账号 MC 名称与现有名单冲突');
      seen.set(name, player);
    }
    plans.push({ store, changes, version: store.version, updatedAt: event.updatedAt, dirty: store._dirty });
  }
  if (!plans.length) return [];
  if (!leagues.storage?.transaction || plans.some(plan => plan.store.storage !== leagues.storage)) throw Error('账号名称同步存储不可用');
  const patches = [];
  try {
    leagues.storage.transaction(() => {
      for (const plan of plans) {
        const { store, changes } = plan;
        for (const change of changes) change.player.name = change.name;
        store.version++;
        store.event.updatedAt = now;
        store._dirty = true;
        store.saveNow();
        patches.push({ store, patch: store._buildPatch({ touched: new Set(changes.map(change => change.player.id)), beforeRanks: new Map(store._lastRanks), removed: 0, created: 0 }) });
      }
    });
  } catch (error) {
    for (const plan of plans) {
      for (const change of plan.changes) change.player.name = change.previous;
      plan.store.version = plan.version;
      plan.store.event.updatedAt = plan.updatedAt;
      plan.store._dirty = plan.dirty;
    }
    throw error;
  }
  // The caller publishes these only after committing its complete profile batch.
  return patches;
}
