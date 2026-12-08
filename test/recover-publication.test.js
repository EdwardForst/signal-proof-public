import assert from 'node:assert/strict';
import test from 'node:test';
import { recoverPublication } from '../scripts/recover-publication.js';

const now = Date.parse('2026-12-07T17:30:00Z');
function check(runs, status = 204, targets = { disclosureSeq: 9 }) {
  const attempts = [];
  const result = recoverPublication({ ...targets, now, repository: 'owner/archive', token: 'test',
    async fetchImpl(url, opts) {
      if (opts.method === 'POST') {
        assert.match(url, /publish\.yml\/dispatches$/);
        attempts.push(JSON.parse(opts.body));
        return new Response(null, { status });
      }
      assert.match(url, /publish\.yml\/runs\?branch=main/);
      return Response.json({ workflow_runs: runs });
    } });
  return { attempts, result };
}

test('requests exactly one normal publication for an overdue disclosure', async () => {
  const { attempts, result } = check([]);
  assert.match(await result, /Accepted one/);
  assert.deepEqual(attempts, [{ ref: 'main', inputs: { recovery_reason: 'Recover overdue disclosure #9' } }]);
});
test('does not dispatch alongside active runs or retry a recent attempt', async () => {
  for (const run of [{ status: 'queued' }, { status: 'in_progress' }, {
    status: 'completed', display_title: 'Recover overdue disclosure #9', created_at: '2026-12-07T16:10:00Z',
  }]) {
    const { attempts, result } = check([run]);
    assert.match(await result, /skipped/);
    assert.equal(attempts.length, 0);
  }
});
test('does not report permission or other dispatch failures as success', async () => {
  const { result, attempts } = check([], 403);
  await assert.rejects(result, /HTTP 403/);
  assert.equal(attempts.length, 1);
});

test('commitment-only and combined recovery each dispatch exactly one normal publisher run', async () => {
  for (const [targets, reason] of [
    [{ commitmentSeq: 14 }, 'Recover overdue commitment #14'],
    [{ commitmentSeq: 14, disclosureSeq: 9 }, 'Recover overdue commitment #14 + disclosure #9'],
  ]) {
    const { attempts, result } = check([], 204, targets);
    assert.match(await result, /Accepted one/);
    assert.deepEqual(attempts, [{ ref: 'main', inputs: { recovery_reason: reason } }]);
  }
});

test('recent attempts deduplicate each ledger independently as backlog changes', async () => {
  const recent = (display_title) => ({ status: 'completed', display_title, created_at: '2026-12-07T16:10:00Z' });
  const combined = recent('Recover overdue commitment #14 + disclosure #9');
  const disclosureOnly = recent('Recover overdue disclosure #9');
  const commitmentOnly = recent('Recover overdue commitment #14');
  for (const [runs, targets, count] of [
    [[combined], { commitmentSeq: 14 }, 0],
    [[combined], { disclosureSeq: 9 }, 0],
    [[combined], { commitmentSeq: 14, disclosureSeq: 9 }, 0],
    [[commitmentOnly, disclosureOnly], { commitmentSeq: 14, disclosureSeq: 9 }, 0],
    [[disclosureOnly], { commitmentSeq: 14, disclosureSeq: 9 }, 1],
    [[combined], { commitmentSeq: 15, disclosureSeq: 9 }, 1],
    [[{ ...combined, created_at: '2026-12-07T15:30:00Z' }], { commitmentSeq: 14 }, 1],
  ]) {
    const { attempts, result } = check(runs, 204, targets);
    assert.match(await result, count ? /Accepted one/ : /skipped/);
    assert.equal(attempts.length, count);
  }
});
