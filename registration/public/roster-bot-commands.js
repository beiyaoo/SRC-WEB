const MAX_COMMAND_LENGTH = 600;
const UNKNOWN = '暂时没理解这句话。可以问“历史均分”“谁互选了”“各队实力”，或说“每队4人，帮我平衡一下”。';
const CAPACITY_ERROR = '请只填写一个明确的每队人数，范围为 1 至 64 人，例如“每队4人”。';
const SCOPE_ERROR = '请明确选择是否纳入待分配玩家，一次只设置一个范围。';
const unsupported = error => ({ type: 'unknown', error });
const compact = text => text.replace(/[\s，,。；;！？!?、：:]/gu, '');
const historyTopic = '(?:历史个人均分|历史个人分|历史均分|历史成绩|成绩)';
const requestPrefix = '(?:(?:请问|请|麻烦你|麻烦|帮我|帮忙|查询|查看|查一下|查|看一下|看看|看)\\s*)*';
const playerBeforeHistory = new RegExp(`^${requestPrefix}(?:(?:玩家|MC\\s*ID)\\s*[:：]?\\s*)?([A-Za-z0-9_]{3,16})\\s*的?\\s*${historyTopic}(?:\\s*(?:是多少|多少|怎么样))?[？?。.!！]*$`, 'i');
const playerAfterHistory = new RegExp(`^${requestPrefix}${historyTopic}\\s*(?:[:：]|(?:玩家|MC\\s*ID)\\s*[:：]?)?\\s*([A-Za-z0-9_]{3,16})[？?。.!！]*$`, 'i');

function capacityNumber(text) {
  if (/^[1-9]\d?$/.test(text)) {
    const value = Number(text);
    return value <= 64 ? value : null;
  }
  const digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  if (text === '两') return 2;
  for (let value = 1; value <= 64; value++) {
    const tens = Math.floor(value / 10), ones = value % 10;
    const chinese = tens ? `${tens === 1 ? '' : digits[tens]}十${ones ? digits[ones] : ''}` : digits[ones];
    if (text === chinese) return value;
  }
  return null;
}

function stripRequest(text) {
  // Only request/connective words are discarded. Negation and unrecognized
  // operations must remain, so that the complete command fails the whitelist.
  return compact(text)
    .replace(/^(?:(?:请问|请|麻烦你|麻烦|帮我|帮忙|给我|可以|能不能|能否|并且|同时|然后|以及|并|和|按|以))+/u, '')
    .replace(/(?:好吗|好不好|可以吗|吗|吧|呢)$/u, '');
}

/**
 * Interpret a small, local command vocabulary. This function only describes an
 * intent: callers validate the active preview before importing and handle all
 * draft changes themselves. It never reads data, runs code, or performs I/O.
 */
