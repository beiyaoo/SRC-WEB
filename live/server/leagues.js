import { publicEvent } from '../public/score-privacy.js';
import { migrateTeamNames } from './team-migration.js';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import Store from './store.js';
import config from './config.js';
import { eventFields, fail } from './validation.js';
import { FORMAT, catalogGames, defaultGames } from '../public/catalog.js';
import { newTournament, rosterCheck, teamSize } from '../public/tournament.js';
import { migrateScores } from './score-migration.js';
import { LeagueDatabase } from './database.js';
import { mergeSiteGames } from './site-games.js';
import {initializeRosterPublication, publicRosterEvent, publicRosterPlayers} from './roster-publication.js';

export class Leagues extends EventEmitter {
  constructor(dataFile = config.dataFile) {
    super();
    this.dataFile = dataFile;
    this.storage = new LeagueDatabase(dataFile);
    this.manifestFile = `${dataFile}.events.json`;
    this.stores = new Map();
    this.siteGames = [];
    this.entries = [];
    if (this.storage.exists(this.manifestFile)) {
      const manifest = this.storage.read(this.manifestFile);
      this.activeId = manifest.activeId;
      this.entries = manifest.entries;
      for (const entry of this.entries) {
        if (!entry.legacy && !/^[a-f0-9-]{36}$/.test(entry.id)) throw new Error('联赛索引 ID 无效');
        const file = entry.legacy ? dataFile : this.fileFor(entry.id);
        if (!this.storage.exists(file)) throw new Error(`联赛存档丢失：${file}`);
        const store = new Store({ dataFile: file, seed: 'empty', storage: this.storage });
        const loaded = store.load();
        if (!loaded.loaded) throw new Error(`联赛存档无法读取：${file}`);
        this.attach(store, entry.id);
      }
    } else {
      const legacy = new Store({ dataFile, storage: this.storage });
      const result = legacy.load();
      if (result.error) throw new Error(result.error);
      legacy.event.published = true;
      legacy.markDirty(); legacy.saveNow();
      this.activeId = legacy.event.id;
      this.entries = [{ id: this.activeId, legacy: true }];
      this.attach(legacy, this.activeId);
      this.saveManifest();
    }
     
    if (!this.storage.db.prepare("SELECT 1 FROM metadata WHERE key='format-initialized'").get() && ![...this.stores.values()].some(s => s.event.format === FORMAT)) {
      const event = this.create({ name: 'SRC 冠军联赛 · S01', description: '八支队伍，三十二位选手。冠军之路，从这里出发。' });
      const store = this.get(event.id, true);
      store.event.published = true; store.event.announcement = true;
      store.markDirty(); store.saveNow(); this.activeId = event.id; this.saveManifest();
    }
    this.storage.db.prepare("INSERT OR IGNORE INTO metadata VALUES('format-initialized','1')").run();
    this.reconcileActive();
  }
  fileFor(id) { return path.join(path.dirname(this.dataFile), 'leagues', `${id}.json`); }
  attach(store, id) {
    migrateTeamNames(store);
    migrateScores(store);
    if (initializeRosterPublication(store)) store.saveNow();
    const tournament = store.event.tournament;
    if (store.event.format === FORMAT && tournament) {
      const current = catalogGames(tournament);
      const additions = defaultGames().filter(game => ['star-battle', 'parkour-temple'].includes(game.id) && !current.some(saved => saved.id === game.id));
      if (additions.length || current.length !== tournament.games?.length) {
        tournament.games = [...current, ...additions];
        store.markDirty(); store.saveNow();
      }
    }
    this.stores.set(id, store);
    store.on('update', patch => this.emit('update', { ...patch, eventId: id }));
  }
  saveManifest() {
    this.storage.write(this.manifestFile, { schemaVersion: 1, activeId: this.activeId, entries: this.entries });
  }
  get(id = this.activeId, admin = false) {
    const store = this.stores.get(id);
    if (!store || (!admin && !this.isPublic(id))) fail('联赛不存在或尚未发布', 404);
    return store;
  }
  isPublic(id) { const store=this.stores.get(id);return !!store&&store.event.published&&store.event.format===FORMAT&&!store.event.siteLink?.missing; }
  reconcileActive() {
    if(this.isPublic(this.activeId))return;
    const next=this.list()[0]?.id||null;if(next===this.activeId)return;
    const previous=this.activeId;this.activeId=next;
    try{this.saveManifest();}catch(error){this.activeId=previous;throw error;}
  }
  list(admin = false) {
    return [...this.stores.values()].filter(s => admin || this.isPublic(s.event.id))
      .map(s => ({ ...(admin ? publicEvent(s.event) : publicRosterEvent(s)), ...s.summary({admin}), teams: new Set((admin ? [...s.players.values()] : publicRosterPlayers(s)).map(p => p.team).filter(Boolean)).size, active: s.event.id === this.activeId }))
      .sort((a, b) => (b.createdAt || b.startedAt || 0) - (a.createdAt || a.startedAt || 0));
  }
  create(body, siteLink = null) {
    const fields = eventFields(body, true);
    if ((fields.round || 0) > (fields.totalRounds ?? 8)) fail('当前局数不能超过总局数');
    const id = randomUUID();
    const store = new Store({ dataFile: this.fileFor(id), seed: 'empty', storage: this.storage });
    store.event = { id, name: fields.name, game: 'Minecraft', status: 'upcoming', published: false, createdAt: Date.now(), updatedAt: Date.now(), scheduledAt: null, description: '', currentGame: '', round: 0, totalRounds: 8, ...fields };
    if(siteLink)store.event.siteLink=structuredClone(siteLink);
    store.event.format = FORMAT; store.event.tournament = newTournament(fields.teamSize ?? 4);
    if (this.siteGames.length) store.event.tournament.games = mergeSiteGames(store.event.tournament, this.siteGames);
    delete store.event.teamSize;
    if (fields.status === 'ended') store.event.tournament.phase = 'archived';
    initializeRosterPublication(store, {newEvent: true});
    store.event.totalRounds = 8; store.event.round = 0;
    const entry = { id };
    try {
      this.storage.transaction(() => {
        store.markDirty(); store.saveNow();
        this.entries.push(entry);
        this.saveManifest();
      });
    } catch (error) { this.entries = this.entries.filter(item => item !== entry); throw error; }
    this.attach(store, id);
    this.emit('events');
    return store.event;
  }
  validateUpdate(id, body) {
    const store = this.get(id, true);
    const fields = eventFields(body);
    if (fields.teamSize !== undefined && store.event.format !== FORMAT) fail('请在 SRC 八队联赛中设置每队人数');
    if (store.event.format === FORMAT) {
      if (fields.teamSize !== undefined && fields.teamSize !== teamSize(store.event.tournament)) {
        if (store.event.mcSync || store.event.tournament.phase !== 'setup' || store.event.tournament.rounds.length) fail('开赛或绑定 MC 后不能修改每队人数，请为下赛季新建赛事',409);
        rosterCheck([...store.players.values()], false, fields.teamSize);
      }
      if (fields.totalRounds !== undefined && fields.totalRounds !== 8) fail('SRC 固定进行八个常规小游戏');
      if (fields.round !== undefined && fields.round !== store.event.round) fail('当前局数由比赛进程自动推进');
      if (fields.status !== undefined && fields.status !== store.event.status) fail('请使用赛事控制台推进比赛状态');
      if (fields.currentGame !== undefined && fields.currentGame !== store.event.currentGame) fail('当前项目由游戏投票决定');
    }
    const merged = { ...store.event, ...fields };
    if (merged.round > merged.totalRounds) fail('当前局数不能超过总局数');
    return fields;
  }
  update(id, body) {
    const fields=this.validateUpdate(id,body),store=this.get(id,true);
    if (fields.teamSize !== undefined) {
      store.event.tournament.teamSize = fields.teamSize;
      delete fields.teamSize;
    }
    store.applyIngest({ event: fields }); store.saveNow();
    this.emit('events');
    return store.event;
  }
  publish(id) {
    const store = this.get(id, true);
    if (store.event.format === FORMAT) rosterCheck([...store.players.values()],false,teamSize(store.event.tournament));
    if(!store.players.size)fail('请先添加至少一位选手');
    store.event.published = true;
    store.event.publishedAt ||= Date.now();
    store.applyIngest({ players: [] }); store.saveNow();
    this.emit('events');
    return store.event;
  }
  activate(id) {
    this.get(id);
    const previous = this.activeId;
    try { this.activeId = id; this.saveManifest(); }
    catch (error) { this.activeId = previous; throw error; }
    this.emit('events');
  }
  remove(id, confirmName, confirmInProgress = false) {
    const store=this.get(id,true);
    if(confirmName!==store.event.name) fail('请确认要删除的赛事名称',409);
    if(!['setup','archived','finished'].includes(store.event.tournament?.phase) && store.event.status!=='ended' && confirmInProgress !== true) fail('比赛进行中，请重新打开删除窗口，确认删除进行中的赛事',409);
    const previousEntries=this.entries, previousActive=this.activeId;
    try {
      this.storage.transaction(()=>{
        this.entries=this.entries.filter(entry=>entry.id!==id);
        if(this.activeId===id) this.activeId=this.list().find(event=>event.id!==id)?.id||null;
        this.storage.db.prepare('DELETE FROM documents WHERE key=?').run(this.storage.key(store.dataFile));
        this.storage.db.prepare('DELETE FROM sync_receipts WHERE event_id=?').run(id);
        if(store.event.siteLink?.sourceId) this.storage.db.prepare('INSERT OR REPLACE INTO metadata VALUES(?,?)').run('deleted-site-event:'+store.event.siteLink.sourceId,JSON.stringify({eventId:id,at:Date.now()}));
        this.saveManifest();
      });
    } catch(error) { this.entries=previousEntries; this.activeId=previousActive; throw error; }
    clearTimeout(store._saveTimer); store._saveTimer=null; store._dirty=false;
    store.removeAllListeners(); this.stores.delete(id); this.emit('events');
  }
  saveAll() { for (const store of this.stores.values()) store.saveNow(); this.saveManifest(); }
}
