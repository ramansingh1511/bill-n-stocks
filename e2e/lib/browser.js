// A real Chrome on a real server with its own temporary databases. Every case gets a fresh browser profile; a
// screenshot is kept for each case (and at the moments a case asks for one).
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { fail } from './cases.js';
import { NEW_PW } from './world.js';

const outDir = path.join(process.env.E2E_OUT || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'results'), 'shots');
let browser; let open = []; let shots = [];
export const LAPTOP = { width: 1366, height: 768 };
export const PHONE = { width: 360, height: 740 };

export async function start() {
  browser ||= await chromium.launch({ channel: process.env.E2E_CHANNEL || 'chrome', headless: true });
  return browser;
}
/** A device: its own cookies, screen size and a list of page errors. `now` sets the page's clock too. */
export async function device(base, { size = LAPTOP, touch = false, now = null } = {}) {
  const b = await start();
  const ctx = await b.newContext({ viewport: size, baseURL: base, acceptDownloads: true, hasTouch: touch, isMobile: touch, locale: 'en-IN', timezoneId: 'Asia/Kolkata' });
  const page = await ctx.newPage(); page.setDefaultTimeout(8000);
  if (now) await page.clock.setFixedTime(now);
  const errors = [];
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 200)); });
  const d = {
    ctx, page, errors,
    shot: async (name, full = false) => { fs.mkdirSync(outDir, { recursive: true }); const f = `${name}.jpg`; await page.screenshot({ path: path.join(outDir, f), fullPage: full, type: 'jpeg', quality: 70 }); shots.push(f); return f; },
    go: async (hash) => { await page.goto(`/#${hash}`); },
    signIn: async (user = 'owner1', pw = NEW_PW) => { await page.goto('/'); await page.getByLabel('Username').fill(user); await page.getByLabel('Password', { exact: true }).fill(pw); await page.getByRole('button', { name: 'Sign in' }).click(); await page.getByRole('heading', { name: /Today|Shops|Choose your own password/ }).waitFor(); },
    /** Picks a product in a search box by typing. */
    pick: async (label, text, want = text) => { const box = page.getByRole('combobox', { name: label, exact: true }); await box.click(); await box.fill(text); await page.getByRole('option').filter({ hasText: want }).first().click(); },
    menu: (name) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click(),
    sees: async (text, ms = 8000) => { try { await page.getByText(text).first().waitFor({ timeout: ms }); } catch { fail(`The page never showed ${text}. It says: "${(await d.text()).slice(0, 350)}"`); } },
    text: async () => (await page.locator('body').innerText()).replace(/\s+/g, ' '),
    close: () => ctx.close(),
  };
  open.push(d);
  return d;
}
/** Runs after every case: a last screenshot when it failed, then all its devices are closed. */
export async function afterCase(c, status) {
  if (status === 'Fail') for (const [i, d] of open.entries()) await d.shot(`${c.id}-fail${open.length > 1 ? `-${i + 1}` : ''}`).catch(() => {});
  for (const d of open) await d.close().catch(() => {});
  const out = { shots, how: 'Real Chrome on GitHub, by script', ...(c.crash ? { crash: c.crash } : {}) }; open = []; shots = [];
  return out;
}
export const closeBrowser = () => browser?.close();

/** What sticks out of the screen sideways, and controls too small to tap. */
export const layout = (page) => page.evaluate(() => {
  const W = document.documentElement.clientWidth; const seen = [];
  const scrolls = (el) => { for (let e = el.parentElement; e; e = e.parentElement) { const o = getComputedStyle(e).overflowX; if ((o === 'auto' || o === 'scroll') && e.scrollWidth > e.clientWidth + 1 && e !== document.body && e !== document.documentElement) return true; } return false; };
  const label = (el) => `${el.tagName.toLowerCase()} "${(el.innerText || el.getAttribute('aria-label') || el.placeholder || '').trim().slice(0, 40)}"`;
  for (const el of document.querySelectorAll('main *, header *, nav *, .login *, .modal *')) { const r = el.getBoundingClientRect(); if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') continue; if ((r.right > W + 1 || r.left < -1) && !scrolls(el) && !el.closest('.bill')) seen.push(`${label(el)} reaches ${Math.round(r.right)} of ${W}`); }
  const cut = []; for (const el of document.querySelectorAll('main button, main a, main select, main input, main label, main h1, main h2, main td')) { if (el.closest('.bill') || !el.getBoundingClientRect().width) continue; if (['BUTTON', 'A', 'H1', 'H2'].includes(el.tagName) && el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflow === 'hidden') cut.push(label(el)); }
  // A control may be drawn small and still take taps around it: try the points 20 above and below its middle.
  const tapped = (el) => { el.scrollIntoView({ block: 'center' }); const q = el.getBoundingClientRect(); const x = q.left + q.width / 2; const y = q.top + q.height / 2; return [y - 19.5, y + 19.5].every((v) => { const h = document.elementFromPoint(x, v); return h === el || el.contains(h); }); };
  const small = []; for (const el of document.querySelectorAll('main button, main a, main input:not([type=checkbox]):not([type=radio]), main select, header button, .modal button, .modal input')) { const r = el.getBoundingClientRect(); if (!r.width || el.closest('.bill') || el.closest('.hint') || (el.tagName === 'A' && getComputedStyle(el).display === 'inline')) continue;
    if (el.tagName === 'A' && !/\b(btn|link-btn)\b/.test(el.className)) continue; // a bill number in a list is a text link, not a button
    if (r.height < 40 && !tapped(el)) small.push(`${label(el)} ${Math.round(r.height)} high`); }
  const spill = []; for (const el of document.querySelectorAll('main .stat, main .stat *, main button, main a.btn')) { if (el.closest('.bill') || el.closest('.switch') || !el.getBoundingClientRect().width) continue; if (el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).display !== 'inline') spill.push(`${label(el)} needs ${el.scrollWidth}, has ${el.clientWidth}`); }
  return { sideways: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - W, out: [...new Set(seen)].slice(0, 6), cut, small: [...new Set(small)], spill: [...new Set(spill)].slice(0, 6) };
});
