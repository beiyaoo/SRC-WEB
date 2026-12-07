import { catalogGames, FINAL, gameById, resolveGameId, TEAMS } from '../public/catalog.js';
import { fail, object } from './validation.js';

const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value);
const caveIds = new Set(['cave-quest', 'cave-rabbits']);
const selectableGames = store => catalogGames(store.event.tournament);

// Event-specific privacy rules live outside event snapshots and player visibility preferences.
export function createStreamGameRules(leagues, { storage = leagues.storage, dataFile = leagues.dataFile } = {}) {
  const file = `${dataFile || 'leaderboard.json'}.stream-game-rules.json`;
  const saved = storage?.read(file);
  let events = new Map();
  if (saved) {
    if (saved.schemaVersion !== 1 || !Array.isArray(saved.events)) throw Error('游戏直播暂停设置存档无效');
    for (const row of saved.events) {
      if (!row || typeof row.eventId !== 'string' || !row.eventId || row.eventId.length > 100 || events.has(row.eventId)
        || !Array.isArray(row.blockedGameIds) || row.blockedGameIds.length > 100
        || row.blockedGameIds.some(id => !validId(id)) || new Set(row.blockedGameIds).size !== row.blockedGameIds.length) throw Error('游戏直播暂停设置存档无效');
      events.set(row.eventId, [...row.blockedGameIds]);
    }
  }
  function blockedIds(store) {
    if (events.has(store.event.id)) return events.get(store.event.id);
    return selectableGames(store).filter(game => game.id !== FINAL.id && [game.id, game.gameId, ...(game.aliases || []), game.siteSource?.id, game.siteSource?.slug]
      .some(id => typeof id === 'string' && caveIds.has(id.toLowerCase()))).map(game => game.id);
  }
  function adminList(store) {
    return { blockedGameIds: [...blockedIds(store)], games: selectableGames(store).map(({ id, name }) => ({ id, name })) };
  }
  function save(store, input) {
    object(input);
    if (Object.keys(input).some(key => key !== 'blockedGameIds') || !Object.hasOwn(input, 'blockedGameIds')) fail('请提供需要暂停直播的游戏列表');
    const ids = input.blockedGameIds, games = selectableGames(store);
    if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => !validId(id)) || new Set(ids).size !== ids.length) fail('游戏列表须为不重复的有效游戏标识');
    const available = new Set(games.map(game => game.id));
    if (ids.some(id => !available.has(id))) fail('请选择本届游戏目录中的游戏');
    const selected = new Set(ids), nextIds = games.filter(game => selected.has(game.id)).map(game => game.id);
    if (events.has(store.event.id) && JSON.stringify(events.get(store.event.id)) === JSON.stringify(nextIds)) return;
    const next = new Map(events); next.set(store.event.id, nextIds);
    const document = { schemaVersion: 1, events: [...next].map(([eventId, blockedGameIds]) => ({ eventId, blockedGameIds })) };
    if (storage) storage.transaction(() => storage.write(file, document));
    events = next;
  }
  function suspension(store) {
    const event = store.event, tournament = event.tournament;
    if (event.status === 'ended' || tournament?.manualResult) return null;
    let gameId;
    if (tournament?.phase === 'playing') {
      // The authoritative playing phase and unfinished last round identify gameplay, even when a valid MC timestamp is zero.
      const round = tournament.rounds?.at(-1);
      if (!round || round.complete === true || round.completedAt != null) return null;
      gameId = resolveGameId(round.gameId, tournament);
      if (gameId === FINAL.id) return null;
    } else if (['final', 'overtime'].includes(tournament?.phase)) {
      const final = tournament.final;
      if (!Array.isArray(final?.teams) || final.teams.length !== 2 || new Set(final.teams).size !== 2
        || final.teams.some(name => !TEAMS.some(team => team.name === name)) || final.finishedAt != null) return null;
      // MC supplies the actual phase and finalists but does not supply final.startedAt.
      gameId = FINAL.id;
    } else return null;
    const game = gameById(gameId, tournament);
    if (!game || !blockedIds(store).includes(game.id)) return null;
    return { gameId: game.id, gameName: game.name,
      message: `当前${game.name}游戏正在进行中，暂时无法显示直播，请等待游戏结束后再观看。` };
  }
  return { adminList, save, suspension };
}
