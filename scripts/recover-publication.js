import assert from 'node:assert/strict';

const RETRY_MS = 2 * 60 * 60 * 1000;

export async function recoverPublication({ commitmentSeq = null, disclosureSeq = null,
  repository, token, now = Date.now(), fetchImpl = fetch }) {
  const targets = [];
  for (const [ledger, seq] of [['commitment', commitmentSeq], ['disclosure', disclosureSeq]]) {
    if (seq === null) continue;
    assert.ok(Number.isSafeInteger(seq) && seq > 0, 'Invalid recovery sequence');
    targets.push(`${ledger} #${seq}`);
  }
  assert.ok(targets.length > 0, 'Missing recovery target');
  assert.match(repository ?? '', /^[\w.-]+\/[\w.-]+$/, 'Invalid recovery repository');
  assert.ok(token, 'Missing GitHub recovery token');
  const url = `https://api.github.com/repos/${repository}/actions/workflows/publish.yml`;
  const prefix = 'Recover overdue ';
  const label = prefix + targets.join(' + ');
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' };
  const req = (path, options = {}) => fetchImpl(url + path, { headers,
    signal: AbortSignal.timeout(15_000), redirect: 'error', ...options });
  const response = await req('/runs?branch=main&per_page=50');
  if (!response.ok) throw Error(`Cannot inspect publisher runs (HTTP ${response.status})`);
  const { workflow_runs: runs } = await response.json();
  if (!Array.isArray(runs)) throw Error('Invalid GitHub publisher run list');
  if (runs.some(run => run.status !== 'completed')) return 'Recovery skipped: publisher already queued or running.';
  const recentTargets = new Set();
  for (const run of runs) {
    const age = now - Date.parse(run.created_at);
    if (!Number.isFinite(age) || age >= RETRY_MS || !run.display_title?.startsWith(prefix)) continue;
    for (const target of run.display_title.slice(prefix.length).split(' + ')) {
      recentTargets.add(target);
    }
  }
  if (targets.every(target => recentTargets.has(target))) {
    return 'Recovery skipped: recent attempts already cover the overdue targets.';
  }
  // GitHub serializes publication across all triggers. The recovery must use
  // the same archive, signature/TSA verification, build and deploy pipeline.
  const dispatch = await req('/dispatches', { method: 'POST',
    body: JSON.stringify({ ref: 'main', inputs: { recovery_reason: label } }) });
  if (!dispatch.ok) throw Error(`Publisher recovery request failed (HTTP ${dispatch.status})`);
  return `Accepted one publisher recovery request for ${targets.join(' and ')}.`;
}
