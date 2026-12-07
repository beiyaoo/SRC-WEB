import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPlayers } from '../lib/players.mjs';
import { normalizeStreamUrl, streamPlayerIds } from '../lib/player-streams.mjs';

const id = '12345678-1234-1234-1234-123456789abc';
const secondId = '87654321-4321-4321-4321-cba987654321';
const token = '1'.repeat(64);
const req = { headers: { cookie: 'src_player=' + token } };
const minecraftOptions = { lookupUuid: async () => { throw Error('Minecraft lookup disabled in isolated stream tests'); } };
function fixture(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE IF NOT EXISTS submissions(round_id TEXT,player TEXT)');
  const service = createPlayers(db, true, undefined, undefined, minecraftOptions);
  db.prepare("INSERT OR IGNORE INTO players(uuid,name,verification,created_at,updated_at,email,password_hash) VALUES(?,?,'email',1,1,?,?)").run(id, 'Test_Player', 'self@example.com', 'unchanged-test-hash');
  db.prepare('INSERT OR REPLACE INTO player_sessions VALUES(?,?,?)').run(createHash('sha256').update(token).digest('hex'), id, Date.now() + 60000);
  return { db, service };
}

test('Bilibili stream links normalize HTTPS room URLs and remove tracking', () => {
  assert.equal(normalizeStreamUrl(' https://LIVE.BILIBILI.COM/123456/?broadcast_type=0#chat '), 'https://live.bilibili.com/123456');
  assert.equal(normalizeStreamUrl('https://live.bilibili.com/blanc/123456'), 'https://live.bilibili.com/123456');
  assert.equal(normalizeStreamUrl(''), '');
  assert.equal(normalizeStreamUrl('  '), '');
  for (const value of [null, 123, 'http://live.bilibili.com/1', 'https://live.bilibili.com.evil.example/1', 'https://bilibili.com/1', 'https://live.bilibili.com:8791/1', 'https://name:password@live.bilibili.com/1', 'https://127.0.0.1/1', 'https://live.bilibili.com/0', 'https://live.bilibili.com/001', 'https://live.bilibili.com/a', 'https://live.bilibili.com/1/extra', 'https://live.bilibili.com/1\\x', 'https://live.bilibili.com/1\n?bad=1', 'javascript:alert(1)', 'https://live.bilibili.com/1?bad=embedded space', 'x'.repeat(501)]) {
    assert.throws(() => normalizeStreamUrl(value), { status: 400 }, String(value));
  }
});

test('profile updates are authenticated, scoped to self and preserve sessions, permissions and password hashes', t => {
  const { db, service } = fixture();
  t.after(() => db.close());
  db.prepare("INSERT INTO players(uuid,name,verification,created_at,updated_at,email,password_hash) VALUES(?,?,'email',1,1,?,?)").run(secondId, 'Another_Player', 'other@example.com', 'other-hash');
  db.prepare('INSERT INTO account_admins VALUES(?,1)').run(id);
  const sessions = db.prepare('SELECT * FROM player_sessions').all();
  assert.throws(() => service.updateProfile({ headers: {} }, { streamUrl: 'https://live.bilibili.com/1' }), { status: 401 });
  assert.throws(() => service.updateProfile(req, { uuid: secondId, streamUrl: 'https://live.bilibili.com/1' }), { status: 400 });
  const saved = service.updateProfile(req, { streamUrl: 'https://live.bilibili.com/123?from=copy' });
  assert.equal(saved.uuid, id);
  assert.equal(saved.streamUrl, 'https://live.bilibili.com/123');
  assert.equal(saved.admin, true);
  assert.equal(service.current(req).streamUrl, saved.streamUrl);
  assert.equal(db.prepare('SELECT password_hash FROM players WHERE uuid=?').get(id).password_hash, 'unchanged-test-hash');
  assert.equal(db.prepare('SELECT stream_url FROM players WHERE uuid=?').get(secondId).stream_url, '');
  assert.deepEqual(db.prepare('SELECT * FROM player_sessions').all(), sessions);
  assert.equal(service.updateProfile(req, { streamUrl: '' }).streamUrl, '');
});

