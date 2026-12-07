import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash, randomInt} from 'node:crypto';
import {createQqBindings} from '../lib/qq-bindings.mjs';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE players(uuid TEXT PRIMARY KEY,name TEXT NOT NULL)');
  db.prepare('INSERT INTO players VALUES(?,?)').run('player-a', 'Alice');
  db.prepare('INSERT INTO players VALUES(?,?)').run('player-b', 'Bob');
  let now = 1800000000000;
  const clock = () => now;
  const service = createQqBindings(db, {clock});
  return {db, service, clock, advance: amount => now += amount};
}
const codeOf = result => result.command.slice('/绑定+'.length);
const qq = (openid = 'member-a', groupId = 'group-a') => ({openid, groupId});
function issue(service, uuid) {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const code = Array.from({length: 10}, () => alphabet[randomInt(alphabet.length)]).join('');
  const codeHash = createHash('sha256').update(code).digest('hex');
  const result = service.issue(uuid, {codeHash});
  assert.deepEqual(Object.keys(result), ['expiresAt']);
  assert.ok(!JSON.stringify(result).includes(code), 'issuance API must not return a verification code');
  return {...result, command: '/绑定+' + code};
}

test('client-generated binding codes are stored as one-time hashes, expire after ten minutes and never appear in status', () => {
  const f = fixture();
  try {
    assert.deepEqual(f.service.status('player-a'), {bound: false, groupCount: 0});
    const issued = issue(f.service, 'player-a'), code = codeOf(issued);
    assert.match(code, /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10}$/);
    assert.equal(issued.expiresAt, f.clock() + 600000);
    const saved = f.db.prepare('SELECT * FROM qq_binding_codes').get();
    assert.equal(saved.code_hash, createHash('sha256').update(code).digest('hex'));
    assert.ok(!JSON.stringify(saved).includes(code));
    assert.deepEqual(f.service.consume(code, qq()), {playerUuid: 'player-a', playerName: 'Alice'});
    assert.throws(() => f.service.consume(code, qq()), {status: 400});
    const status = f.service.status('player-a');
    assert.deepEqual(status, {bound: true, boundAt: f.clock(), groupCount: 1});
    assert.ok(!JSON.stringify(status).includes('member-a'));
    f.advance(60000);
    const expired = issue(f.service, 'player-b');
    f.advance(600000);
    assert.throws(() => f.service.consume(codeOf(expired), qq('member-b')), {status: 400});
    assert.deepEqual(f.service.status('player-b'), {bound: false, groupCount: 0});
  } finally { f.db.close(); }
});

test('issuance accepts only a SHA-256 digest and rejects collisions without returning verification material', () => {
  const f = fixture();
  try {
    for (const input of [undefined, null, [], {}, {code: '2222222222'}, {codeHash: ''}, {codeHash: '2222222222'}, {codeHash: 'g'.repeat(64)}, {codeHash: 123}]) {
      assert.throws(() => f.service.issue('player-a', input), {status: 400});
    }
    const codeHash = createHash('sha256').update('2222222222').digest('hex');
    assert.deepEqual(f.service.issue('player-a', {codeHash: codeHash.toUpperCase()}), {expiresAt: f.clock() + 600000});
    assert.throws(() => f.service.issue('player-b', {codeHash}), {status: 409});
    f.advance(60000);
    assert.throws(() => f.service.issue('player-a', {codeHash}), {status: 409});
    assert.equal(f.service.consume('2222222222', qq()).playerUuid, 'player-a');
  } finally { f.db.close(); }
});

test('reissuing has a sixty-second cooldown and revokes the earlier code', () => {
  const f = fixture();
  try {
    const original = issue(f.service, 'player-a');
    assert.throws(() => issue(f.service, 'player-a'), {status: 429});
    f.advance(59999);
    assert.throws(() => issue(f.service, 'player-a'), {status: 429});
    f.advance(1);
    const replacement = issue(f.service, 'player-a');
    assert.notEqual(replacement.command, original.command);
    assert.throws(() => f.service.consume(codeOf(original), qq()), {status: 400});
    assert.deepEqual(f.service.consume(codeOf(replacement).toLowerCase(), qq()), {playerUuid: 'player-a', playerName: 'Alice'});
  } finally { f.db.close(); }
});

