import {gameById} from './catalog.js';
import {scoresHidden} from './score-privacy.js';

const validScore = value => Number.isSafeInteger(value) && value >= 0;
export function editableSubRoundGames(detail) {
  return (detail?.event?.tournament?.rounds || []).flatMap(round => {
    if (!round || !(round.complete || round.completedAt) || scoresHidden(round) || round.scoresHidden || typeof round.gameId !== 'string' || !round.gameId) return [];
    const entries = Object.entries(round.teamScores || {});
    if (!entries.length || entries.length > 8 || entries.some(([name, value]) => !name.trim() || !validScore(value?.score))) return [];
    return [{gameId: round.gameId, number: round.number, name: gameById(round.gameId, detail.event.tournament)?.name || round.gameId,
      teams: entries.map(([name, value]) => ({name, score: value.score})), subRounds: Array.isArray(round.subRounds) ? round.subRounds : []}];
  });
}

export function analyzeSubRoundGrid(game, rows) {
  const totals = game.teams.map(() => 0), errors = [], result = [];
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 32) return {totals, errors: ['小回合数量需为 1–32 行。'], subRounds: [], matches: false};
  rows.forEach((row, index) => {
    const teamScores = [];
    if (!Array.isArray(row) || row.length !== game.teams.length) {errors.push(`第 ${index + 1} 小回合的队伍列不完整。`);return;}
    game.teams.forEach((team, column) => {
      const raw = String(row[column] ?? '').trim();
      if (!/^\d+$/.test(raw) || !validScore(Number(raw))) {errors.push(`第 ${index + 1} 小回合 · ${team.name}：请填写非负整数，零分须填 0。`);return;}
      const value = Number(raw);
      if (!Number.isSafeInteger(totals[column] + value)) {errors.push(`${team.name} 的累计分超出有效范围。`);return;}
      totals[column] += value; teamScores.push([team.name, value]);
    });
    result.push({number: index + 1, teamScores: Object.fromEntries(teamScores)});
  });
  const matches = !errors.length && game.teams.every((team, index) => totals[index] === team.score);
  return {totals, errors, subRounds: result, matches};
}

const signature = game => JSON.stringify({teams: [...game.teams].sort((a, b) => a.name.localeCompare(b.name)), subRounds: game.subRounds});
const initialRows = game => game.subRounds.length ? [...game.subRounds].sort((a, b) => a.number - b.number).map(row => game.teams.map(team => validScore(row.teamScores?.[team.name]) ? String(row.teamScores[team.name]) : ''))
  : Array.from({length: 2}, () => game.teams.map(() => ''));

