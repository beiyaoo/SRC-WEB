


(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const log = {
    login: $('login'),
    loginForm: $('login-form'),
    password: $('password'),
    loginError: $('login-error'),
    btnLogin: $('btn-login'),
    app: $('app'),
    stats: $('stats'),
    leagues: $('leagues'),
    siteFields: $('site-fields'),
    regBody: $('reg-body'),
    regSummary: $('reg-summary'),
    search: $('search'),
    dirty: $('dirty'),
    btnSave: $('btn-save'),
    btnReload: $('btn-reload'),
    btnLogout: $('btn-logout'),
    btnAddLeague: $('btn-add-league'),
    btnCsv: $('btn-csv'),
    btnPassword: $('btn-password'),
    pwCurrent: $('pw-current'),
    pwNext: $('pw-next'),
    toast: $('toast'),
  };

   
  const FIELDS = [
    { path: 'content.filing.icpNumber', label: 'ICP 备案号（留空隐藏）', maxLength:80, placeholder:'填写完整备案号' },
    { path: 'content.filing.icpUrl', label: 'ICP 备案查询链接', externalUrl:true, defaultValue:'https://beian.miit.gov.cn/', placeholder:'https://beian.miit.gov.cn/' },
    { path: 'content.filing.policeNumber', label: '公安备案号（选填，留空隐藏）', maxLength:80, placeholder:'填写完整公安备案号' },
    { path: 'content.filing.policeUrl', label: '公安备案查询链接（选填）', externalUrl:true, placeholder:'https://…' },
    { path: 'site.tagline', label: '标语' },
    { path: 'site.title', label: '网站标题' },
    { path: 'site.logo', label: 'Logo 地址' },
    { path: 'site.background', label: '背景图地址' },
    { path: 'countdown.prefix', label: '倒计时前缀' },
    { path: 'countdown.unit', label: '倒计时单位' },
    { path: 'countdown.startedText', label: '已开赛文案' },
    { path: 'links.bilibili.label', label: 'B 站按钮文字' },
    { path: 'links.bilibili.url', label: 'B 站链接' },
    { path: 'links.live.label', label: 'LIVE 按钮文字' },
    { path: 'links.live.url', label: '直播间链接' },
    { path: 'links.qqGroup.url', label: 'QQ 群链接' },
    { path: 'links.qqGroup.number', label: 'QQ 群号' },
    { path: 'links.register.label', label: '「立即报名」按钮文字' },
    { path: 'links.register.url', label: '外部报名登记链接（问卷 / 表单）' },
    { path: 'content.pageSettings.openSource', label: '首页开源入口', type: 'boolean' },
    { path: 'links.resourcePack.label', label: '资源包公示按钮文字', defaultValue: '资源包公示' },
    { path: 'links.resourcePack.url', label: '开源社区内的资源包发布地址（留空暂停下载）', externalUrl: true, placeholder: 'https://open.mcsrc.cn/…/releases（本地填代码站地址）' },
    { path: 'links.resourcePack.archiveName', label: '当前存档资源包名称（公示备注中的 XX）', maxLength: 80, placeholder: '例如：SRC B7；留空显示待公布' },
    { path: 'messages.registrationOpen', label: '报名开放时的提示' },
    { path: 'messages.registrationEnded', label: '报名已截止的提示' },
    { path: 'messages.registrationNotOpenYet', label: '报名未开启的提示' },
    { path: 'messages.registerLinkMissing', label: '报名链接未配置时的提示' },
  ];

  let cfg = null;           
  let baseline = '';        
  let regs = [];            
  let counts = {};
  let registrationTotal = 0, registrationCountsReady = true;
  let revision = '', saving = false, regPage = 0, flowIndex = 0, currentStatus = null;
  const pageSize = 15;
  const isDirty = () => cfg && JSON.stringify(cfg) !== baseline;
  const tabNames = {notices:'通知公告发布',games:'游戏列表编辑',navigation:'首页板块导航',pages:'页面与施工状态',live:'实时赛况',leagues:'赛事安排',flow:'开赛准备',champions:'往届冠军',site:'站点设置',records:'报名记录',members:'关于我们',security:'账号安全'};
  function selectPanel(name) {
    if (!tabNames[name]) name = 'leagues';
    document.querySelectorAll('[data-admin-panel]').forEach(panel => { panel.hidden = panel.dataset.adminPanel !== name; });
    document.querySelectorAll('[data-admin-tab]').forEach(button => {
      if (button.dataset.adminTab === name) button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
    });
    $('workspace-title').textContent = tabNames[name];
    history.replaceState(null,'','#'+name);
  }
  document.querySelectorAll('[data-admin-tab]').forEach(button => button.addEventListener('click',()=>{selectPanel(button.dataset.adminTab);document.querySelector('.workspace-heading').scrollIntoView({block:'start'});}));

   

  const pad = (n) => String(n).padStart(2, '0');

  function getPath(obj, path) {
    return path.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
  }

  function setPath(obj, path, value) {
    const keys = path.split('.');
    const last = keys.pop();
    let cursor = obj;
    for (const key of keys) {
      if (typeof cursor[key] !== 'object' || cursor[key] === null) cursor[key] = {};
      cursor = cursor[key];
    }
    cursor[last] = value;
  }

  function dateToLocalInput(date) {
    if (!(date instanceof Date) || isNaN(date)) return '';
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
           `T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function isoToLocalInput(iso) {
    if (!iso) return '';
    return dateToLocalInput(new Date(iso));
  }

   
  function localInputToIso(value) {
    if (!value) return '';
    const d = new Date(value);
    if (isNaN(d)) return '';
    const offset = -d.getTimezoneOffset();
    const sign = offset >= 0 ? '+' : '-';
    const abs = Math.abs(offset);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
           `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
           `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  }

  function formatTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d)) return '—';
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
           `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function humanLeft(ms) {
    if (ms == null) return '—';
    if (ms <= 0) return '已开始';
    const days = Math.floor(ms / 86400000);
    const hours = Math.floor((ms % 86400000) / 3600000);
    const minutes = Math.floor((ms % 3600000) / 60000);
    if (days > 0) return `${days} 天 ${hours} 小时 ${minutes} 分`;
    if (hours > 0) return `${hours} 小时 ${minutes} 分`;
    return `${minutes} 分`;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
  }

  let toastTimer = null;
  function toast(message, kind) {
    log.toast.textContent = message;
    log.toast.className = 'toast' + (kind ? ' is-' + kind : '');
    log.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { log.toast.hidden = true; }, 3200);
  }

  async function api(path, options) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
    const res = await fetch(path, Object.assign({
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'same-origin',
      signal: controller.signal,
    }, options || {}));
    let body = null;
    try { body = await res.json(); } catch {   }
    if (body && body.code === 'UNAUTHORIZED' && !log.app.hidden) showLogin('登录已过期，请重新登录。未保存的输入仍保留在本页。');
    return { ok: res.ok, status: res.status, body: body || {} };
    } catch (error) {
      return {ok:false,status:0,body:{message:error.name === 'AbortError' ? '请求超时，请重试。未保存的输入已保留。' : '连接失败，请检查服务后重试。未保存的输入已保留。'}};
    } finally { clearTimeout(timeout); }
  }

   

  function showLogin(message) {
    log.app.hidden = true;
    log.login.hidden = false;
    log.loginError.textContent = message || '';
    log.loginError.hidden = !message;
    log.password.value = '';
    document.body.dataset.adminAuth='guest';
    window.dispatchEvent(new Event('src-admin-state'));
  }

  function showApp() {
    const entering=!log.login.hidden;
    log.login.hidden = true;
    log.app.hidden = false;
    document.body.dataset.adminAuth='authenticated';
    window.dispatchEvent(new Event('src-admin-state'));
    if(entering)window.scrollTo(0,0);
  }

  async function handleLogin(event) {
    event.preventDefault();
    log.btnLogin.disabled = true;
    log.loginError.textContent = '';
    log.loginError.hidden = true;
    const result = await api('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password: log.password.value }),
    });
    log.btnLogin.disabled = false;
    if (!result.ok) {
      log.loginError.textContent = result.body.message || '登录失败';
      log.loginError.hidden = false;
      return;
    }
    if (await load(!!isDirty())) toast('登录成功', 'ok');
  }

  log.loginForm.addEventListener('submit', handleLogin);

  log.btnLogout.addEventListener('click', async () => {
    if (saving) return toast('正在保存，请稍候');
    if (isDirty() && !confirm('还有未保存的更改，确定退出并放弃这些更改？')) return;
    const result = await api('/api/admin/logout', { method: 'POST' });
    if (!result.ok) return toast(result.body.message,'error');
    cfg = null; baseline = ''; revision = '';
    showLogin();window.scrollTo(0,0);toast('已退出登录','ok');
  });

   

  async function load(preserveDraft = false) {
    const result = await api('/api/admin/overview', { method: 'GET' });
    if (result.status === 401) {
      showLogin(cfg?'登录已过期，请重新登录。未保存的输入仍保留在本页。':'');
      return false;
    }
    if (!result.ok) {
      showLogin(result.body.message || '加载失败');
      return false;
    }
    if (!preserveDraft) {
      cfg = result.body.config;
      revision = result.body.revision || '';
      if (!cfg.eventFlow) cfg.eventFlow = await fetch('/data/event-flow.json').then(res=>res.json());
      if (!cfg.champions) cfg.champions = {main:[],fun:[]};
      baseline = JSON.stringify(cfg);
    }
    regs = result.body.registrations || [];
    counts = result.body.counts || {};
    registrationTotal = result.body.registrationTotal ?? regs.length;
    registrationCountsReady = result.body.registrationCountsReady !== false;
    currentStatus = result.body.status;
    showApp();
    renderStats(result.body.status);
    renderLeagues();
    renderSiteFields();
    renderFlow();
    renderContent();
    renderChampions();
    renderLeagueFilter();
    renderRegistrations();
    selectPanel(location.hash.slice(1));
    markDirty();
    return true;
  }

   

  function renderStats(status) {
    const league = status && status.league;
    const reg = status && status.registration;
    const days = status && status.countdown ? status.countdown.days : null;
    const upcoming = league ? league.startsAt : null;
    const total = registrationCountsReady ? registrationTotal : '—';

    log.stats.innerHTML = `
      <div class="stat">
        <div class="stat-label">下一场联赛</div>
        <div class="stat-value">${escapeHtml(league ? league.name : '未配置')}</div>
        <div class="stat-sub">${escapeHtml(upcoming ? formatTime(upcoming) + ' 开赛' : '去下面添加一场联赛')}</div>
      </div>
      <div class="stat">
        <div class="stat-label">倒计时</div>
        <div class="stat-value num">${days == null ? '—' : days + ' 天'}</div>
        <div class="stat-sub">${escapeHtml(humanLeft(status && status.countdown ? status.countdown.ms : null))}</div>
      </div>
      <div class="stat">
        <div class="stat-label">报名状态</div>
        <div class="stat-value">
          <span class="pill ${reg && reg.open ? 'pill-open' : 'pill-closed'}">
            ${reg && reg.open ? '开放中' : '未开放'}
          </span>
        </div>
        <div class="stat-sub">${escapeHtml(reg ? reg.message : '')}</div>
      </div>
      <div class="stat">
        <div class="stat-label">报名人数</div>
        <div class="stat-value num">${total}</div>
        <div class="stat-sub">${escapeHtml(!registrationCountsReady ? '报名站人数暂时无法更新，请稍后重试' : league ? (counts[league.id] || 0) + ' 人报名「' + league.name + '」' : '')}</div>
      </div>
    `;
  }

   

  function renderLeagues() {
    const leagues = cfg.leagues || [];
    if (!leagues.length) {
      log.leagues.innerHTML = '<div class="empty">还没有联赛，点右上角「新增联赛」加一场。</div>';
      return;
    }

    log.leagues.innerHTML = leagues.map((league, index) => `
      <article class="league" data-index="${index}"><p class="site-sync-note">本届赛事与报名站、Live 自动同步。可在任一后台修改名称和日程，同一届只保留一份赛事标识。</p>
        <div class="league-head">
          <span class="league-index">联赛 ${String(index + 1).padStart(2,'0')}</span>
          <div class="league-actions">
            <button class="btn btn-ghost btn-sm" type="button" data-act="open-now">设为开放 7 天</button>
            <button class="btn btn-ghost btn-sm" type="button" data-act="close-now">设为截止</button>
            <button class="btn btn-danger btn-sm" type="button" data-act="remove">删除</button>
          </div>
        </div>
        <div class="fields">
          <label><span class="cell-label">报名状态</span><select class="input" data-field="registration.control">${[['schedule','按时间开放'],['paused','暂停报名'],['closed','已截止']].map(([value,label])=>`<option value="${value}"${(league.registration?.control||'schedule')===value?' selected':''}>${label}</option>`).join('')}</select></label>
          <label>
            <span class="cell-label">联赛名称</span>
            <input class="input" data-field="name" maxlength="80" required value="${escapeHtml(league.name || '')}" placeholder="SRC 2026 秋季联赛">
          </label>
          <label>
            <span class="cell-label">开始时间（倒计时目标）</span>
            <input class="input" type="datetime-local" data-field="startsAt" value="${escapeHtml(isoToLocalInput(league.startsAt))}">
          </label>
          <label>
            <span class="cell-label">报名开始（留空=不限）</span>
            <input class="input" type="datetime-local" data-field="registration.opensAt"
                   value="${escapeHtml(isoToLocalInput(league.registration && league.registration.opensAt))}">
          </label>
          <label>
            <span class="cell-label">报名截止（留空=不限）</span>
            <input class="input" type="datetime-local" data-field="registration.closesAt"
                   value="${escapeHtml(isoToLocalInput(league.registration && league.registration.closesAt))}">
          </label>
        </div>
      </article>
    `).join('');
  }

  function ensureRegistration(league) {
    if (!league.registration || typeof league.registration !== 'object') league.registration = {};
    return league.registration;
  }

   
  log.leagues.addEventListener('input', (event) => {
    const card = event.target.closest('.league');
    if (!card) return;
    const index = Number(card.dataset.index);
    const field = event.target.dataset.field;
    if (!field || !cfg.leagues[index]) return;

    if(field==='syncSites'){cfg.leagues[index].syncSites=event.target.checked;markDirty();return;}
    if (field.startsWith('registration.')) {
      const key = field.split('.')[1];
      ensureRegistration(cfg.leagues[index])[key] = key==='control'?event.target.value:localInputToIso(event.target.value);
    } else {
      cfg.leagues[index][field] = field === 'startsAt' ? localInputToIso(event.target.value) : event.target.value;
    }
    markDirty();
  });

  log.leagues.addEventListener('click', (event) => {
    const button = event.target.closest('[data-act]');
    if (!button) return;
    const card = button.closest('.league');
    const index = Number(card.dataset.index);
    const league = cfg.leagues[index];
    if (!league) return;

    if (button.dataset.act === 'remove') {
      if (!confirm(`确定删除「${league.name || '这场联赛'}」吗？`)) return;
      cfg.leagues.splice(index, 1);
      renderLeagues();
      markDirty();
      return;
    }

    const now = new Date();
    const reg = ensureRegistration(league);
    if (button.dataset.act === 'open-now') {
      reg.control='schedule';
      reg.opensAt = localInputToIso(dateToLocalInput(new Date(now.getTime() - 60000)));
      reg.closesAt = localInputToIso(dateToLocalInput(new Date(now.getTime() + 7 * 86400000)));
      toast('已改为「立即开放 7 天」，记得保存', 'ok');
    } else if (button.dataset.act === 'close-now') {
      reg.control='closed';
      reg.closesAt = localInputToIso(dateToLocalInput(new Date(now.getTime() - 60000)));
      if (reg.opensAt && new Date(reg.opensAt) >= new Date(reg.closesAt)) reg.opensAt = '';
      toast('已改为「立即截止」，记得保存', 'ok');
    }
    renderLeagues();
    markDirty();
  });

  log.btnAddLeague.addEventListener('click', () => {
    const start = new Date(Date.now() + 30 * 86400000);
    start.setHours(19, 0, 0, 0);
    cfg.leagues = cfg.leagues || [];
    cfg.leagues.push({
      id: 'src-' + Date.now().toString(36),
      name: '新联赛',
      startsAt: localInputToIso(dateToLocalInput(start)),
      registration: { opensAt: '', closesAt: '' }, syncSites:true,
    });
    renderLeagues();
    markDirty();
    const last = log.leagues.querySelector('.league:last-child');
    if (last) {
      last.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const input = last.querySelector('[data-field="name"]');
      if (input) { input.focus(); input.select(); }
    }
  });

   

  function renderSiteFields() {
    const groups = [
      ['基础信息与倒计时',FIELDS.filter(field=>!field.path.startsWith('links.')&&!field.path.startsWith('messages.')&&!field.path.startsWith('content.filing.')&&field.type!=='boolean')],
      ['备案信息（三站共用）',FIELDS.filter(field=>field.path.startsWith('content.filing.'))],
      ['入口链接',FIELDS.filter(field=>field.path.startsWith('links.')||field.type==='boolean')],
      ['报名提示文案',FIELDS.filter(field=>field.path.startsWith('messages.'))]
    ];
    log.siteFields.innerHTML = groups.map(([title,fields])=>`<fieldset class="field-group"><legend>${title}</legend><div class="grid">${fields.map((field) => `
      <label>
        <span class="cell-label">${escapeHtml(field.label)}</span>
        ${field.type==='boolean'?`<select class="input" data-path="${field.path}" data-boolean><option value="true"${getPath(cfg,field.path)!==false?' selected':''}>开启（显示）</option><option value="false"${getPath(cfg,field.path)===false?' selected':''}>关闭（隐藏）</option></select>`:`<input class="input" data-path="${field.path}" value="${escapeHtml(getPath(cfg, field.path) || field.defaultValue || '')}"${field.externalUrl?' data-external-url maxlength="500" placeholder="'+escapeHtml(field.placeholder)+'"':field.maxLength?' maxlength="'+field.maxLength+'" placeholder="'+escapeHtml(field.placeholder)+'"':/url|logo|background/.test(field.path)?' placeholder="https://… 或 /assets/…"':''}>`}
      </label>
    `).join('')}</div></fieldset>`).join('');
  }

  log.siteFields.addEventListener('input', (event) => {
    const path = event.target.dataset.path;
    if (!path) return;
    setPath(cfg, path, event.target.hasAttribute('data-boolean') ? event.target.value==='true' : event.target.value);
    markDirty();
  });

   

  function renderFlow() {
    const items = cfg.eventFlow || [];
    flowIndex = Math.max(0,Math.min(flowIndex,items.length-1));
    $('btn-add-flow').disabled = items.length >= 6;
    $('flow-fields').innerHTML = items.map((item,i)=>`<article class="flow-edit-card" data-flow-edit="${i}">
      <div class="flow-edit-head"><strong>第 ${i+1} 条</strong><div class="flow-edit-actions"><button class="btn btn-ghost btn-sm" type="button" data-flow-action="up" aria-label="第 ${i+1} 条上移"${i===0?' disabled':''}>↑</button><button class="btn btn-ghost btn-sm" type="button" data-flow-action="down" aria-label="第 ${i+1} 条下移"${i===items.length-1?' disabled':''}>↓</button><button class="btn btn-danger btn-sm" type="button" data-flow-action="remove"${items.length===1?' disabled':''}>删除</button></div></div>
      <label><span class="cell-label">标题</span><input class="input" data-flow-field="title" maxlength="60" required value="${escapeHtml(item.title)}"></label>
      <label><span class="cell-label">正文（最多 600 字）</span><textarea class="input" data-flow-field="body" rows="4" maxlength="600" required>${escapeHtml(item.body)}</textarea></label>
      <label><span class="cell-label">详情链接（可留空）</span><input class="input" data-flow-field="url" maxlength="500" placeholder="/notices/rules/ 或 https://…" value="${escapeHtml(item.url || '')}"></label>
      <label><span class="cell-label">说明附图（可留空）</span><input class="input" data-flow-field="image" maxlength="500" placeholder="/assets/… 或 https://…" value="${escapeHtml(item.image || '')}"></label>
      <label><span class="cell-label">说明图标（留空使用默认图标）</span><input class="input" data-flow-field="icon" maxlength="500" placeholder="可留空，/assets/… 或 https://…" value="${escapeHtml(item.icon || '')}"></label>
      ${[['loopVideo','附图区域循环视频（可留空）']].map(([field,label])=>`<label><span class="cell-label">${label}</span><input class="input" data-flow-field="${field}" maxlength="500" placeholder="可留空，/assets/….mp4 或 https://…" value="${escapeHtml(item[field] || '')}"></label>`).join('')}
    </article>`).join('');
    previewFlow();
  }
  function safeUrl(value) {
    if (!value) return true;
    if (/^\/(?!\/)/.test(value) && !/[\\\s]/.test(value)) return true;
    try { return ['http:','https:'].includes(new URL(value).protocol); } catch { return false; }
  }
  function previewFlow() {
    const item = cfg.eventFlow[flowIndex];
    if (!item) return;
    $('flow-preview-number').textContent = '参赛说明';
    $('flow-preview-title').textContent = item.title || '标题预览';
    $('flow-preview-body').textContent = item.body || '正文预览';
    const image = $('flow-preview-image');
    const empty = $('flow-preview-empty');
    const url = item.image.trim();
    if (!url || !safeUrl(url)) {
      image.hidden = true; image.removeAttribute('src'); empty.hidden = false; empty.textContent = '图片预留';
    } else if (image.getAttribute('src') !== url) {
      image.hidden = true; empty.hidden = false; empty.textContent = '图片加载中…';
      image.onload = ()=>{ image.hidden=false;empty.hidden=true; };
      image.onerror = ()=>{ image.hidden=true;empty.hidden=false;empty.textContent='图片无法加载，请检查地址'; };
      image.src = url;
    }
    document.querySelectorAll('[data-flow-edit]').forEach(card=>card.classList.toggle('is-previewing',Number(card.dataset.flowEdit)===flowIndex));
  }
  $('flow-fields').addEventListener('focusin',event=>{
    const card = event.target.closest('[data-flow-edit]');
    if(card) {flowIndex=Number(card.dataset.flowEdit);previewFlow();}
  });
  $('flow-fields').addEventListener('input',event=>{
    const card = event.target.closest('[data-flow-edit]');
    const field = event.target.dataset.flowField;
    if(!card || !field) return;
    flowIndex = Number(card.dataset.flowEdit);
    cfg.eventFlow[flowIndex][field] = event.target.value;
    previewFlow();markDirty();
  });
  $('flow-fields').addEventListener('click',event=>{
    const button=event.target.closest('[data-flow-action]');
    if(!button) return;
    const index=Number(button.closest('[data-flow-edit]').dataset.flowEdit);
    const action=button.dataset.flowAction;
    if(action==='remove') {
      if(cfg.eventFlow.length===1 || !confirm('删除这条参赛说明？保存后生效。')) return;
      cfg.eventFlow.splice(index,1);flowIndex=Math.min(index,cfg.eventFlow.length-1);
    } else {
      const other=index+(action==='up'?-1:1);
      if(other<0 || other>=cfg.eventFlow.length) return;
      [cfg.eventFlow[index],cfg.eventFlow[other]]=[cfg.eventFlow[other],cfg.eventFlow[index]];
      flowIndex=other;
    }
    renderFlow();markDirty();
    $('flow-fields').querySelectorAll('[data-flow-field=title]')[flowIndex].focus();
  });
  $('btn-add-flow').addEventListener('click',()=>{
    if(cfg.eventFlow.length>=6) return;
    cfg.eventFlow.push({title:'',body:'',image:'',icon:'',loopVideo:''});flowIndex=cfg.eventFlow.length-1;
    renderFlow();markDirty();
    $('flow-fields').querySelectorAll('[data-flow-field=title]')[flowIndex].focus();
  });

   
  let championTeam='main';
  const championReserves=new WeakMap();
  function championPlayer(type){return type==='main'?{id:'',skin:'',pose:'fold'}:{id:'',avatar:''};}
  document.querySelectorAll('[data-champion-team-tab]').forEach(button=>button.addEventListener('click',()=>{
    championTeam=button.dataset.championTeamTab;
    document.querySelectorAll('[data-champion-team-tab]').forEach(tab=>tab.setAttribute('aria-pressed',String(tab===button)));
    renderChampions();
  }));
  document.querySelectorAll('[data-champion-sort]').forEach(button=>button.addEventListener('click',()=>{
    const direction=button.dataset.championSort==='asc'?1:-1;
    const number=season=>{const match=String(season).match(/(?:SRC\s*[- ]?\s*[BS]?\s*|第\s*)(\d+)/i)||String(season).match(/(\d+)/);return match?Number(match[1]):null;};
    cfg.champions[championTeam].sort((a,b)=>{const x=number(a.season),y=number(b.season);return x===null?(y===null?0:1):y===null?-1:direction*(x-y);});
    renderChampions();markDirty();
  }));
  function renderChampions() {
    const records=cfg.champions[championTeam];
    $('btn-add-champions').textContent='+ 添加'+(championTeam==='main'?'正赛':'B 系列赛')+'届次';
    $('btn-add-champions').disabled = records.length >= 12;
    if (!records.length) { $('champion-fields').innerHTML='<div class="empty">冠军资料暂未填写。首页保留空白展示位。</div>';return; }
    const playerFields=(player,index,type)=>`<div class="champion-edit-player" data-champion-player="${index}" data-team="${type}">
      <h4>${type==='main'?'正赛':'B 赛'}队员 ${index+1}</h4>
      <label><span class="cell-label">玩家 ID / UUID</span><input class="input" data-champion-field="id" maxlength="60" value="${escapeHtml(player.id)}" placeholder="Java 版玩家名或 UUID"></label>
      <div class="skin-lookup"><button type="button" class="btn btn-ghost btn-sm" data-skin-lookup>通过 ID 获取${type==='main'?'皮肤':'头像'}</button><img data-skin-preview hidden width="40" height="40" alt="玩家头像预览"></div>
      <p class="skin-lookup-status" data-skin-status role="status" aria-live="polite"></p>
      <label><span class="cell-label">${type==='main'?'皮肤 PNG':'头像'}地址</span><input class="input" data-champion-field="${type==='main'?'skin':'avatar'}" maxlength="500" value="${escapeHtml(player[type==='main'?'skin':'avatar'])}" placeholder="自动获取或手动填写 /assets/…"></label>
      ${type==='main'?`<label><span class="cell-label">静态姿势</span><select class="input" data-champion-field="pose">${[['fold','抱臂'],['wave','抬手'],['idle','站立'],['cheer','欢呼'],['salute','敬礼'],['run','奔跑定格'],['hero','叉腰'],['point','指向前方']].map(([value,label])=>`<option value="${value}"${player.pose===value?' selected':''}>${label}</option>`).join('')}</select></label>`:''}</div>`;
    $('champion-fields').innerHTML=records.map((record,index)=>`<article class="champion-edit-season" data-champion-record="${index}"><div class="panel-head"><label><span class="cell-label">${championTeam==='main'?'正赛':'B 系列赛'}届次 / 赛事名称</span><input class="input" data-champion-season maxlength="60" required value="${escapeHtml(record.season)}"></label><div class="champion-order-actions"><span class="cell-label">显示顺序 ${index+1}</span><button type="button" class="btn btn-ghost btn-sm" data-champion-action="move-up"${index===0?' disabled':''}>↑ 上移</button><button type="button" class="btn btn-ghost btn-sm" data-champion-action="move-down"${index===records.length-1?' disabled':''}>↓ 下移</button><button type="button" class="btn btn-danger btn-sm" data-champion-action="remove-season">删除本届</button></div></div><label class="champion-size-control"><span class="cell-label">冠军人数</span><select class="input" data-champion-size>${[3,4].map(size=>`<option value="${size}"${record.players.length===size?' selected':''}>${size} 人${size===4?' · 左、左前、右前、右':''}</option>`).join('')}</select></label><div class="champion-edit-grid">${record.players.map((player,i)=>playerFields(player,i,championTeam)).join('')}</div></article>`).join('');
  }
  $('btn-add-champions').addEventListener('click',()=>{
    if(cfg.champions[championTeam].length>=12)return;
    cfg.champions[championTeam].unshift({season:'',players:Array.from({length:4},()=>championPlayer(championTeam))});
    renderChampions();markDirty();$('champion-fields').querySelector('[data-champion-season]').focus();
  });
  $('champion-fields').addEventListener('change',event=>{
    if(!event.target.matches('[data-champion-size]'))return;
    const size=Number(event.target.value);if(![3,4].includes(size))return;
    const record=cfg.champions[championTeam][Number(event.target.closest('[data-champion-record]').dataset.championRecord)];
    const reserve=championReserves.get(record)||[];record.players.forEach((player,index)=>reserve[index]=player);championReserves.set(record,reserve);
    record.players=Array.from({length:size},(_,index)=>reserve[index]||championPlayer(championTeam));renderChampions();markDirty();
  });
  $('champion-fields').addEventListener('input',event=>{
    const card=event.target.closest('[data-champion-record]');if(!card)return;
    const record=cfg.champions[championTeam][Number(card.dataset.championRecord)];
    if(event.target.hasAttribute('data-champion-season'))record.season=event.target.value;
    else {
      const player=event.target.closest('[data-champion-player]');
      if(!player || !event.target.dataset.championField)return;
      const index=Number(player.dataset.championPlayer);
      record.players[index] ||= {id:'',skin:'',pose:'fold'};
      record.players[index][event.target.dataset.championField]=event.target.value;
    }
    markDirty();
  });
  $('champion-fields').addEventListener('click',event=>{
    const button=event.target.closest('[data-champion-action]');if(!button)return;
    const card=button.closest('[data-champion-record]'),index=Number(card.dataset.championRecord),record=cfg.champions[championTeam][index];
    if(['move-up','move-down'].includes(button.dataset.championAction)){const records=cfg.champions[championTeam],next=index+(button.dataset.championAction==='move-up'?-1:1);if(next<0||next>=records.length)return;[records[index],records[next]]=[records[next],records[index]];renderChampions();markDirty();$('champion-fields').querySelector('[data-champion-record="'+next+'"]')?.scrollIntoView({block:'nearest'});return;}
    if(button.dataset.championAction==='remove-season') {
      if(!confirm('删除这一届'+(championTeam==='main'?'正赛':'B 系列赛')+'冠军资料？保存后生效。'))return;
      cfg.champions[championTeam].splice(index,1);
    } else return;
    renderChampions();markDirty();
  });

  $('champion-fields').addEventListener('click',async event=>{
    const button=event.target.closest('[data-skin-lookup]');if(!button || button.disabled)return;
    const card=button.closest('[data-champion-player]'), season=card.closest('[data-champion-record]');
    const team=card.dataset.team, record=cfg.champions[team][Number(season.dataset.championRecord)];
    const player=record.players[Number(card.dataset.championPlayer)]||{id:'',skin:'',pose:'fold'}, field=team==='main'?'skin':'avatar';
    const requestedId=player.id, oldImage=player[field], status=card.querySelector('[data-skin-status]');
    const preview=card.querySelector('[data-skin-preview]');
    status.classList.remove('is-error');preview.hidden=true;
    if(!requestedId.trim()) {status.textContent='请先填写玩家 ID 或 UUID';card.querySelector('[data-champion-field=id]').focus();return;}
    const label=button.textContent;button.disabled=true;button.textContent='正在获取…';status.textContent='正在查询玩家资料…';
    const result=await api('/api/admin/skin/lookup',{method:'POST',body:JSON.stringify({player:requestedId})});
    button.disabled=false;button.textContent=label;
    if(!card.isConnected || !cfg.champions[team].includes(record) || !record.players.includes(player))return;
    if(player.id!==requestedId || player[field]!==oldImage) {status.textContent='填写内容已变化，请重新获取';return;}
    if(!result.ok) {
      if(result.status===401 || result.status===403) {status.textContent='请重新登录后获取皮肤';return;}
      player[field]=team==='main'?'/assets/default-player-skin.png':'/assets/default-player-avatar.svg';
      card.querySelector('[data-champion-field='+field+']').value=player[field];
      card.querySelector('[data-champion-field='+field+']').dispatchEvent(new Event('input',{bubbles:true}));
      preview.src='/assets/default-player-avatar.svg';preview.hidden=false;
      status.textContent=(result.body.message||'获取失败')+'，已换用默认皮肤，保存后生效';markDirty();return;
    }
    player.id=result.body.name;player[field]=result.body[field];
    card.querySelector('[data-champion-field=id]').value=player.id;
    card.querySelector('[data-champion-field='+field+']').value=player[field];
    card.querySelector('[data-champion-field='+field+']').dispatchEvent(new Event('input',{bubbles:true}));
    preview.onerror=()=>{preview.hidden=true;};preview.src=result.body.avatar;preview.hidden=false;
    status.textContent='已获取 '+result.body.name+'，保存后在首页生效';markDirty();
  });

   
  const contentLimits={notices:80,games:60,navigation:8,pages:30,members:40};
  function sectionsText(sections){return (sections||[]).map(s=>'## '+s.title+'\n'+s.paragraphs.join('\n')).join('\n\n');}
  function parseSections(value){
    const result=[];let current;
    for(const line of value.split(/\r?\n/)) {
      if(line.startsWith('## ')){current={title:line.slice(3).trim(),paragraphs:[]};result.push(current);}
      else if(line.trim()){if(!current){current={title:'正文',paragraphs:[]};result.push(current);}current.paragraphs.push(line.trim());}
    }
    return result;
  }
  function contentField(path,label,type='text',options={}) {
    const value=getPath(cfg,path),attr=`data-cms-path="${path}"`;
    if(type==='checkbox')return `<label class="cms-check"><input type="checkbox" ${attr}${value?' checked':''}> ${label}</label>`;
    if(type==='sections'||type==='textarea')return `<label class="cms-wide"><span class="cell-label">${label}</span><textarea class="input" rows="${type==='sections'?8:3}" ${attr}${type==='sections'?' data-cms-sections':''} maxlength="${type==='sections'?100000:1200}">${escapeHtml(type==='sections'?sectionsText(value):value||'')}</textarea></label>`;
    if(type==='select')return `<label><span class="cell-label">${label}</span><select class="input" ${attr}>${options.values.map(([v,l])=>`<option value="${v}"${v===(value||(path.endsWith('.pose')?'fold':''))?' selected':''}>${l}</option>`).join('')}</select></label>`;
    return `<label><span class="cell-label">${label}</span><input class="input" ${attr} type="${type}" value="${escapeHtml(value||'')}" maxlength="${options.max||500}"${options.required?' required':''}${options.slug?' pattern="[a-z0-9]+(-[a-z0-9]+)*"':''}${options.list?` list="${escapeHtml(options.list)}"`:''}></label>`;
  }
  function contentGame(path,mini=false) {
    const game=getPath(cfg,path);
    return `<div class="cms-grid">${contentField(path+'.name','游戏名称','text',{required:true,max:80})}${contentField(path+'.slug','访问标识（英文 / 数字）','text',{required:true,max:70,slug:true})}${contentField(path+'.category','分类')}${contentField(path+'.logo','Logo 图片地址')}${contentField(path+'.color','卡片底色','color')}${contentField(path+'.published','已发布','checkbox')}${contentField(path+'.intro','游戏简介','textarea')}${contentField(path+'.sections','游戏规则与计分说明','sections')}</div>${!mini?`<div class="cms-subgames"><h4>子游戏</h4>${(game.miniGames||[]).map((item,i)=>`<details class="cms-card"><summary>${escapeHtml(item.name)||'新子游戏'}</summary>${contentGame(path+'.miniGames.'+i,true)}<button type="button" class="btn btn-danger btn-sm" data-cms-remove="${path}.miniGames.${i}">删除子游戏</button></details>`).join('')}<button type="button" class="btn btn-ghost btn-sm" data-cms-mini="${path}">+ 添加子游戏</button></div>`:''}`;
  }
  function renderContent() {
    if(!cfg?.content)return;
    $('content-preparation').innerHTML=contentField('content.preparation.eyebrow','左侧小标题（可留空）','text',{max:80})+contentField('content.preparation.title','板块标题','text',{required:true,max:60})+contentField('content.preparation.lead','引导语（支持换行，可留空）','textarea')+[['introductionLabel','SRC 简介入口文字'],['rulesLabel','参赛须知入口文字'],['registrationLabel','关于报名入口文字'],['gamesLabel','游戏规则入口文字']].map(([key,label])=>contentField('content.preparation.'+key,label,'text',{required:true,max:60})).join('')+contentField('content.preparation.gamesIntro','游戏规则引导语（空行分段）','textarea');
    $('content-hero-icons').innerHTML=[['Red','红色队伍'],['Orange','橙色队伍'],['Yellow','黄色队伍'],['Green','绿色队伍'],['Cyan','青色队伍'],['Blue','蓝色队伍'],['Purple','紫色队伍'],['Pink','粉色队伍']].map(([key,label])=>contentField('content.media.hero'+key+'Icon',label+'图标')).join('');
    for(const key of ['notices','games','navigation','pages','members']) {
      const items=cfg.content[key];
      document.querySelector('[data-content-add='+key+']').disabled=items.length>=contentLimits[key];
      let prefix='';
      if(key==='navigation')prefix='<datalist id="homepage-sections">'+[['home','主页'],['event-flow','活动指南'],['games','游戏列表'],['champions','往届冠军'],['about','关于我们']].map(([id,label])=>`<option value="/#${id}">${label}</option>`).join('')+'</datalist>';
      if(key==='notices')prefix=`<div class="cms-settings"><h3>公告图片</h3><p class="panel-desc">支持填写图片地址或上传本地图片。上传后点击“保存并生效”。</p><div class="cms-grid">${contentField('content.media.noticeCover','公告默认封面（留空使用站点背景）')}</div></div>`;
      if(key==='pages')prefix=`<div class="cms-settings"><h3>现有栏目上线状态</h3><div class="cms-grid">${[['notices','通知公告'],['games','游戏列表'],['about','关于我们']].map(([id,label])=>contentField('content.pageSettings.'+id,label+'已上线','checkbox')).join('')}</div><h3>页面不可用提示</h3><div class="cms-grid">${contentField('content.unavailable.title','提示标题','text',{required:true,max:100})}${contentField('content.unavailable.button','返回主页按钮文字','text',{required:true,max:30})}${contentField('content.unavailable.message','提示说明','textarea')}</div></div>`;
      $('content-'+key).innerHTML=prefix+(items.length?items.map((item,i)=>{
        const p='content.'+key+'.'+i;
        let fields='';
        if(key==='games')fields=contentGame(p);
        else if(key==='members')fields=`<div class="cms-grid">${contentField(p+'.id','玩家 ID / UUID','text',{max:64})}${contentField(p+'.role','职务','text',{max:80})}${contentField(p+'.pose','人物动作','select',{values:[['fold','抱臂'],['idle','站立'],['wave','挥手'],['cheer','欢呼'],['salute','敬礼'],['run','奔跑姿势'],['hero','英雄站姿'],['point','指向']]})}${contentField(p+'.bio','成员介绍','textarea')}${contentField(p+'.skin','皮肤图片地址')}${contentField(p+'.avatar','头像图片地址')}${contentField(p+'.published','公开展示','checkbox')}</div><div class="cms-actions"><button type="button" class="btn btn-blue btn-sm" data-member-lookup="${p}">通过 ID 获取皮肤与头像</button><span data-member-status role="status"></span></div>`;
        else if(key==='navigation')fields=`<div class="cms-grid">${contentField(p+'.label','导航名称','text',{required:true,max:20})}${contentField(p+'.url','链接地址','text',{list:'homepage-sections'})}${contentField(p+'.visible','显示在导航栏','checkbox')}${contentField(p+'.newTab','新窗口打开','checkbox')}</div>`;
        else fields=`<div class="cms-grid">${contentField(p+'.title','标题','text',{required:true,max:100})}${contentField(p+'.slug','访问标识（英文 / 数字）','text',{required:true,slug:true,max:70})}${contentField(p+'.published','已发布 / 已上线','checkbox')}${key==='notices'?contentField(p+'.summary','公告摘要','textarea')+contentField(p+'.image','公告独立封面（留空使用默认封面）')+contentField(p+'.icon','首页规则图标（留空使用默认队伍图标）'):contentField(p+'.type','页面类型','select',{values:[['article','文章页面'],['embed','嵌入外部网站']]})+contentField(p+'.url','外部网站 HTTPS 地址（嵌入页面使用）')}${contentField(p+'.sections','正文','sections')}${key==='notices'?contentField(p+'.link.label','附加链接文字')+contentField(p+'.link.href','附加链接地址'):''}</div>`;
        return `<details class="cms-card" data-cms-card="${p}"><summary><strong>${escapeHtml(item.title||item.name||item.label||item.id)||'未命名'}</strong><span>${key==='navigation'?(item.visible?'显示':'隐藏'):(item.published?'已发布':'草稿')}</span></summary>${fields}<div class="cms-actions"><button type="button" class="btn btn-ghost btn-sm" data-cms-move="${p}" data-direction="-1"${i===0?' disabled':''}>上移</button><button type="button" class="btn btn-ghost btn-sm" data-cms-move="${p}" data-direction="1"${i===items.length-1?' disabled':''}>下移</button>${!['navigation','members'].includes(key)?`<a class="btn btn-ghost btn-sm" href="/${key}/${escapeHtml(item.slug)}/" target="_blank" rel="noopener">查看已保存页面 ↗</a>`:''}<button type="button" class="btn btn-danger btn-sm" data-cms-remove="${p}">删除</button></div></details>`;
      }).join(''):'<p class="empty">暂无内容，点击新增开始填写。</p>');
    }
    $('content-live').innerHTML=`<div class="cms-grid">${contentField('content.live.title','标题','text',{required:true,max:80})}${contentField('content.live.url','积分榜 HTTPS 网址')}${contentField('content.live.description','简短说明','textarea')}${contentField('content.live.disabled','暂停赛况嵌入','checkbox')}${contentField('content.media.liveFallbackIcon','赛况连接提示图标')}</div><p class="panel-desc">保存后可在主页查看。填写可访问且允许嵌入的 HTTPS 地址，并取消暂停后显示赛况。</p>`;
  }
  function newContentItem(type) {
    const slug='item-'+Date.now().toString(36);
    if(type==='members')return {id:'',role:'',bio:'',skin:'',avatar:'',pose:'fold',published:false};
    if(type==='navigation')return {label:'新导航',url:'/#home',visible:false,newTab:false};
    if(type==='games')return {slug,name:'新游戏',category:'综合趣味类',logo:'',color:'#f6ecd7',intro:'',published:false,sections:[],miniGames:[]};
    return {slug,title:type==='notices'?'新公告':'新页面',summary:'',type:'article',url:'',published:false,sections:[],...(type==='notices'?{image:'',icon:'',link:{label:'',href:''}}:{})};
  }
  $('admin-main').addEventListener('input',event=>{
    const field=event.target,path=field.dataset.cmsPath;if(!path)return;
    setPath(cfg,path,field.hasAttribute('data-cms-sections')?parseSections(field.value):field.type==='checkbox'?field.checked:field.value);markDirty();
    const card=field.closest('[data-cms-card]');
    if(card){const item=getPath(cfg,card.dataset.cmsCard),summary=card.querySelector('summary');summary.querySelector('strong').textContent=item.title||item.name||item.label||item.id||'未命名';summary.querySelector('span').textContent=card.dataset.cmsCard.includes('navigation')?(item.visible?'显示':'隐藏'):(item.published?'已发布':'草稿');}
  });
  $('admin-main').addEventListener('click',event=>{
    const button=event.target.closest('[data-content-add],[data-cms-remove],[data-cms-move],[data-cms-mini]');if(!button)return;
    const open=[...document.querySelectorAll('.cms-card[open]')].map(card=>card.dataset.cmsCard).filter(Boolean);
    if(button.dataset.contentAdd){const key=button.dataset.contentAdd;if(cfg.content[key].length>=contentLimits[key])return;cfg.content[key].push(newContentItem(key));open.push('content.'+key+'.'+(cfg.content[key].length-1));}
    else if(button.dataset.cmsMini){const game=getPath(cfg,button.dataset.cmsMini);game.miniGames||=[];if(game.miniGames.length>=30)return;game.miniGames.push(newContentItem('games'));}
    else {
      const path=button.dataset.cmsRemove||button.dataset.cmsMove,keys=path.split('.'),index=Number(keys.pop()),list=getPath(cfg,keys.join('.'));
      if(button.dataset.cmsRemove){if(!confirm('删除这项内容？保存后生效。'))return;list.splice(index,1);}
      else {const target=index+Number(button.dataset.direction);if(target<0||target>=list.length)return;[list[index],list[target]]=[list[target],list[index]];}
    }
    renderContent();open.forEach(path=>{const card=document.querySelector('[data-cms-card="'+path+'"]');if(card)card.open=true;});markDirty();
  });

  $('content-members').addEventListener('click',async event=>{
    const button=event.target.closest('[data-member-lookup]');if(!button||button.disabled)return;
    const path=button.dataset.memberLookup,member=getPath(cfg,path),card=button.closest('[data-cms-card]');
    const status=card.querySelector('[data-member-status]'),id=member.id,skin=member.skin,avatar=member.avatar;
    if(!id.trim()){status.textContent='请先填写玩家 ID 或 UUID';return;}
    button.disabled=true;status.textContent='正在查询…';
    const result=await api('/api/admin/skin/lookup',{method:'POST',body:JSON.stringify({player:id})});
    button.disabled=false;
    if(!card.isConnected||!cfg.content.members.includes(member))return;
    if(member.id!==id||member.skin!==skin||member.avatar!==avatar){status.textContent='资料已变化，请重新获取';return;}
    if(result.status===401||result.status===403){status.textContent='请重新登录后获取皮肤';return;}
    member.skin=result.ok?result.body.skin:'/assets/default-player-skin.png';
    member.avatar=result.ok?result.body.avatar:'/assets/default-player-avatar.svg';
    if(result.ok)member.id=result.body.name;
    for(const key of ['id','skin','avatar']) {
      const input=card.querySelector('[data-cms-path="'+path+'.'+key+'"]');input.value=member[key];
      input.dispatchEvent(new Event('input',{bubbles:true}));
    }
    card.querySelector('summary strong').textContent=member.id;
    status.textContent=result.ok?'皮肤与头像已获取，保存后生效':'获取失败，已使用问号皮肤，保存后生效';markDirty();
  });

   

  function renderLeagueFilter() {
    const selected = $('league-filter').value;
    const leagues = new Map((cfg.leagues || []).map(league => [league.id,league.name]));
    regs.forEach(record => { if(!leagues.has(record.leagueId)) leagues.set(record.leagueId,record.leagueName || record.leagueId); });
    $('league-filter').innerHTML = '<option value="">全部联赛</option>'+Array.from(leagues,([id,name])=>`<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join('');
    if (leagues.has(selected)) $('league-filter').value = selected;
  }

  function renderRegistrations() {
    const keyword = log.search.value.trim().toLowerCase();
    const list = regs.filter((r) => (!$('league-filter').value || r.leagueId === $('league-filter').value) && (!keyword || [r.ticket,r.name,r.mcId,r.qq,r.leagueName,r.note].join(' ').toLowerCase().includes(keyword)));
    const pages = Math.max(1,Math.ceil(list.length/pageSize));
    regPage = Math.min(regPage,pages-1);
    $('reg-page-status').textContent = `第 ${regPage+1} / ${pages} 页 · 每页 ${pageSize} 条`;
    $('reg-prev').disabled = regPage === 0;
    $('reg-next').disabled = regPage >= pages-1;
    log.btnCsv.disabled = !list.length;

    log.regSummary.textContent = `共 ${regs.length} 条报名记录 · 当前筛选 ${list.length} 条`;

    if (!list.length) {
      log.regBody.innerHTML = `<tr><td colspan="8" class="empty">${regs.length ? '没有匹配的记录' : '还没有人报名'}</td></tr>`;
      return;
    }

    log.regBody.innerHTML = list.slice(regPage*pageSize,(regPage+1)*pageSize).map((r) => `
      <tr>
        <td class="num">${escapeHtml(r.ticket)}</td>
        <td>${escapeHtml(r.name)}</td>
        <td>${escapeHtml(r.mcId)}</td>
        <td class="num">${escapeHtml(r.qq)}</td>
        <td class="dim">${escapeHtml(r.leagueName || r.leagueId)}</td>
        <td class="dim">${escapeHtml(r.note) || '—'}</td>
        <td class="dim">${escapeHtml(formatTime(r.createdAt))}</td>
        <td><button class="btn btn-danger btn-sm" type="button" data-ticket="${escapeHtml(r.ticket)}">删除</button></td>
      </tr>
    `).join('');
  }

  log.search.addEventListener('input', () => {regPage=0;renderRegistrations();});
  $('league-filter').addEventListener('change', () => {regPage=0;renderRegistrations();});
  $('reg-prev').addEventListener('click',()=>{regPage--;renderRegistrations();});
  $('reg-next').addEventListener('click',()=>{regPage++;renderRegistrations();});

  log.regBody.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-ticket]');
    if (!button) return;
    const ticket = button.dataset.ticket;
    if (!confirm(`删除报名记录 ${ticket}？`)) return;
    const result = await api('/api/admin/registration/' + encodeURIComponent(ticket), { method: 'DELETE' });
    if (!result.ok) return toast(result.body.message || '删除失败', 'error');
    regs = regs.filter((r) => r.ticket !== ticket);
    await refreshRegistrationCounts();
    renderStats(currentStatus);
    renderRegistrations();
    toast('已删除', 'ok');
  });

  log.btnCsv.addEventListener('click', () => {
    const query = new URLSearchParams({q:log.search.value.trim(),league:$('league-filter').value});
    window.open('/api/admin/registrations.csv?'+query, '_blank');
  });

   

  function markDirty() {
    const dirty = isDirty();
    log.dirty.textContent = dirty ? '有未保存的更改' : '所有更改已保存';
    log.dirty.classList.toggle('is-dirty', dirty);
    log.btnSave.disabled = !dirty || saving;
    if (!saving) log.btnSave.textContent = '保存并生效';
  }

  function validate() {
    document.querySelectorAll('#admin-main input, #admin-main textarea').forEach(input=>input.setCustomValidity(''));
    document.querySelectorAll('[data-path]').forEach(input=>{
      if (input.hasAttribute('data-external-url')) {
        const value=input.value.trim();
        let valid=input.value.length<=500 && !/[\u0000-\u001f\u007f\\]/.test(input.value);
        if(value) {
          try { const url=new URL(value);valid=valid && /^https?:\/\/[^/]/i.test(value) && !/\s/.test(value) && ['http:','https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password; } catch { valid=false; }
        }
        if(!valid) input.setCustomValidity('请填写不含账号密码的完整 http(s) 地址（最多 500 字），或留空');
      } else if (/\.url$|site\.(logo|background)$/.test(input.dataset.path) && !safeUrl(input.value.trim())) input.setCustomValidity('请填写 http(s) 链接或以 / 开头的站内路径');
    });
    document.querySelectorAll('[data-flow-field=image],[data-flow-field=icon],[data-flow-field=loopVideo],[data-flow-field=transitionNext],[data-flow-field=transitionPrev]').forEach(input=>{
      if(!safeUrl(input.value.trim())) input.setCustomValidity('请填写有效的图片或视频链接，或留空');
    });
    document.querySelectorAll('[data-champion-field=skin],[data-champion-field=avatar]').forEach(input=>{
      if(!safeUrl(input.value.trim()))input.setCustomValidity('请填写有效的图片地址，或留空');
    });
    document.querySelectorAll('.league').forEach(card=>{
      const start=card.querySelector('[data-field="registration.opensAt"]');
      const end=card.querySelector('[data-field="registration.closesAt"]');
      if(start.value && end.value && start.value>=end.value) end.setCustomValidity('报名截止必须晚于报名开始');
    });
    let invalid=document.querySelector('#admin-main :invalid');
    if(invalid) {
      selectPanel(invalid.closest('[data-admin-panel]').dataset.adminPanel);
      let parent=invalid.parentElement;while(parent){if(parent.tagName==='DETAILS')parent.open=true;parent=parent.parentElement;}
      const player=invalid.closest('[data-team]');
      if(player && player.dataset.team!==championTeam) {
        document.querySelector('[data-champion-team-tab='+player.dataset.team+']').click();
        invalid=document.querySelector('#admin-main :invalid');
      }
      invalid.focus();invalid.reportValidity();
      toast(invalid.validationMessage,'error');return false;
    }
    return true;
  }
  document.querySelector('#admin-main').addEventListener('input',event=>{
    if(event.target.setCustomValidity) event.target.setCustomValidity('');
  });
  async function save() {
    if (saving || !isDirty() || !validate()) return;
    saving = true;
    log.btnSave.disabled = true;
    log.btnSave.textContent = '保存中…';
    $('save-error').hidden = true;
    const submitted = JSON.stringify(cfg);
    const result = await api('/api/admin/config', { method: 'PUT', body: JSON.stringify({config:JSON.parse(submitted),revision}) });
    saving = false;
    log.btnSave.textContent = '保存并生效';
    if (!result.ok) {
      $('save-error').hidden = false;
      $('save-error').textContent = result.body.message || '保存失败，修改仍保留在本页。';
      toast(result.body.message || '保存失败', 'error');
      markDirty();
      return;
    }
    baseline = JSON.stringify(result.body.config);
    revision = result.body.revision;
    if (JSON.stringify(cfg) === submitted) cfg = result.body.config;
    currentStatus = result.body.status;
    renderStats(currentStatus);
    renderLeagueFilter();
    markDirty();
    if(!isDirty()) log.dirty.textContent = '已保存 · '+new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
    toast(isDirty() ? '已保存提交的版本，还有新修改待保存' : '已保存，官网立即生效', 'ok');
  }
  log.btnSave.addEventListener('click',save);
  document.addEventListener('keydown',event=>{
    if((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='s' && !log.app.hidden) {event.preventDefault();save();}
  });
  window.addEventListener('beforeunload',event=>{
    if(isDirty()) {event.preventDefault();event.returnValue='';}
  });

  log.btnReload.addEventListener('click', async () => {
    if (saving) return;
    if (JSON.stringify(cfg) !== baseline && !confirm('放弃所有未保存的更改？')) return;
    if (await load()) { $('save-error').hidden=true;toast('已重新载入', 'ok'); }
  });

   

  log.btnPassword.addEventListener('click', async () => {
    const current = log.pwCurrent.value;
    const next = log.pwNext.value;
    if (!current || !next) return toast('请填写当前密码和新密码', 'error');
    if(next.length<6) return toast('新密码至少 6 位','error');
    if(next!==$('pw-repeat').value) return toast('两次输入的新密码不一致','error');
    log.btnPassword.disabled = true;
    const result = await api('/api/admin/password', {
      method: 'POST',
      body: JSON.stringify({ current, next }),
    });
    log.btnPassword.disabled = false;
    if (!result.ok) return toast(result.body.message || '修改失败', 'error');
    log.pwCurrent.value = '';
    log.pwNext.value = '';
    $('pw-repeat').value = '';
    toast('密码已更新', 'ok');
  });

   

  // Refresh counts without reloading or overwriting the administrator's draft.
  let refreshingRegistrationCounts = false;
  async function refreshRegistrationCounts() {
    if (refreshingRegistrationCounts || log.app.hidden || document.hidden || !currentStatus) return;
    refreshingRegistrationCounts = true;
    try {
      const result = await api('/api/registration/count', {method:'GET'});
      if (result.ok && Number.isSafeInteger(result.body.total)) {
        counts = result.body.counts || {};
        registrationTotal = result.body.total;
        registrationCountsReady = result.body.ready !== false;
        renderStats(currentStatus);
      }
    } catch {} finally { refreshingRegistrationCounts = false; }
  }
  setInterval(refreshRegistrationCounts, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshRegistrationCounts(); });
  load();
})();
