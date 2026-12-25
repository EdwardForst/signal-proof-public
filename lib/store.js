import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const CHUNK_SIZE = 250;
export const STORAGE_FORMAT = 'chunked-v1';

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function atomicWrite(filePath, content) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp';
  writeFileSync(tmp, content);
  renameSync(tmp, filePath);
}

function chunkFileName(kind, index) {
  return `data/chunks/${kind}-${String(index).padStart(4, '0')}.json`;
}

export function dehydrateItem(item, crlMap) {
  if (!item?.tsa?.crl_b64) return item;
  const der = Buffer.from(item.tsa.crl_b64, 'base64');
  const hash = sha256Hex(der);
  if (!crlMap.has(hash)) crlMap.set(hash, der);
  const { crl_b64: _removed, ...restTsa } = item.tsa;
  return {
    ...item,
    tsa: {
      ...restTsa,
      crl_sha256: hash,
    },
  };
}

export function hydrateItem(item, loadCrlB64) {
  if (!item?.tsa?.crl_sha256 || item.tsa.crl_b64) return item;
  const hash = item.tsa.crl_sha256;
  const crl_b64 = loadCrlB64(hash);
  const { crl_sha256: _removed, ...restTsa } = item.tsa;
  return {
    ...item,
    tsa: {
      ...restTsa,
      crl_b64,
    },
  };
}

function makeCrlLoader(baseDir) {
  const cache = new Map();
  return (hash) => {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`Invalid CRL sha256: ${hash}`);
    let b64 = cache.get(hash);
    if (!b64) {
      const crlPath = path.join(baseDir, 'data', 'crls', `${hash}.crl`);
      const der = readFileSync(crlPath);
      const actual = sha256Hex(der);
      if (actual !== hash) throw new Error(`CRL hash mismatch for ${hash}`);
      b64 = der.toString('base64');
      cache.set(hash, b64);
    }
    return b64;
  };
}

export function loadManifest(baseDir = '.') {
  return JSON.parse(readFileSync(path.join(baseDir, 'data', 'manifest.json'), 'utf8'));
}

export function loadCommitments(baseDir = '.') {
  const manifest = loadManifest(baseDir);
  if (manifest.storage?.format === STORAGE_FORMAT) {
    const loadCrlB64 = makeCrlLoader(baseDir);
    const items = [];
    for (const chunk of manifest.storage.commitments_chunks || []) {
      const raw = JSON.parse(readFileSync(path.join(baseDir, chunk.file), 'utf8'));
      for (const item of raw) items.push(hydrateItem(item, loadCrlB64));
    }
    return items;
  }
  return JSON.parse(readFileSync(path.join(baseDir, 'data', 'commitments.json'), 'utf8'));
}

export function loadRecords(baseDir = '.') {
  const manifest = loadManifest(baseDir);
  if (manifest.storage?.format === STORAGE_FORMAT) {
    const loadCrlB64 = makeCrlLoader(baseDir);
    const items = [];
    for (const chunk of manifest.storage.records_chunks || []) {
      const raw = JSON.parse(readFileSync(path.join(baseDir, chunk.file), 'utf8'));
      for (const item of raw) items.push(hydrateItem(item, loadCrlB64));
    }
    return items;
  }
  return JSON.parse(readFileSync(path.join(baseDir, 'data', 'records.json'), 'utf8'));
}

function writeChunks(baseDir, kind, items, crlMap, chunkSize) {
  const chunks = [];
  for (let start = 0; start < items.length; start += chunkSize) {
    const slice = items.slice(start, start + chunkSize).map((item) => dehydrateItem(item, crlMap));
    const idx = Math.floor(start / chunkSize) + 1;
    const relPath = chunkFileName(kind, idx);
    const absPath = path.join(baseDir, relPath);
    const serialized = JSON.stringify(slice, null, 2) + '\n';
    // Only rewrite a chunk if it does not exist yet or its contents changed (keeps historical chunks immutable).
    if (!existsSync(absPath) || readFileSync(absPath, 'utf8') !== serialized) {
      atomicWrite(absPath, serialized);
    }
    chunks.push({
      file: relPath,
      from_seq: slice[0].record.seq,
      to_seq: slice[slice.length - 1].record.seq,
      count: slice.length,
    });
  }
  return chunks;
}

export function saveArchiveStore(
  { commitments, records, manifest },
  { baseDir = '.', chunkSize = CHUNK_SIZE } = {}
) {
  const crlMap = new Map();
  const commitmentsChunks = writeChunks(baseDir, 'commitments', commitments, crlMap, chunkSize);
  const recordsChunks = writeChunks(baseDir, 'records', records, crlMap, chunkSize);

  const crlHashes = [...crlMap.keys()].sort();
  for (const hash of crlHashes) {
    const crlPath = path.join(baseDir, 'data', 'crls', `${hash}.crl`);
    if (!existsSync(crlPath)) {
      atomicWrite(crlPath, crlMap.get(hash));
    }
  }

  const fullManifest = {
    ...manifest,
    storage: {
      format: STORAGE_FORMAT,
      chunk_size: chunkSize,
      commitments_count: commitments.length,
      commitments_chain_hash: commitments.at(-1)?.chain_hash ?? '0'.repeat(64),
      commitments_chunks: commitmentsChunks,
      records_chunks: recordsChunks,
      crls: crlHashes,
    },
  };
  atomicWrite(path.join(baseDir, 'data', 'manifest.json'), JSON.stringify(fullManifest, null, 2) + '\n');
  return fullManifest;
}