export function setupSubRoundEditor({host, admin, busy, loadEvents, toast, confirmAction, isCurrent}) {
  let state, generation = 0;
  const create = (tag, className, content) => {
    const node = document.createElement(tag); if (className) node.className = className; if (content !== undefined) node.textContent = content; return node;
  };
  function destroy() {generation++;state?.panel.remove();state = null;}
  function current() {return !!state && state.panel.isConnected && isCurrent(state.eventId);}
  function game() {return state?.games.find(item => item.gameId === state.selected);}
  function draft() {
    const selected = game();
    if (!state.drafts.has(selected.gameId)) state.drafts.set(selected.gameId, {rows: initialRows(selected), baseline: signature(selected), dirty: false, stale: false});
    return state.drafts.get(selected.gameId);
  }
  function update() {
    if (!current() || !game()) return;
    const selected = game(), value = draft(), check = analyzeSubRoundGrid(selected, value.rows);
    state.feedback.hidden = !state.feedback.textContent;
    state.panel.querySelectorAll('input,select,button').forEach(node => {node.disabled = state.pending;});
    state.save.disabled = state.pending || value.stale || !check.matches;
    state.clear.disabled = state.pending || !selected.subRounds.length;
    state.add.disabled = state.pending || value.rows.length >= 32;
    state.body.querySelectorAll('[data-remove-row]').forEach(node => {node.disabled = state.pending || value.rows.length <= 1;});
    selected.teams.forEach((team, index) => {
      state.sumCells[index].textContent = String(check.totals[index]);
      state.checkCells[index].textContent = check.errors.length ? '待填完整' : check.totals[index] === team.score ? '一致' : `相差 ${check.totals[index] - team.score}`;
      state.checkCells[index].style.color = !check.errors.length && check.totals[index] === team.score ? 'var(--green)' : 'var(--muted)';
    });
    state.validation.textContent = value.stale ? '本游戏的权威成绩或已保存明细已变化。当前输入已保留，请重新载入并核对后再保存。'
      : check.errors[0] || (check.matches ? '逐队合计均与本游戏完整分一致，可以保存。' : '逐队小回合合计必须等于本游戏完整分，当前不能保存。');
  }
  function drawRows() {
    const selected = game(), value = draft();
    state.body.replaceChildren(...value.rows.map((row, index) => {
      const tr = create('tr'), number = create('th', '', `第 ${index + 1} 小回合`); number.scope = 'row'; tr.append(number);
      selected.teams.forEach((team, column) => {
        const td = create('td'), input = create('input'); input.type = 'number'; input.min = '0'; input.max = String(team.score); input.step = '1'; input.required = true;
        input.inputMode = 'numeric'; input.value = row[column]; input.placeholder = '填写真实分数'; input.style.width = '100%'; input.style.minWidth = '90px';
        input.setAttribute('aria-label', `第 ${index + 1} 小回合 ${team.name} 的增量分`);
        input.addEventListener('input', () => {row[column] = input.value;value.dirty = true;state.feedback.textContent = '';update();});
        td.append(input); tr.append(td);
      });
      const td = create('td'), remove = create('button', 'button', '删除此行'); remove.type = 'button'; remove.dataset.removeRow = String(index);
      remove.addEventListener('click', () => {if (state.pending || value.rows.length <= 1) return;value.rows.splice(index, 1);value.dirty = true;drawRows();});
      td.append(remove);tr.append(td);return tr;
    }));
    update();
  }
  function drawGame() {
    const selected = game(); if (!selected) return;
    state.select.value = selected.gameId; state.table.replaceChildren();
    const head = create('thead'), headers = create('tr'); headers.append(create('th', '', '小回合'));
    selected.teams.forEach(team => headers.append(create('th', '', team.name))); headers.append(create('th', '', '操作')); head.append(headers);
    state.body = create('tbody'); const foot = create('tfoot'); state.sumCells = [];state.checkCells = [];
    for (const [label, type] of [['录入合计', 'sum'], ['本游戏完整分', 'authoritative'], ['逐队核对', 'check']]) {
      const row = create('tr'), title = create('th', '', label);title.scope = 'row';row.append(title);
      selected.teams.forEach(team => {const cell = create('td', '', type === 'authoritative' ? String(team.score) : '');if(type === 'sum') state.sumCells.push(cell);if(type === 'check') state.checkCells.push(cell);row.append(cell);});
      row.append(create('td'));foot.append(row);
    }
    state.table.append(head, state.body, foot);state.feedback.textContent = '';drawRows();
  }
  async function operate(button, action) {
    if (!current() || state.pending) return;
    const ownState = state, token = generation;
    await busy(button, async () => {
      ownState.pending = true;update();
      try {await action(() => state === ownState && token === generation && current());}
      catch (error) {if(state === ownState && current()) ownState.feedback.textContent = error.message;throw error;}
      finally {ownState.pending = false;if(state === ownState)update();}
    });
    if (state === ownState) update();
  }
  async function persist(clear, stillCurrent) {
    const selected = game(), value = draft(), eventId = state.eventId;
    if (clear && !await confirmAction('清除小回合明细', `确认清除“${selected.name}”已保存的小回合明细？本游戏完整分和赛事总分保持不变。`)) return;
    if (!stillCurrent()) return;
    // MC heartbeats can advance the event version while the administrator types.
    // Re-read only the detail, without rebuilding the form; never overwrite an
    // externally changed authoritative score or another administrator's detail.
    const fresh = await admin(`/events/${encodeURIComponent(eventId)}`);
    if (!stillCurrent()) return;
    const latest = editableSubRoundGames(fresh).find(item => item.gameId === selected.gameId);
    if (!latest || signature(latest) !== value.baseline) {value.stale = true;throw Error('本游戏成绩或已保存明细已更新，输入已保留。请重新载入并核对后再保存。');}
    const check = analyzeSubRoundGrid(latest, value.rows);
    if (!clear && (!check.matches || check.errors.length)) throw Error(check.errors[0] || '各队小回合合计必须等于本游戏完整分。');
    if (!Number.isSafeInteger(fresh.version) || fresh.version < 0) throw Error('未能读取赛事当前版本，请刷新后重试。');
    const result = await admin(`/events/${encodeURIComponent(eventId)}/sub-rounds`, {method: 'PUT', body: JSON.stringify({gameId: selected.gameId, version: fresh.version, subRounds: clear ? [] : check.subRounds})});
    if (!stillCurrent()) return;
    if (result.ok !== true || !Number.isSafeInteger(result.version)) throw Error('未能确认保存结果，请核对后刷新。');
    value.dirty = false;
    toast(clear ? '已清除本游戏小回合明细，完整分保持不变' : '小回合明细已保存，逐队累计已核对');
    await loadEvents(eventId);
  }
  function mount(detail, games) {
    const panel = create('details', 'control-box section-space');panel.id = 'subRoundEditor';
    const summary = create('summary', '', '小回合队伍分明细');summary.style.cursor = 'pointer';summary.style.fontWeight = '700';
    const note = create('p', 'inline-note', '按真实小回合填写各队增量分（已乘本游戏倍率）。零分必须填写 0，不能留空；逐队合计需等于本游戏权威完整分。此处只补充折线明细，不改完整分或赛事总分。');
    const label = create('label', 'field', '选择已结算游戏'), select = create('select');select.setAttribute('aria-label', '选择录入小回合明细的游戏');label.append(select);
    const form = create('form', 'section-space');form.noValidate = true;
    const wrap = create('div', 'table-wrap'), table = create('table');wrap.append(table);
    const validation = create('p', 'inline-note');validation.setAttribute('role', 'status');
    const feedback = create('p', 'notice error');feedback.hidden = true;feedback.setAttribute('role', 'status');
    const actions = create('div', 'button-row'), add = create('button', 'button', '添加小回合'), reload = create('button', 'button', '重新载入已保存明细');add.type = reload.type = 'button';
    const save = create('button', 'button primary', '保存小回合明细'), clear = create('button', 'button danger', '清除已保存明细');save.type = 'submit';clear.type = 'button';
    actions.append(add,reload,save,clear);form.append(wrap,validation,actions,feedback);panel.append(summary,note,label,form);host.append(panel);
    state = {eventId: detail.event.id, detail, games, selected: games[0].gameId, drafts: new Map(), pending: false, panel, select, table, validation, feedback, add, reload, save, clear};
    select.addEventListener('change', () => {if(state.pending)return;state.selected = select.value;drawGame();});
    add.addEventListener('click', () => {const value = draft();if(state.pending || value.rows.length >= 32)return;value.rows.push(game().teams.map(() => ''));value.dirty = true;drawRows();});
    reload.addEventListener('click', () => void operate(reload, async stillCurrent => {
      const chosen = game().gameId;
      if (draft().dirty && !await confirmAction('重新载入小回合明细', '当前未保存输入将被已保存明细替换，确定继续？')) return;
      if(!stillCurrent())return;
      const fresh = await admin(`/events/${encodeURIComponent(state.eventId)}`);if(!stillCurrent())return;
      const games = editableSubRoundGames(fresh);if(!games.some(item=>item.gameId===chosen))throw Error('该游戏已不符合录入条件，请刷新赛事核对。');
      state.drafts.delete(chosen);render(fresh);
    }));
    form.addEventListener('submit', event => {event.preventDefault();void operate(save, stillCurrent => persist(false, stillCurrent));});
    clear.addEventListener('click', () => void operate(clear, stillCurrent => persist(true, stillCurrent)));
  }
  function render(detail) {
    const games = editableSubRoundGames(detail);
    if (!detail?.event?.id || !games.length) {destroy();return;}
    if (!state || state.eventId !== detail.event.id) {destroy();mount(detail,games);}
    else {state.detail = detail;state.games = games;}
    const previous = state.selected;
    if (!games.some(item => item.gameId === state.selected)) state.selected = games[0].gameId;
    for (const selected of games) {
      const cached = state.drafts.get(selected.gameId);
      if (cached && cached.baseline !== signature(selected)) {
        if(cached.dirty)cached.stale = true;else state.drafts.delete(selected.gameId);
      }
    }
    const choices = games.map(item => `${item.gameId}\0${item.name}\0${item.number}`).join('\n');
    if (state.choices !== choices) {state.select.replaceChildren(...games.map(item => {const option = create('option','',`第 ${item.number || '—'} 局 · ${item.name}`);option.value=item.gameId;return option;}));state.choices = choices;}
    if (!state.body || previous !== state.selected || !state.drafts.has(state.selected)) drawGame();else update();
  }
  return {render,destroy};
}
