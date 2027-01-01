// Runs the real React screens in a simulated browser (jsdom) against a real test server, so the screens' journeys
// are tested here without a downloaded browser. The Playwright journeys in e2e/ do the same in a real browser.
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let bundled;
async function bundle() {
  if (bundled) return bundled;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-'));
  const out = path.join(dir, 'app.mjs');
  const entry = path.join(dir, 'entry.jsx');
  fs.writeFileSync(entry, `import { createRoot } from 'react-dom/client';
import App from ${JSON.stringify(new URL('../client/src/App.jsx', import.meta.url).pathname)};
export function mount(el) { const r = createRoot(el); r.render(<App />); return r; }`);
  await build({
    entryPoints: [entry], bundle: true, nodePaths: [new URL('../node_modules', import.meta.url).pathname], format: 'esm', platform: 'browser', outfile: out,
    jsx: 'automatic', loader: { '.css': 'empty' }, logLevel: 'error', define: { 'process.env.NODE_ENV': '"development"' },
  });
  bundled = out;
  return out;
}

/** A browser page on the test server: render the app, find things, type, click, wait. */
export async function openPage(base) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: `${base}/`, pretendToBeVisual: true });
  const w = dom.window;
  const jar = new Map();
  const realFetch = globalThis.__realFetch || (globalThis.__realFetch = globalThis.fetch);
  Object.assign(globalThis, { window: w, document: w.document, HTMLElement: w.HTMLElement, Node: w.Node, Event: w.Event,
    IS_REACT_ACT_ENVIRONMENT: false, getComputedStyle: w.getComputedStyle });
  w.print = () => { w.__printed = true; };
  w.prompt = () => null;
  w.scrollTo = () => {};
  // The page's "today" is the test server's day (its fake clock), so lists and date boxes don't depend on the real date.
  Object.defineProperty(w, '__today', { get: () => (globalThis.__testClock ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(globalThis.__testClock.now())) : undefined) });
  const pageFetch = async (url, opts = {}) => {
    const u = new URL(url, `${base}/`);
    const headers = { ...(opts.headers || {}), origin: base };
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await realFetch(u, { ...opts, headers });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';'); const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim(); const v = pair.slice(i + 1).trim();
      if (!v || /expires=Thu, 01 Jan 1970/i.test(line)) jar.delete(k); else jar.set(k, v);
    }
    return res;
  };
  globalThis.fetch = pageFetch; w.fetch = pageFetch;
  const { mount } = await import(await bundle());
  const root = mount(w.document.getElementById('root'));

  const doc = w.document;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const text = () => doc.body.textContent;
  async function waitFor(fn, what, ms = 5000) {
    const end = Date.now() + ms;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) throw new Error(`Timed out waiting for ${what}. Page says: ${text().slice(0, 600)}`);
      await sleep(25);
    }
  }
  const byLabel = (label) => {
    const l = [...doc.querySelectorAll('label')].find((x) => x.textContent.trim() === label);
    return (l && doc.getElementById(l.htmlFor)) || doc.querySelector(`[aria-label="${label}"]`);
  };
  const setValue = (el, value) => {
    const proto = el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  };
  return {
    w, doc, text, sleep, waitFor,
    waitText: (s, ms) => waitFor(() => text().includes(s), `"${s}"`, ms),
    async fill(label, value) { const el = await waitFor(() => byLabel(label), `field ${label}`); setValue(el, value); await sleep(10); },
    async select(label, optionText) {
      const el = await waitFor(() => byLabel(label), `select ${label}`);
      if (el.getAttribute('role') === 'combobox') { // a product search box: type, then tap the match
        el.dispatchEvent(new w.FocusEvent('focusin', { bubbles: true })); setValue(el, optionText); await sleep(10);
        const opt = await waitFor(() => [...(doc.getElementById(el.getAttribute('aria-controls'))?.querySelectorAll('[role="option"]') || [])]
          .find((o) => o.textContent.toLowerCase().includes(optionText.toLowerCase()) && o.getAttribute('aria-disabled') !== 'true'), `match ${optionText} in ${label}`);
        opt.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await sleep(20);
        return;
      }
      const opt = await waitFor(() => [...el.options].find((o) => o.textContent.includes(optionText)), `option ${optionText} in ${label}`);
      setValue(el, opt.value); await sleep(10);
    },
    async click(name) {
      const el = await waitFor(() => [...doc.querySelectorAll('button, a')].find((b) => b.textContent.trim() === name && !b.disabled), `button ${name}`);
      el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
      if (el.tagName === 'A' && el.getAttribute('href')?.startsWith('#')) { w.location.hash = el.getAttribute('href'); }
      await sleep(20);
    },
    async check(label) {
      const el = await waitFor(() => [...doc.querySelectorAll('label')].find((l) => l.textContent.trim() === label)?.querySelector('input'), `checkbox ${label}`);
      el.click(); await sleep(10);
    },
    async blur(label) { const el = await waitFor(() => byLabel(label), `field ${label}`); el.dispatchEvent(new w.FocusEvent('focusout', { bubbles: true })); await sleep(10); },
    async answer(name) {
      const el = await waitFor(() => [...doc.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent.trim() === name), `pop-up button ${name}`);
      el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); await sleep(30);
    },
    dialogText: () => doc.querySelector('[role="alertdialog"]')?.textContent || '',
    value: (label) => byLabel(label)?.value,
    /** The rows a product search box lists for `typed` (all rows when empty); it stays open. */
    async matches(label, typed = '') {
      const el = await waitFor(() => byLabel(label), `search ${label}`);
      el.dispatchEvent(new w.FocusEvent('focusin', { bubbles: true })); setValue(el, typed); await sleep(30);
      return [...(doc.getElementById(el.getAttribute('aria-controls'))?.querySelectorAll('li') || [])];
    },
    async key(k) { w.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true })); await sleep(30); },
    go: async (hash) => { w.location.hash = hash; await sleep(30); },
    close: () => { root.unmount(); w.close(); globalThis.fetch = realFetch; },
  };
}
