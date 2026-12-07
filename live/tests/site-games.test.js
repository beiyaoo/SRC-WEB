import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Leagues } from '../server/leagues.js';
import { createSiteGames, siteGamesSnapshot } from '../server/site-games.js';
import { updateGame } from '../server/game-settings.js';
import { availableGames, transition } from '../public/tournament.js';
import { gameById, resolveGameId, FINAL, TEAMS } from '../public/catalog.js';
import { bindSync, receiveSync, TEAM_IDS } from '../server/mc-sync.js';

const source = (slug = 'new-game') => ({ slug, name: '新增游戏', category: '团队挑战', color: '#123456', logo: '/api/media/game.webp' });
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'src-site-games-'));
  const leagues = new Leagues(path.join(directory, 'leaderboard.json'));
  t.after(() => { leagues.saveAll(); leagues.storage.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const store = leagues.get(leagues.create({ name: 'Catalog sync test' }).id, true);
  const snapshot = { games: [source('weapon-brawl'), source('coin-finale'), source()] };
  const service = createSiteGames(leagues, { fetchGames: async () => snapshot, origin: 'https://main.example/' });
  return { leagues, store, snapshot, service };
}

test('published catalog synchronizes legacy IDs, new games and SSE without rewriting unchanged state', async t => {
  const { leagues, store, service, snapshot } = fixture(t);
  let updates = 0, events = 0;
  store.on('update', () => updates++); leagues.on('events', () => events++);
  await service.sync();
  assert.equal(gameById('mecha-brawl', store.event.tournament).name, '新增游戏');
  assert.equal(resolveGameId('weapon-brawl', store.event.tournament), 'mecha-brawl');
  assert.equal(resolveGameId('coin-finale', store.event.tournament), FINAL.id);
  assert.equal(gameById(FINAL.id, store.event.tournament).name, '新增游戏');
  assert.ok(availableGames(store.event.tournament).some(game => game.id === 'new-game'));
  assert.equal(gameById('new-game', store.event.tournament).logo, 'https://main.example/api/media/game.webp');
  assert.ok(updates > 0);
  const previous = { version: store.version, updates, events };
  await service.sync();
  assert.deepEqual({ version: store.version, updates, events }, previous);
  snapshot.games[2].name = '更新游戏名称';
  await service.sync();
  assert.equal(gameById('new-game', store.event.tournament).name, '更新游戏名称');
  assert.ok(store.version > previous.version);
  const created = leagues.get(leagues.create({ name: 'Next season' }).id, true);
  assert.equal(gameById('new-game', created.event.tournament).name, '更新游戏名称');
});

test('sync preserves local edits, reporting aliases, historical rounds and persisted catalogs', async t => {
  const { leagues, store, service, snapshot } = fixture(t);
  const game = gameById('mecha-brawl', store.event.tournament);
  game.name = 'Live 专属名称'; game.gameId = 'custom_brawl'; game.aliases = ['old_brawl'];
  store.event.tournament.rounds = [{ number: 1, gameId: game.id, scores: {}, teamScores: {}, multiplier: 1, logo: game.logo, startedAt: 1, completedAt: 2 }];
  const rounds = structuredClone(store.event.tournament.rounds);
  await service.sync();
  assert.equal(gameById(game.id, store.event.tournament).name, 'Live 专属名称');
  assert.equal(resolveGameId('custom_brawl', store.event.tournament), game.id);
  assert.equal(resolveGameId('old_brawl', store.event.tournament), game.id);
  assert.deepEqual(store.event.tournament.rounds, rounds);
  // An explicit admin edit remains an override even if it matches today's source.
  updateGame(store, 'new-game', { name: snapshot.games[2].name, logo: 'https://custom.example/logo.png' });
  snapshot.games[2].name = '主站再次改名'; snapshot.games[2].logo = '/assets/new.png';
  await service.sync();
  assert.equal(gameById('new-game', store.event.tournament).name, '新增游戏');
  assert.equal(gameById('new-game', store.event.tournament).logo, 'https://custom.example/logo.png');
  snapshot.games = []; await service.sync();
  assert.ok(gameById('new-game', store.event.tournament), 'removed source entries retain historical identity');
  leagues.saveAll();
  const reopened = new Leagues(leagues.dataFile);
  try {
    assert.deepEqual(reopened.get(store.event.id, true).event.tournament, store.event.tournament);
  } finally { reopened.saveAll(); reopened.storage.close(); }
});

test('invalid catalogs and conflicting aliases preserve the last synchronized catalog', async t => {
  const { store, service, snapshot } = fixture(t);
  await service.sync();
  const previous = structuredClone(store.event.tournament);
  snapshot.games.push(source('unsafe'));
  snapshot.games.at(-1).logo = 'javascript:alert(1)';
  await assert.rejects(service.sync(), /图片/);
  assert.deepEqual(store.event.tournament, previous);
  assert.match(service.view().error, /图片/);
  snapshot.games.pop();
  updateGame(store, 'bunny-party', { gameId: 'COLLISION' });
  snapshot.games.push(source('collision'));
  const edited = structuredClone(store.event.tournament);
  await assert.rejects(service.sync(), /冲突/);
  assert.deepEqual(store.event.tournament, edited);
  assert.throws(() => siteGamesSnapshot({ games: [source('weapon-brawl'), source('mecha-brawl')] }, 'https://main.example'), /重复/);
});

test('long main slugs have stable reportable IDs and prototype names remain ordinary IDs', () => {
  const slug = 'a'.repeat(70);
  const [game, constructor] = siteGamesSnapshot({ games: [source(slug), source('constructor')] }, 'https://main.example');
  assert.equal(game.id.length, 64);
  assert.match(game.gameId, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
  assert.equal(game.id, siteGamesSnapshot({ games: [source(slug)] }, 'https://main.example')[0].id);
  assert.equal(constructor.id, 'constructor');
});

test('catalog refresh keeps the revealed upcoming MC game in event metadata', async t => {
  const { store, service, snapshot } = fixture(t);
  store.event.tournament.authority = 'minecraft';
  store.event.tournament.phase = 'preparing';
  store.event.tournament.upcomingGame = { number: 1, gameId: 'mecha-brawl' };
  await service.sync();
  assert.equal(store.event.currentGame, snapshot.games[0].name);
  assert.deepEqual(store.event.tournament.upcomingGame, { number: 1, gameId: 'mecha-brawl' });
  assert.deepEqual(store.event.tournament.rounds, []);
  snapshot.games[0].name = '更新后的待开赛游戏';
  await service.sync();
  assert.equal(store.event.currentGame, '更新后的待开赛游戏');
  assert.equal(store.event.tournament.phase, 'preparing');
});

test('imported games support HTTP development logos, voting and MC snapshots', async t => {
  const { leagues, store, snapshot } = fixture(t);
  const service = createSiteGames(leagues, { fetchGames: async () => snapshot, origin: 'http://127.0.0.1:5173' });
  await service.sync();
  const player = { id: randomUUID(), name: 'PlayerOne', team: TEAMS[0].name, score: 0 };
  store.applyIngest({ players: [player] });
  const now = Date.now();
  const voting = transition(store.event.tournament, [player], { type: 'open-vote', durationSeconds: 1 }, now);
  const playing = transition(voting, [player], { type: 'close-vote', round: 1, gameId: 'new-game' }, now + 1000);
  assert.equal(playing.rounds[0].logo, 'http://127.0.0.1:5173/api/media/game.webp');
  assert.throws(() => transition(voting, [player], { type: 'close-vote', round: 1, gameId: 'new-game', logo: 'http://evil.example/logo.png' }, now + 1000), /logo/);
  updateGame(store, 'new-game', { name: '本地改名', logo: gameById('new-game', store.event.tournament).logo });
  bindSync(store, { serverId: 'test', runId: 'catalog' });
  receiveSync(store, { schemaVersion: 1, eventId: store.event.id, serverId: 'test', runId: 'catalog', sequence: 1, phase: 'playing', remainingSeconds: 30,
    players: [{ id: player.id, online: true }], rounds: [{ number: 1, gameId: 'new-game', multiplier: 1, complete: false, startedAt: now,
      players: [{ id: player.id, rawScore: 10 }], teams: TEAM_IDS.map((id, i) => ({ id, rawScore: i ? 0 : 10, score: i ? 0 : 10 })) }] });
  assert.equal(store.event.tournament.rounds[0].gameId, 'new-game');
  assert.equal(store.snapshot({admin: true}).players[0].score, 10);
});
