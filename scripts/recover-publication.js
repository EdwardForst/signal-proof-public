import assert from 'node:assert/strict';

const RETRY_MS = 2 * 60 * 60 * 1000;

export async function recoverPublication({ seq, repository, token, now = Date.now(), fetchImpl = fetch }) {
  assert.ok(Number.isSafeInteger(seq) && seq > 0, 'Invalid recovery sequence');
  assert.match(repository ?? '', /^[\w.-]+\/[\w.-]+$/, 'Invalid recovery repository');
  assert.ok(token, 'Missing GitHub recovery token');
  const url = `https://api.github.com/repos/${repository}/actions/workflows/publish.yml`;
  const label = `Recover overdue disclosure #${seq}`;
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' };
  const req = (path, options = {}) => fetchImpl(url + path, { headers,
    signal: AbortSignal.timeout(15_000), redirect: 'error', ...options });
  const response = await req('/runs?branch=main&per_page=50');
  if (!response.ok) throw Error(`Cannot inspect publisher runs (HTTP ${response.status})`);
  const { workflow_runs: runs } = await response.json();
  if (!Array.isArray(runs)) throw Error('Invalid GitHub publisher run list');
  if (runs.some(run => run.status !== 'completed')) return 'Recovery skipped: publisher already queued or running.';
  if (runs.some(run => run.display_title === label && now - Date.parse(run.created_at) < RETRY_MS)) {
    return 'Recovery skipped: a recent attempt exists for this sequence.';
  }
  // GitHub serializes publication across all triggers. The recovery must use
  // the same archive, signature/TSA verification, build and deploy pipeline.
  const dispatch = await req('/dispatches', { method: 'POST',
    body: JSON.stringify({ ref: 'main', inputs: { recovery_reason: label } }) });
  if (!dispatch.ok) throw Error(`Publisher recovery request failed (HTTP ${dispatch.status})`);
  return `Accepted one publisher recovery request for disclosure #${seq}.`;
}
