// Counts the database work behind each action in a shop's day, to compare with Turso's free monthly allowance
// (rows read and rows written). Builds a shop on this computer (nothing goes to Turso) with 300 products, 300
// customers and 3,000 earlier bills, starts the server with every statement traced (DB_TRACE_FILE), runs one day of a
// busy shop, and estimates per statement the rows the database touches the way Turso counts them: rows read (every row
// a query scans, not only those it returns) and rows written (each changed row, once more for each index it changes).
// Usage: npm run dbwork [bills per day, default 60]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { randomToken } from '../src/lib/crypto.js';
import { seed } from './lib/seed.js';

const BILLS = Number(process.argv[2] || 60);
const PORT = 4361;
const base = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const s = await seed({ shops: 1, products: 300, customers: 300, bills: 3000 });
const shop = s.shops[0];
const shopFile = path.join(s.dir, 'shop-1.db');
const traceFile = path.join(s.dir, 'trace.jsonl');

const server = spawn(process.execPath, ['src/server.js'], {
  env: { ...process.env, PORT: String(PORT), DATABASE_URL: `file:${s.mainFile}`, NODE_ENV: 'development', LOG_SLOW_MS: '-1', LOG_SUMMARY_MINUTES: '0', APP_ORIGIN: base, DB_TRACE_FILE: traceFile },
  stdio: 'ignore',
});
for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ } await sleep(100); }
await fetch(`${base}/api/me`, { headers: { cookie: `sid=${shop.token}` } }); // opens the shop's database once, as the first visit of the day would
await sleep(100);

