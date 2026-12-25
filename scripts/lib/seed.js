// Builds a realistic test setup on this computer for the load and database-work scripts: a main database and one
// database per shop (local files, nothing goes to Turso), each shop with an owner, products with designs, stock,
// customers and some months of bills. Uses the real app, in this process, with fast password hashing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../src/app.js';
import { openDatabase } from '../../src/db/index.js';
import { loadConfig } from '../../src/config.js';
import { createPasswordHasher, randomToken, sha256 } from '../../src/lib/crypto.js';
import { usersRepo } from '../../src/repositories/users.js';
import { gstinCheckChar } from '../../shared/validate.js';

export const PASSWORD = 'river lamp quiet 42';

export async function seed({ shops = 3, products = 100, customers = 100, bills = 300, scryptN = 32768 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'billing-seed-'));
  const mainFile = path.join(dir, 'main.db');
  const config = loadConfig({ SCRYPT_N: '1024', LOG_SLOW_MS: '-1', LOG_SUMMARY_MINUTES: '0' });
  const db = await openDatabase(`file:${mainFile}`, { kind: 'main' });
  const quiet = { error() {}, info() {} };
  const { app, pool } = createApp({ config, db, log: quiet });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  config.appOrigin = base;
  const call = async (token, method, p, body) => {
    const r = await fetch(base + p, { method, headers: { cookie: `sid=${token}`, origin: base, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${JSON.stringify(j)}`);
    return j;
  };
  const now = Date.now();
  const users = usersRepo(db);
  const fastHash = await createPasswordHasher({ N: 1024, r: 8, p: 1 }).hash(PASSWORD);
  const realHash = await createPasswordHasher({ N: scryptN, r: 8, p: 3 }).hash(PASSWORD);
  const adminId = await users.create({ username: 'admin', name: 'Admin', role: 'platform_admin', passwordHash: fastHash, now });
  const adminToken = randomToken(32);
  await db.run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', sha256(adminToken), adminId, now, now + 864e5, now);

  const out = [];
  for (let s = 0; s < shops; s++) {
    const g14 = `23AAAC${String.fromCharCode(65 + (s % 26))}${String(1000 + s).slice(-4)}A1Z`;
    const shop = await call(adminToken, 'POST', '/api/admin/shops', {
      shop: { name: `Load Shop ${s + 1}`, gstin: g14 + gstinCheckChar(g14), stateCode: '23', city: 'Gwalior', address: 'Main Road' },
      owner: { username: `owner${s + 1}`, name: `Owner ${s + 1}`, password: PASSWORD },
      database: { url: `file:${path.join(dir, `shop-${s + 1}.db`)}`, token: 'local' },
    });
    const owner = await users.findByUsername(`owner${s + 1}`);
    await users.setPassword(owner.id, realHash, false, now); // real hashing for the login test; no forced change
    const token = randomToken(32);
    await db.run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)', sha256(token), owner.id, now, now + 864e5, now);
    const designs = [];
    for (let p = 0; p < products; p++) {
      const prod = await call(token, 'POST', '/api/products', { name: `Product ${p + 1}`, hsn: '8437', unit: 'No.', gstRateBp: 1800, price: String(500 + p), designs: p % 2 ? ['Blue', 'Red'] : [], lowStock: '3' });
      await call(token, 'POST', '/api/stock/receipts', { supplier: 'Maker', billNo: `S${p}`, lines: prod.designs.map((d) => ({ designId: d.id, qty: '100000' })) });
      designs.push(...prod.designs.map((d) => d.id));
    }
    const custs = [];
    for (let c = 0; c < customers; c++) {
      const g = `23AAPF${String.fromCharCode(65 + (c % 26))}${String(1000 + c).slice(-4)}B1Z`;
      custs.push((await call(token, 'POST', '/api/customers', { book: 'gst', name: `Customer ${c + 1}`, gstin: g + gstinCheckChar(g), city: 'Gwalior' })).id);
    }
    for (let b = 0; b < bills; b++) {
      await call(token, 'POST', '/api/invoices', { book: b % 3 ? 'gst' : 'ng', customerId: b % 3 ? custs[b % custs.length] : undefined, buyer: { name: 'Walk-in' },
        clientKey: randomToken(16), lines: [0, 1, 2].map((k) => ({ designId: designs[(b * 3 + k) % designs.length], qty: '1' })) });
    }
    out.push({ code: shop.code, token, designs, customers: custs, username: `owner${s + 1}` });
  }
  await new Promise((r) => server.close(r));
  pool.closeAll(); db.close();
  return { dir, mainFile, shops: out };
}