test('internal stream lookup is limited to requested verified identities and supports legacy MC IDs', t => {
  const { db, service } = fixture();
  t.after(() => db.close());
  service.updateProfile(req, { streamUrl: 'https://live.bilibili.com/456' });
  db.prepare("INSERT INTO players(uuid,name,verification,created_at,updated_at,email,stream_url) VALUES(?,?,'name-only',1,1,?,?)").run(secondId, 'Unverified', 'other@example.com', 'https://live.bilibili.com/999');
  assert.deepEqual(service.streams([id.toUpperCase(), id.replaceAll('-', '')]), [{ id, name: 'Test_Player', streamUrl: 'https://live.bilibili.com/456' }]);
  assert.deepEqual(service.streams(['TEST_PLAYER']), [{ id: 'test_player', name: 'Test_Player', streamUrl: 'https://live.bilibili.com/456' }]);
  assert.deepEqual(service.streams([secondId, 'Unverified']), []);
  assert.deepEqual(service.streams(['f'.repeat(32)]), [], 'unknown valid UUID never falls back to account name');
  assert.deepEqual(service.streams([]), []);
  assert.throws(() => service.streams(Array.from({ length: 65 }, () => id)), { status: 400 });
  assert.throws(() => service.streams(['bad/identity']), { status: 400 });
  assert.equal(Object.hasOwn(service.streams([id])[0], 'email'), false);
  assert.equal(service.streams([id])[0].name, 'Test_Player');
  assert.deepEqual(streamPlayerIds(['Test_Player', 'test_player', id.toUpperCase()]), ['test_player', id]);
  service.updateProfile(req, { streamUrl: '' });
  assert.deepEqual(service.streams([id]), [{ id, name: 'Test_Player', streamUrl: '' }], 'empty URL allows the Live cache to clear');
});

test('stream migration adds an empty field while keeping prior verified accounts and sessions intact', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE submissions(round_id TEXT,player TEXT,player_uuid TEXT);
      CREATE TABLE players(uuid TEXT PRIMARY KEY,name TEXT,verification TEXT,created_at INTEGER,updated_at INTEGER,email TEXT,password_hash TEXT);
      CREATE TABLE account_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      INSERT INTO account_settings VALUES('email_migration','1');
      CREATE TABLE player_sessions(token TEXT PRIMARY KEY,uuid TEXT,expires INTEGER);`);
    db.prepare("INSERT INTO players VALUES(?,?,'email',1,2,?,?)").run(id, 'Test_Player', 'self@example.com', 'old-slow-hash');
    db.prepare('INSERT INTO player_sessions VALUES(?,?,?)').run(createHash('sha256').update(token).digest('hex'), id, Date.now() + 60000);
    const before = db.prepare('SELECT * FROM player_sessions').all();
    const service = createPlayers(db, true, undefined, undefined, minecraftOptions);
    assert.equal(service.current(req).streamUrl, '');
    assert.equal(db.prepare('SELECT password_hash FROM players').get().password_hash, 'old-slow-hash');
    assert.equal(db.prepare('SELECT updated_at FROM players').get().updated_at, 2);
    assert.deepEqual(db.prepare('SELECT * FROM player_sessions').all(), before);
    createPlayers(db, true, undefined, undefined, minecraftOptions);
    assert.equal(db.prepare('PRAGMA table_info(players)').all().filter(column => column.name === 'stream_url').length, 1);
    assert.deepEqual(db.prepare('SELECT * FROM player_sessions').all(), before);
  } finally { db.close(); }
});

test('saved player stream links survive reopening the database', () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'src-player-streams-'));
  const file = path.join(folder, 'accounts.sqlite');
  let db;
  try {
    const fixtureData = fixture(file); db = fixtureData.db;
    fixtureData.service.updateProfile(req, { streamUrl: 'https://live.bilibili.com/987654' });
    db.close(); db = new DatabaseSync(file);
    const service = createPlayers(db, true, undefined, undefined, minecraftOptions);
    assert.equal(service.current(req).streamUrl, 'https://live.bilibili.com/987654');
    assert.deepEqual(service.streams([id]), [{ id, name: 'Test_Player', streamUrl: 'https://live.bilibili.com/987654' }]);
  } finally {
    db?.close();
    assert.equal(path.dirname(path.resolve(folder)), path.resolve(os.tmpdir()));
    rmSync(folder, { recursive: true, force: true });
  }
});
