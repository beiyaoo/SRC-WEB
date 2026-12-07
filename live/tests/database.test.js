import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LeagueDatabase } from '../server/database.js';
import Store from '../server/store.js';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'src-sqlite-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'leaderboard.json');
}
test('JSON migration is one-time and retains the original source', t => {
  const file = fixture(t);
  const original = JSON.stringify({ event: { id: 'old' }, players: [{ name: 'Alex', score: 12 }] });
  fs.writeFileSync(file, original);
  let db = new LeagueDatabase(file);
  assert.equal(db.read(file).players[0].score, 12);
  db.write(file, { event: { id: 'old' }, players: [{ name: 'Alex', score: 99 }] });
  db.close(); db = new LeagueDatabase(file);
  assert.equal(db.read(file).players[0].score, 99);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  db.close();
});
test('Invalid migration does not import a partial event list', t => {
  const file = fixture(t);
  fs.writeFileSync(file, JSON.stringify({ event: { id: 'old' }, players: [] }));
  fs.writeFileSync(file + '.events.json', JSON.stringify({ activeId: 'old', entries: [{ id: 'old', legacy: true }, { id: 'invalid' }] }));
  assert.throws(() => new LeagueDatabase(file), /ID/);
  const db = new DatabaseSync(path.join(path.dirname(file), 'live.sqlite'));
  assert.equal(db.prepare('SELECT count(*) AS n FROM documents').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM metadata').get().n, 0);
  db.close();
});
test('Failed persistence restores memory and sends no update', t => {
  const file = fixture(t), db = new LeagueDatabase(file);
  const store = new Store({ dataFile: file, storage: db, seed: 'empty' }); store.load();
  store.applyIngest({ mode: 'set', players: [{ name: 'Alex', score: 10 }] });
  let updates = 0; store.on('update', () => updates++);
  const write = db.write.bind(db); db.write = () => { throw Error('disk full'); };
  assert.throws(() => store.applyIngest({ event: { description: 'unsaved' }, mode: 'set', players: [{ name: 'Alex', score: 99 }, { name: 'Steve', score: 1 }] }), /disk full/);
  assert.equal(updates, 0); assert.equal(store.getPlayer('Alex').score, 10);
  assert.equal(store.players.size, 1); assert.equal(store.event.description, undefined);
  db.write = write;
  store.applyIngest({ mode: 'set', players: [{ name: 'Alex', score: 20 }] });
  assert.equal(updates, 1); assert.equal(db.read(file).players[0].score, 20);
  db.close();
});
test('Multi-document transaction rolls back together', t => {
  const file = fixture(t), db = new LeagueDatabase(file);
  assert.throws(() => db.transaction(() => { db.write(file, { value: 1 }); db.write(file + '.events.json', { value: 2 }); throw Error('interrupted'); }), /interrupted/);
  assert.equal(db.read(file), null); assert.equal(db.read(file + '.events.json'), null);
  assert.throws(() => db.read(path.resolve(path.dirname(file), '..', 'outside.json')), /数据目录/);
  db.close();
});
