// One list of test cases. Each case says in plain words what it checks, how to do it by hand and what should happen,
// and carries the code that runs it. The code returns what it actually saw; an error is a Fail and its words are kept.
//
//   add('AUTH-01', 'positive', 'High', 'Owner signs in with the right password',
//     'Starting data', ['Step 1', 'Step 2'], 'Expected result', async (t) => 'Actual result');
export const cases = [];
let area = '';
export const setArea = (name) => { area = name; };
export function add(id, type, severity, title, data, steps, expected, fn, opts = {}) {
  if (cases.some((c) => c.id === id)) throw new Error(`Two cases are called ${id}`);
  cases.push({ id, area, type, severity, title, data, steps, expected, fn, ...opts });
}

export class Mismatch extends Error {}
/** Stops the case as a Fail, with what was seen. */
export function fail(message) { throw new Mismatch(message); }
export function eq(got, want, what) {
  const a = JSON.stringify(got); const b = JSON.stringify(want);
  if (a !== b) fail(`${what}: got ${a}, expected ${b}`);
}
export function ok(cond, message) { if (!cond) fail(message); }
export function has(text, re, what) {
  const hit = re instanceof RegExp ? re.test(String(text)) : String(text).includes(re);
  if (!hit) fail(`${what}: got "${String(text).slice(0, 300)}"`);
}
export function hasNot(text, re, what) {
  const hit = re instanceof RegExp ? re.test(String(text)) : String(text).includes(re);
  if (hit) fail(`${what}: found in "${String(text).slice(0, 300)}"`);
}

export async function runCases(list, { onDone = () => {}, extra = async () => ({}) } = {}) {
  const out = [];
  for (const c of list) {
    const started = Date.now();
    let status = 'Pass'; let actual = '';
    try { actual = await c.fn(c); } catch (e) {
      status = 'Fail';
      actual = e instanceof Mismatch ? e.message : `${e.name}: ${String(e.message).split('\n').slice(0, 6).join(' ')}`;
      if (!(e instanceof Mismatch)) c.crash = String(e.stack).slice(0, 1500);
    }
    if (actual && typeof actual === 'object' && actual.notRun) { status = 'Not run'; actual = actual.notRun; }
    const { fn, ...rest } = c;
    const row = { ...rest, status, actual: actual || 'As expected.', ms: Date.now() - started, ...(await extra(c, status)) };
    out.push(row); onDone(row);
  }
  return out;
}
