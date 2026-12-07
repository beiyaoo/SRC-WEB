(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const canvas = $('poster'), context = canvas.getContext('2d');
  const fonts = {wenyue: 'WenYue', title: 'PosterTitle', fusion: 'FusionPixel', system: '"Microsoft YaHei", "PingFang SC", sans-serif', oxanium: 'Oxanium'};
  const positions = [170, 390, 610, 830];
  const bank = new Map(), styleBank = new Map(), backgrounds = new Map();
  const newPlayer = () => ({name: '', image: null, format: 'image', pending: false, generation: 0, status: '等待添加'});
  let players = Array.from({length: 4}, newPlayer);
  const state = {catalog: null, template: null, background: null, overview: null, logo: null, mode: 'team', whitePage: 0, ready: false, exportBusy: false, saveBusy: false, editEpoch: 0, fontPending: false, fontError: false, titleBounds: null, epoch: 0};
  const officialTeamIds = ['red','orange','yellow','green','cyan','blue','purple','pink'];
  let renderFrame, drag, toastTimer, customFontCount = 0;
  const defaultStyle = {x: 50, y: 16.6, size: 76, stroke: 6};
  const customFonts = new Set();
  const fontRequests = new Map();
  let fontGeneration = 0;
  const styleIds = ['title-text','title-x','title-y','title-size','title-font','title-color','stroke-color','stroke-width','name-font','name-size','name-color','name-stroke'];
  const styleKey = () => state.mode === 'overview' ? 'overview' : state.template?.id;
  function defaultsFor(template, overview = false) {
    return {'title-text': overview ? 'SRC 队伍总览' : template.name, 'title-x': 50, 'title-y': overview ? 6.5 : 16.6,
      'title-size': overview ? 54 : 76, 'title-font': 'wenyue', 'title-color': overview ? '#b0b0b0' : template.titleColor,
      'stroke-color': overview ? '#111111' : template.strokeColor, 'stroke-width': overview ? 3 : 6,
      'name-font': 'wenyue', 'name-size': overview ? 10 : 24, 'name-color': '#ffffff', 'name-stroke': '#202c46'};
  }
  function saveStyle() { if (styleKey()) styleBank.set(styleKey(), Object.fromEntries(styleIds.map(id => [id, $(id).value]))); }
  function restoreStyle() { const values = styleBank.get(styleKey()); if (values) styleIds.forEach(id => { $(id).value = values[id]; }); }
  function allPlayers() { return [...bank.values()].flat(); }
  function visiblePlayers() { return state.template?.id === 'white' ? players.slice(state.whitePage * 4, state.whitePage * 4 + 4) : players; }
  function pendingExport() { return (state.mode === 'overview' ? allPlayers() : visiblePlayers()).some(player => player.pending); }
  function selectedFontDescriptors() {
    const keys = [$('title-font').value, $('name-font').value];
    return [...new Set(keys.map((key, index) => fonts[key] ? key : index ? 'wenyue' : 'title'))]
      .filter(key => key !== 'system')
      .map(key => `${key === 'title' ? '900 ' : ''}16px ${fonts[key]}`);
  }
  function loadFont(descriptor) {
    if (!fontRequests.has(descriptor)) {
      const request = document.fonts.load(descriptor).catch(() => {
        fontRequests.delete(descriptor);
        throw Error('所选字体加载失败，请重新选择字体或稍后重试。');
      });
      fontRequests.set(descriptor, request);
    }
    return fontRequests.get(descriptor);
  }
  async function loadSelectedFonts() {
    // The user may switch fonts while a download is in progress. Only the final
    // selected families are required for rendering and export; unused fonts stay lazy.
    while (true) {
      const selection = selectedFontDescriptors(), signature = JSON.stringify(selection);
      try { await Promise.all(selection.map(loadFont)); }
      catch (error) { if (signature === JSON.stringify(selectedFontDescriptors())) throw error; }
      if (signature === JSON.stringify(selectedFontDescriptors())) return;
    }
  }

  function toast(message) {
    clearTimeout(toastTimer); $('toast').textContent = message; $('toast').hidden = false;
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4200);
  }
  function errorBanner(message, loginUrl) {
    const node = $('global-error'); node.replaceChildren(document.createTextNode(message)); node.hidden = false;
    if (loginUrl) {
      const link = document.createElement('a');
      try {
        const url = new URL(loginUrl, location.origin);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
        link.href = url.href; link.textContent = ' 重新登录 →'; node.append(link);
      } catch { /* An invalid destination is never used. */ }
    }
  }
  function clearAuthorizedState(message, loginUrl) {
    state.ready = false; state.epoch++; state.background = null; state.catalog = null;
    fontGeneration++; state.fontPending = false; state.fontError = false;
    context.clearRect(0, 0, canvas.width, canvas.height);
    allPlayers().forEach(player => { player.generation++; player.image = null; player.name = ''; player.pending = false; });
    bank.clear(); styleBank.clear(); backgrounds.clear(); state.overview = null; state.logo = null;
    players.forEach((player, index) => { const input = $(`player-${index}`); if (input) input.value = ''; updatePlayer(index, '', false); });
    $('known-players').replaceChildren(); $('roster-select').replaceChildren();
    $('account-name').textContent = '会话已结束'; $('title-text').value = '';
    customFonts.forEach(font => document.fonts.delete(font)); customFonts.clear();
    $('export-png').disabled = true; $('save-bot-image').disabled = true; $('preview-loading').hidden = false;
    $('preview-loading').textContent = '请使用具有管理员权限的 SRC 账号登录';
    document.querySelectorAll('.controls input,.controls select,.controls button').forEach(node => { node.disabled = true; });
    errorBanner(message, loginUrl);
  }
  async function api(url, options = {}) {
    const response = await fetch(url, {...options, credentials: 'same-origin', cache: 'no-store'});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) clearAuthorizedState(data.message || '登录已失效或当前账号没有管理员权限。', data.loginUrl);
      throw Error(data.message || data.error || '服务暂时不可用，请稍后重试');
    }
    return data;
  }
  async function authorized() {
    const data = await api('/api/account/session');
    if (data.player?.admin !== true) {
      clearAuthorizedState('登录已失效或管理员权限已被取消。请重新登录管理员账号。');
      throw Error('请重新登录管理员账号');
    }
    return true;
  }
  function numberValue(id, min, max, fallback) {
    const input = $(id), value = input.value.trim() === '' ? NaN : Number(input.value);
    return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
  }
  function style() {
    return {text: $('title-text').value.trim(), x: numberValue('title-x', 0, 100, defaultStyle.x) / 100 * canvas.width,
      y: numberValue('title-y', 0, 100, defaultStyle.y) / 100 * canvas.height,
      size: numberValue('title-size', 20, 160, defaultStyle.size), font: fonts[$('title-font').value] || fonts.title,
      color: $('title-color').value, stroke: $('stroke-color').value, width: numberValue('stroke-width', 0, 16, 6),
      nameSize: numberValue('name-size', 6, 56, state.mode === 'overview' ? 10 : 24), nameFont: fonts[$('name-font').value] || fonts.wenyue};
  }
  async function loadImage(url, {avatar = false} = {}) {
    const target = new URL(url, location.origin);
    if (target.origin !== location.origin || !/^\/(?:team-templates\/templates\/|api\/(?:admin\/team-templates\/avatar\/|player-skins\/|player-avatars\/)|assets\/)/.test(target.pathname)) throw Error('头像地址无效，请重新获取');
    if (avatar && ['/assets/default-player-skin.png','/assets/default-player-avatar.svg'].includes(target.pathname)) return {image: null, format: 'image', fallback: true};
    const response = await fetch(target.href, {credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(avatar ? 18000 : 20000)});
    if (!response.ok) {
      if ([401, 403].includes(response.status)) {
        const data = await response.json().catch(() => ({}));
        clearAuthorizedState(data.message || '登录已失效，请重新登录。', data.loginUrl);
      }
      throw Error('图片加载失败，请重试或上传头像');
    }
    const format = response.headers.get('x-avatar-format');
    const fallback = avatar && (response.headers.get('x-avatar-source') === 'fallback' || ['default','unavailable'].includes(response.headers.get('x-avatar-state')));
    if (fallback) { await response.body?.cancel(); return {image: null, format: 'image', fallback: true}; }
    const type = response.headers.get('content-type') || '';
    if (!type.startsWith('image/')) throw Error('图片格式无效');
    const blob = await response.blob();
    if (blob.size > 10 * 1024 * 1024) throw Error('图片超过 10 MB');
    const image = await decodeImage(blob);
    if (avatar && format === 'skin' && (image.naturalWidth !== 64 || ![32,64].includes(image.naturalHeight))) throw Error('皮肤图片尺寸无效');
    return {image, format, fallback: false};
  }
  async function decodeImage(blob) {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const image = new Image(); image.src = objectUrl; await image.decode();
      if (!image.naturalWidth || image.naturalWidth > 8192 || image.naturalHeight > 8192) throw Error('图片尺寸须在 8192 × 8192 以内');
      return image;
    } finally { URL.revokeObjectURL(objectUrl); }
  }
  function drawAvatar(ctx, image, format, center, y, size) {
    ctx.imageSmoothingEnabled = false;
    if (format === 'skin' && image.naturalWidth === 64 && [32, 64].includes(image.naturalHeight)) {
      ctx.fillStyle = '#000'; ctx.fillRect(center - size / 2, y - size / 2, size, size);
      ctx.drawImage(image, 8, 8, 8, 8, center - size / 2, y - size / 2, size, size);
      const hat = size * 1.125;
      ctx.drawImage(image, 40, 8, 8, 8, center - hat / 2, y - hat / 2, hat, hat);
    } else {
      const ratio = Math.min(size / image.naturalWidth, size / image.naturalHeight);
      const w = image.naturalWidth * ratio, h = image.naturalHeight * ratio;
      ctx.drawImage(image, Math.round(center - w / 2), Math.round(y - h / 2), Math.round(w), Math.round(h));
    }
  }
  function fitText(ctx, text, size, family, maxWidth, weight = 'normal') {
    ctx.font = `${weight} ${size}px ${family}`;
    const measured = ctx.measureText(text).width;
    if (measured > maxWidth) { size *= maxWidth / measured; ctx.font = `${weight} ${size}px ${family}`; }
    return size;
  }
  function paintSlot(ctx, player, index, x, y, labelY, size, maxWidth, settings, preview) {
    if (player.image) drawAvatar(ctx, player.image, player.format, x, y, size);
    else if (player.name.trim()) { ctx.fillStyle = '#000'; ctx.fillRect(x - size / 2, y - size / 2, size, size); }
    else if (preview) {
      ctx.save(); ctx.strokeStyle = '#ffffff45'; ctx.lineWidth = size > 50 ? 1.5 : 1; ctx.setLineDash([4, 4]);
      ctx.strokeRect(x - size / 2, y - size / 2, size, size); ctx.setLineDash([]);
      ctx.fillStyle = '#ffffff77'; ctx.font = `${size > 50 ? 22 : 12}px Oxanium`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('+', x, y - size * .1); ctx.font = `${size > 50 ? 12 : 7}px Oxanium`; ctx.fillText(String(index + 1).padStart(2, '0'), x, y + size * .25); ctx.restore();
    }
    if (player.name.trim()) {
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round'; ctx.miterLimit = 2;
      fitText(ctx, player.name.trim(), settings.nameSize, settings.nameFont, maxWidth);
      ctx.lineWidth = state.mode === 'overview' ? .9 : 2.5; ctx.strokeStyle = $('name-stroke').value; ctx.fillStyle = $('name-color').value;
      ctx.strokeText(player.name.trim(), x, labelY); ctx.fillText(player.name.trim(), x, labelY);
    }
  }
  function paint(ctx, preview = false) {
    ctx.save(); ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.imageSmoothingEnabled = false;
    if (!state.background) { ctx.restore(); return; }
    ctx.drawImage(state.background, 0, 0, canvas.width, canvas.height);
    const settings = style();
    if (state.mode === 'overview') {
      ['red','orange','yellow','green','cyan','blue','purple','pink'].forEach((id, teamIndex) => {
        bank.get(id)?.forEach((player, index) => {
          const row = Math.floor(teamIndex / 2), x = 152 + 88 * index + (teamIndex % 2) * 468;
          paintSlot(ctx, player, index, x, 154 + row * 156, 210 + row * 156, 48, 64, settings, preview);
        });
      });
      bank.get('white')?.forEach((player, index) => paintSlot(ctx, player, index, 152 + 88 * index, 778, 834, 48, 64, settings, preview));
      if (state.logo) ctx.drawImage(state.logo, 834, 738, 112, 112);
    } else visiblePlayers().forEach((player, index) => paintSlot(ctx, player, index + (state.template.id === 'white' ? state.whitePage * 4 : 0), positions[index], 250, 391, 116, 155, settings, preview));
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round'; ctx.miterLimit = 2;
    const titleWeight = ['title', 'system'].includes($('title-font').value) ? '900' : 'normal';
    const size = fitText(ctx, settings.text, settings.size, settings.font, canvas.width - 24, titleWeight);
    const metrics = ctx.measureText(settings.text), width = metrics.width + settings.width;
    state.titleBounds = {x: settings.x - width / 2 - 10, y: settings.y - size * .65 - 8, width: width + 20, height: size * 1.3 + 16};
    ctx.lineWidth = settings.width; ctx.strokeStyle = settings.stroke; ctx.fillStyle = settings.color;
    if (settings.width) ctx.strokeText(settings.text, settings.x, settings.y);
    ctx.fillText(settings.text, settings.x, settings.y); ctx.restore();
  }
  function scheduleRender() {
    state.editEpoch++;
    if (renderFrame) return;
    renderFrame = requestAnimationFrame(async () => {
      renderFrame = null;
      if (!state.catalog) return;
      const count = allPlayers().filter(player => player.name || player.image).length;
      $('overview-summary').textContent = `已填写 ${count} / 40 位 · 两种图共用名单`;
      document.querySelectorAll('.team-option').forEach(button => {
        const total = bank.get(button.dataset.id)?.filter(player => player.name || player.image).length || 0;
        const badge = button.querySelector('.team-count'); if (badge) badge.textContent = total ? String(total) : '';
      });
      const generation = ++fontGeneration;
      state.fontPending = true; updateExportButton();
      try {
        await loadSelectedFonts();
        if (generation !== fontGeneration || !state.catalog) return;
        if (state.fontError) $('font-status').textContent = '所选字体已加载。';
        state.fontError = false; paint(context, true);
      } catch (error) {
        if (generation !== fontGeneration || !state.catalog) return;
        state.fontError = true; $('font-status').textContent = error.message;
      } finally {
        if (generation === fontGeneration) { state.fontPending = false; updateExportButton(); }
      }
    });
  }
  function updateExportButton() {
    const locked = !state.ready || state.exportBusy || state.saveBusy || state.fontPending || state.fontError || pendingExport();
    $('export-png').disabled = locked;
    $('save-bot-image').disabled = locked || !$('roster-select').value;
  }
  function botImageSelection() {
    const roster = state.catalog?.rosters.find(item => String(item.id) === $('roster-select').value);
    if (!roster || !['live', 'registration'].includes(roster.source) || typeof roster.id !== 'string' || !roster.id.startsWith(roster.source + ':')) {
      throw Error('请先选择 Live 或报名站的来源与届次，并导入当前分组。');
    }
    const overview = state.mode === 'overview', ids = overview ? officialTeamIds : [state.template?.id];
    if (ids.some(id => !officialTeamIds.includes(id))) throw Error('机器人用图只支持八支正式队伍；白色替补图请使用原有 PNG 导出。');
    if (overview && bank.get('white')?.some(player => player.name.trim() || player.image || player.pending)) {
      throw Error('机器人总览只显示八支正式队伍，请先清空白色替补栏，再导入并核对当前分组。');
    }
    const members = [], uniqueIds = new Set(), uniqueNames = new Set();
    let teamSize;
    for (const id of ids) {
      const groups = roster.teams.filter(team => team.id === id);
      if (groups.length !== 1 || !Array.isArray(groups[0].players) || ![3, 4].includes(groups[0].players.length)) {
        throw Error('来源名单的正式队伍需完整包含 3 或 4 人，请先核对名单并导入当前分组。');
      }
      const expected = groups[0].players, actual = bank.get(id);
      if (!actual || expected.some((player, index) => actual[index]?.name.trim() !== player.name) ||
          actual.slice(expected.length).some(player => player.name.trim() || player.image || player.pending)) {
        throw Error('当前海报的队员、顺序或分组与所选来源不一致，请先导入当前分组再保存，避免发错图。');
      }
      if (overview && teamSize !== undefined && teamSize !== expected.length) throw Error('机器人总览需八队人数一致，共 24 或 32 位正式队员，请先核对并导入完整分组。');
      teamSize = expected.length;
      for (const player of expected) {
        const uuid = typeof player.uuid === 'string' ? player.uuid : '';
        if (!/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(uuid) ||
            !/^[A-Za-z0-9_]{1,16}$/.test(player.name || '')) throw Error('所选来源缺少完整有效的玩家 UUID，请先修正来源名单，再重新导入当前分组。');
        const key = uuid.replaceAll('-', '').toLowerCase(), name = player.name.toLowerCase();
        if (uniqueIds.has(key) || uniqueNames.has(name)) throw Error('来源名单存在重复玩家，请先修正名单并重新导入当前分组。');
        uniqueIds.add(key); uniqueNames.add(name);
        members.push({id: uuid, name: player.name, team: id});
      }
    }
    return {sourceId: roster.id, kind: overview ? 'overview' : 'team', ...(!overview ? {teamId: ids[0]} : {}), players: members};
  }
  function botImageSnapshot(selection) {
    return JSON.stringify({selection, epoch: state.epoch, editEpoch: state.editEpoch, mode: state.mode, teamId: state.template?.id,
      source: $('roster-select').value, width: canvas.width, height: canvas.height,
      styles: styleIds.map(id => $(id).value), bank: [...bank].map(([id, group]) => [id, group.map(player =>
        [player.name, player.generation, player.pending, player.format, player.customImage, player.image?.src])])});
  }
  function botImageUnchanged(selection, snapshot) {
    return state.ready && !pendingExport() && !state.fontError && snapshot === botImageSnapshot(selection);
  }
  function imageBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const value = reader.result;
        if (typeof value !== 'string' || !value.startsWith('data:image/png;base64,')) return reject(Error('PNG 图片读取失败，请重试。'));
        resolve(value.slice('data:image/png;base64,'.length));
      };
      reader.onerror = () => reject(Error('PNG 图片读取失败，请重试。'));
      reader.onabort = () => reject(Error('PNG 图片读取已取消，请重试。'));
      reader.readAsDataURL(blob);
    });
  }
  function updatePlayer(index, message = '', error = false, group = players) {
    const player = group[index]; player.status = message; player.error = error;
    updateExportButton(); scheduleRender();
    if (group !== players) return;
    const holder = $(`player-preview-${index}`), note = $(`player-status-${index}`);
    if (!holder) return;
    holder.querySelector('img')?.remove();
    if (player.image || player.name.trim()) {
      const thumb = document.createElement('canvas'); thumb.width = thumb.height = 40;
      const thumbContext = thumb.getContext('2d');
      if (player.image) drawAvatar(thumbContext, player.image, player.format, 20, 20, 32);
      else { thumbContext.fillStyle = '#000'; thumbContext.fillRect(4, 4, 32, 32); }
      const image = document.createElement('img'); image.src = thumb.toDataURL('image/png'); image.alt = '';
      holder.prepend(image);
    }
    note.textContent = message; note.classList.toggle('error', error);
    $(`lookup-${index}`).disabled = player.pending || !state.ready;
    const formatButton = $(`format-${index}`);
    formatButton.hidden = !player.image || player.image.naturalWidth !== 64 || ![32, 64].includes(player.image.naturalHeight);
    formatButton.textContent = player.format === 'skin' ? '改按头像显示' : '改按皮肤显示';
    updateExportButton(); scheduleRender();
  }
  function buildPlayers() {
    $('player-slots').replaceChildren();
    const group = players;
    group.forEach((player, index) => {
      const row = document.createElement('div'); row.className = 'player-row';
      // The markup is fixed; player-provided values are set with value/textContent below.
      row.innerHTML = `<div class="player-image" id="player-preview-${index}"><span class="slot-number">0${index + 1}</span></div><div class="player-body"><div class="player-input-line"><label class="visually-hidden" for="player-${index}">第 ${index + 1} 位玩家名</label><input id="player-${index}" maxlength="32" placeholder="玩家 ${index + 1} · Java ID" list="known-players" autocomplete="off" spellcheck="false"><button class="icon-button" type="button" id="lookup-${index}" title="获取玩家头像" aria-label="获取第 ${index + 1} 位玩家头像">↻</button></div><div class="player-options"><label class="upload-avatar" for="avatar-file-${index}">↑ 上传头像</label><input class="visually-hidden" id="avatar-file-${index}" type="file" accept="image/png,image/jpeg,image/webp"><button type="button" id="clear-${index}">清空</button><button type="button" id="format-${index}" hidden>改按头像显示</button><span class="slot-status" id="player-status-${index}" role="status">等待添加</span></div></div>`;
      $('player-slots').append(row);
      const input = $(`player-${index}`);
      input.value = player.name;
      input.addEventListener('input', () => {
        player.name = input.value;
        player.generation++; player.pending = false;
        if (!player.customImage) player.image = null;
        updatePlayer(index, player.image ? '自定义头像' : '点击 ↻ 获取头像', false, group);
      });
      input.addEventListener('change', () => {
        if (player.customImage) return;
        const known = state.catalog?.players.find(item => item.name.toLowerCase() === input.value.trim().toLowerCase());
        if (known) void setKnownPlayer(index, known, group);
      });
      input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void lookupPlayer(index, false, group); } });
      $(`lookup-${index}`).addEventListener('click', () => { void lookupPlayer(index, false, group); });
      $(`clear-${index}`).addEventListener('click', () => {
        player.generation++; Object.assign(player, {name: '', image: null, pending: false, customImage: false}); input.value = '';
        $(`avatar-file-${index}`).value = ''; updatePlayer(index, '等待添加', false, group);
      });
      $(`avatar-file-${index}`).addEventListener('change', event => { void uploadAvatar(index, event.target.files[0], group); event.target.value = ''; });
      $(`format-${index}`).addEventListener('click', () => { player.format = player.format === 'skin' ? 'image' : 'skin'; updatePlayer(index, '自定义头像', false, group); });
      updatePlayer(index, player.pending ? '加载中…' : player.status, player.error, group);
    });
  }
  async function setKnownPlayer(index, known, group = players) {
    const player = group[index], generation = ++player.generation;
    Object.assign(player, {name: known.name, image: null, pending: true, customImage: false});
    if (group === players) $(`player-${index}`).value = known.name;
    updatePlayer(index, '加载中…', false, group);
    try {
      const url = known.skin || known.avatar;
      if (!url) return await lookupPlayer(index, true, group);
      let loaded = await loadImage(url, {avatar: true});
      if (loaded.fallback && !url.startsWith('/api/admin/team-templates/avatar/')) loaded = await loadImage(`/api/admin/team-templates/avatar/${encodeURIComponent(known.uuid || known.name)}.png`, {avatar: true});
      if (generation !== player.generation || !state.catalog) return;
      player.image = loaded.image; player.format = loaded.format || (known.skin ? 'skin' : known.avatarFormat || 'image');
      player.pending = false; updatePlayer(index, loaded.fallback ? '皮肤不可用 · 黑色头像' : '头像已就绪', false, group);
    } catch (error) {
      if (generation === player.generation && state.catalog) return lookupPlayer(index, true, group);
      if (generation === player.generation) { player.pending = false; updatePlayer(index, error.message, true, group); }
    }
  }
  async function lookupPlayer(index, direct = false, group = players) {
    if (!state.catalog) return;
    const player = group[index], name = player.name.trim();
    if (!/^(?:[A-Za-z0-9_]{1,16}|[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(name)) {
      player.pending = false; updatePlayer(index, '填写 Java 玩家名或 UUID', true, group); return;
    }
    const known = state.catalog?.players.find(item => item.name.toLowerCase() === name.toLowerCase() || (item.uuid && item.uuid.replaceAll('-', '').toLowerCase() === name.replaceAll('-', '').toLowerCase()));
    if (!direct && (known?.skin || known?.avatar)) return setKnownPlayer(index, known, group);
    const generation = ++player.generation; player.pending = true; updatePlayer(index, '正在查询…', false, group);
    try {
      let result = {name}, loaded;
      try {
        result = await api('/api/admin/team-templates/lookup', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({player: name})});
        loaded = await loadImage(result.skin || result.avatar, {avatar: true});
      } catch (error) {
        if (generation !== player.generation || !state.catalog) return;
      }
      if (generation !== player.generation || !state.catalog) return;
      if (!loaded || loaded.fallback) loaded = await loadImage(`/api/admin/team-templates/avatar/${encodeURIComponent(result.uuid || known?.uuid || name)}.png`, {avatar: true});
      if (generation !== player.generation || !state.catalog) return;
      Object.assign(player, {name: result.name, image: loaded.image, format: loaded.format || (result.skin ? 'skin' : 'image'), customImage: false, pending: false});
      if (group === players) $(`player-${index}`).value = result.name;
      updatePlayer(index, loaded.fallback ? '皮肤不可用 · 黑色头像' : '头像已就绪', false, group);
    } catch (error) {
      if (generation === player.generation && state.catalog) {
        Object.assign(player, {image: null, format: 'image', pending: false, customImage: false});
        updatePlayer(index, '皮肤不可用 · 黑色头像', false, group);
      }
    }
  }
  async function uploadAvatar(index, file, group = players) {
    if (!file || !state.ready) return;
    const player = group[index], generation = ++player.generation;
    player.pending = false;
    try {
      if (!/\.(png|jpe?g|webp)$/i.test(file.name) || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw Error('请选择 PNG / JPG / WebP 图片');
      if (file.size > 10 * 1024 * 1024) throw Error('头像不能超过 10 MB');
      player.pending = true; updatePlayer(index, '读取图片中…', false, group);
      const image = await decodeImage(file);
      if (generation !== player.generation || !state.catalog) return;
      Object.assign(player, {image, format: image.naturalWidth === 64 && [32, 64].includes(image.naturalHeight) ? 'skin' : 'image', customImage: true, pending: false});
      updatePlayer(index, player.format === 'skin' ? '已提取皮肤头像' : '自定义头像', false, group);
    } catch (error) { if (generation === player.generation) { player.pending = false; updatePlayer(index, error.message, true, group); } }
  }
  function resetTitle() {
    if (!state.template) return;
    const values = defaultsFor(state.template, state.mode === 'overview');
    ['title-x','title-y','title-size','stroke-width','title-font','title-color','stroke-color'].forEach(id => { $(id).value = values[id]; });
    scheduleRender();
  }
  function modeUI() {
    const overview = state.mode === 'overview';
    $('view-team').setAttribute('aria-pressed', String(!overview)); $('view-overview').setAttribute('aria-pressed', String(overview));
    document.body.classList.toggle('overview-mode', overview); $('canvas-stage').classList.toggle('overview-stage', overview);
    $('title-label').textContent = overview ? '总览标题' : '队伍标题';
    $('restore-team-name').textContent = overview ? '恢复默认标题 ↺' : '使用官网队名 ↺';
    $('white-pagination').hidden = overview || state.template?.id !== 'white';
    canvas.setAttribute('aria-label', overview ? '全部队伍总览实时预览；拖动标题调整位置' : '队伍海报实时预览；拖动标题调整位置');
  }
  async function refreshBackground() {
    const epoch = ++state.epoch; state.ready = false; updateExportButton();
    const url = state.mode === 'overview' ? '/team-templates/templates/overview.png' : state.template.image;
    $('preview-loading').hidden = false; $('preview-loading').textContent = '正在载入底图…';
    try {
      if (!backgrounds.has(url)) backgrounds.set(url, (await loadImage(url)).image);
      if (state.mode === 'overview' && !state.logo) state.logo = (await loadImage('/team-templates/templates/overview-logo.png')).image;
      await loadSelectedFonts();
      if (epoch !== state.epoch || !state.catalog) return;
      state.background = backgrounds.get(url); canvas.width = state.background.naturalWidth; canvas.height = state.background.naturalHeight;
      $('canvas-size').textContent = `${canvas.width} × ${canvas.height}`;
      $('preview-loading').hidden = true; state.ready = true; $('global-error').hidden = true; updateExportButton();
      players.forEach((player, index) => updatePlayer(index, player.pending ? '加载中…' : player.status, player.error));
      paint(context, true);
    } catch (error) {
      if (epoch !== state.epoch) return;
      $('preview-loading').textContent = '底图加载失败，请重新选择模板重试'; errorBanner(error.message); updateExportButton();
    }
  }
  async function selectTemplate(template) {
    saveStyle(); state.template = template; players = bank.get(template.id); state.whitePage = Number($('white-page').value);
    document.querySelectorAll('.team-option').forEach(node => node.setAttribute('aria-pressed', String(node.dataset.id === template.id)));
    $('selected-team').textContent = template.name; $('selected-dot').style.backgroundColor = template.color;
    restoreStyle(); modeUI(); buildPlayers(); await refreshBackground();
  }
  async function selectMode(mode) {
    if (!state.catalog || !state.template || mode === state.mode) return;
    saveStyle(); state.mode = mode; restoreStyle(); modeUI(); await refreshBackground();
  }
  function clearGroup(group) {
    group.forEach(player => { const generation = player.generation + 1; Object.assign(player, newPlayer(), {generation}); });
  }
  async function importRoster(all) {
    if (!state.ready) return;
    const roster = state.catalog.rosters.find(item => String(item.id) === $('roster-select').value);
    if (!roster) return;
    const targets = roster.teams.filter(team => bank.has(team.id) && (all || team.id === state.template.id));
    if (!targets.some(team => team.players.length)) return toast('该来源暂时没有对应分组，可手动填写玩家 ID。');
    const hasEdits = targets.some(team => bank.get(team.id).some(player => player.name || player.image));
    if (hasEdits && !window.confirm(all ? '将替换该名单包含的各队队员，其余队伍保留当前编辑。继续导入？' : '将替换当前队伍的队员与头像，继续导入？')) return;
    const tasks = []; let total = 0, overflow = 0;
    targets.forEach(team => {
      const group = bank.get(team.id); clearGroup(group);
      const entries = team.players.slice(0, group.length); total += entries.length; overflow += Math.max(0, team.players.length - group.length);
      entries.forEach((known, index) => {
        group[index].name = known.name; group[index].pending = true;
        const generation = group[index].generation;
        tasks.push(() => group[index].generation === generation ? setKnownPlayer(index, known, group) : Promise.resolve());
      });
    });
    buildPlayers(); updateExportButton(); scheduleRender();
    let cursor = 0;
    await Promise.all(Array.from({length: Math.min(4, tasks.length)}, async () => {
      while (cursor < tasks.length && state.catalog) { const run = tasks[cursor++]; await run(); }
    }));
    toast(`已导入 ${targets.length} 支队伍、${total} 位玩家${overflow ? `；超出位置的 ${overflow} 位未导入` : ''}`);
  }
  function buildCatalog(catalog) {
    state.catalog = catalog; $('account-name').textContent = `${catalog.viewer.name} · 管理员`;
    try {
      const main = new URL(catalog.mainOrigin || (['127.0.0.1','localhost','[::1]'].includes(location.hostname) ? 'http://127.0.0.1:5173' : 'https://mcsrc.cn'));
      if (['http:','https:'].includes(main.protocol) && !main.username && !main.password) document.querySelectorAll('[data-main-path]').forEach(anchor => { anchor.href = new URL(anchor.dataset.mainPath, main).href; });
    } catch { /* Keep the explicit official-site destinations. */ }
    catalog.templates.forEach(template => {
      bank.set(template.id, Array.from({length: template.id === 'white' ? 8 : 4}, newPlayer));
      styleBank.set(template.id, defaultsFor(template));
      const button = document.createElement('button'); button.type = 'button'; button.className = 'team-option'; button.dataset.id = template.id;
      button.setAttribute('aria-label', template.name); button.setAttribute('aria-pressed', 'false');
      if (template.id === 'white') { const icon = document.createElement('span'); icon.className = 'white-icon'; button.append(icon); }
      else { const image = document.createElement('img'); image.src = `/assets/stadium/${template.id}.png`; image.alt = ''; image.width = image.height = 29; button.append(image); }
      const label = document.createElement('span'); label.textContent = template.name.slice(0, 2); button.append(label);
      const count = document.createElement('span'); count.className = 'team-count'; count.setAttribute('aria-hidden','true'); button.append(count);
      button.addEventListener('click', () => { void selectTemplate(template); }); $('team-grid').append(button);
    });
    styleBank.set('overview', defaultsFor(catalog.templates[0], true));
    catalog.players.forEach(player => { const option = document.createElement('option'); option.value = player.name; $('known-players').append(option); });
    catalog.rosters.forEach(roster => { const option = document.createElement('option'); option.value = roster.id; option.textContent = roster.name; $('roster-select').append(option); });
    $('roster-select').addEventListener('change', () => {
      state.editEpoch++; $('import-roster').disabled = $('import-all-roster').disabled = !$('roster-select').value;
      $('bot-save-status').textContent = '来源已切换，请导入并核对当前分组后重新保存机器人用图。'; updateExportButton();
    });
    $('import-roster').addEventListener('click', () => { void importRoster(false); });
    $('import-all-roster').addEventListener('click', () => { void importRoster(true); });
    if (catalog.rosterWarning) { $('roster-select').title = catalog.rosterWarning; toast(catalog.rosterWarning); }
  }
  async function importFont(file) {
    if (!file || !state.ready) return;
    try {
      if (!/\.(ttf|otf|woff2?)$/i.test(file.name)) throw Error('支持 TTF / OTF / WOFF / WOFF2 字体');
      if (file.size > 15 * 1024 * 1024) throw Error('字体文件不能超过 15 MB');
      if (customFonts.size >= 8) throw Error('最多同时导入 8 款字体，刷新页面后可重新导入');
      $('font-status').textContent = '正在读取字体…';
      const epoch = state.epoch, bytes = await file.arrayBuffer(), key = `custom${++customFontCount}`;
      const font = await new FontFace(`TeamCustom${customFontCount}`, bytes).load();
      if (!state.ready || epoch !== state.epoch) return;
      document.fonts.add(font); customFonts.add(font); fonts[key] = `"${font.family}"`;
      [$('title-font'), $('name-font')].forEach(select => { const option = document.createElement('option'); option.value = key; option.textContent = file.name.replace(/\.(ttf|otf|woff2?)$/i, ''); select.append(option); });
      $('title-font').value = key; $('font-status').textContent = `已导入 ${file.name}，已用于标题；可在玩家名字体中选择。`;
      scheduleRender(); toast('字体已导入');
    } catch (error) { $('font-status').textContent = error instanceof SyntaxError || error.name === 'SyntaxError' ? '无法解析字体，请选择有效的字体文件。' : error.message; toast('字体导入失败，请检查文件'); }
  }
  function point(event) {
    const rect = canvas.getBoundingClientRect();
    return {x: (event.clientX - rect.left) / rect.width * canvas.width, y: (event.clientY - rect.top) / rect.height * canvas.height};
  }
  function inTitle(p) { const b = state.titleBounds; return b && p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height; }
  canvas.addEventListener('pointerdown', event => {
    if (!state.ready || !inTitle(point(event))) return;
    const p = point(event), settings = style(); drag = {id: event.pointerId, dx: p.x - settings.x, dy: p.y - settings.y};
    canvas.setPointerCapture(event.pointerId); canvas.style.touchAction = 'none'; event.preventDefault();
  });
  canvas.addEventListener('pointermove', event => {
    if (!state.ready) return;
    const p = point(event); canvas.style.cursor = drag ? 'grabbing' : inTitle(p) ? 'grab' : 'default';
    if (!drag || drag.id !== event.pointerId) return;
    $('title-x').value = Math.max(0, Math.min(100, (p.x - drag.dx) / canvas.width * 100)).toFixed(1);
    $('title-y').value = Math.max(0, Math.min(100, (p.y - drag.dy) / canvas.height * 100)).toFixed(1); scheduleRender();
  });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => canvas.addEventListener(type, () => { drag = null; canvas.style.cursor = 'default'; canvas.style.touchAction = 'pan-y'; }));
  canvas.addEventListener('keydown', event => {
    if (!state.ready || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault(); const step = event.shiftKey ? 1 : .1;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') $('title-x').value = Math.max(0, Math.min(100, numberValue('title-x', 0, 100, 50) + (event.key === 'ArrowLeft' ? -step : step))).toFixed(1);
    else $('title-y').value = Math.max(0, Math.min(100, numberValue('title-y', 0, 100, 16.6) + (event.key === 'ArrowUp' ? -step : step))).toFixed(1);
    scheduleRender();
  });
  $('export-png').addEventListener('click', async () => {
    if (!state.ready || state.exportBusy || state.saveBusy || pendingExport()) return;
    state.exportBusy = true; updateExportButton(); $('export-status').textContent = '正在生成图片…';
    try {
      await authorized(); await loadSelectedFonts();
      if (!state.ready) throw Error('请重新登录后导出');
      const scale = numberValue('export-scale', 1, 3, 1), output = document.createElement('canvas');
      output.width = canvas.width * scale; output.height = canvas.height * scale;
      const outputContext = output.getContext('2d'); outputContext.scale(scale, scale); paint(outputContext, false);
      const blob = await new Promise((resolve, reject) => output.toBlob(value => value ? resolve(value) : reject(Error('图片生成失败，请重试')), 'image/png'));
      if (!state.ready) throw Error('会话已结束，请重新登录');
      const url = URL.createObjectURL(blob), anchor = document.createElement('a');
      anchor.href = url; anchor.download = `${($('title-text').value.trim() || state.template.name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 50)}-${output.width}x${output.height}.png`;
      document.body.append(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
      $('export-status').textContent = `已导出 ${output.width} × ${output.height} PNG，下载已开始。`;
    } catch (error) { $('export-status').textContent = error.message; }
    finally { state.exportBusy = false; updateExportButton(); }
  });
  $('save-bot-image').addEventListener('click', async () => {
    if (!state.ready || state.exportBusy || state.saveBusy || pendingExport()) return;
    state.saveBusy = true; updateExportButton(); $('bot-save-status').textContent = '正在核对名单并保存当前画面…';
    try {
      const selection = botImageSelection(), snapshot = botImageSnapshot(selection);
      const unchanged = () => { if (!botImageUnchanged(selection, snapshot)) throw Error('来源、名单或画面已改变，本次保存已取消，请核对后重新保存。'); };
      await authorized(); unchanged(); await loadSelectedFonts(); unchanged();
      const output = document.createElement('canvas'); output.width = canvas.width; output.height = canvas.height;
      paint(output.getContext('2d'), false);
      const blob = await new Promise((resolve, reject) => output.toBlob(value => value ? resolve(value) : reject(Error('图片生成失败，请重试。')), 'image/png'));
      unchanged();
      if (!blob.size || blob.size > 5 * 1024 * 1024) throw Error('机器人用图须为 5 MB 以内的 PNG，请简化图片内容后重试。');
      const imageData = await imageBase64(blob); unchanged();
      const result = await api('/api/admin/team-templates/images', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({...selection, imageData})});
      if (result.ok !== true || typeof result.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(result.sha256) || !Number.isFinite(result.savedAt)) throw Error('保存结果异常，请核对后重新保存。');
      $('bot-save-status').textContent = botImageUnchanged(selection, snapshot)
        ? `已保存${selection.kind === 'overview' ? '完整总览' : '当前单队'}机器人用图（${output.width} × ${output.height}）。换名单或修改画面后请重新保存。`
        : '先前画面已保存；当前来源、名单或画面已改变，请核对后重新保存。';
    } catch (error) { $('bot-save-status').textContent = error.message; }
    finally { state.saveBusy = false; updateExportButton(); }
  });
  $('font-upload').addEventListener('change', event => { void importFont(event.target.files[0]); event.target.value = ''; });
  ['title-text', 'title-size', 'title-x', 'title-y', 'title-color', 'stroke-color', 'stroke-width', 'title-font', 'name-font', 'name-size', 'name-color', 'name-stroke'].forEach(id => { $(id).addEventListener('input', scheduleRender); $(id).addEventListener('change', scheduleRender); });
  $('center-title').addEventListener('click', () => { $('title-x').value = 50; scheduleRender(); });
  $('reset-title').addEventListener('click', resetTitle);
  $('restore-team-name').addEventListener('click', () => { if (state.template) { $('title-text').value = state.mode === 'overview' ? 'SRC 队伍总览' : state.template.name; scheduleRender(); } });
  $('view-team').addEventListener('click', () => { void selectMode('team'); });
  $('view-overview').addEventListener('click', () => { void selectMode('overview'); });
  $('white-page').addEventListener('change', () => { state.whitePage = Number($('white-page').value); updateExportButton(); scheduleRender(); });
  $('logout').addEventListener('click', async () => {
    $('logout').disabled = true;
    try { await api('/api/account/logout', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'}); clearAuthorizedState('已退出登录。'); location.assign('/'); }
    catch (error) { toast(error.message); $('logout').disabled = false; }
  });
  let checkingSession = false;
  async function revalidate() {
    if (!state.ready || checkingSession || document.hidden) return;
    checkingSession = true;
    try { await authorized(); } catch (error) { if (state.ready) toast('账号服务暂不可用，导出前会重新验证。'); }
    finally { checkingSession = false; }
  }
  window.addEventListener('focus', () => { void revalidate(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void revalidate(); });
  window.addEventListener('pageshow', event => { if (event.persisted) void revalidate(); });
  setInterval(() => { void revalidate(); }, 60000);
  async function init() {
    buildPlayers();
    try {
      const catalog = await api('/api/admin/team-templates'); buildCatalog(catalog);
      await Promise.all([loadSelectedFonts(), loadFont('26px Oxanium')]);
      await selectTemplate(catalog.templates.find(template => template.id === 'blue') || catalog.templates[0]);
    } catch (error) { errorBanner(error.message); $('preview-loading').textContent = '创作台暂时无法载入，请刷新重试。'; }
    finally { $('workspace').setAttribute('aria-busy', 'false'); }
  }
  void init();
})();
