import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { passwordHash } from '../lib/passwords.mjs';
import { startRosterInsightsFixture } from './roster-insights-fixture.mjs';

const withdrawPath = '/api/player/withdraw-submission';
const applicationPath = '/api/submissions';
const playerApplicationsPath = '/api/player/submissions';

async function startFixture(t) {
  const fixture = await startRosterInsightsFixture();
  t.after(fixture.close);
  const { db, roundId, request, password, origin } = fixture;
  const savedForm = JSON.parse(db.prepare('SELECT form_data FROM rounds WHERE id=?').get(roundId).form_data);
  const openSettings = {
    ...savedForm.settings, open: true, registrationControl: 'schedule',
    registrationStart: '', registrationDeadline: '', debugMode: false,
  };
  function setSettings(id, overrides = {}) {
    db.prepare('UPDATE rounds SET form_data=? WHERE id=?')
      .run(JSON.stringify({ ...savedForm, settings: { ...openSettings, ...overrides } }), id);
  }
  setSettings(roundId);

  const otherRound = 'withdrawal-other-edition';
  db.prepare('INSERT INTO rounds(id,title,created_at,form_data) VALUES(?,?,?,?)')
    .run(otherRound, 'Another edition', new Date().toISOString(), JSON.stringify(savedForm));
  setSettings(otherRound, { title: 'Another edition' });

  const hash = await passwordHash(password);
  const addPlayer = db.prepare(`INSERT INTO players
    (uuid,name,verification,created_at,updated_at,email,password_hash,sync_minecraft)
    VALUES(?,?,'email',1,1,?,?,0)`);
  function expectStatus(result, status) {
    assert.equal(result.response.status, status, JSON.stringify(result.json));
    return result.json;
  }
  async function createPlayer(name) {
    const uuid = randomUUID();
    const email = `${name.toLowerCase()}@example.com`;
    addPlayer.run(uuid, name, email, hash);
    const result = await request('/api/player/login', { method: 'POST', data: { mode: 'password', email, password } });
    expectStatus(result, 200);
    const cookie = result.response.headers.get('set-cookie').split(';')[0];
    return { uuid, name, email, cookie };
  }
  const player = await createPlayer('Withdraw_Player');
  const stranger = await createPlayer('Another_Player');
  async function payload(account = player, id = roundId) {
    const form = expectStatus(await request(`/api/form?round=${id}`, { cookie: account.cookie }), 200);
    const answers = {};
    for (const question of form.questions) {
      if (!question.required) continue;
      if (question.id === 'mc_username') answers[question.id] = account.name;
      else if (question.id === 'contact_email') answers[question.id] = account.email;
      else if (question.type === 'checkbox') answers[question.id] = question.options.slice(0, question.minSelections || 1);
      else if (question.type === 'radio') answers[question.id] = question.options[0];
      else if (question.type === 'rating') answers[question.id] = 5;
      else answers[question.id] = 'Isolated test answer';
    }
    return { answers, revision: form.revision, requestKey: randomUUID(), roundId: id };
  }
  const submit = (data, account = player) => request(applicationPath, { method: 'POST', data, cookie: account.cookie });
  const withdraw = (submissionId, cookie = player.cookie, headers = {}) => request(withdrawPath, {
    method: 'POST', data: { submissionId }, cookie, headers,
  });
  const lookup = (account = player, id = roundId) => request(
    `/api/submissions/lookup?round=${id}&player=${encodeURIComponent(account.name)}`, { cookie: account.cookie },
  );
  return { db, origin, roundId, otherRound, request, player, stranger, setSettings, expectStatus, payload, submit, withdraw, lookup };
}

