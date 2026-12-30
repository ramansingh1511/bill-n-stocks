// Credit (CREDIT.md version 6, section 9): every case with its expected figures, each database rule tried directly, and
// random actions against a separate count, through the app's OWN bill, cancel and delivery services with the money in
// their bodies (test/credit-trial.mjs, the build notes' trial made to call the app's way). Eight seeds of 4,000 actions
// here; seeds 1 to 100 were also run by hand before each push.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const run = (actions, seed) => new Promise((resolve, reject) => {
  execFile(process.execPath, [fileURLToPath(new URL('./credit-trial.mjs', import.meta.url)), fileURLToPath(new URL('..', import.meta.url)), String(actions), String(seed)],
    { timeout: 600_000, maxBuffer: 1 << 24 }, (e, out, err) => (e ? reject(new Error(`${e.message}\n${out}\n${err}`)) : resolve(out)));
});

