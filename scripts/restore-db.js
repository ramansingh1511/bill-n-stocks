#!/usr/bin/env node
// Loads a backup made by scripts/backup-db.js into an EMPTY database (a new Turso database or a local file).
// It refuses a database that already has tables, so it can never overwrite the live one by mistake.
//
//   TURSO_DATABASE_URL=libsql://new-db… TURSO_AUTH_TOKEN=… node scripts/restore-db.js backup.sql
//   DATABASE_URL=file:var/restored.db node scripts/restore-db.js backup.sql
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';

/**
 * Splits SQL into statements at semicolons that end a line, outside quoted text and -- comments
 * (table definitions keep their comments, and a comment may hold an apostrophe). A trigger is kept whole up to its END.
 */
export function splitStatements(sql) {
  const out = []; let cur = ''; let quoted = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (!quoted && ch === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i);
      const stop = end < 0 ? sql.length : end;
      cur += sql.slice(i, stop);
      i = stop - 1;
      continue;
    }
    cur += ch;
    if (ch === "'") quoted = !quoted;
    else if (ch === ';' && !quoted && (sql[i + 1] === '\n' || sql[i + 1] === '\r' || i === sql.length - 1)) {
      const s = cur.trim().replace(/^(--[^\n]*\n\s*)+/, '');
      // A trigger's body holds statements of its own; it ends only at its END.
      if (/^CREATE\s+(TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(s) && !/\bEND\s*;$/i.test(s)) continue;
      if (s && !s.startsWith('--')) out.push(s.slice(0, -1).trim());
      cur = '';
    }
  }
  return out.filter(Boolean);
}

async function main() {
  const file = process.argv[2];
  const url = process.env.TURSO_DATABASE_URL || process.env.DATABASE_URL;
  if (!file || !url) throw new Error('Usage: TURSO_DATABASE_URL=… TURSO_AUTH_TOKEN=… node scripts/restore-db.js backup.sql');
  const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN || undefined });
  try {
    const existing = (await db.execute("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'libsql_%'")).rows[0].n;
    if (Number(existing) > 0) throw new Error('That database already has tables. Restore into a new, empty database.');
    const statements = splitStatements(fs.readFileSync(file, 'utf8'))
      .filter((s) => !/^(BEGIN|COMMIT|PRAGMA)\b/i.test(s));
    for (let i = 0; i < statements.length; i += 200) {
      await db.batch(statements.slice(i, i + 200), 'write');
    }
    console.error(`Restored ${statements.length} statements.`);
  } finally { db.close(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`Restore failed: ${e.message}`); process.exit(1); });
}
