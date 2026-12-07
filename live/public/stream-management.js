import { bilibiliRoom } from './bilibili.js';
import { catalogGames } from './catalog.js';

export function setupStreamManagement({ admin, isCurrent, openSettings }) {
  const host = document.getElementById('streamsTab');
  const search = document.getElementById('streamManagementSearch');
  const refresh = document.getElementById('refreshStreamManagement');
  const body = document.getElementById('streamManagementRows');
  const message = document.getElementById('streamManagementMessage');
  const error = document.getElementById('streamManagementError');
  const summary = document.getElementById('streamManagementSummary');
  const official = document.getElementById('streamManagementOfficial');
  const gameForm = document.getElementById('streamGamesForm');
  const gameFieldset = document.getElementById('streamGamesFieldset');
  const gameOptions = document.getElementById('streamBlockedGameOptions');
  const gameMessage = document.getElementById('streamGamesMessage');
  const gameError = document.getElementById('streamGamesError');
  const gameSave = document.getElementById('saveStreamGames');
  let event = null, active = false, generation = 0, loading = false, loaded = false;
  let rows = [], saving = null, controller;
  let games = [], blockedGameIds = new Set(), draftBlockedGameIds = new Set(), gamesInitialized = false, gameSaving = false, gameOptionsKey = '';
  const notices = new Map();

  const alive = (token, id) => token === generation && event?.id === id && isCurrent(id);
  const path = id => '/events/' + encodeURIComponent(id) + '/streams';
  function validate(value, id) {
    if (value?.eventId !== id || !Array.isArray(value.players)) throw Error('直播管理数据无效，请刷新重试。');
    return value;
  }
  function showOfficial(url) {
    official.replaceChildren();
    const room = bilibiliRoom(url);
    if (!room) { official.textContent = '尚未配置官方视角'; return; }
    const link = document.createElement('a');
    link.href = room.streamUrl; link.target = '_blank'; link.rel = 'noopener noreferrer';
    link.textContent = room.streamUrl + ' ↗'; official.append(link);
  }
  const gameDirty = () => blockedGameIds.size !== draftBlockedGameIds.size || [...blockedGameIds].some(id => !draftBlockedGameIds.has(id));
  function apply(value, resetGameDraft = false) {
    const preserveGameDraft = gamesInitialized && gameDirty() && !resetGameDraft;
    rows = value.players.map(player => ({ ...player, eventVisible: player.eventVisible === true, futureVisible: player.futureVisible === true }));
    showOfficial(value.officialStreamUrl);
    const receivedGames = Array.isArray(value.games) ? value.games : gamesInitialized ? games : catalogGames(event?.tournament);
    const seen = new Set();
    games = receivedGames.flatMap(game => {
      if (typeof game?.id !== 'string' || !game.id || seen.has(game.id)) return [];
      seen.add(game.id); return [{ id: game.id, name: typeof game.name === 'string' && game.name ? game.name : game.id }];
    });
    if (Array.isArray(value.blockedGameIds)) blockedGameIds = new Set(value.blockedGameIds.filter(id => typeof id === 'string' && id));
    else if (!gamesInitialized) blockedGameIds = new Set(['cave-quest']);
    if (!preserveGameDraft) draftBlockedGameIds = new Set(blockedGameIds);
    for (const id of new Set([...blockedGameIds, ...draftBlockedGameIds])) if (!seen.has(id)) { games.push({ id, name: `${id}（已配置）` }); seen.add(id); }
    gamesInitialized = true;
  }
  function renderGames() {
    const key = JSON.stringify(games);
    if (gameOptionsKey !== key) {
      gameOptions.replaceChildren(...games.map(game => {
        const label = document.createElement('label'), input = document.createElement('input'), text = document.createElement('span');
        input.type = 'checkbox'; input.value = game.id; input.dataset.streamBlockedGame = game.id;
        text.textContent = game.name; label.append(input, text); return label;
      }));
      gameOptionsKey = key;
    }
    for (const input of gameOptions.querySelectorAll('[data-stream-blocked-game]')) input.checked = draftBlockedGameIds.has(input.value);
    const empty = document.getElementById('streamGamesEmpty');
    empty.hidden = loaded && games.length > 0;
    empty.textContent = loaded ? '本届暂无可配置的游戏。' : '读取直播管理设置后，可选择暂停直播的游戏。';
  }
  function syncBusy() {
    const busy = loading || !!saving || gameSaving || !event;
    refresh.disabled = busy;
    search.disabled = loading || !event;
    for (const input of body.querySelectorAll('[data-stream-policy]')) {
      const row = rows.find(player => player.id === input.closest('[data-stream-management-player]').dataset.streamManagementPlayer);
      input.disabled = busy || !row || (input.dataset.streamPolicy === 'eventVisible' && !row.inRoster);
    }
    gameFieldset.disabled = busy || !loaded;
    gameSave.disabled = busy || !loaded || !gameDirty();
    gameSave.textContent = gameSaving ? '正在保存…' : '保存游戏直播规则';
    gameForm.setAttribute('aria-busy', String(gameSaving));
    host.setAttribute('aria-busy', String(loading || !!saving || gameSaving));
  }
  function render() {
    const query = search.value.trim().toLowerCase();
    const filtered = rows.filter(player => `${player.name} ${player.team || ''} ${player.id}`.toLowerCase().includes(query));
    summary.textContent = loaded ? `${rows.filter(player => player.inRoster).length} 位本届选手 · ${rows.length} 条展示设置` : '';
    body.replaceChildren(...filtered.map(player => {
      const row = document.createElement('tr'); row.dataset.streamManagementPlayer = player.id;
      const cell = (label, className = '') => {
        const td = document.createElement('td'); td.dataset.label = label; td.className = className; row.append(td); return td;
      };
      const name = cell('玩家', 'stream-management-name');
      const strong = document.createElement('strong'); strong.textContent = player.name; name.append(strong);
      const team = document.createElement('small');
      team.textContent = player.role === 'substitute' ? player.team && player.team !== '替补' ? `${player.team} · 替补` : '替补' : player.team || '未分队';
      team.classList.toggle('stream-management-substitute', player.role === 'substitute'); name.append(team);
      if (!player.inRoster) { const note = document.createElement('small'); note.textContent = '不在本届名单'; name.append(note); }
      if (player.participantEventVisible === false) { const note = document.createElement('small'); note.textContent = '选手已关闭本届直播展示'; name.append(note); }
      if (player.participantFutureVisible === false) { const note = document.createElement('small'); note.textContent = '选手未来默认不展示'; name.append(note); }
      const link = cell('直播链接');
      const room = bilibiliRoom(player.streamUrl);
      if (room) {
        const anchor = document.createElement('a'); anchor.href = room.streamUrl; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer';
        anchor.textContent = '已填写 · ' + room.roomId + ' ↗'; link.append(anchor);
      } else link.textContent = '未填写直播链接';
      for (const [field, title] of [['eventVisible', '本届展示'], ['futureVisible', '未来赛事默认展示']]) {
        const policy = cell(title);
        const label = document.createElement('label'); label.className = 'stream-management-switch';
        const input = document.createElement('input'); input.type = 'checkbox'; input.checked = player[field];
        input.dataset.streamPolicy = field; input.setAttribute('aria-label', `${player.name} · ${title}`);
        label.append(input);
        const text = document.createElement('span'); text.textContent = field === 'eventVisible' && !player.inRoster ? '不在本届名单' : player[field] ? '展示' : '隐藏';
        label.append(text); policy.append(label);
      }
      const status = cell('保存状态', 'stream-management-save'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
      const notice = notices.get(player.id);
      status.textContent = saving?.playerId === player.id ? '正在保存…' : notice?.text || '修改后自动保存';
      status.classList.toggle('is-error', notice?.error === true);
      return row;
    }));
    message.hidden = !loading && filtered.length > 0;
    message.textContent = loading ? '正在读取直播展示设置…' : query ? '没有符合搜索条件的玩家。' : loaded ? '本届暂无参赛选手或已保存的展示设置。' : '打开直播管理后读取设置。';
    renderGames(); syncBusy();
  }
  async function load() {
    if (!event || saving || gameSaving) return;
    controller?.abort(); controller = new AbortController();
    const token = ++generation, id = event.id;
    loading = true; loaded = false; error.hidden = true; render();
    try {
      const value = validate(await admin(path(id), { signal: controller.signal }), id);
      if (!alive(token, id)) return;
      apply(value); loaded = true;
    } catch (cause) {
      if (!alive(token, id)) return;
      rows = []; error.textContent = `读取失败：${cause.message}。请点击“刷新设置”重试。`; error.hidden = false;
    } finally {
      if (alive(token, id)) { loading = false; render(); }
    }
  }
  body.addEventListener('change', async change => {
    const input = change.target.closest('[data-stream-policy]');
    if (!input || saving || gameSaving || loading || !event || !isCurrent(event.id)) return;
    const playerId = input.closest('[data-stream-management-player]').dataset.streamManagementPlayer;
    const player = rows.find(row => row.id === playerId), field = input.dataset.streamPolicy;
    if (!player || !['eventVisible', 'futureVisible'].includes(field) || (field === 'eventVisible' && !player.inRoster)) return;
    const token = generation, id = event.id, previous = player[field];
    player[field] = input.checked; saving = { playerId }; notices.delete(playerId); error.hidden = true; render();
    try {
      const value = validate(await admin(path(id), { method: 'PATCH', body: JSON.stringify({ playerId, [field]: player[field] }) }), id);
      if (!alive(token, id)) return;
      apply(value); notices.set(playerId, { text: '已保存' });
    } catch (cause) {
      if (!alive(token, id)) return;
      player[field] = previous;
      notices.set(playerId, { text: `保存失败：${cause.message}。已恢复原设置，请重试。`, error: true });
    } finally {
      if (alive(token, id)) { saving = null; render(); }
    }
  });
  gameOptions.addEventListener('change', change => {
    const input = change.target.closest('[data-stream-blocked-game]');
    if (!input || loading || saving || gameSaving || !loaded || !event || !isCurrent(event.id)) return;
    if (input.checked) draftBlockedGameIds.add(input.value); else draftBlockedGameIds.delete(input.value);
    gameMessage.hidden = true; gameError.hidden = true; syncBusy();
  });
  gameForm.addEventListener('submit', async submit => {
    submit.preventDefault();
    if (!event || !isCurrent(event.id) || loading || saving || gameSaving || !loaded || !gameDirty()) return;
    const token = generation, id = event.id;
    const selected = games.filter(game => draftBlockedGameIds.has(game.id)).map(game => game.id);
    gameSaving = true; gameMessage.hidden = true; gameError.hidden = true; syncBusy();
    try {
      const value = validate(await admin('/events/' + encodeURIComponent(id) + '/stream-games', { method: 'PATCH', body: JSON.stringify({ blockedGameIds: selected }) }), id);
      if (!alive(token, id)) return;
      apply(Array.isArray(value.blockedGameIds) ? value : { ...value, blockedGameIds: selected }, true);
      gameMessage.textContent = selected.length ? '游戏直播规则已保存。勾选游戏进行时将暂时隐藏直播，结束后恢复。' : '游戏直播规则已保存。所有游戏均允许展示直播。';
      gameMessage.hidden = false;
    } catch (cause) {
      if (!alive(token, id)) return;
      draftBlockedGameIds = new Set(blockedGameIds);
      gameError.textContent = `保存失败：${cause.message}。已恢复原规则，请重新选择后重试。`; gameError.hidden = false;
    } finally { if (alive(token, id)) { gameSaving = false; render(); } }
  });
  search.addEventListener('input', render);
  refresh.addEventListener('click', () => void load());
  document.getElementById('configureOfficialStream').addEventListener('click', openSettings);
  render();
  return {
    setEvent(value) {
      controller?.abort(); generation++; event = value; loading = false; loaded = false; saving = null; rows = [];
      games = []; blockedGameIds = new Set(); draftBlockedGameIds = new Set(); gamesInitialized = false; gameSaving = false;
      gameMessage.hidden = true; gameError.hidden = true;
      notices.clear(); error.hidden = true; search.value = ''; showOfficial(value?.streamUrl); render();
      if (active && value) void load();
    },
    setActive(value) { active = value; if (active && event && !loaded && !loading) void load(); },
  };
}