test('withdrawal is owned, replay-safe, and blocks only this edition after the fourth withdrawal', { timeout: 30000 }, async t => {
  const f = await startFixture(t);
  const { db, player, stranger, roundId, otherRound, expectStatus } = f;
  for (let count = 1; count <= 4; count++) {
    const application = await f.payload();
    const created = expectStatus(await f.submit(application), 201);
    const listed = expectStatus(await f.request(playerApplicationsPath, { cookie: player.cookie }), 200).items;
    const ownRow = listed.find(row => row.id === created.id);
    assert.equal(ownRow.canWithdraw, true);
    assert.equal(ownRow.withdrawalCount, count - 1);
    assert.equal(ownRow.withdrawalBlocked, false);
    const lookup = expectStatus(await f.lookup(), 200);
    assert.equal(lookup.canWithdraw, true);
    assert.equal(lookup.submissionId, created.id);

    if (count === 1) {
      expectStatus(await f.withdraw(created.id, ''), 401);
      expectStatus(await f.withdraw(created.id, stranger.cookie), 404);
      expectStatus(await f.withdraw(created.id, player.cookie, { Origin: '' }), 403);
    }

    const results = await Promise.all([f.withdraw(created.id), f.withdraw(created.id)]);
    for (const result of results) {
      const receipt = expectStatus(result, 200);
      assert.deepEqual(receipt, { ok: true, roundId, withdrawalCount: count, blocked: count === 4 });
    }
    assert.equal(db.prepare('SELECT 1 FROM submissions WHERE id=?').get(created.id), undefined);
    const remaining = expectStatus(await f.request(playerApplicationsPath, { cookie: player.cookie }), 200).items;
    assert.equal(remaining.some(row => row.roundId === roundId), false);
    const after = expectStatus(await f.lookup(), 200);
    assert.equal(after.exists, false);
    assert.equal(after.withdrawalCount, count);
    assert.equal(after.withdrawalBlocked, count === 4);
    expectStatus(await f.submit(application), count === 4 ? 403 : 409);

    // A renamed Minecraft account retains its UUID and therefore its existing limit.
    if (count === 1) {
      player.name = 'Renamed_Player';
      db.prepare('UPDATE players SET name=? WHERE uuid=?').run(player.name, player.uuid);
    }
  }

  expectStatus(await f.submit(await f.payload()), 403);
  expectStatus(await f.submit(await f.payload(stranger), stranger), 201);
  const next = expectStatus(await f.submit(await f.payload(player, otherRound)), 201);
  assert.equal(next.withdrawalCount, 0);
  assert.equal(next.withdrawalBlocked, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM mail_jobs').get().total, 0);
});

test('withdrawal respects registration deadlines, published lists, and existing invitations', { timeout: 30000 }, async t => {
  const f = await startFixture(t);
  const { db, player, roundId, expectStatus } = f;
  const created = expectStatus(await f.submit(await f.payload()), 201);
  async function assertProtected() {
    const view = expectStatus(await f.lookup(), 200);
    assert.equal(view.canWithdraw, false);
    assert.equal(view.withdrawalCount, 0);
    expectStatus(await f.withdraw(created.id), 409);
    assert.ok(db.prepare('SELECT 1 FROM submissions WHERE id=?').get(created.id));
  }

  f.setSettings(roundId, { open: false, registrationControl: 'closed' });
  await assertProtected();
  f.setSettings(roundId);
  db.prepare('UPDATE rounds SET archived_at=? WHERE id=?').run(new Date().toISOString(), roundId);
  await assertProtected();
  db.prepare('UPDATE rounds SET archived_at=NULL WHERE id=?').run(roundId);

  db.prepare('UPDATE round_rosters SET published_at=1 WHERE round_id=?').run(roundId);
  await assertProtected();
  db.prepare('UPDATE round_rosters SET published_at=NULL WHERE round_id=?').run(roundId);

  db.prepare(`INSERT INTO offers
    (id,submission_id,kind,role,team,email,token_hash,state,active,created_at,event_title,event_date)
    VALUES(?,?,'invite','member','红队',?,?,'replaced',0,?,'Fixture','2099-05-01T18:00')`)
    .run(randomUUID(), created.id, player.email, randomUUID(), Date.now());
  await assertProtected();
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM mail_jobs').get().total, 0);
});

test('withdrawing a debug application leaves the official withdrawal count unchanged', { timeout: 30000 }, async t => {
  const f = await startFixture(t);
  f.setSettings(f.roundId, { debugMode: true });
  const record = f.expectStatus(await f.submit(await f.payload()), 201);
  assert.equal(f.db.prepare('SELECT is_debug FROM submissions WHERE id=?').get(record.id).is_debug, 1);
  const receipt = f.expectStatus(await f.withdraw(record.id), 200);
  assert.equal(receipt.withdrawalCount, 0);
  assert.equal(receipt.blocked, false);
});
