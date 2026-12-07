import { esc, fmt, color } from './common.js';
import { scoreHistory, scoreHistoryChart } from './score-history.js';

const displayScore = value => value === null ? '未记录' : fmt(value);

// SVG keeps the chart local and follows the site's theme without a chart CDN.
export class ScoreHistoryView {
  constructor(host, onSelect, onPlayers) {
    this.host = host;
    this.onSelect = onSelect;
    this.onPlayers = onPlayers;
    this.focusedTeam = null;
    this.subRound = null;
    host.addEventListener('change', event => {
      if (event.target.id === 'historyGameSelect') this.onSelect(event.target.value || null);
      if (event.target.id === 'historySubRoundSelect') this.selectSubRound(event.target.value);
    });
    host.addEventListener('click', event => {
      if (event.target.closest('#historyPlayersBtn')) { this.onPlayers?.(); return; }
      const legend = event.target.closest('[data-history-team]');
      if (legend) {
        const name = legend.dataset.historyTeam;
        this.focusedTeam = this.focusedTeam === name ? null : name;
        this.draw();
        this.host.querySelectorAll('[data-history-team]').forEach(button => { if (button.dataset.historyTeam === name) button.focus({ preventScroll: true }); });
      }
      const point = event.target.closest('[data-history-game]');
      if (point) this.onSelect(point.dataset.historyGame);
      const subRound = event.target.closest('[data-history-sub-round]');
      if (subRound) this.selectSubRound(subRound.dataset.historySubRound);
    });
  }
  update(event, players, selectedGame) {
    const model = scoreHistory(event, players);
    this.host.hidden = !model.visible;
    if (!model.visible) {
      this.host.replaceChildren(); this.model = null; this.focusedTeam = null; this.selectedGame = null; this.subRound = null;
      return;
    }
    if (this.eventId !== event.id) {
      this.focusedTeam = null;
      this.subRound = null;
      this.eventId = event.id;
    }
    if (!model.teams.some(team => team.name === this.focusedTeam)) this.focusedTeam = null;
    this.model = model;
    const game = model.games.find(item => item.id === selectedGame);
    if (this.selectedGame !== game?.id || !game?.subRounds.some(round => round.number === this.subRound)) this.subRound = null;
    this.selectedGame = game?.id;
    this.draw();
  }
  selectSubRound(value) {
    const game = this.model?.games.find(item => item.id === this.selectedGame);
    this.subRound = game?.subRounds.find(round => round.number === Number(value))?.number ?? null;
    this.draw(true);
  }
  draw(revealSelection = false) {
    const { games } = this.model;
    const { game, hasSubRounds, points, teams } = scoreHistoryChart(this.model, this.selectedGame);
    const selected = hasSubRounds ? points.findIndex(point => point.number === this.subRound)
      : points.findIndex(point => point.gameId === game?.id);
    const focusedId = ['historyGameSelect', 'historySubRoundSelect'].find(id => document.activeElement === this.host.querySelector('#' + id));
    const drawingOrder = [...teams].sort((a, b) => Number(a.name === this.focusedTeam) - Number(b.name === this.focusedTeam));
    const gameOptions = games.map(entry => `<option value="${esc(entry.id)}" ${entry === game ? 'selected' : ''}>第 ${entry.number} 局 · ${esc(entry.name)} · ×${esc(entry.multiplier)}</option>`).join('');
    const subRoundFilter = hasSubRounds ? `<label class="history-game-field">定位小回合
      <select id="historySubRoundSelect"><option value="">全部小回合</option>${points.map(point => `<option value="${point.number}" ${point.number === this.subRound ? 'selected' : ''}>${point.label}</option>`).join('')}</select>
      </label>` : '';
    const filters = games.length ? `<div class="history-filters">
      <label class="history-game-field">选择游戏<select id="historyGameSelect"><option value="">全部游戏</option>${gameOptions}</select></label>
      ${subRoundFilter}</div>` : '';
    const header = `<div class="history-heading"><div><span class="eyebrow">MATCH RECAP</span>
      <h2 id="scoreHistoryTitle">${hasSubRounds ? '本游戏队伍累计积分' : '全场队伍累计积分'}</h2>
      <p>${hasSubRounds ? `${esc(game.name)}从零开始，按小回合累加队伍得分。` : '按比赛顺序累计各游戏的队伍结算分。'}所有队伍积分均已含倍率。</p>
      </div>${filters}</div>`;
    if (!games.length) {
      this.host.innerHTML = header + '<div class="history-empty">本届没有逐游戏成绩记录，暂时无法绘制折线图；已保存的总积分仍可在上方查看。</div>';
      return;
    }
    const width = Math.max(660, points.length * 92 + 100), height = 320;
    const left = 64, right = width - 30, top = 24, bottom = 262;
    const max = Math.max(1, ...teams.flatMap(team => team.values.filter(Number.isFinite)));
    const stepBase = 10 ** Math.floor(Math.log10(max / 4));
    const step = Math.max(1, Math.ceil(max / 4 / stepBase) * stepBase);
    const ceiling = step * 4;
    const x = index => left + (index + 1) * (right - left) / points.length;
    const y = value => bottom - value / ceiling * (bottom - top);
    const grid = Array.from({ length: 5 }, (_, index) => {
      const value = step * index;
      return `<line class="history-gridline" x1="${left}" y1="${y(value)}" x2="${right}" y2="${y(value)}"/><text class="history-axis-label" x="${left - 12}" y="${y(value) + 4}" text-anchor="end">${fmt(value)}</text>`;
    }).join('');
    const pointAttribute = point => point.gameId ? `data-history-game="${esc(point.gameId)}"` : point.number ? `data-history-sub-round="${point.number}"` : '';
    const columns = `<text class="history-axis-label" x="${left}" y="${bottom + 22}" text-anchor="middle">起点</text>` + points.map((point, index) => {
      const start = (x(index - 1) + x(index)) / 2;
      const end = index === points.length - 1 ? right + 23 : (x(index) + x(index + 1)) / 2;
      const shortName = point.name?.length > 7 ? point.name.slice(0, 7) + '…' : point.name;
      return `<g ${pointAttribute(point)} class="history-game-column${index === selected ? ' selected' : ''}"><title>${esc([point.label, point.name].filter(Boolean).join(' · '))}</title><rect x="${start}" y="${top}" width="${end - start}" height="${bottom - top + 42}"/><text class="history-axis-label" x="${x(index)}" y="${bottom + 22}" text-anchor="middle">${esc(point.label)}</text>${shortName ? `<text class="history-axis-label history-game-name" x="${x(index)}" y="${bottom + 41}" text-anchor="middle">${esc(shortName)}</text>` : ''}</g>`;
    }).join('');
    const lines = drawingOrder.map(team => {
      const path = team.values.some(Number.isFinite) ? `M${left},${bottom} ` + team.values.map((value, index) => Number.isFinite(value) ? `L${x(index)},${y(value)}` : '').join(' ') : '';
      const stroke = color(team.name);
      const emphasis = this.focusedTeam ? team.name === this.focusedTeam ? ' is-focused' : ' is-muted' : '';
      return `<g class="history-series${emphasis}" data-series="${esc(team.name)}" style="--series:${stroke}"><path d="${path}"/>${team.values.map((value, index) => Number.isFinite(value) ? `<circle ${pointAttribute(points[index])} cx="${x(index)}" cy="${y(value)}" r="${selected === index ? 5.5 : 4}"><title>${esc(team.name)} · ${esc(points[index].name || points[index].label)} · 累计 ${fmt(value)} 分 · 本次 +${fmt(team.increments[index])}</title></circle>` : '').join('')}</g>`;
    }).join('');
    const legend = teams.map(team => `<button type="button" class="history-legend-item${this.focusedTeam ? team.name === this.focusedTeam ? ' is-focused' : ' is-muted' : ''}" data-history-team="${esc(team.name)}" aria-label="${esc(team.name)}：${this.focusedTeam === team.name ? '取消突出显示' : '突出显示折线'}" aria-pressed="${this.focusedTeam === team.name}" style="--series:${color(team.name)}"><span class="history-swatch" aria-hidden="true"></span><span>${esc(team.name)}</span>${selected >= 0 ? `<b title="截至该点的累计积分">${displayScore(team.values[selected])}</b>` : ''}</button>`).join('');
    const table = `<details class="history-table"><summary>查看累计与本次得分</summary><div class="history-table-scroll" tabindex="0" role="region" aria-label="队伍得分明细"><table><caption>上方为累计积分，下方为本次所得，均含倍率。</caption><thead><tr><th scope="col">队伍</th>${points.map(point => `<th scope="col">${esc(point.label)}${point.name ? `<small>${esc(point.name)}</small>` : ''}</th>`).join('')}</tr></thead><tbody>${teams.map(team => `<tr><th scope="row">${esc(team.name)}</th>${team.values.map((value, index) => `<td>${displayScore(value)}<small>${team.increments[index] === null ? '本次未记录' : `+${fmt(team.increments[index])}`}</small></td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
    const sameScope = this.drawnEvent === this.eventId && this.drawnHasSubRounds === hasSubRounds
      && (!hasSubRounds || this.drawnGame === this.selectedGame);
    const scrollLeft = sameScope ? this.host.querySelector('.history-plot-scroll')?.scrollLeft || 0 : 0;
    revealSelection ||= this.drawnGame !== this.selectedGame || !sameScope;
    this.drawnGame = this.selectedGame;
    this.drawnEvent = this.eventId;
    this.drawnHasSubRounds = hasSubRounds;
    const detailsOpen = this.host.querySelector('details')?.open;
    const missing = teams.some(team => team.values.some(value => value === null));
    const noBreakdown = game && !hasSubRounds ? '<p class="history-hint history-breakdown-note">本游戏暂无可用的小回合明细，继续显示逐游戏累计折线。</p>' : '';
    const selection = game ? `<div class="history-selection"><p role="status">${selected >= 0 ? `已定位${esc(points[selected].label)}，队伍标签显示截至该点的累计积分。` : '可点击队伍名称突出对应折线。'}</p><button type="button" class="button" id="historyPlayersBtn">查看本游戏个人原始分 ↗</button></div>` : '';
    this.host.innerHTML = header + `${noBreakdown}<div class="history-legend" aria-label="选择要突出显示的队伍">${legend}</div><div class="history-plot-scroll" tabindex="0" role="region" aria-label="累计积分折线图，可横向滚动"><svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" style="min-width:${width}px" role="img" aria-labelledby="scoreHistoryTitle historyChartDescription"><desc id="historyChartDescription">横轴为${hasSubRounds ? '本游戏的小回合' : '各游戏'}，纵轴为队伍累计积分。决赛比分单独展示。</desc>${grid}${columns}${lines}</svg></div>${missing ? '<p class="history-hint">缺少成绩时，从该处起不显示无法确认的累计积分。下方明细仍可查看有记录的本次得分。</p>' : ''}${selection}${table}`;
    const plot = this.host.querySelector('.history-plot-scroll');
    plot.scrollLeft = scrollLeft;
    if (revealSelection && selected >= 0) {
      const box = plot.querySelector('.history-game-column.selected').getBoundingClientRect();
      const view = plot.getBoundingClientRect();
      if (box.left < view.left || box.right > view.right) plot.scrollLeft += (box.left + box.right - view.left - view.right) / 2;
    }
    this.host.querySelector('details').open = !!detailsOpen;
    if (focusedId) this.host.querySelector('#' + focusedId)?.focus({ preventScroll: true });
  }
}
