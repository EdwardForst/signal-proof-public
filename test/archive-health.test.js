import assert from 'node:assert/strict';
import test from 'node:test';
import { checkArchiveHealth } from '../scripts/archive-health.js';

const now = Date.parse('2026-11-26T10:30:00Z');
const head = (seq) => ({ seq, chain_hash: seq.toString(16).padStart(64, '0') });
const syncedAt = new Date(now - 60_000).toISOString();
const utc = (minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString();

function commitment(seq, minutesAgo, status) {
  return { record: { seq, received_at: utc(minutesAgo) }, tsa: { status } };
}

function check({ page = {}, source = {}, archived = [] } = {}) {
  const pages = { schema_version: 1, last_successful_sync_at: syncedAt,
    commitments: head(1), disclosures: head(0), ...page };
  const responses = { '/commitments/head': head(1), '/head': head(0), ...source };
  return checkArchiveHealth({ pages, archived, now, async fetchSource(path) {
    assert.ok(Object.hasOwn(responses, path), `Unexpected source request ${path}`);
    return responses[path];
  } });
}

test('healthy Pages checkpoints agree with the Worker', async () => {
  const result = await check({ archived: [commitment(1, 30, 'verified')] });
  assert.deepEqual(result, { warnings: [], failures: [], overdueCommitment: null, overdueDisclosure: null });
});

test('fresh lag warns and overdue disclosure lag fails using release time', async () => {
  const result = await check({
    source: { '/commitments/head': head(2), '/head': head(1),
      '/commitments/2': commitment(2, 10, 'verified'), '/records/1': { release_at: utc(120) } },
    archived: [commitment(1, 240, 'verified')],
  });
  assert.deepEqual(result.warnings, ['Pages is behind the source for commitments (1 vs 2).']);
  assert.deepEqual(result.failures, ['Pages is behind the source for disclosures (0 vs 1).']);
  assert.equal(result.overdueDisclosure, 1);
});

test('stale sync and divergent hashes produce independent failures', async () => {
  const result = await check({
    page: { last_successful_sync_at: utc(120), commitments: { ...head(1), chain_hash: 'e'.repeat(64) } },
    archived: [commitment(1, 240, 'verified')],
  });
  assert.equal(result.failures.length, 2);
  assert.match(result.failures[0], /last successful sync/);
  assert.match(result.failures[1], /checkpoint disagrees/);
  assert.equal(result.overdueDisclosure, null);
});

test('checks the live TSA state and reports the oldest pending even before Pages sync', async () => {
  const archived = [commitment(1, 180, 'pending'), commitment(2, 120, 'pending')];
  const source = { '/commitments/head': head(3),
    '/commitments/1': commitment(1, 180, 'verified'),
    '/commitments/2': commitment(2, 120, 'pending'),
    '/commitments/3': commitment(3, 60, 'pending') };
  const result = await check({ page: { commitments: head(2) }, source, archived });
  assert.match(result.failures[0], /#2 still awaits TSA \(120 minutes/);
  assert.equal(result.failures.length, 1);
  source['/commitments/2'] = commitment(2, 120, 'verified');
  const next = await check({ page: { commitments: head(2) }, source, archived });
  assert.match(next.failures[0], /#3 still awaits TSA/);
});

test('only the first missing commitment controls the 120-minute recovery boundary', async () => {
  for (const minutesAgo of [119, 120]) {
    const result = await check({
      source: { '/commitments/head': head(3), '/commitments/2': commitment(2, minutesAgo, 'pending'),
        '/commitments/3': commitment(3, 5, 'verified') },
      archived: [commitment(1, 240, 'verified')],
    });
    assert.equal(result.overdueCommitment, minutesAgo === 120 ? 2 : null);
    assert.equal(result.overdueDisclosure, null);
    assert.ok(result.failures.some(failure => failure.includes('still awaits TSA')));
  }
});

test('both ledgers can request recovery; a checkpoint mismatch suppresses both', async () => {
  const source = { '/commitments/head': head(2), '/head': head(1),
    '/commitments/2': commitment(2, 120, 'verified'), '/records/1': { release_at: utc(120) } };
  const archived = [commitment(1, 240, 'verified')];
  const result = await check({ source, archived });
  assert.equal(result.overdueCommitment, 2);
  assert.equal(result.overdueDisclosure, 1);

  const badDisclosure = await check({ source, archived,
    page: { disclosures: { ...head(1), chain_hash: 'e'.repeat(64) } } });
  assert.equal(badDisclosure.overdueCommitment, null);
  assert.equal(badDisclosure.overdueDisclosure, null);

  const badCommitment = await check({ source, archived, page: { commitments: head(3) } });
  assert.equal(badCommitment.overdueCommitment, null);
  assert.equal(badCommitment.overdueDisclosure, null);
});

test('stale sync and pending TSA do not by themselves trigger publication', async () => {
  const pending = commitment(1, 180, 'pending');
  const result = await check({ page: { last_successful_sync_at: utc(120) },
    source: { '/commitments/1': pending }, archived: [pending] });
  assert.equal(result.failures.length, 2);
  assert.equal(result.overdueCommitment, null);
  assert.equal(result.overdueDisclosure, null);
});