export function parseRosterBotCommand(input) {
  if (typeof input !== 'string') return unsupported(UNKNOWN);
  if (input.length > MAX_COMMAND_LENGTH) return unsupported('请把指令缩短到 600 字以内。');
  const text = input.trim();
  if (!text) return { type: 'help' };
  if (/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) return unsupported(UNKNOWN);

  // An MC ID is data, never an instruction. Only explicitly scoped historical
  // queries can carry an ID; it is returned intact for exact matching by the UI.
  if (/^[A-Za-z0-9_]{1,16}$/.test(text)) return unsupported('请说明要查询的内容，例如“Steve 的历史均分”。');
  const playerMatch = text.match(playerBeforeHistory) || text.match(playerAfterHistory);
  if (playerMatch) return { type: 'history', player: playerMatch[1] };

  if (/保存|确认|发布|发送|发(?:邮件|邀请)|邮件|密码|账号|删除|清空|踢出|移除|换队|转队|移动/u.test(text)) {
    return unsupported('我只提供分队参考、建议预览、导入草稿与撤销导入；保存、确认名单、邀请邮件和账号操作请使用原有管理功能。');
  }

  let remaining = text;
  const settings = {};
  const capacityMarkers = [...text.matchAll(/每队|一队|每组/gu)];
  if (capacityMarkers.length) {
    if (capacityMarkers.length !== 1) return unsupported(CAPACITY_ERROR);
    const capacity = /(?:按\s*)?(?:每队|一队|每组)\s*(?:(?:最多|至多|人数(?:为|是)?|(?:设置|设|调整|改)(?:为|成)?|为|是|[:：])\s*)?([^\s人，,。；;！？!?、]{1,40})\s*人/u;
    const match = remaining.match(capacity);
    const value = match ? capacityNumber(match[1]) : null;
    if (value === null) return unsupported(CAPACITY_ERROR);
    settings.teamSize = value;
    remaining = remaining.replace(capacity, ' ');
  }

  const pending = /(?:(?:暂(?:时)?)?(?:不(?:要|再)?(?:纳入|考虑|包含|包括|加入)|(?:不要|别)(?:再)?(?:纳入|考虑|包含|包括|加入)|排除)|纳入|考虑|包含|包括|加入)\s*(?:当前|所有|全部)?\s*(?:待分配|未分配)(?:玩家|成员|人员)?/gu;
  const scopeMatches = [...remaining.matchAll(pending)];
  if (scopeMatches.length > 1) return unsupported(SCOPE_ERROR);
  if (scopeMatches.length) {
    settings.includePending = !/^(?:暂(?:时)?)?(?:不|别|排除)/u.test(scopeMatches[0][0]);
    remaining = remaining.replace(pending, ' ');
  }
  // A scope or capacity mention that did not match a complete setting cannot be
  // ignored while another part of the text triggers an action.
  if (/待分配|未分配|每队|一队|每组/u.test(remaining)) return unsupported(SCOPE_ERROR);

  const command = stripRequest(remaining);
  const hasSettings = Object.keys(settings).length > 0;
  if (hasSettings && /^(?:设置|调整|改为|使用|采用)?(?:人数|范围|容量)?$/u.test(command)) {
    return { type: 'settings', ...settings };
  }

  const generate = /^(?:平衡(?:一下|队伍|分队|一下队伍)?|生成并预览|(?:重新)?生成(?:一个|一份)?(?:平衡)?(?:分队|组队)?(?:建议|方案)(?:并预览)?|重新(?:分队|组队)|再(?:给|来)(?:一)?(?:个|份)(?:分队)?方案|预览(?:分队)?建议)$/u;
  if (generate.test(command)) return { type: 'generate', ...settings };

  // Other commands accept no settings: importing must use the exact currently
  // validated preview, rather than silently changing its capacity or scope.
  if (hasSettings) return unsupported('人数与范围可单独设置，或和“生成分队建议”一起说；查询、导入和撤销请分开操作。');
  if (/^(?:帮助|使用帮助|使用说明|怎么用|你能做什么|能做什么|支持哪些指令|指令)$/u.test(command)) return { type: 'help' };
  if (/^(?:(?:查询|查看|查一下|查|看一下|看看|看|显示)?(?:历史个人均分|历史个人分|历史均分|历史成绩|成绩)(?:怎么样|是多少|多少)?|谁有历史成绩|哪些人有历史均分)$/u.test(command)) return { type: 'history' };
  if (/^(?:(?:查询|查看|看一下|看看|看|显示)?(?:谁互选了(?:队友)?|谁和谁互选|(?:严格)?互选(?:队友|组)?|必须组队(?:的玩家)?|必须同队(?:的玩家)?|队友意愿|组队意愿)|(?:谁|哪些人|哪些玩家)必须(?:组队|同队))$/u.test(command)) return { type: 'mutual' };
  if (/^(?:(?:查询|查看|看一下|看看|看|显示)?(?:目前队伍|当前队伍(?:情况)?|现在分得怎么样|各队实力|队伍实力|当前分队(?:情况)?|各队情况|队伍情况|各队人数|队伍人数))$/u.test(command)) return { type: 'teams' };
  if (/^(?:导入(?:当前)?(?:分队)?建议(?:到(?:分队)?草稿)?|导入(?:当前)?方案|导入到(?:分队)?草稿|采用(?:这个|当前|这份)方案|应用(?:这个|当前|这份)?方案)$/u.test(command)) return { type: 'import' };
  if (/^(?:撤销|撤回导入|撤销(?:上次|建议)?导入(?:建议)?|撤销分队建议导入)$/u.test(command)) return { type: 'undo' };
  return unsupported(UNKNOWN);
}
