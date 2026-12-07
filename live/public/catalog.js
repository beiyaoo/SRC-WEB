export const FORMAT = 'src-8x3';
export const GAMES = [
  { id: 'bunny-party', name: '兔叽轰趴', tag: '派对竞技', color: '#ef8cba' },
  { id: 'frost-hunt', name: '冰霜猎手', tag: '生存竞技', color: '#82dcf8' },
  { id: 'bunny-run', name: '小兔快跑', tag: '速度挑战', color: '#f6ce6a' },
  { id: 'cave-quest', name: '探窟灵兔', tag: '探索挑战', color: '#bb99ee' },
  { id: 'rabbit-hole', name: '洞如脱兔', tag: '身法挑战', color: '#91ce8d' },
  { id: 'four-burrows', name: '狡兔四窟', tag: '团队协作', color: '#dea180' },
  { id: 'carrot-clash', name: '萝卜冲突', tag: '团队对抗', color: '#ff9a6b' },
  { id: 'mecha-brawl', name: '萝械乱斗', tag: '竞技乱斗', color: '#ec8186' },
  { id: 'rail-race', name: '轨道竞速', tag: '竞速挑战', color: '#f2c951' },
  { id: 'food-rush', name: '食材速递', tag: '团队协作', color: '#c7cf83' },
  { id: 'star-battle', name: '星际交战', tag: '团队对抗', color: '#ec8186' },
  { id: 'parkour-temple', name: '跑酷圣殿', tag: '跑酷挑战', color: '#82bdea' },
];
export const FINAL = { id: 'rabbit-finale', name: '寸兔必争', tag: '冠军决胜', color: '#ffda66' };
export const ALL_GAMES = [...GAMES, FINAL];
export const defaultGames = () => ALL_GAMES.map(game => ({ ...game, gameId: game.id, logo: gameIcon(game.id) }));
 
export const catalogGames = tournament => (tournament?.games || defaultGames()).filter(game => game.id !== 'mirror-maze');
export const gameById = (id, tournament) => catalogGames(tournament).find(game => game.id === id);
export const resolveGameId = (id, tournament) => catalogGames(tournament).find(game => game.id === id || game.gameId === id || game.aliases?.includes(id))?.id;
export const gameIcon = id => `/assets/games/${id}.png`;
export const displayGameIcon = (id, tournament) => {
  const game = gameById(id, tournament), round = tournament?.rounds.find(r => r.gameId === id);
  return game?.logoUpdatedAt && (!round || game.logoUpdatedAt >= round.startedAt) ? game.logo : round?.logo || game?.logo || gameIcon(id);
};
export { TEAMS } from './teams.js';
export const PHASES = { setup: '阵容集结', voting: '游戏投票', preparing: '即将开始', playing: '比赛进行中', between: '局间休息', qualification: '决赛资格确认', 'final-ready': '决赛即将开始', final: '寸兔必争 · 决赛', overtime: '加时 · 下一球制胜', finished: '冠军已诞生', archived: '已结束 · 往届联赛' };
