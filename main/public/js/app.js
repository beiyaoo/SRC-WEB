 

(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

   
  var ASSET_VERSION = '10';

  var el = {
    logo: $('logo'),
    tagline: $('tagline'),
    countdown: $('countdown'),
    countdownDays: $('countdown-days'),
    countdownUnit: $('countdown-unit'),
    countdownTimer: $('countdown-timer'),
    countdownLabel: $('countdown-label'),
    countdownLeague: $('countdown-league'),
    schedule: $('schedule'),
    scheduleList: $('schedule-list'),
    btnBilibili: $('btn-bilibili'),
    btnBilibiliText: $('btn-bilibili-text'),
    btnBilibiliTop: $('btn-bilibili-top'),
    btnRegister: $('btn-register'),
    btnRegisterText: $('btn-register-text'),
    btnLive: $('btn-live'),
    btnLiveTop: $('btn-live-top'),
    btnLiveText: $('btn-live-text'),
    btnOpenSource: $('btn-open-source'),
    fineprint: $('fineprint'),
    mask: $('modal-mask'),
    modalTitle: $('modal-title'),
    modalDesc: $('modal-desc'),
    btnQQ: $('btn-qq'),
    toast: $('toast'),
  };

  var FALLBACK_QQ = 'https://qm.qq.com/q/SRC';
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var state = {
    site: null,
    links: {},
    status: null,
    registeredCount: 0,
    clockOffset: 0,
    timer: null,
    lastFocused: null,
    lastDays: null,
    lastTimer: null,
    lastSchedule: null,
    refreshTimer: null,
  };

   

  function serverNow() { return Date.now() + state.clockOffset; }

  function pad(n) { return n < 10 ? '0' + n : String(n); }

   
  function formatCountdown(ms) {
    var total = Number(ms);
    if (!isFinite(total) || total < 0) total = 0;
    var days = Math.floor(total / 86400000);
    var hours = Math.floor((total % 86400000) / 3600000);
    var minutes = Math.floor((total % 3600000) / 60000);
    var seconds = Math.floor((total % 60000) / 1000);
    return pad(days) + ':' + pad(hours) + ':' + pad(minutes) + ':' + pad(seconds);
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

   
  function asset(url) {
    if (!url) return url;
    return url + (url.indexOf('?') >= 0 ? '&' : '?') + 'v=' + ASSET_VERSION;
  }

   
  function formatStart(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function formatWindow(reg) {
    if (!reg || (!reg.opensAt && !reg.closesAt)) return '';
    var from = reg.opensAt ? formatStart(reg.opensAt) : '';
    var to = reg.closesAt ? formatStart(reg.closesAt) : '';
    if (from && to) return from + ' ~ ' + to;
    return from || to;
  }

   
  function bump(node) {
    if (!node || reduceMotion) return;
    node.classList.remove('is-bump');
    void node.offsetWidth;
    node.classList.add('is-bump');
  }

  var toastTimer = null;
  function toast(message, kind) {
    if (!el.toast) return;
    el.toast.textContent = message;
    el.toast.className = 'toast' + (kind ? ' is-' + kind : '');
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.hidden = true; }, 3600);
  }

  function setLink(node, url) {
    if (!node) return;
    if (url) {
      node.setAttribute('href', url);
      node.removeAttribute('aria-disabled');
    } else {
      node.setAttribute('href', '#');
      node.setAttribute('aria-disabled', 'true');
    }
  }

  function registerUrl() {
    return (state.links.register && state.links.register.url) || '';
  }

   
  function openExternal(url) {
    // noopener may return null even when the new tab opened successfully.
    window.open(url, '_blank', 'noopener');
  }

   

  function renderSite(data) {
    state.site = data.site || {};
    state.links = data.links || {};
    state.status = data.status || null;
    state.registeredCount = data.registeredCount || 0;

    var site = state.site;
    if (el.btnOpenSource) el.btnOpenSource.hidden = data.openSourceVisible === false;
    if (site.logo && el.logo) el.logo.src = asset(site.logo);
    if (site.logo) {
      document.querySelector('.topbar-mark').src = asset(site.logo);
    }
    if (site.logoAlt && el.logo) el.logo.alt = site.logoAlt;
    if (site.tagline) el.tagline.textContent = site.tagline;
    if (site.title) document.title = site.title + ' | ' + (site.tagline || '');

    var links = state.links;
    setLink(el.btnBilibili, links.bilibili && links.bilibili.url);
    setLink(el.btnBilibiliTop, links.bilibili && links.bilibili.url);
    setLink(el.btnLive, links.live && links.live.url);
    setLink(el.btnLiveTop, links.live && links.live.url);
    if (el.btnLiveText && links.live && links.live.label) {
      el.btnLiveText.textContent = links.live.label;
    }
    if (el.btnBilibiliText && links.bilibili && links.bilibili.label) {
      el.btnBilibiliText.textContent = links.bilibili.label;
    }
    if (el.btnRegisterText && links.register && links.register.label) {
      el.btnRegisterText.textContent = links.register.label;
    }
    setLink(el.btnQQ, (links.qqGroup && links.qqGroup.url) || FALLBACK_QQ);

    renderStatus();
    startTicker();
  }

  function renderStatus() {
    var status = state.status;
    if (!status) return;

    var cd = status.countdown || {};
    var waiting = cd.waiting || cd.targetMs === null;
    setText(el.countdownLabel, waiting ? '下一场 SRC 联赛' : (cd.prefix || '距离下次SRC联赛开始还有'));
    setText(el.countdownUnit, cd.unit || '天');

    var started = cd.started || waiting;
    el.countdown.classList.toggle('is-started', !!started);
    el.countdown.classList.toggle('is-waiting', !!waiting);
    el.countdownUnit.hidden = !!started;
    el.countdownTimer.hidden = !!started;

    if (started) {
      setText(el.countdownDays, waiting ? '即将到来' : (cd.startedText || '联赛已经开始啦！'));
      setText(el.countdownTimer, '');
    } else {
       
      setText(el.countdownDays, Number.isFinite(cd.days) ? String(cd.days) : '');
      state.lastDays = el.countdownDays.textContent;
      setText(el.countdownTimer, formatCountdown(cd.targetMs - serverNow()));
      state.lastTimer = el.countdownTimer.textContent;
    }

    var league = status.league;
    if (el.countdownLeague) {
      setText(el.countdownLeague, league ? league.name : '赛程筹备中');
    }

    renderSchedule(status);

    var reg = status.registration || {};
    var windowText = league ? formatWindow(league.registration) : '';
    var parts = [];
    if (windowText) parts.push('报名时间 ' + windowText);
    else if (reg.message) parts.push(reg.message);
    if (state.registeredCount > 0) parts.push('已报名 ' + state.registeredCount + ' 人');
    setText(el.fineprint, parts.join(' · '));
  }

  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }
   
  function renderSchedule(status) {
    if (!el.schedule || !el.scheduleList) return;
    var list = status.upcoming || [];

    if (!list.length) {
      el.schedule.hidden = true;
      return;
    }

    el.schedule.hidden = false;
    var markup = list.map(function (item, index) {
      var d = new Date(item.startsAt);
      if (isNaN(d.getTime())) return '';
      var isNext = index === 0 || item.isNext;
      return '<li class="schedule-item' + (isNext ? ' is-next' : '') + '">' +
        '<span class="schedule-dot" aria-hidden="true"></span>' +
        '<div class="schedule-body">' +
          '<div class="schedule-when">' +
            '<span class="schedule-date">' + (d.getMonth() + 1) + '月' + d.getDate() + '日</span>' +
            '<span class="schedule-time">' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + '</span>' +
          '</div>' +
          '<div class="schedule-name">' + escapeHtml(item.name) + '</div>' +
        '</div>' +
        (isNext ? '<span class="schedule-tag">倒计时中</span>' : '') +
        '</li>';
    }).join('');
    if (state.lastSchedule !== markup) {
      el.scheduleList.innerHTML = markup;
      state.lastSchedule = markup;
    }
  }

  function startTicker() {
    if (state.timer) clearInterval(state.timer);
    tick();
    state.timer = setInterval(tick, 250);
  }

  function tick() {
    var status = state.status;
    if (!status || !status.countdown || status.countdown.targetMs === null) return;
    var cd = status.countdown;
    var remaining = cd.targetMs - serverNow();

    if (remaining <= 0) {
       
      status.upcoming = (status.upcoming || []).filter(function (item) { return item.startsAtMs > serverNow(); });
      var next = status.upcoming[0] || null;
      status.league = next;
      cd.targetMs = next ? next.startsAtMs : null;
      cd.waiting = !next; cd.started = !next;
      cd.days = next ? Math.floor((next.startsAtMs - serverNow()) / 86400000) : null;
      status.registration = {open:false,message:next?'正在更新报名状态':'当前暂没有可报名的联赛'};
      state.registeredCount = 0; state.lastTimer = null;
      renderStatus();
      refreshStatus().catch(function () {});
      return;
    }

    var days = Math.floor(remaining / 86400000);
    var daysText = String(days);
    var timerText = formatCountdown(remaining);

    if (daysText !== state.lastDays) {
      el.countdownDays.textContent = daysText;
      state.lastDays = daysText;
    }

    if (timerText !== state.lastTimer) {
      var minuteChanged = !state.lastTimer || state.lastTimer.slice(0, 8) !== timerText.slice(0, 8);
      el.countdownTimer.textContent = timerText;
      if (minuteChanged && state.lastTimer !== null) bump(el.countdownTimer);
      state.lastTimer = timerText;
    }
  }

   

  function openModal() {
    state.lastFocused = document.activeElement;
    el.mask.hidden = false;
    document.body.style.overflow = 'hidden';
    var target = el.mask.querySelector('.btn');
    if (target) target.focus();
  }

  function closeModal() {
    el.mask.hidden = true;
    document.body.style.overflow = '';
    if (state.lastFocused && state.lastFocused.focus) state.lastFocused.focus();
  }

  function openNotice(title, desc) {
    el.modalTitle.textContent = title || '当前暂没有可报名的联赛';
    el.modalDesc.textContent = desc || '';
    setLink(el.btnQQ, (state.links.qqGroup && state.links.qqGroup.url) || FALLBACK_QQ);
    openModal();
  }

   
  function closedReason(reg) {
    var desc = (reg && reg.message) || '';
    if (reg && reg.state === 'closed' && reg.closesAt) {
      desc += (desc ? '（' : '') + formatStart(reg.closesAt) + ' 截止' + (desc ? '）' : '');
    } else if (reg && reg.state === 'not_open_yet' && reg.opensAt) {
      desc += (desc ? '（' : '') + formatStart(reg.opensAt) + ' 开启' + (desc ? '）' : '');
    }
    return desc;
  }

   

  function refreshStatus() {
    return fetch('/api/league/status', { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (status) {
        if (!status || !status.registration || !status.countdown) throw new Error('赛事状态无效');
        if (status && status.serverTime) {
          state.clockOffset = new Date(status.serverTime).getTime() - Date.now();
        }
        state.status = status;
        renderStatus();
        return status;
      });
  }

   
  function goRegister() {
    var url = registerUrl();
    if (url) {
      openExternal(url);
       
      refreshStatus().then(function (status) {
        if (!status.registration.open) toast('报名通道刚刚关闭了，以官网状态为准', 'error');
      }).catch(function () {});
      return;
    }
    var msg = (state.status && state.status.registration && state.status.registration.message) || '';
    openNotice('报名入口准备中',
      (state.site && state.site.registerHint) ||
      '报名通道已开启，但管理员还没有配置外部登记链接，先加入 QQ 群获取最新消息。' +
      (msg ? '（' + msg + '）' : ''));
  }

   
  function onRegisterClick() {
    var reg = (state.status && state.status.registration) || {};

     
    if (reg.open) {
      goRegister();
      return;
    }

     
    el.btnRegister.disabled = true;
    refreshStatus()
      .then(function (status) {
        var fresh = (status && status.registration) || {};
        if (fresh.open) {
          goRegister();
        } else {
          openNotice('当前暂没有可报名的联赛', closedReason(fresh));
        }
      })
      .catch(function () { toast('无法连接服务器，请稍后再试', 'error'); })
      .finally(function () { el.btnRegister.disabled = false; });
  }

   

  function bindEvents() {
    el.btnRegister.addEventListener('click', onRegisterClick);

    document.addEventListener('click', function (event) {
      if (event.target.closest('a[aria-disabled="true"]')) {
        event.preventDefault();
        toast('入口暂未开放，请留意后续公告');
      }
    });

    el.mask.addEventListener('click', function (event) {
      if (event.target === el.mask) return closeModal();
      if (event.target.closest('[data-close]')) closeModal();
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !el.mask.hidden) closeModal();
    });

     
    window.addEventListener('focus', function () { refreshStatus().catch(function () {}); });
    state.refreshTimer = setInterval(function () { refreshStatus().catch(function () {}); }, 3000);
  }

   

  function boot() {
    bindEvents();

    window.siteDataPromise
      .then(function (data) {
        if (data.status && data.status.serverTime) {
          state.clockOffset = new Date(data.status.serverTime).getTime() - Date.now();
        }
        renderSite(data);
      })
      .catch(function () {
        toast('未能连接后端服务，页面显示为默认内容', 'error');
        el.countdownDays.textContent = '--';
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
