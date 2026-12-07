// A read-only public SSE subscription shared by the broadcast scenes.
export class LiveFeed {
  constructor({ eventId = '', onData = () => {}, onStatus = () => {}, fetcher = (...args) => globalThis.fetch(...args),
    createSource = url => new EventSource(url), elapsed = () => performance.now(),
    schedule = (callback, ms) => setTimeout(callback, ms), cancel = timer => clearTimeout(timer) } = {}) {
    Object.assign(this, { eventId, onData, onStatus, fetcher, createSource, elapsed, schedule, cancel });
    this.stopped = true;
    this.generation = 0;
    this.serverAt = Date.now();
    this.anchorAt = elapsed();
    this.frozenAt = null;
    this.data = null;
  }
  now() { return this.frozenAt ?? this.serverAt + this.elapsed() - this.anchorAt; }
  status(state, message) { this.onStatus({ state, message, now: this.now() }); }
  clear(message) {
    this.data = null;
    this.onData(null);
    this.status('waiting', message);
  }
  start() { if (!this.stopped) return; this.stopped = false; this.connect(); }
  stop() {
    this.stopped = true;
    this.generation++;
    this.cancel(this.retry);
    this.controller?.abort();
    this.source?.close();
  }
  later() {
    this.cancel(this.retry);
    if (!this.stopped) this.retry = this.schedule(() => this.connect(), 5000);
  }
  offline(message) {
    this.frozenAt ??= this.now();
    this.status('offline', message);
    this.source?.close();
    this.later();
  }
  snapshot(snapshot) {
    if (!snapshot?.event || !Array.isArray(snapshot.players)) throw Error('Invalid public snapshot');
    if (this.eventId && snapshot.event.id !== this.eventId) return;
    if (Number.isFinite(snapshot.serverTime)) {
      this.serverAt = snapshot.serverTime;
      this.anchorAt = this.elapsed();
    }
    this.frozenAt = null;
    this.data = snapshot;
    this.status('live', '实时同步');
    this.onData(this.data);
  }
  update(patch) {
    if (!this.data || patch.event?.id !== this.data.event.id || patch.version < this.data.version) return;
    const players = new Map(this.data.players.map(p => [p.id, p]));
    for (const id of patch.removed || []) players.delete(id);
    for (const player of patch.players || []) players.set(player.id, player);
    this.data = { ...this.data, ...patch, players: [...players.values()] };
    this.onData(this.data);
  }
  async connect() {
    if (this.stopped) return;
    const token = ++this.generation;
    this.cancel(this.retry);
    this.source?.close();
    this.controller?.abort();
    const controller = this.controller = new AbortController();
    const timeout = this.schedule(() => controller.abort(), 8000);
    this.status('connecting', '连接 Live…');
    try {
      const response = await this.fetcher('/api/v1/events', { cache: 'no-store', credentials: 'omit', signal: controller.signal });
      if (!response.ok) throw Error('Public events unavailable');
      const list = await response.json();
      if (this.stopped || token !== this.generation) return;
      const target = this.eventId || list.activeEventId;
      if (!list.events?.some(event => event.id === target)) {
        this.clear(this.eventId ? '所选赛事暂不可用' : '等待赛事公布');
        this.later();
        return;
      }
      const query = this.eventId ? `?${new URLSearchParams({ eventId: this.eventId })}` : '';
      const source = this.source = this.createSource('/api/v1/stream' + query);
      const on = (name, handler) => source.addEventListener(name, event => {
        if (this.stopped || token !== this.generation) return;
        try { handler(JSON.parse(event.data)); }
        catch { this.offline('数据同步中断 · 正在重连'); }
      });
      on('hello', hello => {
        if (Number.isFinite(hello.serverTime)) { this.serverAt = hello.serverTime; this.anchorAt = this.elapsed(); }
      });
      on('snapshot', snapshot => this.snapshot(snapshot));
      on('update', patch => this.update(patch));
      on('events', list => {
        const target = this.eventId || list.activeEventId;
        if (!list.events?.some(event => event.id === target)) {
          this.clear(this.eventId ? '所选赛事暂不可用' : '等待赛事公布');
          source.close();
          this.later();
        } else if (!this.eventId && this.data?.event.id !== target) {
          this.data = null;
          this.onData(null);
          this.status('connecting', '正在切换主联赛');
        }
      });
      source.onerror = () => {
        if (!this.stopped && token === this.generation) this.offline('连接中断 · 正在重连');
      };
    } catch {
      if (!this.stopped && token === this.generation) this.offline('连接失败 · 正在重连');
    } finally {
      this.cancel(timeout);
    }
  }
}
