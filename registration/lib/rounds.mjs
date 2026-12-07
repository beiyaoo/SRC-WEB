import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { registrationState } from '../public/registration-time.js';

export function roundInfo(row) {
  return { id: row.id, title: row.title, createdAt: row.created_at, archivedAt: row.archived_at, archived: !!row.archived_at };
}
export const eventLabel = event => `${event.name}（${Number(event.date.slice(5, 7))}.${Number(event.date.slice(8, 10))}）`;
const normalized = value => String(value).replace(/\s/g, '').replaceAll('(', '（').replaceAll(')', '）');

export function syncEventQuestions(previous, next) {
  const before = previous.settings.events || [], after = next.settings.events || [];
  if (JSON.stringify(before.map(eventLabel)) === JSON.stringify(after.map(eventLabel))) return;
  const oldLabels = new Set(before.map(event => normalized(eventLabel(event))));
  for (const id of ['events', 'priority']) {
    const question = next.questions.find(question => question.id === id);
    if (!question || !['radio', 'checkbox'].includes(question.type)) continue;
    const extra = question.options.filter(option => option !== '等待赛事公布' && !oldLabels.has(normalized(option)));
    question.options = [...new Set([...after.map(eventLabel), ...extra])];
    if (!question.options.length) question.options = ['等待赛事公布'];
    question.minSelections = Math.min(question.minSelections || 0, question.options.length);
  }
  const acknowledgement = next.questions.find(question => question.id === 'schedule_ack');
  if (acknowledgement) acknowledgement.title = '我已知晓以上赛事的举办时间';
}

export function createRounds(db, dataDir) {
  const columns = db.prepare('PRAGMA table_info(submissions)').all().map(column => column.name);
  if (!columns.includes('round_id') && dataDir) db.prepare('VACUUM INTO ?').run(path.join(dataDir, `backup-before-rounds-${Date.now()}.sqlite`));
  db.exec(`CREATE TABLE IF NOT EXISTS rounds (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, opened_at TEXT, archived_at TEXT, form_snapshot TEXT);
    CREATE TABLE IF NOT EXISTS submission_edits (request_key TEXT PRIMARY KEY, submission_id TEXT NOT NULL, device_hash TEXT NOT NULL, previous_data TEXT NOT NULL, created_at TEXT NOT NULL);`);
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!columns.includes('round_id')) db.exec("ALTER TABLE submissions ADD COLUMN round_id TEXT NOT NULL DEFAULT ''");
    let active = db.prepare("SELECT value FROM app_meta WHERE key='current_round_id'").get()?.value;
    if (!active) {
      active = `ROUND-${randomUUID()}`;
      const form = JSON.parse(db.prepare('SELECT data FROM schema_config WHERE id=1').get().data);
      const now = new Date().toISOString();
      const existed = db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count > 0;
      db.prepare('INSERT INTO rounds(id,title,created_at,opened_at) VALUES(?,?,?,?)').run(active, form.settings.title, now, form.settings.open || existed ? now : null);
      db.prepare("INSERT INTO app_meta(key,value) VALUES('current_round_id',?)").run(active);
    }
    db.prepare("UPDATE submissions SET round_id=? WHERE round_id=''").run(active);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_submissions_round_status ON submissions(round_id,status);
      CREATE INDEX IF NOT EXISTS idx_submissions_round_player ON submissions(round_id,player);
      CREATE INDEX IF NOT EXISTS idx_submissions_round_device ON submissions(round_id,device_hash);
      CREATE INDEX IF NOT EXISTS idx_submissions_round_ip ON submissions(round_id,ip_hash);
      COMMIT;`);
  } catch (error) { db.exec('ROLLBACK'); throw error; }

  const current = () => db.prepare("SELECT * FROM rounds WHERE id=(SELECT value FROM app_meta WHERE key='current_round_id')").get();
  function sync(form) {
    const row = current();
    if (!row.archived_at) db.prepare('UPDATE rounds SET title=?,opened_at=COALESCE(opened_at,?) WHERE id=?').run(form.settings.title, form.settings.open ? new Date().toISOString() : null, row.id);
  }
  function archiveIfReady() {
    const round = current();
    if (round.archived_at || !round.opened_at) return false;
    const row = db.prepare('SELECT * FROM schema_config WHERE id=1').get();
    const form = JSON.parse(row.data);
    if (registrationState(form.settings).open) return false;
    const unfinished = db.prepare("SELECT COUNT(*) AS count FROM submissions WHERE round_id=? AND status IN ('pending','waitlist')").get(round.id).count;
    if (unfinished) return false;
     
    db.exec('BEGIN IMMEDIATE');
    try {
      const now = new Date().toISOString();
      db.prepare('UPDATE rounds SET archived_at=?,form_snapshot=? WHERE id=? AND archived_at IS NULL').run(now, JSON.stringify({ ...form, revision: row.revision }), round.id);
      form.settings.open = false;
      db.prepare('UPDATE schema_config SET data=?,revision=revision+1 WHERE id=1').run(JSON.stringify(form));
      db.exec('COMMIT');
      return true;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function create(title, expectedRound) {
    const previous = current();
    if (previous.id !== expectedRound || !previous.archived_at) return null;
    const row = db.prepare('SELECT * FROM schema_config WHERE id=1').get();
    const form = JSON.parse(row.data);
    form.settings = { ...form.settings, title, open: false, registrationDeadline: '', debugMode: false };
    const id = `ROUND-${randomUUID()}`, now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO rounds(id,title,created_at) VALUES(?,?,?)').run(id, title, now);
      db.prepare("UPDATE app_meta SET value=? WHERE key='current_round_id'").run(id);
      db.prepare('UPDATE schema_config SET revision=revision+1,data=? WHERE id=1').run(JSON.stringify(form));
      db.exec('COMMIT');
      return id;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  return { current, sync, archiveIfReady, create };
}
