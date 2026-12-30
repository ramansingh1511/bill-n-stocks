import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, migrate } from '../src/db/index.js';

test('existing shops with a GSTIN move to GST on bills without GSTIN; shops without one stay; each move is logged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'billing-mig-'));
  const db = await openDatabase(`file:${path.join(dir, 'main.db')}`, { kind: 'main', migrateNow: false });
  try {
    // A main database as it stood before: only the first migration applied, with two shops on the old default.
    await db.exec(fs.readFileSync(new URL('../src/db/migrations/main/001_init.sql', import.meta.url), 'utf8'));
    await db.run('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
    await db.run("INSERT INTO schema_migrations VALUES ('001_init.sql', 0)");
    await db.run(`INSERT INTO shops (code, name, state_code, gstin, db_url, created_at, updated_at)
      VALUES ('SH-AAAAAA', 'With GSTIN', '23', '23ABCDE1234F1Z8', 'file:a.db', 0, 0), ('SH-BBBBBB', 'No GSTIN', '23', NULL, 'file:b.db', 0, 0)`);
    await migrate(db, 'main');
    const shops = await db.all('SELECT code, non_gst_mode, version FROM shops ORDER BY code');
    assert.deepEqual(shops.map((s) => [s.code, s.non_gst_mode, Number(s.version)]), [['SH-AAAAAA', 'tax_invoice', 2], ['SH-BBBBBB', 'bill_of_supply', 1]]);
    const log = await db.all("SELECT target, user_name FROM audit_log WHERE action = 'non_gst_mode_changed'");
    assert.deepEqual(log.map((r) => [r.target, r.user_name]), [['SH-AAAAAA', 'System']]);
    await migrate(db, 'main'); // running again changes nothing
    assert.equal(Number((await db.get('SELECT COUNT(*) AS n FROM audit_log')).n), 1);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('WhatsApp tables arrive in existing databases without touching their data', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'billing-mig-'));
  const shop = await openDatabase(`file:${path.join(dir, 'shop.db')}`, { kind: 'shop', migrateNow: false });
  const main = await openDatabase(`file:${path.join(dir, 'main.db')}`, { kind: 'main', migrateNow: false });
  try {
    // A shop database as it stood before, with a bill's worth of data in it.
    await shop.exec(fs.readFileSync(new URL('../src/db/migrations/shop/001_init.sql', import.meta.url), 'utf8'));
    await shop.run('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
    await shop.run("INSERT INTO schema_migrations VALUES ('001_init.sql', 0)");
    await shop.run('INSERT INTO shop_settings (shop_id, allow_negative_stock) VALUES (1, 0)');
    await migrate(shop, 'shop');
    assert.ok(await shop.get("SELECT 1 FROM sqlite_master WHERE name = 'whatsapp_messages'"));
    assert.equal(Number((await shop.get('SELECT COUNT(*) AS n FROM shop_settings')).n), 1);
    await main.exec(fs.readFileSync(new URL('../src/db/migrations/main/001_init.sql', import.meta.url), 'utf8'));
    await main.run('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
    await main.run("INSERT INTO schema_migrations VALUES ('001_init.sql', 0)");
    await migrate(main, 'main');
    assert.ok(await main.get("SELECT 1 FROM sqlite_master WHERE name = 'whatsapp_settings'"));
    const names = (await main.all('SELECT name FROM schema_migrations ORDER BY name')).map((r) => r.name);
    assert.deepEqual(names, ['001_init.sql', '002_gst_for_buyers_without_gstin.sql', '003_whatsapp.sql', '004_whatsapp_checks.sql', '005_whatsapp_template_check.sql', '006_bill_letters.sql']);
  } finally { shop.close(); main.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
