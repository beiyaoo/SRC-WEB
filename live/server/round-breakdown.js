import {TEAMS} from '../public/teams.js';
import {FORMAT} from '../public/catalog.js';
import {fail, object} from './validation.js';

const MAX_SCORE = 1e12;
const validScore = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_SCORE;
const settled = round => round?.complete === true || (Number.isSafeInteger(round?.completedAt) && round.completedAt > 0 && round.completedAt <= Date.now());
const teamNames = new Set(TEAMS.map(team => team.name));
const namesById = new Map(TEAMS.map(team => [team.id, team.name]));

// These are already-multiplied increments. Their sums prove the breakdown without
// introducing a second source of official scores or multiplying any value again.
export function validateRoundBreakdown(round, input, {teamKey = 'name'} = {}) {
  if (input === undefined) return undefined;
  if (!settled(round)) fail('仅可为已结算的游戏补录小回合明细', 409);
  if (!Array.isArray(input) || input.length > 32) fail('小回合明细须为数组，最多 32 个；使用空数组清除');
  if (!['name', 'id'].includes(teamKey)) fail('小回合队伍标识格式不正确');
  if (!input.length) return [];
  const totals = new Map(TEAMS.flatMap(team => validScore(round.teamScores?.[team.name]?.score) ? [[team.name, round.teamScores[team.name].score]] : []));
  if (!totals.size) fail('该游戏尚无可核对的正式队伍得分，不能补录小回合明细', 409);
  const sums = new Map([...totals.keys()].map(name => [name, 0]));
  const rows = input.map((row, index) => {
    object(row, '小回合');
    if (Object.keys(row).some(key => !['number', 'teamScores'].includes(key)) || row.number !== index + 1) fail('小回合须从 1 开始连续编号，且不能包含未知字段');
    object(row.teamScores, '小回合队伍分');
    const values = new Map();
    for (const [key, score] of Object.entries(row.teamScores)) {
      const name = teamKey === 'id' ? namesById.get(key) : teamNames.has(key) ? key : null;
      if (!name || !totals.has(name) || values.has(name) || !validScore(score)) fail('每小回合须明确填写该游戏全部正式队伍的 0–10¹² 整数得分，不能包含未知队伍');
      values.set(name, score);
    }
    if (values.size !== totals.size || [...totals.keys()].some(name => !values.has(name))) fail('每小回合必须包含该游戏全部已有得分的队伍，零分也需明确填写');
    const teamScores = Object.fromEntries([...totals.keys()].map(name => { const score = values.get(name); sums.set(name, sums.get(name) + score); return [name, score]; }));
    return {number: row.number, teamScores};
  });
  if ([...totals].some(([name, score]) => sums.get(name) !== score)) fail('逐队小回合得分合计必须等于该游戏已含倍率的正式队伍得分');
  return rows;
}

export function saveRoundBreakdown(store, input, now = Date.now()) {
  object(input);
  if (Object.keys(input).some(key => !['gameId', 'version', 'subRounds'].includes(key)) || !Object.hasOwn(input, 'subRounds') || !Array.isArray(input.subRounds)) fail('小回合请求仅接受 gameId、version 和 subRounds 数组');
  if (typeof input.gameId !== 'string' || !input.gameId || input.gameId.length > 100 || /[\u0000-\u0020\u007f]/.test(input.gameId)) fail('请选择游戏的准确固定 ID');
  if (!Number.isSafeInteger(input.version) || input.version < 0) fail('请携带最新赛事版本后重试');
  if (input.version !== store.version) fail('赛事已更新，请刷新游戏成绩后重新补录', 409);
  if (store.event.format !== FORMAT || !Array.isArray(store.event.tournament?.rounds)) fail('该赛事不支持小回合成绩明细', 409);
  const matches = store.event.tournament.rounds.filter(round => round.gameId === input.gameId);
  if (matches.length !== 1) fail('未找到唯一的对应游戏，请刷新并使用准确游戏 ID', 409);
  const round = matches[0], subRounds = validateRoundBreakdown(round, input.subRounds);
  if (JSON.stringify(round.subRounds) === JSON.stringify(subRounds)) return {version: store.version};
  if (!store.storage?.transaction || !Number.isSafeInteger(now) || now <= 0) fail('小回合明细存储暂时不可用', 503);
  const previous = {had: Object.hasOwn(round, 'subRounds'), subRounds: round.subRounds, version: store.version, updatedAt: store.event.updatedAt, dirty: store._dirty};
  let patch;
  try {
    store.storage.transaction(() => {
      round.subRounds = subRounds; store.version++; store.event.updatedAt = now; store._dirty = true;
      store.saveNow();
      patch = store._buildPatch({touched: new Set(), beforeRanks: new Map(store._lastRanks), removed: 0, created: 0});
    });
  } catch {
    if (previous.had) round.subRounds = previous.subRounds; else delete round.subRounds;
    store.version = previous.version; store.event.updatedAt = previous.updatedAt; store._dirty = previous.dirty;
    fail('小回合明细保存失败，请刷新后重试', 503);
  }
  // The record is committed before any SSE observer can see it. No player score,
  // result lock, roster receipt or official round aggregate is changed here.
  if (patch) store.emit('update', patch);
  return {version: store.version};
}
