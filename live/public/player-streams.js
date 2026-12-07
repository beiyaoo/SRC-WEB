import { api, esc } from './common.js';
import { avatar } from './avatars.js';
import { bilibiliRoom, bilibiliPlayer, usesBilibiliMobilePlayer, streamWindow } from './bilibili.js';

export class PlayerStreamsView {
  constructor(host, { clock = Date.now, loadStreams = id => api('/streams?eventId=' + encodeURIComponent(id)) } = {}) {
    this.host = host;
    this.clock = clock;
    this.loadStreams = loadStreams;
    this.mobilePlayer = usesBilibiliMobilePlayer();
    this.currentEventId = null;
    this.windowVisible = false;
    this.liveMatch = false;
    this.players = [];
    this.suspension = null;
    this.embedded = new URLSearchParams(location.search).has('embed');
    this.active = !this.embedded;
    this.generation = 0;
    this.streamSerial = 0;
    this.collapsed = false;
    host.addEventListener('click', event => {
      if (event.target.closest('#playerStreamsToggle')) {
        this.collapsed = !this.collapsed; this.render(); return;
      }
      const button = event.target.closest('[data-stream-player]');
      if (button) { this.selectedId = button.dataset.streamPlayer; this.render(); }
    });
    window.addEventListener('message', event => {
      const frame = this.host.querySelector('#playerStreamFrame');
      if (!frame || event.source !== frame.contentWindow || event.origin !== 'https://www.bilibili.com'
        || typeof event.data !== 'string' || event.data.length > 4096 || !event.data.startsWith('playerOperation-')) return;
      try {
        const message = JSON.parse(event.data.slice('playerOperation-'.length));
        const status = this.host.querySelector('#playerStreamStatus');
        if (message.type === 'liveStateChange') {
          const labels = { 0: '未开播', 1: '直播中', 2: '轮播中' };
          if (Object.hasOwn(labels, message.value?.status)) status.textContent = labels[message.value.status];
        } else if (message.type === 'NotAutoPlay') status.textContent = '点击播放器开始播放';
      } catch {}
    });
  }
  viewWindow() { return streamWindow(this.event, this.clock(), this.currentEventId); }
  available() { return this.viewWindow().visible; }
  liveHighlight(window = this.viewWindow()) {
    if (!this.active || !window.visible || window.phase !== 'live' || (!this.players.length && !this.suspension) || this.host.hidden) return false;
    if (typeof this.host.checkVisibility === 'function') return this.host.checkVisibility({checkOpacity: true, checkVisibilityCSS: true});
    return this.host.getClientRects().length > 0;
  }
  setCurrentEvent(id) { this.currentEventId = id; return this.tick(); }
  tick() {
    const window = this.viewWindow(), wasVisible = this.windowVisible;
    const changed = window.visible !== wasVisible || this.liveHighlight(window) !== this.liveMatch;
    if (changed) {
      this.render(window, {keepHidden: wasVisible && window.visible});
      if (!wasVisible && this.windowVisible) void this.refresh();
    }
    return changed;
  }
  setActive(active) { this.active = active && !this.embedded; this.render(); }
  setEvent(event, roster = []) {
    const changed = this.event?.id !== event?.id;
    const wasAvailable = this.available();
    this.event = event;
    this.roster = new Set(roster.map(player => player.id));
    this.rosterPlayers = new Map(roster.map(player => [player.id, player]));
    if (changed) { this.generation++; this.players = []; this.selectedId = null; this.lastStreams = null; this.suspension = null; }
    if (this.lastStreams) this.setStreams(this.lastStreams);
    else { this.players = this.players.filter(player => player.kind === 'official' || player.role === 'substitute' || this.roster.has(player.id)); this.render(); }
    if (event && (changed || (!wasAvailable && this.available()))) void this.refresh();
  }
  async refresh() {
    const id = this.event?.id, token = this.generation, serial = this.streamSerial;
    if (!id) return;
    try {
      const value = await this.loadStreams(id);
      if (this.event?.id === id && token === this.generation && serial === this.streamSerial) this.setStreams(value);
    } catch { /* SSE reconnect will retry the list without interrupting playback. */ }
  }
  setStreams(value) {
    if (!value || value.eventId !== this.event?.id || !Array.isArray(value.players)) return;
    if (Object.hasOwn(value, 'activeEventId')) this.currentEventId = value.activeEventId;
    if (JSON.stringify(value) !== JSON.stringify(this.lastStreams)) this.streamSerial++;
    this.lastStreams = value;
    this.suspension = value.suspension && typeof value.suspension === 'object' && !Array.isArray(value.suspension) ? value.suspension : null;
    const seen = new Set();
    this.players = value.players.flatMap(player => {
      const room = bilibiliRoom(player?.streamUrl);
      if (!room || seen.has(player.id)) return [];
      if (player.id === 'official') {
        if (player.kind !== 'official' || room.streamUrl !== bilibiliRoom(this.event.streamUrl)?.streamUrl) return [];
        seen.add(player.id);
        return [{ id: 'official', kind: 'official', name: '官方视角', team: '', ...room }];
      }
      const substitute = player.role === 'substitute';
      if (substitute) {
        if (!/^(?:[a-f\d]{32}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/i.test(player.id)
          || typeof player.name !== 'string' || !/^[A-Za-z0-9_]{3,16}$/.test(player.name)) return [];
      } else if (!this.roster.has(player.id)) return [];
      seen.add(player.id);
      const profile = substitute ? player : this.rosterPlayers.get(player.id);
      return [{ id: player.id, name: String(profile.name), team: String(profile.team || ''), avatar: profile.avatar, role: substitute ? 'substitute' : 'member', ...room }];
    });
    this.players.sort((a, b) => Number(b.kind === 'official') - Number(a.kind === 'official'));
    this.render();
  }
  render(window = this.viewWindow(), {keepHidden = false} = {}) {
    this.windowVisible = window.visible;
    const suspended = !!this.suspension;
    const visible = this.active && this.windowVisible && (this.players.length > 0 || suspended) && !(keepHidden && this.host.hidden);
    this.host.hidden = !visible;
    this.liveMatch = visible && this.liveHighlight(window);
    this.host.classList.toggle('is-live-match', this.liveMatch);
    if (!visible) {
      this.host.replaceChildren(); this.frameKey = ''; this.rosterKey = '';
      return;
    }
    const selected = this.players.find(player => player.id === this.selectedId) || this.players[0];
    if (selected && (!suspended || !this.selectedId)) this.selectedId = selected.id;
    if (!this.host.querySelector('#playerStreamsToggle')) {
      this.host.innerHTML = '<span class="src-live-orbit" aria-hidden="true"></span><div class="player-stream-heading"><div><span class="eyebrow">LIVE STREAMS</span><h2 id="playerStreamsTitle">赛事直播</h2></div><div class="player-stream-actions"><span id="playerStreamCount"></span><button id="playerStreamsToggle" class="button" type="button" aria-controls="playerStreamsBody" aria-expanded="true">收起直播</button></div></div><div id="playerStreamsBody"><p id="playerStreamsSuspension" class="player-stream-suspension" role="status" hidden></p><div id="playerStreamsContent"><div class="stream-player-list" aria-label="选择直播视角"></div><div class="player-stream-video"></div><div class="player-stream-footer"><div><strong id="playerStreamName"></strong><span id="playerStreamStatus" role="status">B站官方播放器</span></div><a id="playerStreamRoom" class="button primary" target="_blank" rel="noopener noreferrer">前往B站直播间 ↗</a></div></div></div>';
    }
    const rosterKey = JSON.stringify(this.players);
    const list = this.host.querySelector('.stream-player-list');
    if (this.rosterKey !== rosterKey) {
      list.replaceChildren(...this.players.map(player => {
        const button = document.createElement('button');
        button.type = 'button'; button.dataset.streamPlayer = player.id;
        button.setAttribute('aria-label', `观看 ${player.name} 的直播`);
        if (player.kind === 'official') {
          button.className = 'stream-official';
          button.innerHTML = '<strong>官方视角</strong>';
        } else {
          const subtitle = player.role === 'substitute' ? player.team && player.team !== '替补' ? `${player.team} · 替补` : '替补' : player.team;
          button.innerHTML = `<span><strong>${esc(player.name)}</strong><small>${esc(subtitle)}</small></span>`;
          button.prepend(avatar(player, 'small'));
        }
        const orbit = document.createElement('span'); orbit.className = 'src-live-orbit'; orbit.setAttribute('aria-hidden', 'true'); button.append(orbit);
        return button;
      }));
      this.rosterKey = rosterKey;
    }
    for (const button of list.querySelectorAll('[data-stream-player]')) {
      const active = button.dataset.streamPlayer === this.selectedId;
      button.classList.toggle('selected', active); button.setAttribute('aria-pressed', String(active));
    }
    const official = this.players.some(player => player.kind === 'official');
    const playerCount = this.players.length - Number(official);
    this.host.querySelector('#playerStreamCount').textContent = `当前有 ${playerCount} 位选手正在直播`;
    const toggle = this.host.querySelector('#playerStreamsToggle');
    toggle.textContent = this.collapsed ? '展开直播' : '收起直播';
    toggle.setAttribute('aria-expanded', String(!this.collapsed));
    this.host.querySelector('#playerStreamsBody').hidden = this.collapsed;
    this.host.classList.toggle('is-collapsed', this.collapsed);
    this.host.classList.toggle('is-suspended', suspended);
    this.host.querySelector('#playerStreamsContent').hidden = suspended;
    const notice = this.host.querySelector('#playerStreamsSuspension');
    notice.hidden = !suspended;
    if (suspended) {
      const gameName = typeof this.suspension.gameName === 'string' ? this.suspension.gameName.trim() : '';
      notice.textContent = typeof this.suspension.message === 'string' && this.suspension.message.trim()
        ? this.suspension.message : `当前${gameName}游戏正在进行中，暂时无法显示直播，请等待游戏结束后再观看。`;
      this.host.querySelector('#playerStreamRoom').removeAttribute('href');
    } else notice.textContent = '';
    if (this.collapsed || suspended) {
      this.host.querySelector('#playerStreamFrame')?.remove();
      this.frameKey = '';
      return;
    }
    let frame = this.host.querySelector('#playerStreamFrame');
    if (!frame) {
      frame = document.createElement('iframe');
      frame.id = 'playerStreamFrame';
      frame.dataset.playerMode = this.mobilePlayer ? 'mobile' : 'activity';
      frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
      frame.allowFullscreen = true;
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      this.host.querySelector('.player-stream-video').append(frame);
    }
    const frameKey = this.event.id + ':' + selected.id + ':' + selected.roomId + ':' + (this.mobilePlayer ? 'mobile' : 'activity');
    if (this.frameKey !== frameKey) {
      frame.src = bilibiliPlayer(selected.roomId, {mobile: this.mobilePlayer});
      frame.title = `${selected.name} 的B站直播`;
      this.host.querySelector('#playerStreamStatus').textContent = 'B站官方播放器';
      this.frameKey = frameKey;
    }
    this.host.querySelector('#playerStreamName').textContent = selected.name;
    this.host.querySelector('#playerStreamRoom').href = selected.streamUrl;
  }
}
