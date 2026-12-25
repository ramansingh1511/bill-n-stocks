#!/usr/bin/env node
// Writes the whole database as SQL (tables, indexes and every row) to standard output, so it can be saved,
// encrypted and later loaded into a new database. Used by the nightly backup workflow.
//
//   TURSO_DATABASE_URL=libsql://… TURSO_AUTH_TOKEN=… node scripts/backup-db.js > backup.sql
//   DATABASE_URL=file:var/app.db node scripts/backup-db.js > backup.sql
//
// A read-only database token is enough. The output holds emails and password hashes: keep it encrypted.
import { createClient } from '@libsql/client';

const url = process.env.TURSO_DATABASE_URL || process.env.DATABASE_URL;
if (!url) {
  console.error('Set TURSO_DATABASE_URL (and TURSO_AUTH_TOKEN) or DATABASE_URL.');
  process.exit(1);
}
const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN || undefined });
const out = (s) => process.stdout.write(`${s}\n`);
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

async function main() {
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
  out(`-- UPSC Recall database backup, ${new Date().toISOString()}`);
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
  console.error(`Backed up ${tables.length} tables and ${rows} rows.`);
}

main().catch((e) => { console.error(`Backup failed: ${e.message}`); process.exit(1); }).finally(() => db.close());
