import {createHash} from 'node:crypto';
import {resolveQuestions, validChoice} from '../public/question-flow.js';

export const TEAM_PREFERENCE_TITLE = '你是否有想要组队的队友，能否接受平衡性调整？';
export const STRICT_TEAM_CHOICE = '是，并且组不上我就不来了';

const mcName = value => typeof value === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(value) ? value : '';
const folded = value => typeof value === 'string' ? value.normalize('NFKC').replace(/[\s，,。.!！?？、;；:：]/g, '') : '';
const strict = value => folded(value) === folded(STRICT_TEAM_CHOICE);
const uuid = value => {
  if (typeof value !== 'string' || !/^(?:[a-f\d]{32}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/i.test(value)) return '';
  return value.replaceAll('-', '').toLowerCase();
};
function json(value, fallback) {
  if (value == null) return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}
const preferenceQuestion = q => q && ['radio', 'checkbox'].includes(q.type) && Array.isArray(q.options) && q.options.some(strict)
  && (q.id === 'team_preference' || /队友|组队|同队/.test(q.title || ''));
const negativeRequest = text => /(?:不想|不愿|不希望|不要|别和|避免|拒绝|不和)|\b(?:avoid|except|not\s+with)\b/i.test(text);
function teammateQuestion(q, preference) {
  if (!q || !['text', 'textarea'].includes(q.type) || /(不想|不愿|不希望|不要|避免|拒绝|讨厌|不和)/.test(q.title || '')) return false;
  return q.id === 'teammates'
    || /(?:意向|想要|希望|心仪).*(?:队友|组队|同队)|(?:队友|组队|同队).*(?:意向|想要|希望|心仪|名单)|(?:想|希望).*(?:组队|同队)/i.test(q.title || '')
    || /^(?:队友|同队玩家)(?:的)?(?:MC|ID|账号|名字)[？?：:\s]*$/i.test(q.title || '')
    || q.showWhen?.questionId === preference?.id && /(?:MC|ID|账号)/i.test(q.title || '');
}

export function requestedMinecraftNames(text) {
  if (typeof text !== 'string') return [];
  const clean = text.slice(0, 4000).normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .replace(/https?:\/\/\S+|www\.\S+|[A-Za-z0-9_.+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
  // A comma-separated negative list must not accidentally turn its later names into positive requests.
  if (negativeRequest(clean)) return [];
  const result = new Map();
  for (const fragment of clean.split(/[\n\r，,;；、|/]+/)) {
    for (const match of fragment.matchAll(/(?<![\p{Script=Latin}\p{N}_])[A-Za-z0-9_]{3,16}(?![\p{Script=Latin}\p{N}_])/gu)) {
      const key = match[0].toLowerCase();
      if (!result.has(key)) result.set(key, match[0]);
    }
  }
  return [...result.values()];
}

function readPreference(row, fallbackQuestions) {
  const answers = json(row.answers, {});
  // The submission's own snapshot is authoritative. A later form edit must not reinterpret an old answer.
  const questions = Object.hasOwn(row, 'snapshot') ? json(row.snapshot, null) : fallbackQuestions;
  const empty = {recognized: false, questionId: '', questionTitle: '', choice: '', strictChoice: false, requestedNames: [], requestWarning: ''};
  if (!answers || typeof answers !== 'object' || Array.isArray(answers) || !Array.isArray(questions)) return empty;
  const usable = questions.filter(q => q && typeof q.id === 'string' && typeof q.title === 'string');
  let active;
  try { active = resolveQuestions(usable, answers).questions; } catch { return empty; }
  const preferences = active.filter(preferenceQuestion).sort((a, b) => Number(b.id === 'team_preference') - Number(a.id === 'team_preference'));
  const preference = preferences[0];
  if (!preference) return empty;
  const raw = answers[preference.id], valid = validChoice(preference, raw);
  const selected = valid ? Array.isArray(raw) ? raw : [raw] : [];
  const result = {...empty, recognized: true, questionId: preference.id, questionTitle: preference.title, choice: selected.join('；')};
  // Contradictory checkbox choices (strict + flexible) are not treated as a hard constraint.
  result.strictChoice = selected.length === 1 && strict(selected[0]);
  if (!selected.length || selected.every(value => /^否/.test(value.trim()))) return result;
  const requestQuestions = active.filter(q => teammateQuestion(q, preference));
  const requests = requestQuestions.flatMap(q => requestedMinecraftNames(answers[q.id]));
  if (requestQuestions.some(q => typeof answers[q.id] === 'string' && negativeRequest(answers[q.id]))) result.requestWarning = '队友答案含排除或否定表述，请查看问卷核对；未自动识别该题中的组队对象。';
  result.requestedNames = [...new Map(requests.map(name => [name.toLowerCase(), name])).values()];
  return result;
}

/** Read-only projections for one edition. identities are trusted name/UUID records, never questionnaire free text. */
export function buildTeammatePreferences({roundId, submissions = [], questions = [], identities = []} = {}) {
  if (typeof roundId !== 'string' || !roundId) throw new TypeError('A registration round ID is required');
  const rows = submissions.filter(row => row && row.round_id === roundId && !row.is_debug && typeof row.id === 'string');
  const knownByUuid = new Map(), owners = new Map(), currentOwners = new Map();
  const add = (map, key, value) => { if (!map.has(key)) map.set(key, new Set()); map.get(key).add(value); };
  for (const identity of [...identities, ...rows.map(row => ({name: row.player, uuid: row.player_uuid}))]) {
    const name = mcName(identity?.name), key = uuid(identity?.uuid);
    if (!name || !key) continue;
    add(knownByUuid, key, name);
    add(owners, name.toLowerCase(), key);
    if (identity.current === true) add(currentOwners, name.toLowerCase(), key);
  }
  const byId = new Map(), byName = new Map();
  for (const row of rows) {
    const key = uuid(row.player_uuid), names = new Set([mcName(row.player), ...(knownByUuid.get(key) || [])].filter(Boolean));
    const item = {submissionId: row.id, player: String(row.player || ''), ...readPreference(row, questions), requested: [], unresolvedNames: [], mutualWith: [], groupId: null};
    byId.set(row.id, {item, key});
    for (const name of names) {
      const lower = name.toLowerCase(), authoritative = currentOwners.get(lower), past = owners.get(lower);
      if (authoritative?.size > 1 || authoritative?.size === 1 && key && !authoritative.has(key)) continue;
      if (!authoritative && past?.size > 1) continue;
      // A name-only record is supported by its exact submitted MC ID, never by another account's aliases.
      add(byName, lower, row.id);
    }
  }
  const directed = new Map();
  for (const {item, key} of byId.values()) {
    const targets = new Set();
    for (const name of item.requestedNames) {
      const matches = byName.get(name.toLowerCase());
      if (matches?.size !== 1) { item.unresolvedNames.push(name); continue; }
      const targetId = [...matches][0], target = byId.get(targetId);
      if (targetId === item.submissionId || key && key === target.key) continue;
      if (targets.has(targetId)) continue;
      targets.add(targetId);
      item.requested.push({name, submissionId: targetId, player: target.item.player});
    }
    directed.set(item.submissionId, targets);
  }
  const relationships = [], graph = new Map();
  for (const [id, {item}] of byId) {
    if (!item.strictChoice) continue;
    for (const targetId of directed.get(id)) {
      const peer = byId.get(targetId).item;
      if (!peer.strictChoice || !directed.get(targetId)?.has(id)) continue;
      item.mutualWith.push({submissionId: targetId, player: peer.player});
      add(graph, id, targetId);
      if (id < targetId) relationships.push({a: id, b: targetId, players: [item.player, peer.player]});
    }
    item.mutualWith.sort((a, b) => a.submissionId.localeCompare(b.submissionId));
  }
  const visited = new Set(), mutualGroups = [];
  for (const id of [...graph.keys()].sort()) {
    if (visited.has(id)) continue;
    const queue = [id], ids = [];
    while (queue.length) {
      const current = queue.pop();
      if (visited.has(current)) continue;
      visited.add(current); ids.push(current);
      for (const peer of graph.get(current) || []) if (!visited.has(peer)) queue.push(peer);
    }
    ids.sort();
    const groupId = 'teammates:' + createHash('sha256').update(ids.join('\0')).digest('hex').slice(0, 16);
    for (const member of ids) byId.get(member).item.groupId = groupId;
    mutualGroups.push({id: groupId, submissionIds: ids, players: ids.map(member => byId.get(member).item.player)});
  }
  relationships.sort((a, b) => a.a.localeCompare(b.a) || a.b.localeCompare(b.b));
  return {roundId, questionTitle: TEAM_PREFERENCE_TITLE, strictChoice: STRICT_TEAM_CHOICE, items: rows.map(row => byId.get(row.id).item), mutualGroups, relationships};
}

export function createTeammatePreferences(db, rounds) {
  const table = name => !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name);
  return {
    view(roundId) {
      rounds.get(roundId);
      const submissions = db.prepare('SELECT id,round_id,player,player_uuid,is_debug,answers,snapshot FROM submissions WHERE round_id=? AND is_debug=0 ORDER BY id').all(roundId);
      const identities = db.prepare("SELECT DISTINCT player AS name,player_uuid AS uuid FROM submissions WHERE is_debug=0 AND player_uuid IS NOT NULL AND player_uuid<>''").all();
      if (table('players')) identities.push(...db.prepare("SELECT name,uuid FROM players WHERE verification='email'").all().map(identity => ({...identity, current: true})));
      return buildTeammatePreferences({roundId, submissions, identities});
    }
  };
}
