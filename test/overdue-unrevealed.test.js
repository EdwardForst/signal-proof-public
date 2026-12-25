import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { OVERDUE_GRACE_MS, overdueUnrevealedCommitments } from '../lib/commitments.js';
import { loadCommitments, loadRecords } from '../lib/store.js';

const DELAY = 168 * 3600000;
const config = { publication_delay_ms: DELAY };
const gen = (releaseMs) => new Date(releaseMs - DELAY).toISOString();
const verified = (seq, releaseMs) => ({
  record: { seq },
  tsa: { status: 'verified', gen_time: gen(releaseMs) },
});
const pending = (seq) => ({ record: { seq }, tsa: { status: 'pending', attempts: 0 } });

test('verified commitment past release plus grace and undisclosed is overdue', () => {
  const now = Date.parse('2026-12-25T00:00:00Z');
  const release = now - OVERDUE_GRACE_MS - 1;
  assert.deepEqual(
    overdueUnrevealedCommitments([verified(1, release)], 0, config, now),
    [1],
  );
});

test('boundary: exactly release plus grace is overdue', () => {
  const now = Date.parse('2026-12-25T00:00:00Z');
  assert.deepEqual(
    overdueUnrevealedCommitments([verified(1, now - OVERDUE_GRACE_MS)], 0, config, now),
    [1],
  );
  assert.deepEqual(
    overdueUnrevealedCommitments([verified(1, now - OVERDUE_GRACE_MS + 1)], 0, config, now),
    [],
  );
});

test('within grace, not yet eligible, pending TSA, and disclosed are not overdue', () => {
  const now = Date.parse('2026-12-25T00:00:00Z');
  const commitments = [
    verified(1, now - 3600000), // disclosed (index 0 < disclosedCount)
    verified(2, now - 3600000), // eligible, within grace
    verified(3, now + 3600000), // not yet eligible
    pending(4), // TSA not issued yet
    verified(5, now - OVERDUE_GRACE_MS - 3600000), // overdue
  ];
  assert.deepEqual(overdueUnrevealedCommitments(commitments, 1, config, now), [5]);
});

test('custom grace period is honoured', () => {
  const now = Date.parse('2026-12-25T00:00:00Z');
  const commitments = [verified(1, now - 3600000)];
  assert.deepEqual(overdueUnrevealedCommitments(commitments, 0, config, now, 0), [1]);
  assert.deepEqual(overdueUnrevealedCommitments(commitments, 0, config, now, 2 * 3600000), []);
});

test('real archive currently has no overdue unrevealed commitments', () => {
  const baseDir = path.resolve(import.meta.dirname, '..');
  const cfg = JSON.parse(readFileSync(path.join(baseDir, 'config.json'), 'utf8'));
  const records = loadRecords(baseDir);
  const commitments = loadCommitments(baseDir);
  assert.deepEqual(
    overdueUnrevealedCommitments(commitments, records.length, cfg, Date.now()),
    [],
  );
});