const actions = [];
async function act(name, method, p, body) {
  const before = fs.existsSync(traceFile) ? fs.readFileSync(traceFile, 'utf8').split('\n').filter(Boolean).length : 0;
  const res = await fetch(base + p, { method, headers: { cookie: `sid=${shop.token}`, origin: base, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => null);
  await sleep(20);
  const lines = fs.readFileSync(traceFile, 'utf8').split('\n').filter(Boolean).slice(before).map((l) => JSON.parse(l));
  actions.push({ name, status: res.status, statements: lines });
  return json;
}

// A busy day on 2 devices: open the app, the dashboard refreshes every 15 s for 10 hours on one screen, bills are made
// (each loads the product list and searches a customer first), some bills are opened again, stock comes in twice.
await act('open the app (who am I)', 'GET', '/api/me');
for (let b = 0; b < BILLS; b++) {
  await act('New bill: product list', 'GET', '/api/products');
  await act('New bill: customer search', 'GET', '/api/customers?book=gst&q=Customer%2012');
  await act('save a bill (3 lines)', 'POST', '/api/invoices', { book: b % 3 ? 'gst' : 'ng', customerId: b % 3 ? shop.customers[b % shop.customers.length] : undefined, buyer: { name: 'Walk-in' },
    clientKey: randomToken(16), lines: [0, 1, 2].map((k) => ({ designId: shop.designs[(b * 3 + k) % shop.designs.length], qty: '1' })) });
  if (b % 5 === 0) await act('open a bill', 'GET', `/api/invoices?book=gst&from=2026-01-01&to=2030-12-31`);
}
for (let d = 0; d < 20; d++) await act('dashboard refresh', 'GET', '/api/dashboard');
await act('bills list (month)', 'GET', '/api/invoices?book=gst');
await act('add stock (5 lines)', 'POST', '/api/stock/receipts', { supplier: 'Maker', lines: shop.designs.slice(0, 5).map((d) => ({ designId: d, qty: '10' })) });
await act('product history', 'GET', `/api/products/${(await (await fetch(`${base}/api/products`, { headers: { cookie: `sid=${shop.token}` } })).json()).products[0].id}/history`);
server.kill('SIGTERM');
await sleep(300);

// --- estimate the rows each statement touches, from its query plan (same method as UPSC Recall's dbwork) -----------
const dbs = [createClient({ url: `file:${shopFile}` }), createClient({ url: `file:${s.mainFile}` })];
const sizes = new Map(); const indexes = new Map(); const stat = new Map();
for (const [i, c] of dbs.entries()) {
  const file = i === 0 ? shopFile : s.mainFile;
  fs.copyFileSync(file, `${file}.stats`);
  const sc = createClient({ url: `file:${file}.stats` }); await sc.execute('ANALYZE');
  for (const r of (await sc.execute('SELECT tbl, idx, stat FROM sqlite_stat1')).rows) stat.set(`${i}:${r.idx ?? r.tbl}`, String(r.stat).split(' ').map(Number));
  sc.close();
  for (const { name } of (await c.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")).rows) {
    sizes.set(`${i}:${name}`, Number((await c.execute(`SELECT COUNT(*) AS n FROM "${name}"`)).rows[0].n));
    indexes.set(`${i}:${name}`, Number((await c.execute({ sql: "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND tbl_name = ?", args: [name] })).rows[0].n));
  }
}
const KEYWORDS = new Set(['ON', 'WHERE', 'JOIN', 'LEFT', 'INNER', 'GROUP', 'ORDER', 'LIMIT', 'SET', 'VALUES', 'AND', 'OR', 'SELECT']);
const planCache = new Map();
async function plan(sql, args) {
  if (planCache.has(sql)) return planCache.get(sql);
  let found = { i: 0, rows: [] };
  for (const [i, c] of dbs.entries()) {
    try { found = { i, rows: (await c.execute({ sql: `EXPLAIN QUERY PLAN ${sql}`, args })).rows.map((r) => ({ id: Number(r.id), parent: Number(r.parent), detail: String(r.detail) })) }; break; } catch { /* other database */ }
  }
  planCache.set(sql, found); return found;
}
async function readCost(sql, args, returned) {
  if (!/SELECT|UPDATE|DELETE|RETURNING/i.test(sql)) return 0;
  const { i, rows: p } = await plan(sql, args);
  const alias = new Map();
  for (const m of sql.matchAll(/(?:FROM|JOIN|UPDATE|INTO)\s+(\w+)(?:\s+(?:AS\s+)?(\w+))?/gi)) { alias.set(m[1], m[1]); if (m[2] && !KEYWORDS.has(m[2].toUpperCase())) alias.set(m[2], m[1]); }
  const kids = (pid) => p.filter((r) => r.parent === pid);
  function loops(pid, outer) {
    let m = outer; let touched = 0;
    for (const step of kids(pid)) {
      const sm = /^(SCAN|SEARCH) (\w+)(?: USING (?:COVERING )?INDEX (\w+)| USING (INTEGER PRIMARY KEY|PRIMARY KEY))?(?: \((.*)\))?/.exec(step.detail);
      if (sm) {
        const table = alias.get(sm[2]) || sm[2];
        const size = sizes.get(`${i}:${table}`) ?? 1;
        let matches;
        if (sm[1] === 'SCAN') matches = size;
        else if (sm[4] === 'INTEGER PRIMARY KEY') matches = 1;
        else {
          const eq = ((sm[5] || '').match(/=\?/g) || []).length;
          const st = stat.get(`${i}:${sm[3] || `sqlite_autoindex_${table}_1`}`) || [size];
          matches = st[Math.min(eq, st.length - 1)] ?? 1;
          if (/[<>]|BETWEEN/.test(sm[5] || '') && eq < st.length) matches = Math.max(1, Math.ceil(matches / 2));
        }
        touched += m * Math.max(1, matches); m *= Math.max(1, matches);
      } else touched += loops(step.id, /CORRELATED/.test(step.detail) ? m : 1);
    }
    return touched;
  }
  return Math.max(loops(0, 1), returned);
}
const writeCost = (sql, changes) => {
  if (!/^\s*(INSERT|UPDATE|DELETE)/i.test(sql) || !changes) return 0;
  const t = /(?:INTO|UPDATE|FROM)\s+(\w+)/i.exec(sql)?.[1];
  return changes * (1 + (indexes.get(`0:${t}`) ?? indexes.get(`1:${t}`) ?? 0));
};
const per = new Map();
for (const a of actions) {
  let reads = 0; let writes = 0;
  for (const st of a.statements) { reads += await readCost(st.sql, st.args, st.rows); writes += writeCost(st.sql, st.changes); }
  const p = per.get(a.name) || { count: 0, statements: 0, reads: 0, writes: 0, statuses: new Set() };
  p.count++; p.statements += a.statements.length; p.reads += reads; p.writes += writes; p.statuses.add(a.status);
  per.set(a.name, p);
}
const table = [...per].map(([name, p]) => ({ action: name, timesInTheDay: p.count, statementsEach: +(p.statements / p.count).toFixed(1),
  rowsReadEach: Math.round(p.reads / p.count), rowsWrittenEach: +(p.writes / p.count).toFixed(1), rowsReadInTheDay: p.reads, rowsWrittenInTheDay: p.writes, statuses: [...p.statuses] }));
const day = table.reduce((t, r) => ({ reads: t.reads + r.rowsReadInTheDay, writes: t.writes + r.rowsWrittenInTheDay }), { reads: 0, writes: 0 });
const month = { reads: day.reads * 30, writes: day.writes * 30 };
console.log(JSON.stringify({ billsInTheDay: BILLS, tableRows: Object.fromEntries([...sizes].filter(([k]) => k.startsWith('0:')).map(([k, v]) => [k.slice(2), v])),
  shopDatabaseBytes: fs.statSync(shopFile).size, perAction: table, day, monthOf30Days: month,
  tursoFreeMonth: { rowsRead: 500_000_000, rowsWritten: 10_000_000 },
  shareOfFreeLimit: { reads: `${(100 * month.reads / 500_000_000).toFixed(2)}%`, writes: `${(100 * month.writes / 10_000_000).toFixed(2)}%` } }, null, 2));
for (const c of dbs) c.close();
fs.rmSync(s.dir, { recursive: true, force: true });
process.exit(0);
