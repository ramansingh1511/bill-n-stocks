// Credit's trial, seeds 5 and 6 (a file each pair, so that every file stays inside the suite's time limit). See
// test/credit-trial-run.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from './credit-trial-run.js';

const SEEDS = [5, 6];
for (const seed of SEEDS) {
  test(`credit trial, seed ${seed}: the cases and 4,000 random actions, every rule holding at every step`, { timeout: 600_000 }, async () => {
    const out = await run(4000, seed);
    assert.match(out, /Cases: \d+ checks, 0 failed\./, out.slice(-2000));
    assert.match(out, /\d+ checks, 0 failed\. \d+ ms, 4000 random actions/, out.slice(-2000));
  });
}