test('QQ and player bindings cannot be reassigned by presenting another account code', () => {
  const f = fixture();
  try {
    f.service.consume(codeOf(issue(f.service, 'player-a')), qq());
    const bob = codeOf(issue(f.service, 'player-b'));
    assert.throws(() => f.service.consume(bob, qq()), {status: 409});
    assert.equal(f.service.lookup('player-a', 'group-a'), 'member-a');
    assert.equal(f.service.lookup('player-b', 'group-a'), null);
    f.service.consume(bob, qq('member-b'));
    f.advance(60000);
    const alice = codeOf(issue(f.service, 'player-a'));
    assert.throws(() => f.service.consume(alice, qq('member-b')), {status: 409});
    assert.throws(() => f.service.consume(alice, qq('member-c')), {status: 409});
    assert.equal(f.service.lookup('player-a', 'group-a'), 'member-a');
    assert.equal(f.service.lookup('player-b', 'group-a'), 'member-b');
  } finally { f.db.close(); }
});

test('the same player binds each group using its own QQ identity and admin lookup is group scoped', () => {
  const f = fixture();
  try {
    f.service.consume(codeOf(issue(f.service, 'player-a')), qq());
    assert.equal(f.service.lookup('player-a', 'group-b'), null);
    f.advance(60000);
    f.service.consume(codeOf(issue(f.service, 'player-a')), qq('member-a-in-b', 'group-b'));
    assert.equal(f.service.lookup('player-a', 'group-a'), 'member-a');
    assert.equal(f.service.lookup('player-a', 'group-b'), 'member-a-in-b');
    assert.equal(f.service.status('player-a').groupCount, 2);
    assert.deepEqual(f.service.playerForOpenid('member-a', 'group-a'), {uuid: 'player-a', name: 'Alice'});
    assert.equal(f.service.playerForOpenid('member-a', 'group-b'), null);
    assert.equal(f.service.playerForOpenid('member-unknown', 'group-a'), null);
    assert.equal(f.service.playerForOpenid('member-a'), null);
    assert.equal(f.service.lookup('player-a', '<@everyone>'), null);
    assert.equal(f.service.playerForOpenid('<@everyone>', 'group-a'), null);
  } finally { f.db.close(); }
});

test('unbinding removes all group contexts and revokes pending codes', () => {
  const f = fixture();
  try {
    f.service.consume(codeOf(issue(f.service, 'player-a')), qq());
    f.advance(60000);
    const pending = issue(f.service, 'player-a');
    assert.deepEqual(f.service.unbind('player-a'), {ok: true});
    assert.deepEqual(f.service.status('player-a'), {bound: false, groupCount: 0});
    assert.equal(f.service.lookup('player-a', 'group-a'), null);
    assert.equal(f.service.playerForOpenid('member-a', 'group-a'), null);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM qq_bindings').get().n, 0);
    assert.throws(() => f.service.consume(codeOf(pending), qq()), {status: 400});
    const next = issue(f.service, 'player-b');
    f.service.consume(codeOf(next), qq());
    assert.deepEqual(f.service.playerForOpenid('member-a', 'group-a'), {uuid: 'player-b', name: 'Bob'});
  } finally { f.db.close(); }
});

test('failed attempts persist across service instances, include malformed codes, and release after fifteen minutes', () => {
  const f = fixture();
  try {
    const valid = issue(f.service, 'player-a');
    for (let i = 0; i < 5; i++) assert.throws(() => f.service.consume('wrong', qq()), {status: 400});
    const restarted = createQqBindings(f.db, {clock: f.clock});
    assert.throws(() => restarted.consume(codeOf(valid), qq()), {status: 429});
    // The same opaque ID in another group identifies a different scope.
    assert.deepEqual(restarted.consume(codeOf(valid), qq('member-a', 'group-b')), {playerUuid: 'player-a', playerName: 'Alice'});
    const stored = JSON.stringify(f.db.prepare('SELECT * FROM qq_binding_limits').all());
    assert.ok(!stored.includes('member-a')); assert.ok(!stored.includes('group-a'));
    f.advance(900000);
    const fresh = issue(f.service, 'player-a');
    assert.deepEqual(restarted.consume(codeOf(fresh), qq()), {playerUuid: 'player-a', playerName: 'Alice'});
  } finally { f.db.close(); }
});

