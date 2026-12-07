import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

 
export class LeagueDatabase {
  constructor(dataFile) {
    this.directory = path.dirname(path.resolve(dataFile));
    fs.mkdirSync(this.directory, { recursive: true });
    this.path = path.join(this.directory, 'live.sqlite');
    this.db = new DatabaseSync(this.path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS documents (key TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sync_receipts (event_id TEXT NOT NULL, run_id TEXT NOT NULL, sequence INTEGER NOT NULL, digest TEXT NOT NULL, received_at INTEGER NOT NULL, PRIMARY KEY(event_id,run_id,sequence));`);
    try {
      if (!this.db.prepare("SELECT value FROM metadata WHERE key='json-import'").get()) this.importJson(dataFile);
    } catch (error) { this.db.close(); throw error; }
  }
  key(file) {
    const key = path.relative(this.directory, path.resolve(file)).replaceAll('\\', '/');
    if (key.startsWith('../') || path.isAbsolute(key)) throw Error('数据路径不在 Live 数据目录内');
    return key;
  }
  read(file) {
    const row = this.db.prepare('SELECT payload FROM documents WHERE key=?').get(this.key(file));
    return row ? JSON.parse(row.payload) : null;
  }
  exists(file) { return !!this.db.prepare('SELECT 1 FROM documents WHERE key=?').get(this.key(file)); }
  write(file, payload) {
    this.db.prepare('INSERT INTO documents(key,payload) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload').run(this.key(file), JSON.stringify(payload));
  }
  transaction(work) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  importJson(dataFile) {
    const manifestFile = `${dataFile}.events.json`;
    const receiptsFile = `${dataFile}.sync-receipts.json`;
    const receipts = fs.existsSync(receiptsFile) ? JSON.parse(fs.readFileSync(receiptsFile, 'utf8')) : [];
    if (!Array.isArray(receipts) || receipts.some(r => !r || typeof r.event_id !== 'string' || typeof r.run_id !== 'string' || !Number.isSafeInteger(r.sequence) || r.sequence < 1 || !/^[a-f0-9]{64}$/.test(r.digest) || !Number.isSafeInteger(r.received_at))) throw Error('同步去重记录无效，迁移已停止');
    const files = [];
    if (fs.existsSync(manifestFile)) {
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      if (!Array.isArray(manifest.entries)) throw Error('旧联赛索引无效，迁移已停止');
      files.push([manifestFile, manifest]);
      for (const entry of manifest.entries) {
        if (!entry.legacy && !/^[a-f0-9-]{36}$/.test(entry.id)) throw Error('旧联赛 ID 无效');
        const file = entry.legacy ? dataFile : path.join(this.directory, 'leagues', `${entry.id}.json`);
        files.push([file, JSON.parse(fs.readFileSync(file, 'utf8'))]);
      }
    } else if (fs.existsSync(dataFile)) files.push([dataFile, JSON.parse(fs.readFileSync(dataFile, 'utf8'))]);
     
    this.transaction(() => {
      for (const [file, payload] of files) this.write(file, payload);
      const insert = this.db.prepare('INSERT INTO sync_receipts VALUES(?,?,?,?,?)');
      for (const receipt of receipts) insert.run(receipt.event_id,receipt.run_id,receipt.sequence,receipt.digest,receipt.received_at);
      this.db.prepare('INSERT INTO metadata VALUES(?,?)').run('json-import', JSON.stringify({ at: Date.now(), files: files.length }));
    });
  }
  close() { this.db.close(); }
}
