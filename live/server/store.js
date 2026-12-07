import { publicEvent, scoresHidden } from '../public/score-privacy.js';


import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import config from './config.js';
import { FORMAT } from '../public/catalog.js';
import { scoreboard } from '../public/tournament.js';
import { personalTotal } from '../public/scoring.js';
import {hasRosterPublication, publicRosterPlayers, publicRosterEvent} from './roster-publication.js';

const SCHEMA_VERSION = 1;

 
function normalizeId(raw) {
  if (raw.id) return String(raw.id).trim().toLowerCase();
  return String(raw.name || '').trim().toLowerCase();
}

 
function comparePlayers(a, b) {
  if (b.score !== a.score) return b.score - a.score;
  const ak = Number(a.stats?.kills) || 0;
  const bk = Number(b.stats?.kills) || 0;
  if (bk !== ak) return bk - ak;
  return String(a.name).localeCompare(String(b.name), 'zh-CN');
}

 
const UUID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

function defaultAvatar(player) {
  if (player.avatar === 'black') return '/black-avatar.svg';
   
  const identity = UUID_RE.test(player.id) ? player.id : player.name;
  return `/api/v1/avatar/${encodeURIComponent(identity)}`;
}

export class Store extends EventEmitter {
  constructor(options = {}) {
    super();
    this.dataFile = options.dataFile || config.dataFile;
    this.storage = options.storage;
    this.persistDelay = options.persistDelay ?? config.persistDelay;
    this.seed = options.seed ?? config.seed;
     
    this.players = new Map();
    this.event = {
      id: 'default',
      name: 'SRC 实时排行榜',
      game: 'Minecraft',
      status: 'live',
      startedAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.version = 0;
    this._saveTimer = null;
    this._dirty = false;
     
    this._lastRanks = new Map();
  }

   

  load() {
    try {
      if (!(this.storage ? this.storage.exists(this.dataFile) : fs.existsSync(this.dataFile))) {
        if (this.seed === 'demo') this._seed();
        this._recomputeRanks();
        this._lastRanks = new Map([...this.players.values()].map(p => [p.id, p.rank]));
        this._dirty = true;
        this.saveNow();
        return { loaded: false, seeded: this.players.size };
      }
      const raw = this.storage ? this.storage.read(this.dataFile) : JSON.parse(fs.readFileSync(this.dataFile, 'utf8'));
      if (raw.schemaVersion && raw.schemaVersion > SCHEMA_VERSION) {
        throw new Error(`数据文件版本 ${raw.schemaVersion} 高于当前支持的 ${SCHEMA_VERSION}`);
      }
      if (raw.event) this.event = structuredClone(raw.event);
      this.players.clear();
      for (const p of raw.players || []) {
        const player = this._hydrate(p);
        if (player) this.players.set(player.id, player);
      }
      this.version = Number(raw.version) || 0;
      this._recomputeRanks();
      this._lastRanks = new Map([...this.players.values()].map(p => [p.id, p.rank]));
      return { loaded: true, players: this.players.size };
    } catch (err) {
      if (this.storage) throw err;
       
      try {
        if (!this.storage && fs.existsSync(this.dataFile)) {
          const backup = `${this.dataFile}.corrupt-${Date.now()}`;
          fs.renameSync(this.dataFile, backup);
          console.error(`[store] 数据文件解析失败，已备份到 ${backup}`);
        }
      } catch {   }
      this.players.clear();
      this._dirty = true;
      return { loaded: false, error: String(err?.message || err), players: 0 };
    }
  }

  _hydrate(p) {
    if (!p || !p.name) return null;
    const id = normalizeId(p);
    return {
      id,
      name: String(p.name),
      team: p.team ? String(p.team) : null,
      score: Number(p.score) || 0,
      stats: p.stats && typeof p.stats === 'object' ? { ...p.stats } : {},
      online: Boolean(p.online),
      avatar: p.avatar || null,
      streamUrl: p.streamUrl || '',
      lastSeen: Number(p.lastSeen) || Date.now(),
      joinedAt: Number(p.joinedAt) || Date.now(),
      hist: Array.isArray(p.hist) ? p.hist.slice(-config.historyPoints) : [],
      rank: 0,
      prevRank: 0,
      lastDelta: 0,
      lastChangeAt: 0,
      revision: 0,
    };
  }

  _seed() {
    const demo = [
      ['Steve', '红队', 1280, { kills: 14, deaths: 4, blocks: 320, playtime: 5400 }],
      ['Alex', '蓝队', 1245, { kills: 12, deaths: 3, blocks: 288, playtime: 5400 }],
      ['Herobrine', '红队', 1190, { kills: 13, deaths: 6, blocks: 210, playtime: 5100 }],
      ['Notch', '黄队', 1105, { kills: 9, deaths: 5, blocks: 401, playtime: 5400 }],
      ['Dream', '绿队', 1042, { kills: 11, deaths: 7, blocks: 155, playtime: 4800 }],
      ['Technoblade', '绿队', 986, { kills: 10, deaths: 8, blocks: 190, playtime: 4500 }],
      ['Ph1LzA', '蓝队', 921, { kills: 7, deaths: 6, blocks: 260, playtime: 4200 }],
      ['CaptainSparklez', '黄队', 864, { kills: 6, deaths: 9, blocks: 233, playtime: 3900 }],
      ['Grian', '红队', 798, { kills: 5, deaths: 7, blocks: 512, playtime: 3600 }],
      ['MumboJumbo', '蓝队', 742, { kills: 4, deaths: 5, blocks: 640, playtime: 3300 }],
      ['TommyInnit', '黄队', 688, { kills: 8, deaths: 11, blocks: 96, playtime: 3000 }],
      ['Wilbur', '绿队', 615, { kills: 3, deaths: 6, blocks: 178, playtime: 2700 }],
    ];
    const t0 = Date.now();
    for (const [name, team, score, stats] of demo) {
      const player = this._hydrate({ name, team, score, stats, online: true, lastSeen: t0, joinedAt: t0 });
      player.hist = [score];
      this.players.set(player.id, player);
    }
    this.event = {
      id: 'demo',
      name: 'SRC 实时排行榜 · 演示数据',
      game: 'Minecraft',
      status: 'live',
      startedAt: t0,
      updatedAt: t0,
    };
  }

  markDirty() {
    this._dirty = true;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      try { this.saveNow(); } catch (error) { console.error('[store] 保存失败，将重试:', error.message); this.markDirty(); }
    }, this.persistDelay);
    this._saveTimer.unref?.();
  }

  saveNow() {
    if (!this._dirty) return;
    this._dirty = false;
    const payload = {
      schemaVersion: SCHEMA_VERSION,
      version: this.version,
      savedAt: Date.now(),
      event: this.event,
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        team: p.team,
        score: p.score,
        stats: p.stats,
        online: p.online,
        avatar: p.avatar,
        streamUrl: p.streamUrl,
        lastSeen: p.lastSeen,
        joinedAt: p.joinedAt,
        hist: p.hist,
      })),
    };
     
    const tmp = `${this.dataFile}.tmp`;
    try {
      if (this.storage) { this.storage.write(this.dataFile, payload); return; }
      fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, this.dataFile);
    } catch (err) {
      this._dirty = true;
      throw err;
    }
  }

  async saveNowAsync() {
    this.saveNow();
  }

   

   
  _orderedPlayers() {
    const players = [...this.players.values()];
    if (this.event.format === FORMAT && this.event.tournament) return scoreboard(this.event.tournament, players).players.map(player => this.players.get(player.id));
    return players.sort(comparePlayers);
  }

  _recomputeRanks() {
    if (this.event.format === FORMAT && this.event.tournament?.phase !== 'archived') {
      for (const player of this.players.values()) player.score = personalTotal(this.event.tournament, player);
    }
    const list = this._orderedPlayers();
    let rank = 0;
    let prevScore = null;
    list.forEach((p, i) => {
      if (p.score !== prevScore) {
        rank = i + 1;
        prevScore = p.score;
      }
      if (p.rank !== rank) {
        p.prevRank = p.rank || 0;
      }
      p.rank = rank;
    });
    return list;
  }

   
  _public(p, { history = true } = {}) {
    const out = {
      id: p.id,
      name: p.name,
      team: p.team,
      score: p.score,
      rank: p.rank,
      prevRank: p.prevRank,
      rankDelta: (p.prevRank || p.rank) - p.rank,
      lastDelta: p.lastDelta,
      lastChangeAt: p.lastChangeAt,
      stats: p.stats,
      online: p.online,
      avatar: defaultAvatar(p),
      avatarMode: p.avatar === 'black' ? 'black' : 'auto',
      streamUrl: p.streamUrl || '',
      lastSeen: p.lastSeen,
      joinedAt: p.joinedAt,
    };
    if (this.event.tournament?.rounds?.some(scoresHidden)) { out.lastDelta=0; out.rankDelta=0; out.prevRank=out.rank; out.stats={}; if(history)out.hist=[]; }
    else if (history) out.hist = p.hist;
    return out;
  }

  summary({admin = false} = {}) {
    const players = admin ? [...this.players.values()] : publicRosterPlayers(this);
    let online = 0;
    let totalScore = 0;
    let topScore = 0;
    for (const p of players) {
      if (p.online) online += 1;
      totalScore += p.score;
      if (p.score > topScore) topScore = p.score;
    }
    return {
      players: players.length,
      online,
      totalScore,
      topScore,
      avgScore: players.length ? Math.round(totalScore / players.length) : 0,
    };
  }

  

  snapshot(opts = {}) {
    const ordered = this._recomputeRanks();
    const admin = opts.admin === true;
    const visible = admin ? [...this.players.values()] : publicRosterPlayers(this);
    const ids = new Set(visible.map(player => player.id));
    const ranked = ordered.filter(player => ids.has(player.id));
    const publicRanks = new Map(); let rank = 0, score = null;
    ranked.forEach((player, index) => {if (player.score !== score) rank = index + 1; score = player.score; publicRanks.set(player.id, rank);});
    const {
      limit = config.maxLimit,
      offset = 0,
      q = '',
      team = '',
      sort = 'rank',
      order = null,
      history = true,
      onlineOnly = false,
    } = opts;

    let list = [...ranked];

    if (q) {
      const needle = String(q).toLowerCase();
      list = list.filter(
        (p) => p.name.toLowerCase().includes(needle)
          || String(p.team || '').toLowerCase().includes(needle),
      );
    }
    if (team) {
      const t = String(team).toLowerCase();
      list = list.filter((p) => String(p.team || '').toLowerCase() === t);
    }
    if (onlineOnly) list = list.filter((p) => p.online);

    if (sort !== 'rank') {
      const key = sort === 'name' ? 'name' : sort === 'team' ? 'team' : (sort === 'score' ? 'score' : sort);
       
      const textColumn = key === 'name' || key === 'team';
      const dir = (order || (textColumn ? 'asc' : 'desc')) === 'desc' ? -1 : 1;
      list.sort((a, b) => {
        let av;
        let bv;
        if (key === 'name' || key === 'team') {
          av = String(a[key] || '');
          bv = String(b[key] || '');
          return av.localeCompare(bv, 'zh-CN') * dir;
        }
        av = Number(a.stats?.[key] ?? a[key]) || 0;
        bv = Number(b.stats?.[key] ?? b[key]) || 0;
        if (av === bv) return a.rank - b.rank;
        return (av - bv) * dir;
      });
    }

    const total = list.length;
    const page = list.slice(offset, offset + limit);
    const teamBoard = this.event.format === FORMAT ? scoreboard(this.event.tournament, visible).teams : null;
    const teams = teamBoard ? teamBoard.map(team => team.name) : [...new Set(visible.map((p) => p.team).filter(Boolean))].sort();

    return {
      event: admin ? publicEvent(this.event) : publicRosterEvent(this),
      version: this.version,
      updatedAt: this.event.updatedAt,
      summary: this.summary({admin}),
      ...(teamBoard ? { teamScores: teamBoard.map(({ members, ...team }) => team) } : {}),
      teams,
      total,
      offset,
      limit,
      players: page.map((p) => {
        const player = this._public(p, {history});
        if (!admin && hasRosterPublication(this)) Object.assign(player, {rank: publicRanks.get(p.id), prevRank: publicRanks.get(p.id), rankDelta: 0});
        return player;
      }),
    };
  }

  getPlayer(idOrName, {admin = false} = {}) {
    const key = String(idOrName || '').trim().toLowerCase();
    if (!admin && hasRosterPublication(this)) return this.snapshot({limit: this.players.size || 1}).players.find(player => player.id === key || player.name.toLowerCase() === key) || null;
    const direct = this.players.get(key);
    if (direct) return this._public(direct, { history: true });
    for (const p of this.players.values()) {
      if (p.name.toLowerCase() === key) return this._public(p, { history: true });
    }
    return null;
  }

   

  

  applyIngest(payload = {}) {
    const entries = Array.isArray(payload.players) ? payload.players
      : Array.isArray(payload) ? payload : [];
    const mode = ['set', 'max', 'add'].includes(payload.mode) ? payload.mode : 'add';
    const now = Date.now();

    if (payload.event && typeof payload.event === 'object') {
      const allowed = ['name', 'game', 'status', 'scheduledAt', 'description', 'currentGame', 'round', 'totalRounds', 'streamUrl'];
      for (const k of allowed) {
        if (payload.event[k] !== undefined) this.event[k] = payload.event[k];
      }
      if (payload.event.status === 'live' && !this.event.startedAt) this.event.startedAt = now;
    }

     
    const seen = new Set();
     
    const touched = new Set();
    let created = 0;
    let matched = 0;

    for (const raw of entries) {
      if (!raw || (!raw.name && !raw.id)) continue;
      const id = normalizeId(raw);
      if (!id) continue;
      seen.add(id);

      let p = this.players.get(id);
      if (!p) {
         
        p = this._hydrate({
          id,
          name: raw.name || raw.id,
          team: raw.team,
          score: 0,
          stats: {},
          online: raw.online !== false,
          joinedAt: now,
          lastSeen: now,
        });
        if (!p) continue;
        this.players.set(id, p);
        p.hist = [];
        created += 1;
      } else {
        matched += 1;
      }

      const before = p.score;
      const hadDelta = raw.delta !== undefined && raw.delta !== null;
      const hadScore = raw.score !== undefined && raw.score !== null;

      if (hadDelta) p.score += Number(raw.delta) || 0;
      if (hadScore) {
        const value = Number(raw.score) || 0;
        if (mode === 'set') p.score = value;
        else if (mode === 'max') p.score = Math.max(p.score, value);
        else if (!hadDelta) p.score = value;  
      }

      if (raw.team !== undefined) p.team = raw.team ? String(raw.team) : null;
      if (raw.avatar !== undefined) p.avatar = raw.avatar || null;
      if (raw.streamUrl !== undefined) p.streamUrl = raw.streamUrl || '';
      if (raw.online !== undefined) p.online = Boolean(raw.online);
      if (raw.name) p.name = String(raw.name);

      if (raw.stats && typeof raw.stats === 'object') {
        Object.assign(p.stats, raw.stats);
      }
      if (raw.statsDelta && typeof raw.statsDelta === 'object') {
        for (const [k, v] of Object.entries(raw.statsDelta)) {
          p.stats[k] = (Number(p.stats[k]) || 0) + (Number(v) || 0);
        }
      }

      const scoreChanged = p.score !== before;
      if (scoreChanged) {
        p.lastDelta = p.score - before;
        p.lastChangeAt = now;
        p.hist.push(p.score);
        if (p.hist.length > config.historyPoints) p.hist.splice(0, p.hist.length - config.historyPoints);
        p.revision += 1;
      }
      touched.add(id);
      p.lastSeen = Number(raw.ts) || now;
    }

    let removed = 0;
    if (payload.replace === true) {
       
      for (const id of [...this.players.keys()]) {
        if (!seen.has(id)) {
          this.players.delete(id);
          touched.delete(id);
          removed += 1;
        }
      }
    }

    this.version += 1;
    this.event.updatedAt = now;

    const beforeRanks = new Map(this._lastRanks);
    const ordered = this._recomputeRanks();
    this._lastRanks = new Map(ordered.map((p) => [p.id, p.rank]));

    const patch = this._buildPatch({ touched, beforeRanks, removed, created });
    this.markDirty();
    this.publishUpdate(patch);
    return { version: this.version, changed: touched.size, created, removed, matched };
  }

  _buildPatch({ touched, beforeRanks, removed, created }) {
    const changedIds = new Set(touched);

     
    const rankMoved = [];
    for (const p of this.players.values()) {
      const before = beforeRanks.get(p.id);
      if (before !== undefined && before !== p.rank) {
        rankMoved.push(p.id);
        changedIds.add(p.id);
      }
    }

    const players = [];
    for (const id of changedIds) {
      const p = this.players.get(id);
      if (!p) continue;
       
      const before = beforeRanks.get(id);
      const pub = this._public(p, { history: true });
      pub.rankDelta = before === undefined ? 0 : before - p.rank;
      pub.isNew = before === undefined;
      players.push(pub);
    }

    return {
      type: 'update',
      version: this.version,
      updatedAt: this.event.updatedAt,
      event: publicEvent(this.event),
      summary: this.summary({admin: true}),
      players,
      removed: removed > 0 ? [...beforeRanks.keys()].filter((id) => !this.players.has(id)) : [],
      ranks: this._orderedPlayers().map((p) => [p.id, p.rank]),
      created,
      rankMoved,
    };
  }

  publishUpdate(patch) {
     
    try { this.saveNow(); }
    catch (error) {
      if (this.storage?.exists(this.dataFile)) {
        this.players.clear();
        this.load();
        this._dirty = false;
      }
      throw error;
    }
    if (this.deferredUpdates) this.deferredUpdates.push(patch);
    else this.emit('update', patch);
  }

   

   
  sweepOffline(timeoutMs = 90000) {
    const now = Date.now();
    let changed = 0;
    const touched = new Set();
    for (const p of this.players.values()) {
      if (p.online && now - p.lastSeen > timeoutMs) {
        p.online = false;
        changed += 1;
        touched.add(p.id);
      }
    }
    if (changed) {
      this.version += 1;
      this.event.updatedAt = now;
      const patch = this._buildPatch({ touched, beforeRanks: new Map(this._lastRanks), removed: 0, created: 0 });
      this.markDirty();
      this.publishUpdate(patch);
    }
    return changed;
  }

   
  reset({ keepEvent = true } = {}) {
    const beforeRanks = new Map([...this.players].map(([id, p]) => [id, p.rank]));
    this.players.clear();
    this._lastRanks = new Map();
    this.version += 1;
    this.event.updatedAt = Date.now();
    if (!keepEvent) {
      this.event = {
        id: this.event.id, name: 'SRC 实时排行榜', game: 'Minecraft', published: this.event.published,
        status: 'live', startedAt: Date.now(), updatedAt: Date.now(),
      };
    }
    this.markDirty();
    const patch = this._buildPatch({ touched: new Set(), beforeRanks, removed: beforeRanks.size, created: 0 });
    this.publishUpdate(patch);
    return { ok: true, version: this.version };
  }
}

export { SCHEMA_VERSION, comparePlayers, defaultAvatar };
export default Store;
