import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { add, eq, has, setArea } from '../lib/cases.js';
import { world } from '../lib/world.js';

const root = new URL('../../', import.meta.url).pathname;
const node = (args, env) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
setArea('Backup and restore');
add('BAK-05', 'edge', 'Critical', 'A restored shop is the same to the last letter, also with Hindi, quotes, line breaks and semicolons', 'A shop with a product called O\'Brien "मिक्सर"; a customer address on three lines; a bill, a cancelled bill and a note ending in ";".', ['Make the shop\'s backup.', 'Load it with the restore command into a new database.', 'Compare every table, row by row.'], 'Every row of every table is equal.', async () => {
  const w = await world({ staff: false }); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-bak-')); try {
    const p = await w.product({ name: 'O\'Brien "मिक्सर"; --', stock: 9 }); await w.owner.post('/api/customers', { book: 'ng', name: "D'Souza", stateCode: '23', address: 'Line one;\nLine two\'s\n-- line three' });
    await w.bill([[p, 1]], { note: 'It\'s fine;' }); const b = (await w.bill([[p, 2]])).body.invoice; await w.owner.post(`/api/invoices/${b.id}/cancel`, { reason: "Can't; sorry" });
    const file = path.join(dir, 'shop.sql'); const url = w.shop.database.url; const a = node(['scripts/dump-one.js', file], { DUMP_DATABASE_URL: url }); eq(a.status, 0, `Backup command: ${a.stderr}`);
    const back = `file:${path.join(dir, 'back.db')}`; const r = node(['scripts/restore-db.js', file], { DATABASE_URL: back }); eq(r.status, 0, `Restore command: ${r.stderr}`);
    const x = createClient({ url }); const y = createClient({ url: back }); const names = (await x.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")).rows.map((t) => t.name); let rows = 0;
    const all = async (db, t) => (await db.execute(`SELECT * FROM "${t}"`)).rows.map((q) => JSON.stringify(Object.values(q))).sort();
    for (const t of names) { const m = await all(x, t); eq(await all(y, t), m, `Table ${t}`); rows += m.length; }
    x.close(); y.close(); return `${names.length} tables and ${rows} rows, all equal.`;
  } finally { await w.close(); fs.rmSync(dir, { recursive: true, force: true }); } });
add('BAK-06', 'negative', 'Critical', 'Restore refuses a database that already has data, so it can\'t overwrite a live shop', 'A shop\'s backup file and that same shop\'s live database.', ['Run the restore command against the live database.'], 'Refused; the shop is unchanged.', async () => {
  const w = await world({ staff: false }); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-bak-')); try { const p = await w.product({ stock: 9 }); await w.bill([[p, 1]]); const file = path.join(dir, 'shop.sql'); node(['scripts/dump-one.js', file], { DUMP_DATABASE_URL: w.shop.database.url }); const r = node(['scripts/restore-db.js', file], { DATABASE_URL: w.shop.database.url }); eq(r.status, 1, 'Restore command'); has(r.stderr, /already has tables/, 'Message'); eq(await w.stockOf(p), 8, 'Stock'); return r.stderr.trim(); } finally { await w.close(); fs.rmSync(dir, { recursive: true, force: true }); } });
