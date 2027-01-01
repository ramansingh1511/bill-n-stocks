import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';
import { usersRepo } from '../src/repositories/users.js';
import { createPasswordHasher } from '../src/lib/crypto.js';

export const GOOD_PW = 'river lamp quiet 42';
export const NEW_PW = 'mango kite brave 77';
// Real, valid GSTINs in form only (made-up businesses), so their check characters work out.
export { gstinCheckChar } from '../shared/validate.js';

/** A real HTTP server on a random port: memory main database, shop databases as temporary files, fake clock. */
export async function startServer({ now = Date.UTC(2026, 11, 25, 6, 30), env = {}, openShopDb, mainUrl = ':memory:', log } = {}) {
  const clock = { t: now, now() { return this.t; }, advance(ms) { this.t += ms; } };
  globalThis.__testClock = clock; // pages opened in the tests take their "today" from it, not from the real date
  const config = loadConfig({ SCRYPT_N: '1024', LOG_SLOW_MS: '-1', LOG_SUMMARY_MINUTES: '0', ...env });
  const db = await openDatabase(mainUrl, { kind: 'main' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'billing-test-'));
  const quiet = log || (process.env.TEST_LOG ? console : { error() {}, info() {} });
  const { app, pool, whatsapp } = createApp({ config, db, clock, log: quiet, openShopDb });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  config.appOrigin = base;
  const hasher = createPasswordHasher(config.scrypt);
  await usersRepo(db).create({ username: 'admin', name: 'Platform Admin', role: 'platform_admin', passwordHash: await hasher.hash(GOOD_PW), now });
  let n = 0;
  return {
    base, db, clock, config, dir, pool, whatsapp,
    shopDbUrl: () => `file:${path.join(dir, `shop-${++n}.db`)}`,
    close: async () => { await new Promise((r) => server.close(r)); pool.closeAll(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

/** A tiny browser-like client that keeps the session cookie and sends this site's origin on writes. */
export function client(base, { origin = base } = {}) {
  const jar = new Map();
  async function call(method, p, body, headers = {}) {
    const h = { ...headers };
    if (body !== undefined && !('content-type' in h)) h['content-type'] = 'application/json';
    if (method !== 'GET' && origin && !('origin' in h)) h.origin = origin;
    if (jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';'); const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim(); const v = pair.slice(i + 1).trim();
      if (v === '' || /expires=Thu, 01 Jan 1970/i.test(line)) jar.delete(k); else jar.set(k, v);
    }
    const text = await res.text();
    let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
    return { status: res.status, body: json, text, headers: res.headers, setCookie: res.headers.getSetCookie() };
  }
  return {
    call, jar,
    get: (p, h) => call('GET', p, undefined, h),
    post: (p, b = {}, h) => call('POST', p, b, h),
    put: (p, b = {}, h) => call('PUT', p, b, h),
    patch: (p, b = {}, h) => call('PATCH', p, b, h),
  };
}

export async function login(base, username, password = GOOD_PW) {
  const c = client(base);
  const r = await c.post('/api/auth/login', { username, password });
  if (r.status !== 200) throw new Error(`login ${username}: ${r.status} ${JSON.stringify(r.body)}`);
  return c;
}


/**
 * Opens a shop through the admin portal and returns its owner, signed in with a fresh password.
 * name: shop name; owner: username.
 */
export async function openShop(srv, { name = 'Gwalior Traders', owner = 'owner1', gstin = withCheck('23AAACG1234A1Z'), stateCode = '23', admin } = {}) {
  const a = admin || await login(srv.base, 'admin', NEW_PW).catch(async () => {
    const c = await login(srv.base, 'admin');
    const r = await c.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
    if (r.status !== 200) throw new Error(JSON.stringify(r.body));
    return c;
  });
  const r = await a.post('/api/admin/shops', {
    shop: { name, gstin, stateCode, address: 'Main Road', city: 'Gwalior' },
    owner: { username: owner, name: `${owner} name`, password: GOOD_PW },
    database: { url: srv.shopDbUrl(), token: 'local-file' },
  });
  if (r.status !== 201) throw new Error(`open shop: ${r.status} ${JSON.stringify(r.body)}`);
  const o = await login(srv.base, owner);
  const p = await o.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
  if (p.status !== 200) throw new Error(JSON.stringify(p.body));
  return { owner: o, shop: r.body, admin: a };
}

import { gstinCheckChar as check } from '../shared/validate.js';
export const withCheck = (first14) => first14 + check(first14);

export const key = () => `k${Math.random().toString(36).slice(2)}${Date.now().toString(36)}xxxxxxxx`.slice(0, 32);

/** Adds a product with designs and stock; returns it with its designs. */
export async function addProduct(c, { name = 'Atta Chakki Classic 200', price = '10450.00', gstRateBp = 1800, hsn = '8437', designs = ['Blue Star', 'Amber'], stock = 5, trackSerials = false, lowStock = '' } = {}) {
  const r = await c.post('/api/products', { name, price, gstRateBp, hsn, unit: 'No.', designs, trackSerials, lowStock });
  if (r.status !== 201) throw new Error(`product: ${r.status} ${JSON.stringify(r.body)}`);
  const p = r.body;
  if (stock) {
    const lines = p.designs.map((d, i) => (trackSerials
      ? { designId: d.id, serials: Array.from({ length: stock }, (_, k) => `SN-${name.slice(0, 3)}-${i}-${k}`) }
      : { designId: d.id, qty: String(stock), cost: '9000' }));
    const s = await c.post('/api/stock/receipts', { supplier: 'Maker Ltd', billNo: 'B-1', lines });
    if (s.status !== 201) throw new Error(`stock: ${s.status} ${JSON.stringify(s.body)}`);
  }
  return (await c.get(`/api/products/${p.id}`)).body;
}

export async function addCustomer(c, { book = 'gst', name = 'Sharma Traders', gstin = withCheck('23AAPFS1234B1Z'), stateCode = '23' } = {}) {
  const r = await c.post('/api/customers', { book, name, gstin, stateCode, address: 'Lashkar', city: 'Gwalior' });
  if (r.status !== 201) throw new Error(`customer: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
