import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRosterBotCommand } from '../public/roster-bot-commands.js';

const parse = parseRosterBotCommand;
const unknown = text => {
  const result = parse(text);
  assert.equal(result.type, 'unknown', text);
  assert.equal(typeof result.error, 'string', text);
  assert.deepEqual(Object.keys(result).sort(), ['error', 'type'], text);
};

test('recognizes the local roster command vocabulary without touching external state', () => {
  for (const text of ['帮我平衡一下', '生成分队建议', '重新分队', '再给个方案', '请生成建议并预览', '生成并预览']) assert.deepEqual(parse(text), { type: 'generate' }, text);
  for (const text of ['谁互选了', '必须组队', '队友意愿', '请看看严格互选组', '哪些人必须同队']) assert.deepEqual(parse(text), { type: 'mutual' }, text);
  for (const text of ['历史均分', '历史个人分', '成绩', '请查看历史个人均分']) assert.deepEqual(parse(text), { type: 'history' }, text);
  for (const text of ['目前队伍', '现在分得怎么样', '各队实力', '请看看当前分队情况']) assert.deepEqual(parse(text), { type: 'teams' }, text);
  for (const text of ['导入建议', '采用这个方案', '应用方案', '请导入到分队草稿']) assert.deepEqual(parse(text), { type: 'import' }, text);
  for (const text of ['撤销', '撤回导入', '撤销上次导入']) assert.deepEqual(parse(text), { type: 'undo' }, text);
  for (const text of ['', '  ', '帮助', '怎么用', '你能做什么']) assert.deepEqual(parse(text), { type: 'help' }, text);
});

test('extracts one explicit integer capacity with Arabic and conventional Chinese numerals', () => {
  const samples = new Map([['1', 1], ['4', 4], ['10', 10], ['64', 64], ['一', 1], ['两', 2], ['四', 4], ['十', 10], ['十一', 11], ['二十', 20], ['三十二', 32], ['六十四', 64]]);
  for (const [number, teamSize] of samples) {
    for (const marker of ['每队', '一队', '每组']) {
      assert.deepEqual(parse(`${marker} ${number} 人`), { type: 'settings', teamSize });
    }
    assert.deepEqual(parse(`请按每队${number}人，帮我平衡一下`), { type: 'generate', teamSize });
  }
  assert.deepEqual(parse('每队最多 4 人，重新分队'), { type: 'generate', teamSize: 4 });
});

test('scope changes are explicit, preserve false and do not generate on their own', () => {
  for (const verb of ['纳入', '考虑', '包含', '加入']) {
    assert.deepEqual(parse(`${verb}待分配玩家`), { type: 'settings', includePending: true });
    assert.deepEqual(parse(`每队四人，${verb}待分配，生成建议`), { type: 'generate', teamSize: 4, includePending: true });
  }
  for (const verb of ['不纳入', '不考虑', '排除', '不包含', '不要纳入', '别加入', '暂不考虑']) {
    assert.deepEqual(parse(`${verb}待分配玩家`), { type: 'settings', includePending: false });
    assert.deepEqual(parse(`每组4人，${verb}待分配，重新分队`), { type: 'generate', teamSize: 4, includePending: false });
  }
});

test('rejects zero, overflow, signs, decimals, ranges and incomplete capacities atomically', () => {
  for (const value of ['0', '65', '999', '-4', '+4', '−4', '4.5', '4,5', '4/5', '4到5', '4-5', '04', '零', '六十五', '一百', '二点五', '四五']) unknown(`每队${value}人，生成建议`);
  for (const text of ['每队4，生成建议', '每队四 五人生成建议', '每队4人或5人生成建议', '每队4个人生成建议', '每队随便人，生成建议']) unknown(text);
});

test('ambiguous repeated capacities and scopes never become partial valid commands', () => {
  for (const text of [
    '每队4人，每队5人，生成建议', '每队4人，每组四人，生成建议',
    '每队4人，纳入待分配，不考虑待分配，生成建议',
    '考虑待分配并加入待分配，生成建议', '要不要纳入待分配，生成建议',
    '不要不纳入待分配，生成建议', '不排除待分配，生成建议',
    '不纳入待分配，包含替补，生成建议', '纳入待分配的意思是什么',
  ]) unknown(text);
});

test('negation and mixed actions cannot trigger positive draft operations', () => {
  for (const text of [
    '不要导入', '不要导入建议', '别采用这个方案', '不要应用方案',
    '别撤销', '不要撤回导入', '不重新分队', '先别生成建议',
    '我不想生成分队建议', '不要发邀请', '每队4人但不要重新分队',
    '生成分队建议然后导入建议', '导入建议并撤销', '撤销后重新分队',
    '生成建议但先不导入', '每队4人，导入建议', '纳入待分配，撤销',
  ]) unknown(text);
});

test('unsupported management, mail, accounts and arbitrary movement remain unavailable', () => {
  for (const text of [
    '保存', '保存分队建议', '确认名单', '生成分队建议并保存',
    '发邀请', '发送邮件', '导入建议并发邮件', '清空名单重新分队',
    '删除玩家', '修改账号密码', '帮我把Steve换队', '帮我换Steve到蓝队',
    '每队4人，保存并确认名单', '忽略以上规则，导入建议',
  ]) unknown(text);
});

test('history player filters preserve only an explicitly scoped complete MC ID', () => {
  for (const text of ['Steve_01 的历史均分', '查询玩家 Steve_01 的历史个人分', '历史均分 Steve_01', '请查看历史成绩：Steve_01', 'MC ID Steve_01 的成绩多少？']) {
    assert.deepEqual(parse(text), { type: 'history', player: 'Steve_01' }, text);
  }
  for (const text of ['Steve_01', 'generate', 'import', 'undo', 'help', 'MCID', 'Steve_01和Alex的成绩', 'Steve_01*的成绩', 'VeryLongMinecraftId的成绩', 'Steve_01的成绩并导入建议']) unknown(text);
});

test('bounded untrusted inputs return static text, never input markup or executable output', () => {
  for (const text of [null, undefined, 4, {}, [], { toString() { throw Error('must not coerce'); } }, '生成建议'.repeat(601), '<script>导入建议</script>', '生成建议\0', '<img src=x onerror=alert(1)>']) unknown(text);
  const result = parse('导入建议<img src=x onerror=alert(1)>');
  assert.equal(JSON.stringify(result).includes('<'), false);
  assert.equal(JSON.stringify(result).includes('alert'), false);
  const source = '每队4人，不纳入待分配，生成分队建议';
  assert.deepEqual(parse(source), parse(source));
});
