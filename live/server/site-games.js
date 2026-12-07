import { createHash } from 'node:crypto';
import bridge from './site-bridge.cjs';
import config from './config.js';
import { FORMAT, catalogGames, defaultGames } from '../public/catalog.js';
import { commitTournament } from './competition.js';

// Main-site page slugs predate the fixed IDs used by saved rounds and MC.
const legacyIds = {
  'weapon-brawl': 'mecha-brawl', 'frost-hunters': 'frost-hunt',
  'hole-in-the-wall': 'rabbit-hole', 'rabbit-hideout': 'four-burrows',
  'cave-rabbits': 'cave-quest', 'ingredient-delivery': 'food-rush',
  'coin-finale': 'rabbit-finale',
};
const fields = ['name', 'logo', 'tag', 'color'];
const defaults = new Map(defaultGames().map(game => [game.id, game]));

export function siteGamesSnapshot(value, origin) {
  if (!value || !Array.isArray(value.games) || value.games.length > 60) throw Error('主站游戏目录格式不正确');
  const ids = new Set();
  return value.games.map(source => {
    if (!source || typeof source.slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(source.slug) || source.slug.length > 70
      || typeof source.name !== 'string' || !source.name.trim() || source.name.length > 80 || /[\u0000-\u001f]/.test(source.name)
      || typeof source.category !== 'string' || source.category.length > 60 || !/^#[a-f0-9]{6}$/i.test(source.color)) throw Error('主站游戏标识、名称或分类无效');
    const slug = source.slug;
    const id = Object.hasOwn(legacyIds, slug) ? legacyIds[slug] : (slug.length > 64 || slug === 'mirror-maze' ? `${slug.slice(0, 49)}-${createHash('sha256').update(slug).digest('hex').slice(0, 14)}` : slug);
    if (ids.has(id)) throw Error('主站游戏标识与现有游戏重复：' + slug);
    ids.add(id);
    let logo = defaults.get(id)?.logo || '/assets/src-main-logo.png';
    if (source.logo) {
      if (typeof source.logo !== 'string' || source.logo.length > 500 || /[\s\\\u0000-\u001f]/.test(source.logo) || source.logo.startsWith('//')) throw Error('主站游戏图片地址无效');
      const url = new URL(source.logo, origin);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href.length > 500) throw Error('主站游戏图片地址无效');
      logo = url.href;
    }
    return { id, gameId: id, name: source.name.trim(), tag: source.category, color: source.color, logo, siteSource: { slug } };
  });
}

export function mergeSiteGames(tournament, incoming) {
  const games = catalogGames(tournament).map(game => structuredClone(game));
  for (const source of incoming) {
    const game = games.find(saved => saved.id === source.id);
    const aliases = source.siteSource.slug !== source.id && source.siteSource.slug.length <= 64 ? [source.siteSource.slug] : [];
    const claimed = [source.id, ...aliases].map(id => id.toLowerCase());
    if (games.some(saved => saved.id !== source.id && [saved.id, saved.gameId, ...(saved.aliases || [])].some(id => claimed.includes(id?.toLowerCase())))) throw Error('主站游戏标识与 Live 上报标识冲突：' + source.siteSource.slug);
    if (!game) {
      games.push({ ...structuredClone(source), aliases, siteSource: { ...source.siteSource, ...Object.fromEntries(fields.map(key => [key, source[key]])) } });
      continue;
    }
    const previous = game.siteSource || defaults.get(game.id);
    for (const key of fields) {
      if (!game.siteOverrides?.includes(key) && (!previous || game[key] === previous[key] || game[key] === undefined)) {
        if (key === 'logo' && game.logo !== source.logo) game.logoUpdatedAt = Date.now();
        game[key] = source[key];
      }
    }
    game.aliases = [...new Set([...(game.aliases || []), ...aliases])];
    game.siteSource = { ...source.siteSource, ...Object.fromEntries(fields.map(key => [key, source[key]])) };
  }
  return games;
}

export function createSiteGames(leagues, {
  fetchGames = () => bridge.request(process.env.SRC_MAIN_INTERNAL_URL, '/api/internal/site-games'),
  origin = process.env.SRC_MAIN_PUBLIC_ORIGIN || config.mainOrigin || process.env.SRC_MAIN_INTERNAL_URL,
} = {}) {
  const status = { enabled: !!process.env.SRC_MAIN_INTERNAL_URL, lastSuccess: null, error: '', count: 0 };
  let busy, stopped = false;
  async function sync() {
    if (busy) return busy;
    busy = (async () => {
      const incoming = siteGamesSnapshot(await fetchGames(), origin);
      if (stopped) return;
      // Validate every league before applying changes, including reporting-ID conflicts.
      const updates = [...leagues.stores.values()].filter(store => store.event.format === FORMAT)
        .map(store => [store, mergeSiteGames(store.event.tournament, incoming)]);
      let changed = false;
      for (const [store, games] of updates) {
        if (JSON.stringify(store.event.tournament.games) === JSON.stringify(games)) continue;
        commitTournament(store, { ...store.event.tournament, games });
        changed = true;
      }
      leagues.siteGames = incoming;
      if (changed) leagues.emit('events');
      Object.assign(status, { lastSuccess: Date.now(), error: '', count: incoming.length });
      return { ...status };
    })().catch(error => { status.error = error.message; throw error; }).finally(() => { busy = null; });
    return busy;
  }
  return { sync, view: () => ({ ...status }), stop() { stopped = true; } };
}
