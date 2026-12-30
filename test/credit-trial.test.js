// Credit (CREDIT.md version 6, section 9): every case with its expected figures, each database rule tried directly, and
// random actions against a separate count, through the app's OWN bill, cancel and delivery services with the money in
// their bodies (test/credit-trial.mjs, the build notes' trial made to call the app's way). Eight seeds of 4,000 actions
// here; seeds 1 to 100 were also run by hand before each push.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const run = (actions, seed) => new Promise((resolve, reject) => {
  execFile(process.execPath, [fileURLToPath(new URL('./credit-trial.mjs', import.meta.url)), fileURLToPath(new URL('..', import.meta.url)), String(actions), String(seed)],
    { timeout: 600_000, maxBuffer: 1 << 24 }, (e, out, err) => (e ? reject(new Error(`${e.message}\n${out}\n${err}`)) : resolve(out)));
});

for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
  test(`credit trial, seed ${seed}: the cases and 4,000 random actions, every rule holding at every step`, { timeout: 600_000 }, async () => {
    const out = await run(4000, seed);
    assert.match(out, /Cases: \d+ checks, 0 failed\./, out.slice(-2000));
    assert.match(out, /\d+ checks, 0 failed\. \d+ ms, 4000 random actions/, out.slice(-2000));
  });
}