test('a group-level failure limit prevents rotating member identities from brute forcing codes', () => {
  const f = fixture();
  try {
    for (let i = 0; i < 100; i++) assert.throws(() => f.service.consume('invalid', qq('member-' + i)), {status: 400});
    const fresh = issue(f.service, 'player-a');
    assert.throws(() => f.service.consume(codeOf(fresh), qq('new-member')), {status: 429});
    assert.equal(f.service.lookup('player-a', 'group-a'), null);
    assert.deepEqual(f.service.consume(codeOf(fresh), qq('new-member', 'another-group')), {playerUuid: 'player-a', playerName: 'Alice'});
  } finally { f.db.close(); }
});

test('unknown players and invalid QQ identities cannot create binding records', () => {
  const f = fixture();
  try {
    for (const id of [null, '', 'unknown-player']) {
      assert.throws(() => f.service.issue(id), {status: 401});
      assert.throws(() => f.service.status(id), {status: 401});
      assert.throws(() => f.service.unbind(id), {status: 401});
    }
    const valid = issue(f.service, 'player-a');
    assert.throws(() => f.service.consume(codeOf(valid), qq('<@all>')), {status: 400});
    assert.throws(() => f.service.consume(codeOf(valid), qq('member-a', '')), {status: 400});
    assert.equal(f.service.status('player-a').bound, false);
    assert.equal(f.service.consume(codeOf(valid), qq()).playerUuid, 'player-a');
    f.db.prepare('DELETE FROM players WHERE uuid=?').run('player-a');
    assert.equal(f.service.playerForOpenid('member-a', 'group-a'), null);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM qq_bindings').get().n, 0);
  } finally { f.db.close(); }
});

test('QQ identities, codes, rate limits and unbind operations are isolated by application', () => {
  const f = fixture();
  try {
    const other = createQqBindings(f.db, {clock: f.clock, appId: 'other-app'});
    const issued = issue(f.service, 'player-a');
    assert.throws(() => other.consume(codeOf(issued), qq()), {status: 400});
    f.service.consume(codeOf(issued), qq());
    assert.equal(other.status('player-a').bound, false);
    assert.equal(other.lookup('player-a', 'group-a'), null);
    assert.equal(other.playerForOpenid('member-a', 'group-a'), null);
    other.consume(codeOf(issue(other, 'player-b')), qq());
    assert.deepEqual(other.playerForOpenid('member-a', 'group-a'), {uuid: 'player-b', name: 'Bob'});
    assert.deepEqual(f.service.playerForOpenid('member-a', 'group-a'), {uuid: 'player-a', name: 'Alice'});
    for (let i = 0; i < 4; i++) assert.throws(() => other.consume('bad', qq()), {status: 400});
    f.advance(60000);
    const fresh = issue(f.service, 'player-a');
    assert.equal(f.service.consume(codeOf(fresh), qq()).playerUuid, 'player-a');
    other.unbind('player-a');
    assert.equal(f.service.status('player-a').bound, true);
  } finally { f.db.close(); }
});

test('UUID lookup accepts the canonical identity used by Live regardless of hyphens and case', () => {
  const f = fixture();
  try {
    const uuid = '01234567-89ab-cdef-0123-456789abcdef';
    f.db.prepare('INSERT INTO players VALUES(?,?)').run(uuid, 'UUID_Player');
    f.service.consume(codeOf(issue(f.service, uuid)), qq());
    assert.equal(f.service.lookup('0123456789ABCDEF0123456789ABCDEF', 'group-a'), 'member-a');
    assert.equal(f.service.lookup('01234567-89AB-CDEF-0123-456789ABCDEF', 'group-a'), 'member-a');
    assert.equal(f.service.lookup('0123456789ABCDEF0123456789ABCDEE', 'group-a'), null);
  } finally { f.db.close(); }
});
