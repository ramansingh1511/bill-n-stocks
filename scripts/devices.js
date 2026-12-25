// Many devices, one shop, one product: starts the real server (as Render runs it, one copy) and has 20 devices sell the
// same product as fast as they can until its stock of 300 is gone. Then it checks the result in the database: exactly 300 sold, stock exactly zero, bill numbers
// 1 to 300 with no gap or repeat, and every refused sale refused cleanly. Usage: npm run twodevices
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { randomToken } from '../src/lib/crypto.js';
import { seed } from './lib/seed.js';

const STOCK = 300;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const s = await seed({ shops: 1, products: 1, customers: 3, bills: 0 });
const shop = s.shops[0];
const shopFile = path.join(s.dir, 'shop-1.db');
const sdb = createClient({ url: `file:${shopFile}` });
await sdb.execute({ sql: 'UPDATE variants SET stock_milli = ?', args: [STOCK * 1000] });
await sdb.execute({ sql: 'UPDATE products SET stock_milli = ?', args: [STOCK * 1000] });

const ports = [4351];
const servers = ports.map((port) => spawn(process.execPath, ['src/server.js'], {
  env: { ...process.env, PORT: String(port), DATABASE_URL: `file:${s.mainFile}`, NODE_ENV: 'development', LOG_SLOW_MS: '-1', LOG_SUMMARY_MINUTES: '0', APP_ORIGIN: `http://127.0.0.1:${port}` },
  stdio: ['ignore', 'pipe', 'pipe'],
}));
let errs = ''; for (const sv of servers) { sv.stderr.on('data', (d) => { errs += d; }); sv.stdout.on('data', (d) => { errs += d; }); sv.on('exit', (c) => { errs += `\n[server exited ${c}]`; }); }
for (const port of ports) for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { /* up soon */ } await sleep(100); }

const tally = { 201: 0, 409: 0, other: {} };
const t0 = Date.now();
async function device(port) {
  const base = `http://127.0.0.1:${port}`;
  for (;;) {
    let r;
    try {
      r = await fetch(`${base}/api/invoices`, { method: 'POST', headers: { cookie: `sid=${shop.token}`, origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ book: 'gst', customerId: shop.customers[0], clientKey: randomToken(16), lines: [{ designId: shop.designs[0], qty: '1' }] }) });
    } catch (e) { tally.other.network = (tally.other.network || 0) + 1; console.error(errs.slice(-2000)); throw e; }
    const j = await r.json();
    if (r.status === 201) tally[201]++;
    else if (r.status === 409 && j.error.code === 'insufficient_stock') { tally[409]++; return; } else tally.other[r.status] = (tally.other[r.status] || 0) + 1;
  }
}
await Promise.all(ports.flatMap((p) => Array.from({ length: 20 }, () => device(p))));
const seconds = (Date.now() - t0) / 1000;
for (const sv of servers) sv.kill('SIGTERM');
await sleep(300);

const nums = (await sdb.execute("SELECT seq FROM invoices WHERE book = 'gst' ORDER BY seq")).rows.map((r) => Number(r.seq));
const stock = Number((await sdb.execute('SELECT stock_milli FROM variants')).rows[0].stock_milli);
const productStock = Number((await sdb.execute('SELECT stock_milli FROM products')).rows[0].stock_milli);
const sales = Number((await sdb.execute("SELECT COUNT(*) AS n FROM stock_movements WHERE kind = 'sale'")).rows[0].n);
const gapless = nums.length === STOCK && nums.every((n, i) => n === i + 1);
const result = { serverCopies: 1, devices: 20, seconds, saved: tally[201], refusedOutOfStock: tally[409], otherAnswers: tally.other,
  billsInDatabase: nums.length, numbersGapFreeAndUnique: gapless, stockLeft: stock / 1000, productTotalStock: productStock / 1000, saleMovements: sales,
  pass: tally[201] === STOCK && gapless && stock === 0 && productStock === 0 && sales === STOCK && !Object.keys(tally.other).length };
console.log(JSON.stringify(result, null, 2));
if (errs.trim()) console.error(errs.slice(0, 1500));
sdb.close();
fs.rmSync(s.dir, { recursive: true, force: true });
process.exit(result.pass ? 0 : 1);
