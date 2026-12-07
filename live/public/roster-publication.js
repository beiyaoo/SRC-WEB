const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const batches = [1, 4, 8];

export function publicationPlan(data, selected, batchSize) {
  if (!batches.includes(batchSize)) throw Error('请选择一次公布 1、4 或 8 支队伍。');
  const eligible = data.teams.filter(team => team.ready && !team.published);
  const chosen = selected.size ? eligible.filter(team => selected.has(team.id)) : eligible.slice(0, batchSize);
  if (selected.size && (chosen.length !== selected.size || chosen.length !== batchSize)) throw Error(`请勾选恰好 ${batchSize} 支尚未公布且已准备好的队伍。`);
  if (chosen.length !== batchSize) throw Error(`当前可公布的队伍不足 ${batchSize} 支。`);
  return chosen;
}

async function request(url, options = {}) {
  const response = await fetch(url, {credentials:'same-origin', cache:'no-store', ...options, headers:{...(options.body ? {'Content-Type':'application/json'} : {}), ...options.headers}});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(data.error || data.message || '暂时无法读取分队公布状态，请重试。'), {status:response.status});
  return data;
}

export function mountRosterPublication(host, {url, isCurrent = () => true, hasChanges = () => false, confirmAction = (_title, message) => Promise.resolve(confirm(message)), onPublished = () => {}, onAccess = () => {}}) {
  let data = null, selected = new Set(), generation = 0, busy = false, confirming = false, blocked = false, disposed = false, pending;
  host.classList.add('roster-publication');
  const alive = () => !disposed && host.isConnected && isCurrent();
  const status = (message, error = false) => {
    const node = host.querySelector('[data-publication-message]');
    if (node) {node.textContent = message; node.classList.toggle('is-error', error); node.hidden = !message;}
  };
  const editable = () => !blocked && !hasChanges();
  function syncControls() {
    if (!data || !alive()) return;
    const locked = busy || confirming || !editable();
    host.querySelectorAll('[data-publication-team]').forEach(input => {
      const team = data.teams.find(item => item.id === input.value);
      input.checked = selected.has(input.value); input.disabled = locked || !team?.ready || team.published;
    });
    host.querySelector('[data-publication-refresh]').disabled = busy || confirming;
    host.querySelectorAll('[data-publication-batch]').forEach(button => {
      let valid = true; try {publicationPlan(data, selected, Number(button.dataset.publicationBatch));} catch {valid = false;}
      button.disabled = locked || !valid;
    });
    const hint = host.querySelector('[data-publication-selection]');
    hint.textContent = !editable() ? '有未保存的分队修改，请先保存，再公布。' : selected.size ? `已选 ${selected.size} 支队伍，点击相应数量的公布按钮。` : '可勾选指定队伍；不勾选时，按下方顺序公布下一批已准备好的队伍。';
    host.querySelector('[data-publication-clear]').disabled = locked || !selected.size;
  }
  function render() {
    const total = Number.isInteger(data.totalTeams) ? data.totalTeams : data.teams.length;
    const published = data.teams.filter(team => team.published).length;
    const ready = data.teams.filter(team => team.ready && !team.published).length;
    host.innerHTML = `<div class="roster-publication-heading"><div><span class="roster-publication-eyebrow">TEAM ANNOUNCEMENT</span><h3>公布分队</h3><p>邀请确认只确认参赛资格。队伍名单由管理员在这里分批公布，Live 与报名后台共用公布状态。</p></div><button type="button" class="button subtle" data-publication-refresh>刷新公布状态</button></div><div class="roster-publication-summary" aria-live="polite"><span><strong>${published}</strong> / ${total} 队已公布</span><span><strong>${ready}</strong> 队可公布</span></div><p class="roster-publication-note">每队成员齐备并确认参赛后可公布。尚未公布的分队不会在 Live 公开；发送邀请、接受邀请和发布赛事信息都不会代替这一步。</p><div class="roster-publication-grid">${data.teams.map(team => {
      const players = Array.isArray(team.players) ? team.players : [];
      const size = Number.isInteger(team.size) ? team.size : players.length;
      const expected = Number.isInteger(team.expectedSize) ? team.expectedSize : size;
      const label = team.published ? '已公布' : team.ready ? '待公布' : '尚未齐备';
      const time = team.publishedAt ? new Date(team.publishedAt).toLocaleString('zh-CN', {month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}) : '';
      return `<article class="roster-publication-team${team.published ? ' is-published' : ''}" data-publication-card="${escape(team.id)}"><label class="roster-publication-pick"><input type="checkbox" value="${escape(team.id)}" data-publication-team aria-label="选择公布 ${escape(team.name)}"><span><strong>${escape(team.name)}</strong><small>${size} / ${expected} 人 · ${label}</small></span><span class="roster-publication-state">${team.published ? '✓' : team.ready ? '待公布' : '待确认'}</span></label><p class="roster-publication-members">${players.length ? players.map(player => escape(player.name)).join(' · ') : '暂无已确认成员'}</p>${time ? `<small class="roster-publication-time">公布于 ${escape(time)}</small>` : ''}</article>`;
    }).join('')}</div><div class="roster-publication-actions"><div class="button-row">${batches.map(size => `<button type="button" class="button${size === 1 ? ' primary' : ' subtle'}" data-publication-batch="${size}">公布 ${size} 队</button>`).join('')}<button type="button" class="button subtle" data-publication-clear>清空选择</button></div><p data-publication-selection></p></div><p class="roster-publication-message" data-publication-message role="status" hidden></p>`;
    host.querySelectorAll('[data-publication-team]').forEach(input => input.addEventListener('change', () => {if (input.checked) selected.add(input.value); else selected.delete(input.value); syncControls();}));
    host.querySelector('[data-publication-clear]').onclick = () => {selected.clear(); syncControls();};
    host.querySelector('[data-publication-refresh]').onclick = () => void refresh();
    host.querySelectorAll('[data-publication-batch]').forEach(button => {button.onclick = () => void publish(Number(button.dataset.publicationBatch));});
    syncControls();
  }
  async function refresh({quiet = false} = {}) {
    if (!alive() || busy || confirming) return;
    const current = ++generation;
    pending?.abort(); pending = new AbortController();
    if (!quiet && !data) host.innerHTML = '<h3>公布分队</h3><p role="status">正在读取本届公布状态…</p>';
    try {
      const fresh = await request(url, {signal:AbortSignal.any([pending.signal, AbortSignal.timeout(15000)])});
      if (!alive() || current !== generation) return;
      const value = fresh.publication || fresh;
      if (!Array.isArray(value.teams) || typeof value.revision !== 'string') throw Error('分队公布状态格式不正确，请刷新后重试。');
      data = value; selected = new Set([...selected].filter(id => data.teams.some(team => team.id === id && team.ready && !team.published)));
      onAccess(true); render();
    } catch (error) {
      if (!alive() || current !== generation || error.name === 'AbortError') return;
      if ([401,403].includes(error.status)) {
        data = null; selected.clear(); onAccess(false);
        host.innerHTML = '<h3>公布分队</h3><p class="roster-publication-notice" role="status">请使用拥有管理员权限的 SRC 玩家账号登录后公布分队。后台独立密码不能用于公布。</p>';
      } else if (data) status(error.message, true);
      else {
        host.innerHTML = `<h3>公布分队</h3><p class="roster-publication-message is-error" role="alert">${escape(error.message)}</p><button type="button" class="button subtle" data-publication-retry>重新读取</button>`;
        host.querySelector('[data-publication-retry]').onclick = () => void refresh();
      }
    }
  }
  async function publish(batchSize) {
    if (!alive() || !data || busy || confirming) return;
    if (!editable()) {syncControls(); return;}
    let plan;
    try {plan = publicationPlan(data, selected, batchSize);} catch (error) {status(error.message, true); return;}
    const revision = data.revision, teamIds = plan.map(team => team.id);
    const count = plan.reduce((sum, team) => sum + (Number.isInteger(team.size) ? team.size : team.players?.length || 0), 0);
    confirming = true; syncControls();
    let accepted = false;
    try {accepted = await confirmAction(`公布 ${batchSize} 支队伍`, `即将公开：${plan.map(team => team.name).join('、')}，共 ${count} 位玩家。公布后观众可在 Live 看到这些队伍名单。确认公布？`);}
    catch {if (alive()) status('确认窗口暂时无法打开，请关闭其他窗口后重试。', true); return;}
    finally {confirming = false; if (alive()) syncControls();}
    if (!accepted || !alive()) return;
    if (!editable()) {syncControls(); status('分队有未保存的修改，请保存后重新选择公布。', true); return;}
    busy = true; generation++; pending?.abort(); pending = new AbortController(); syncControls(); status('正在公布所选队伍…');
    let message = '';
    try {
      await request(url, {method:'POST', body:JSON.stringify({revision,batchSize,teamIds}), signal:AbortSignal.any([pending.signal,AbortSignal.timeout(20000)])});
      if (!alive()) return;
      selected.clear(); message = `已公布 ${batchSize} 支队伍，共 ${count} 位玩家。`;
      onPublished({batchSize,teamIds});
    } catch (error) {
      if (!alive() || error.name === 'AbortError') return;
      if ([401,403].includes(error.status)) {
        data = null; selected.clear(); onAccess(false);
        host.innerHTML = '<h3>公布分队</h3><p class="roster-publication-notice" role="alert">登录已失效或当前账号没有管理员权限，请重新登录管理员玩家账号。</p>';
      } else {
        message = [409,410].includes(error.status) ? `${error.message}。已重新读取状态，请核对后再次选择。` : `${error.message}。请刷新公布状态，核实结果后再操作。`;
      }
    } finally {
      busy = false;
      if (alive() && data) {await refresh({quiet:true}); if (message) status(message, !message.startsWith('已公布'));}
    }
  }
  const onFocus = () => {if (document.visibilityState === 'visible') void refresh({quiet:true});};
  const timer = setInterval(() => {if (!host.isConnected) controller.destroy(); else if (document.visibilityState === 'visible') void refresh({quiet:true});},15000);
  window.addEventListener('focus',onFocus);
  window.addEventListener('src-account-change',onFocus);
  const controller = {
    refresh,
    setBlocked(value) {blocked = !!value; syncControls();},
    destroy() {if (disposed) return; disposed = true; generation++; pending?.abort(); data = null; selected.clear(); clearInterval(timer); window.removeEventListener('focus',onFocus); window.removeEventListener('src-account-change',onFocus); host.replaceChildren();},
  };
  void refresh();
  return controller;
}
