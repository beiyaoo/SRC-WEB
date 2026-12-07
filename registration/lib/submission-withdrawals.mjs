import { createHash } from 'node:crypto';
import { registrationState } from '../public/registration-time.js';
import { HttpError } from './validation.mjs';

const permittedWithdrawals = 3;
const blockedMessage = '你在本届已撤回报名超过 3 次，本届不能再次报名。';
const requestHash = value => createHash('sha256').update(value).digest('hex');

export function createSubmissionWithdrawals(db, rounds, { clock = Date.now } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS submission_withdrawals (
    submission_id TEXT PRIMARY KEY,
    round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
    player_uuid TEXT NOT NULL,
    request_hash TEXT NOT NULL UNIQUE,
    counted INTEGER NOT NULL CHECK(counted IN (0,1)),
    withdrawn_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_submission_withdrawals_round_player
    ON submission_withdrawals(round_id,player_uuid) WHERE counted=1;`);

  const count = db.prepare('SELECT COUNT(*) AS total FROM submission_withdrawals WHERE round_id=? AND player_uuid=? AND counted=1');
  const lookup = db.prepare('SELECT * FROM submissions WHERE id=? AND player_uuid=?');
  const receipt = db.prepare('SELECT round_id FROM submission_withdrawals WHERE submission_id=? AND player_uuid=?');
  const published = db.prepare('SELECT 1 FROM round_rosters WHERE round_id=? AND published_at IS NOT NULL');
  const invited = db.prepare('SELECT 1 FROM offers WHERE submission_id=? LIMIT 1');

  function status(roundId, uuid) {
    const withdrawalCount = count.get(roundId, uuid).total;
    return { withdrawalCount, withdrawalBlocked: withdrawalCount > permittedWithdrawals };
  }

  function reason(row) {
    const round = rounds.get(row.round_id);
    if (round.archived_at || !registrationState(rounds.form(row.round_id).settings, clock()).open) {
      return '仅在本届报名开放期间可自行撤回。';
    }
    if (published.get(row.round_id) || invited.get(row.id)) {
      return '本届已公布名单，或这份报名已有邀请记录。请联系管理组处理。';
    }
    return '';
  }

  function describe(row, uuid) {
    if (!uuid || row.player_uuid !== uuid) return { canWithdraw: false };
    const withdrawalReason = reason(row);
    return { ...status(row.round_id, uuid), canWithdraw: !withdrawalReason, withdrawalReason, withdrawalCounted: !row.is_debug };
  }

  function assertCanSubmit(roundId, uuid, requestKey) {
    if (status(roundId, uuid).withdrawalBlocked) throw new HttpError(403, blockedMessage);
    if (db.prepare('SELECT 1 FROM submission_withdrawals WHERE request_hash=?').get(requestHash(requestKey))) {
      throw new HttpError(409, '这次提交对应的报名已撤回。请刷新后重新填写报名。');
    }
  }

  function withdrawalResult(roundId, uuid) {
    const { withdrawalCount, withdrawalBlocked } = status(roundId, uuid);
    return { ok: true, roundId, withdrawalCount, blocked: withdrawalBlocked };
  }

  function withdraw(uuid, input) {
    if (Object.keys(input).length !== 1 || typeof input.submissionId !== 'string' || !/^SRC-[A-F0-9]{1,64}$/.test(input.submissionId)) {
      throw new HttpError(400, '请选择要撤回的报名');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const { submissionId } = input;
      const prior = receipt.get(submissionId, uuid);
      if (prior) {
        const result = withdrawalResult(prior.round_id, uuid);
        db.exec('COMMIT');
        return result;
      }
      const row = lookup.get(submissionId, uuid);
      if (!row) throw new HttpError(404, '没有找到你的这份报名记录');
      const blockedBy = reason(row);
      if (blockedBy) throw new HttpError(409, blockedBy);

      db.prepare('INSERT INTO submission_withdrawals VALUES(?,?,?,?,?,?)').run(
        row.id, row.round_id, uuid, requestHash(row.request_key), row.is_debug ? 0 : 1, clock()
      );
      db.prepare('DELETE FROM submission_edits WHERE submission_id=?').run(row.id);
      db.prepare('DELETE FROM submissions WHERE id=?').run(row.id);
      db.prepare('UPDATE round_rosters SET version=version+1,confirmed_version=-1 WHERE round_id=?').run(row.round_id);

      const result = withdrawalResult(row.round_id, uuid);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return { status, describe, assertCanSubmit, withdraw };
}
