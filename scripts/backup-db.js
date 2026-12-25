#!/usr/bin/env node
// Backs up the main database and EVERY shop's database as SQL files in one folder, so each can be loaded into a new,
// empty database with scripts/restore-db.js. Used by the nightly backup workflow, which compresses and encrypts the
// folder.
//
//   TURSO_DATABASE_URL=libsql://… TURSO_AUTH_TOKEN=… SHOP_TOKEN_KEY=… node scripts/backup-db.js backup
//   (locally: node scripts/backup-db.js backup  — uses var/main.db and the local shop files)
//
// It writes backup/main.sql and backup/shops/<shop code>.sql. Each shop's token is read from the main database and
// opened with SHOP_TOKEN_KEY, in memory only; no token is written to the backup folder or printed. If one shop's
// database cannot be read, the others are still backed up, and the run ends with an error naming that shop.
// The output holds customers, bills and password hashes: keep it encrypted.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';
import { loadConfig } from '../src/config.js';
import { createSecretBox } from '../src/lib/secretBox.js';

const PAGE = 500;

/** A value as an SQL literal. */
function literal(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return `X'${Buffer.from(v instanceof ArrayBuffer ? v : v.buffer).toString('hex')}'`;
  return `'${String(v).replace(/'/g, "''")}'`;
}
const ident = (name) => `"${name.replace(/"/g, '""')}"`;

/** Writes one database as SQL through `out` (one line at a time). Returns the table and row counts. */
export async function dumpDatabase(db, out, label) {
  const objects = (await db.execute(`
    SELECT type, name, tbl_name, sql FROM sqlite_master
     WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'libsql_%' AND name NOT LIKE '_litestream%'
     ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name`)).rows;
  // Tables a row points to (foreign keys) come before the tables that point to them, so the backup loads
  // even where the database checks foreign keys.
  const unordered = objects.filter((o) => o.type === 'table');
  const deps = new Map();
  for (const t of unordered) {
    const fks = (await db.execute(`PRAGMA foreign_key_list(${ident(t.name)})`)).rows.map((r) => r.table);
    deps.set(t.name, new Set(fks.filter((x) => x !== t.name && unordered.some((u) => u.name === x))));
  }
  const tables = [];
  while (tables.length < unordered.length) {
    const ready = unordered.filter((t) => !tables.includes(t) && [...deps.get(t.name)].every((d) => tables.some((x) => x.name === d)));
    tables.push(...(ready.length ? ready : unordered.filter((t) => !tables.includes(t)))); // a cycle: keep going in name order
  }
  out(`-- Shop billing backup: ${label}, ${new Date().toISOString()}`);
  out(`-- ${tables.length} tables. Load into an empty database (see docs/BACKUPS.md).`);
  out('PRAGMA foreign_keys = OFF;');
  out('BEGIN;');
  let rows = 0;
  for (const t of tables) {
    out(`${t.sql};`);
    const cols = (await db.execute(`PRAGMA table_info(${ident(t.name)})`)).rows.map((c) => c.name);
    const list = cols.map(ident).join(', ');
    // Page by rowid where the table has one; WITHOUT ROWID tables are small and read in one go.
    const withoutRowid = /WITHOUT\s+ROWID/i.test(t.sql);
    let last = null;
    for (;;) {
      const r = withoutRowid
        ? await db.execute(`SELECT ${list} FROM ${ident(t.name)}`)
        : await db.execute({ sql: `SELECT rowid AS __rid, ${list} FROM ${ident(t.name)} WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}`, args: [last ?? -9007199254740991] });
      for (const row of r.rows) {
        out(`INSERT INTO ${ident(t.name)} (${list}) VALUES (${cols.map((c) => literal(row[c])).join(', ')});`);
        rows++;
      }
      if (withoutRowid || r.rows.length < PAGE) break;
      last = r.rows[r.rows.length - 1].__rid;
    }
  }
  for (const o of objects.filter((x) => x.type !== 'table')) out(`${o.sql};`);
  out('COMMIT;');
  out('PRAGMA foreign_keys = ON;');
  return { tables: tables.length, rows };
}

/** Writes main.sql and shops/<code>.sql into `dir`. Returns what was done; never includes a token. */
export async function backupAll({ dir, config, log = console.error }) {
  fs.mkdirSync(path.join(dir, 'shops'), { recursive: true, mode: 0o700 });
  const write = async (file, db, label) => {
    const fd = fs.openSync(file, 'w', 0o600);
    try { return await dumpDatabase(db, (line) => fs.writeSync(fd, `${line}\n`), label); } finally { fs.closeSync(fd); }
  };
  const main = createClient({ url: config.databaseUrl, authToken: config.databaseAuthToken || undefined });
  const result = { main: null, shops: [], failed: [] };
  try {
    result.main = await write(path.join(dir, 'main.sql'), main, 'main database');
    log(`main: ${result.main.tables} tables, ${result.main.rows} rows`);
    const box = createSecretBox(config.shopTokenKey);
    const shops = (await main.execute('SELECT code, db_url, db_token_enc FROM shops ORDER BY id')).rows;
    for (const s of shops) {
      let db;
      try {
        db = createClient({ url: s.db_url, authToken: box.open(s.db_token_enc) || undefined });
        const r = await write(path.join(dir, 'shops', `${s.code}.sql`), db, `shop ${s.code}`);
        result.shops.push({ code: s.code, ...r });
        log(`${s.code}: ${r.tables} tables, ${r.rows} rows`);
      } catch (e) {
        // Only the kind of failure: a message could carry the address.
        result.failed.push(s.code);
        log(`${s.code}: FAILED (${e.code || e.name || 'error'})`);
      } finally { db?.close(); }
    }
  } finally { main.close(); }
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] || 'backup';
  backupAll({ dir, config: loadConfig() })
    .then((r) => {
      console.error(`Backed up the main database and ${r.shops.length} shop database(s) into ${dir}/.`);
      if (r.failed.length) { console.error(`Could not back up: ${r.failed.join(', ')}`); process.exit(1); }
    })
    .catch((e) => { console.error(`Backup failed: ${e.message}`); process.exit(1); });
}
