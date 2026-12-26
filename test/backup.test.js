import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { startServer, openShop, addProduct, addCustomer, key, login, NEW_PW } from './helpers.js';
import { backupAll } from '../scripts/backup-db.js';
import { splitStatements } from '../scripts/restore-db.js';

async function restoreInto(file, sqlFile) {
  const db = createClient({ url: `file:${file}` });
  const statements = splitStatements(fs.readFileSync(sqlFile, 'utf8')).filter((s) => !/^(BEGIN|COMMIT|PRAGMA)\b/i.test(s));
  for (let i = 0; i < statements.length; i += 200) await db.batch(statements.slice(i, i + 200), 'write');
  return db;
}

test('the nightly backup covers the main database and every shop, holds no token, and restores', async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'billing-backup-'));
  const mainFile = path.join(work, 'main.db');
  const srv = await startServer({ mainUrl: `file:${mainFile}` });
  try {
    const a = await openShop(srv, { name: 'Shop One', owner: 'one' });
    const b = await openShop(srv, { name: 'Shop Two', owner: 'two', admin: a.admin });
    for (const { owner } of [a, b]) {
      const p = await addProduct(owner, { designs: ['Blue Star'], stock: 5 });
      const cu = await addCustomer(owner);
      const r = await owner.post('/api/invoices', { clientKey: key(), book: 'gst', customerId: cu.id, lines: [{ designId: p.designs[0].id, qty: '2' }] });
      assert.equal(r.status, 201);
    }
    const out = path.join(work, 'backup');
    const logs = [];
    const result = await backupAll({ dir: out, config: { databaseUrl: `file:${mainFile}`, databaseAuthToken: '', shopTokenKey: srv.config.shopTokenKey }, log: (l) => logs.push(l) });
    assert.deepEqual(result.failed, []);
    assert.deepEqual(result.shops.map((s) => s.code).sort(), [a.shop.code, b.shop.code].sort());
    for (const f of [path.join(out, 'main.sql'), path.join(out, 'shops', `${a.shop.code}.sql`), path.join(out, 'shops', `${b.shop.code}.sql`)]) {
      const sql = fs.readFileSync(f, 'utf8');
      assert.ok(!sql.includes('local-file'), `${f} must not hold a shop token in plain text`);
    }
    assert.ok(!logs.join('\n').includes(srv.dir), 'the log names no database address');

    // A shop restores into a new, empty database with its bill, stock and number counter.
    const restored = await restoreInto(path.join(work, 'restored-shop.db'), path.join(out, 'shops', `${a.shop.code}.sql`));
    const inv = (await restored.execute('SELECT number FROM invoices')).rows;
    assert.equal(inv.length, 1);
    assert.match(inv[0].number, /^GST\/26-27\/0001$/);
    const stock = (await restored.execute('SELECT stock_milli AS stock FROM variants')).rows[0];
    assert.equal(Number(stock.stock), 3000); // 5 - 2, in thousandths
    // Triggers came back too: selling more than the stock is still refused.
    await assert.rejects(restored.execute('UPDATE variants SET stock_milli = -1000'));
    restored.close();

    const restoredMain = await restoreInto(path.join(work, 'restored-main.db'), path.join(out, 'main.sql'));
    assert.equal(Number((await restoredMain.execute('SELECT COUNT(*) AS n FROM shops')).rows[0].n), 2);
    restoredMain.close();
  } finally { await srv.close(); fs.rmSync(work, { recursive: true, force: true }); }
});

test('one unreachable shop database does not stop the backup of the others', async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'billing-backup-'));
  const mainFile = path.join(work, 'main.db');
  const srv = await startServer({ mainUrl: `file:${mainFile}` });
  try {
    const a = await openShop(srv, { name: 'Shop One', owner: 'one' });
    const b = await openShop(srv, { name: 'Shop Two', owner: 'two', admin: a.admin });
    await srv.db.run("UPDATE shops SET db_url = 'file:/nonexistent-dir/x/y.db' WHERE code = ?", b.shop.code);
    const out = path.join(work, 'backup');
    const result = await backupAll({ dir: out, config: { databaseUrl: `file:${mainFile}`, databaseAuthToken: '', shopTokenKey: srv.config.shopTokenKey }, log: () => {} });
    assert.deepEqual(result.failed, [b.shop.code]);
    assert.deepEqual(result.shops.map((s) => s.code), [a.shop.code]);
    assert.ok(fs.existsSync(path.join(out, 'main.sql')));
  } finally { await srv.close(); fs.rmSync(work, { recursive: true, force: true }); }
});

test("a shop's own backup kit needs only that shop's database address and token", async () => {
  const { execFileSync } = await import('node:child_process');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'billing-backup-'));
  const srv = await startServer();
  try {
    const a = await openShop(srv, { name: 'Shop One', owner: 'one' });
    const p = await addProduct(a.owner, { designs: ['Blue Star'], stock: 4 });
    const cu = await addCustomer(a.owner);
    assert.equal((await a.owner.post('/api/invoices', { clientKey: key(), book: 'gst', customerId: cu.id, lines: [{ designId: p.designs[0].id, qty: '1' }] })).status, 201);
    const out = path.join(work, 'shop.sql');
    // Only the shop's own address in the environment: no main database, no SHOP_TOKEN_KEY.
    execFileSync(process.execPath, ['scripts/dump-one.js', out], { env: { PATH: process.env.PATH, DUMP_DATABASE_URL: a.shop.database.url }, stdio: 'pipe' });
    const restored = await restoreInto(path.join(work, 'restored.db'), out);
    assert.equal((await restored.execute('SELECT number FROM invoices')).rows[0].number, 'GST/26-27/0001');
    assert.equal(Number((await restored.execute("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('users','sessions','shops')")).rows[0].n), 0, 'no logins in a shop backup');
    restored.close();
  } finally { await srv.close(); fs.rmSync(work, { recursive: true, force: true }); }
});
