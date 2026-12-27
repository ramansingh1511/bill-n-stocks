import { createClient } from '@libsql/client';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { timeQuery } from '../lib/timing.js';

const MIGRATIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

/**
 * Opens a database and brings its tables up to date. `kind` is 'main' (shops, logins) or 'shop' (one shop's stock and
 * bills). The same code talks to a local SQLite file (development), an in-memory database (":memory:", tests) or a
 * hosted Turso database ("libsql://...").
 */
export async function openDatabase(url, { authToken, kind = 'main', migrateNow = true } = {}) {
  if (url.startsWith('file:')) fs.mkdirSync(path.dirname(path.resolve(url.slice(5))), { recursive: true });
  const client = createClient({ url, authToken: authToken || undefined });
  const db = wrap(client);
  try {
    await db.run('PRAGMA foreign_keys = ON').catch(() => {});
    // A local file shared by two server processes waits for the other's write instead of failing at once.
    if (url.startsWith('file:')) await db.run('PRAGMA busy_timeout = 5000').catch(() => {});
    if (migrateNow) await migrate(db, kind);
  } catch (err) {
    client.close();
    throw err;
  }
  return db;
}

// For load tests only (never in production): SIMULATED_DB_LATENCY_MS (and SIMULATED_DB_JITTER_MS) add a network-like
// wait to every round trip to the database, like a hosted database far away; DB_TRACE_FILE writes each statement
// with the rows it returned or changed, one JSON line each, to count the database's work per action.
const testing = process.env.NODE_ENV !== 'production';
const latencyMs = testing ? Number(process.env.SIMULATED_DB_LATENCY_MS || 0) : 0;
const jitterMs = testing ? Number(process.env.SIMULATED_DB_JITTER_MS || 0) : 0;
const traceFile = testing ? process.env.DB_TRACE_FILE : '';
const roundTrip = latencyMs || jitterMs
  ? () => new Promise((r) => setTimeout(r, latencyMs + Math.random() * jitterMs)) : null;
const trace = traceFile
  ? (sql, args, res) => fs.appendFileSync(traceFile, `${JSON.stringify({ sql, args, rows: res?.rows?.length ?? 0, changes: res?.rowsAffected ?? 0 })}\n`)
  : null;
async function traced(sql, args, run) {
  if (roundTrip) await roundTrip();
  const res = await run();
  trace?.(sql, args, res);
  return res;
}

/** A small async interface over the client or an open transaction, used by the repositories. */
function wrap(ex) {
  const isTx = typeof ex.transaction !== 'function';
  const exec = (sql, args) => timeQuery(() => traced(sql, args, () => ex.execute({ sql, args })));
  const db = {
    get: async (sql, ...args) => (await exec(sql, args)).rows[0],
    all: async (sql, ...args) => (await exec(sql, args)).rows,
    run: (sql, ...args) => exec(sql, args),
    exec: (sql) => ex.executeMultiple(sql),
    /** Runs several statements as one atomic, single round trip. Each item: [sql, ...args]. */
    batch(statements) {
      const list = statements.map(([sql, ...args]) => ({ sql, args }));
      return timeQuery(async () => {
        if (roundTrip) await roundTrip(); // a batch is one round trip
        const res = await (isTx ? ex.batch(list) : ex.batch(list, 'write'));
        if (trace) list.forEach((st, i) => trace(st.sql, st.args, res[i]));
        return res;
      });
    },
    /** Several reads at one moment, one round trip (inside a transaction, part of it). */
    readBatch(statements) {
      const list = statements.map(([sql, ...args]) => ({ sql, args }));
      return timeQuery(async () => {
        if (roundTrip) await roundTrip();
        const res = await (isTx ? ex.batch(list) : ex.batch(list, 'read'));
        if (trace) list.forEach((st, i) => trace(st.sql, st.args, res[i]));
        return res;
      });
    },
    async transaction(fn) {
      if (isTx) return fn(db);
      if (roundTrip) await roundTrip(); // opening a transaction is a round trip, and so is committing it
      const tx = await ex.transaction('write');
      try {
        const result = await fn(wrap(tx));
        if (roundTrip) await roundTrip();
        await tx.commit();
        return result;
      } catch (err) {
        await tx.rollback().catch(() => {});
        throw err;
      } finally {
        tx.close();
      }
    },
    close: () => ex.close?.(),
  };
  return db;
}

/** The migration files for a kind of database, in the order they run. */
export const migrationNames = (kind) => fs.readdirSync(path.join(MIGRATIONS, kind)).filter((f) => f.endsWith('.sql')).sort();

/**
 * Applies each .sql file in migrations/<kind>/ once, in name order, each inside its own transaction: a file that fails
 * leaves the database as it was before that file, and the next start tries it again.
 */
export async function migrate(db, kind = 'main') {
  const MIGRATIONS_DIR = path.join(MIGRATIONS, kind);
  await db.run('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const done = new Set((await db.all('SELECT name FROM schema_migrations')).map((r) => r.name));
  for (const name of fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8');
    await db.transaction(async (tx) => {
      // Another copy of the server may have run it a moment ago, while this one waited for the database: skip it then.
      if (await tx.get('SELECT 1 FROM schema_migrations WHERE name = ?', name)) return;
      await tx.exec(sql);
      await tx.run('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)', name, Date.now());
    });
  }
}
