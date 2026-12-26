# Test cases

370 cases in plain words, each with the code that runs it. Made-up data and temporary databases only.

- `node e2e/run.js rules` runs the rules through the app's server (needs `npm ci && npm run build`).
- `node e2e/run.js browser` runs the screens in Google Chrome. On GitHub this happens in the "Test cases" workflow.
- `node e2e/run.js rules BILL-` runs only the cases whose number starts so.

A Fail is a finding, not a broken run: results go to `e2e/results/*.json`, and the workflow keeps the last run in `e2e/last-run`.
First full run: commit 862223f, 329 cases, 286 passed and 43 failed. After the fixes, commit b63ac1b: 354 cases, 343 passed and 11 failed. After the second fixes, commit da4c6c0: 366 cases, 361 passed and 5 failed. After the last-piece fix, commit df99aad: 370 cases, 366 passed and 4 failed, all minor.
