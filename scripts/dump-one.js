#!/usr/bin/env node
// Writes ONE database as SQL into a file, for the backup kits in backup-kits/. It needs only that database's own
// address and token, so a shop's backup repository never holds the main database's token, SHOP_TOKEN_KEY or
// another shop's data. A read-only token is enough.
//
//   DUMP_DATABASE_URL=libsql://… DUMP_AUTH_TOKEN=… node scripts/dump-one.js backup.sql
//
// The output holds customers and bills (a shop) or logins and password hashes (the main database): keep it encrypted.
import fs from 'node:fs';
import { createClient } from '@libsql/client';
import { dumpDatabase } from './backup-db.js';

const url = process.env.DUMP_DATABASE_URL;
const file = process.argv[2];
if (!url || !file) {
  console.error('Usage: DUMP_DATABASE_URL=libsql://… DUMP_AUTH_TOKEN=… node scripts/dump-one.js backup.sql');
  process.exit(1);
}
const db = createClient({ url, authToken: process.env.DUMP_AUTH_TOKEN || undefined });
const fd = fs.openSync(file, 'w', 0o600);
dumpDatabase(db, (line) => fs.writeSync(fd, `${line}\n`), 'one database')
  .then((r) => console.error(`Backed up ${r.tables} tables and ${r.rows} rows.`))
  // Only the kind of failure: a message could carry the address.
  .catch((e) => { console.error(`Backup failed (${e.code || e.name || 'error'}).`); process.exitCode = 1; })
  .finally(() => { fs.closeSync(fd); db.close(); });
