import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyArchive } from '../lib/archive.js';
import { matchDisclosures, verifyCommitments } from '../lib/commitments.js';
import { canonical } from '../lib/protocol.js';
import { loadCommitments, loadManifest, loadRecords, saveArchiveStore, STORAGE_FORMAT } from '../lib/store.js';
import { clearTsaCaches, getTsaCacheStats } from '../lib/tsa.js';

const baseDir = path.resolve(import.meta.dirname, '..');

test('chunked store roundtrips real archive with CRL deduplication and immutable historical chunks', async () => {
  const commitments = loadCommitments(baseDir);
  const records = loadRecords(baseDir);
  const manifest = loadManifest(baseDir);
  assert.ok(commitments.length >= 12);
  assert.ok(records.length >= 12);

  const tmp = mkdtempSync(path.join(tmpdir(), 'phoenix-store-'));
  try {
    // Save with small chunkSize=5 to exercise multi-chunk splitting and immutability.
    const saved = saveArchiveStore(
      { commitments: commitments.slice(0, 12), records: records.slice(0, 10), manifest },
      { baseDir: tmp, chunkSize: 5 }
    );
    assert.equal(saved.storage.format, STORAGE_FORMAT);
    assert.equal(saved.storage.commitments_chunks.length, 3);
    assert.equal(saved.storage.records_chunks.length, 2);
    assert.ok(saved.storage.crls.length >= 1 && saved.storage.crls.length <= 3);

    const chunk1Path = path.join(tmp, saved.storage.commitments_chunks[0].file);
    const mtimeBefore = statSync(chunk1Path).mtimeMs;

    // Append remaining commitments/records and verify historical chunk 1 is not rewritten.
    const saved2 = saveArchiveStore(
      { commitments, records, manifest },
      { baseDir: tmp, chunkSize: 5 }
    );
    const mtimeAfter = statSync(chunk1Path).mtimeMs;
    assert.equal(mtimeAfter, mtimeBefore, 'Historical chunk should remain untouched');
    assert.equal(saved2.storage.commitments_count, commitments.length);

    // Hydrated roundtrip must be canonical-identical to originals.
    const reloadedCommitments = loadCommitments(tmp);
    const reloadedRecords = loadRecords(tmp);
    assert.equal(canonical(reloadedCommitments), canonical(commitments));
    assert.equal(canonical(reloadedRecords), canonical(records));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('CRL cache and shared verifiedTsaCache verify full archive without redundant CRL checks', async () => {
  clearTsaCaches();
  const config = JSON.parse(readFileSync(path.join(baseDir, 'config.json'), 'utf8'));
  const trust = {
    config,
    key: readFileSync(path.join(baseDir, 'trust/public-key.txt'), 'utf8').trim(),
    root: readFileSync(path.join(baseDir, 'trust/freetsa-root.pem'), 'utf8'),
  };
  const commitments = loadCommitments(baseDir);
  const records = loadRecords(baseDir);

  const verifiedTsaCache = new Map();
  const resRecords = await verifyArchive(records, trust, Date.now(), { verifiedTsaCache });
  const resCommitments = await verifyCommitments(commitments, trust, Date.now(), { verifiedTsaCache });
  matchDisclosures(records, commitments);

  assert.equal(resRecords.verified_records, records.length);
  assert.equal(resCommitments.commitments, commitments.length);
  // Only TSA-verified commitments enter the cache; pending ones do not.
  assert.equal(resCommitments.verified_tsa + resCommitments.pending_tsa, commitments.length);
  assert.equal(verifiedTsaCache.size, resCommitments.verified_tsa);

  const stats = getTsaCacheStats();
  assert.equal(stats.roots, 1);
  assert.ok(stats.crls >= 1 && stats.crls <= 3, `Expected deduplicated CRL cache, got ${stats.crls}`);
});

test('b64 handles large buffers (>200KB) without call stack overflow', async () => {
  const { b64, from64 } = await import('../lib/protocol.js');
  const raw = new Uint8Array(250_000);
  for (let i = 0; i < raw.length; i++) raw[i] = i & 0xff;
  const encoded = b64(raw);
  const decoded = from64(encoded);
  assert.equal(decoded.length, raw.length);
  assert.equal(decoded[0], 0);
  assert.equal(decoded[249_999], 249_999 & 0xff);
});
