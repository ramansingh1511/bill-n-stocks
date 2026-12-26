#!/usr/bin/env node
// Runs the test cases and writes the results as JSON.
//   node e2e/run.js rules            the rules, through the same requests the screens send (no browser)
//   node e2e/run.js browser [1/3]    the screens, in a real Chrome (optionally one share of them)
//   node e2e/run.js rules BILL-      only the cases whose number starts so
import fs from 'node:fs';
import path from 'node:path';
import { cases, runCases } from './lib/cases.js';

const [kind = 'rules', a] = process.argv.slice(2);
const here = path.dirname(new URL(import.meta.url).pathname);
const dir = path.join(here, kind === 'browser' ? 'browser' : 'api');
const closers = [];
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js')).sort()) {
  const m = await import(path.join(dir, f));
  if (m.close) closers.push(m.close);
}
let list = cases;
const share = /^(\d+)\/(\d+)$/.exec(a || '');
if (share) {
  const [k, of] = [Number(share[1]) - 1, Number(share[2])]; // the screens cases (LAY-) go together, in the last share
  const rest = cases.filter((c) => !c.id.startsWith('LAY-'));
  list = k === of - 1 && of > 1 ? cases.filter((c) => c.id.startsWith('LAY-')) : rest.filter((_, i) => i % Math.max(1, of - 1) === k);
}
else if (a) list = cases.filter((c) => c.id.startsWith(a));

const outDir = process.env.E2E_OUT || path.join(here, 'results');
fs.mkdirSync(outDir, { recursive: true });
const hooks = kind === 'browser' ? await import('./lib/browser.js') : {};
const rows = await runCases(list, {
  extra: hooks.afterCase,
  onDone: (r) => console.log(`${r.status === 'Pass' ? 'ok  ' : r.status.toUpperCase()} ${r.id} ${r.title}${r.status === 'Pass' ? '' : `\n       ${r.actual}`}`),
});
for (const c of closers) await c();
await hooks.closeBrowser?.();
fs.writeFileSync(path.join(outDir, `${kind}${share ? `-${share[1]}` : ''}.json`), JSON.stringify(rows, null, 1));
const count = (s) => rows.filter((r) => r.status === s).length;
console.log(`\n${rows.length} cases: ${count('Pass')} passed, ${count('Fail')} failed, ${count('Not run')} not run`);
process.exit(0); // a Fail is a finding for the report, not a crash of the run
