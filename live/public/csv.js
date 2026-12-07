 
export function parsePlayerCSV(source) {
  if (typeof source !== 'string') throw new Error('CSV 内容必须是文本');
  const input = source.replace(/^\uFEFF/, '');
  const rows = []; let row = [], cell = '', quoted = false, closed = false;
  const pushCell = () => { row.push(cell); cell = ''; closed = false; };
  const pushRow = () => { pushCell(); if (row.some(x => x.trim())) rows.push(row); row = []; };
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quoted) {
      if (c === '"' && input[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else cell += c;
    } else if (c === '"') {
      if (cell || closed) throw new Error('CSV 引号格式错误');
      quoted = true;
    } else if (c === ',') pushCell();
    else if (c === '\n' || c === '\r') { if (c === '\r' && input[i + 1] === '\n') i++; pushRow(); }
    else { if (closed && c.trim()) throw new Error('CSV 引号后存在多余字符'); if (!closed) cell += c; }
  }
  if (quoted) throw new Error('CSV 引号未闭合');
  if (cell || row.length) pushRow();
  if (rows.length < 2) throw new Error('CSV 需要表头和至少一名玩家');
  const aliases = { '玩家名': 'name', '队伍': 'team', '积分': 'score', 'UUID': 'id', 'uuid': 'id', '直播链接': 'streamUrl', '头像': 'avatar' };
  const headers = rows.shift().map(h => aliases[h.trim()] || h.trim());
  const allowed = ['name', 'id', 'team', 'score', 'streamUrl', 'avatar'];
  if (!headers.includes('name')) throw new Error('CSV 缺少 name（玩家名）列');
  if (new Set(headers).size !== headers.length || headers.some(h => !allowed.includes(h))) throw new Error('CSV 列名重复或不支持，可用列：name,id,team,score,streamUrl,avatar');
  return rows.map((values, i) => {
    if (values.length !== headers.length) throw new Error(`CSV 第 ${i + 2} 行列数与表头不一致`);
    const player = {};
    headers.forEach((h, j) => {
      const value = values[j].trim();
      if (h === 'score') {
        if (value && !/^-?\d+(\.\d+)?$/.test(value)) throw new Error(`CSV 第 ${i + 2} 行积分不是数字`);
        if (value) player.score = Number(value);
      } else if (value || h === 'name' || h === 'team') player[h] = value;
    });
    return player;
  });
}
