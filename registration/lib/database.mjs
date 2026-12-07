import path from 'node:path';

const submissionTable = name => `CREATE TABLE ${name} (
  id TEXT PRIMARY KEY, player TEXT NOT NULL COLLATE NOCASE,
  status TEXT NOT NULL DEFAULT 'pending', notes TEXT NOT NULL DEFAULT '',
  answers TEXT NOT NULL, snapshot TEXT NOT NULL, revision INTEGER NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, request_key TEXT NOT NULL UNIQUE,
  device_hash TEXT, ip_hash TEXT, is_debug INTEGER NOT NULL DEFAULT 0
)`;

export function initializeDatabase(db, dataDir) {
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS schema_config (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS admin (id INTEGER PRIMARY KEY CHECK(id=1), password TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  if (!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='submissions'").get()) {
    db.exec(submissionTable('submissions'));
  } else {
    const columns = new Set(db.prepare('PRAGMA table_info(submissions)').all().map(column => column.name));
    const uniquePlayer = db.prepare('PRAGMA index_list(submissions)').all().some(index => {
      const fields = db.prepare('SELECT name FROM pragma_index_info(?)').all(index.name);
      return index.unique && fields.length === 1 && fields[0].name === 'player';
    });
    if (uniquePlayer || ['device_hash', 'ip_hash', 'is_debug'].some(name => !columns.has(name))) {
       
      if (dataDir) db.prepare('VACUUM INTO ?').run(path.join(dataDir, `backup-before-submission-limits-${Date.now()}.sqlite`));
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(submissionTable('submissions_migrating'));
        const existing = ['id', 'player', 'status', 'notes', 'answers', 'snapshot', 'revision', 'created_at', 'updated_at', 'request_key'];
        const added = ['device_hash', 'ip_hash', 'is_debug'];
        const selection = [...existing, ...added.map(name => columns.has(name) ? name : name === 'is_debug' ? '0' : 'NULL')];
        db.exec(`INSERT INTO submissions_migrating (${[...existing, ...added].join(',')}) SELECT ${selection.join(',')} FROM submissions;
          DROP TABLE submissions; ALTER TABLE submissions_migrating RENAME TO submissions; COMMIT;`);
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_submissions_status_date ON submissions(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_submissions_date ON submissions(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_submissions_player ON submissions(player);
    CREATE INDEX IF NOT EXISTS idx_submissions_device ON submissions(device_hash) WHERE device_hash IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_submissions_ip ON submissions(ip_hash) WHERE ip_hash IS NOT NULL;`);
}
