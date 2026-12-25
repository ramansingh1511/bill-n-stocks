import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { addProduct, login, NEW_PW, openShop, startServer, withCheck } from './helpers.js';
import { openDatabase, migrate } from '../src/db/index.js';

/** Opens shop databases normally, but lets a test make one address fail the way a real failure would. */
function faultyOpener() {
  const faults = new Map(); // url → Error
  const opened = [];
  const open = async (url, opts) => {
    if (faults.has(url)) throw faults.get(url);
    const db = await openDatabase(url, opts);
    opened.push({ url, db });
    // Queries on an open database fail too while a fault is set, as when Turso blocks or a token expires.
    const wrapped = Object.create(db);
    for (const m of ['get', 'all', 'run', 'batch']) wrapped[m] = (...a) => (faults.has(url) ? Promise.reject(faults.get(url)) : db[m](...a));
    wrapped.transaction = (fn) => (faults.has(url) ? Promise.reject(faults.get(url)) : db.transaction(fn));
    return wrapped;
  };
  return { open, faults };
}

test('one shop\'s database down or blocked: that shop gets "try again", other shops and the admin portal carry on', async () => {
  const f = faultyOpener();
  const srv = await startServer({ openShopDb: f.open });
  try {
    const a = await openShop(srv, { name: 'Shop A', owner: 'owner-a' });
    const b = await openShop(srv, { name: 'Shop B', owner: 'owner-b', gstin: withCheck('23AAACB1234A1Z'), admin: a.admin });
    await addProduct(a.owner); await addProduct(b.owner);
    const urlA = (await srv.db.get("SELECT db_url FROM shops WHERE name = 'Shop A'")).db_url;

    f.faults.set(urlA, Object.assign(new Error('SERVER_ERROR: Server returned HTTP status 403 BLOCKED: usage limit exceeded'), { code: 'SERVER_ERROR' }));
    const down = await a.owner.get('/api/products');
    assert.equal(down.status, 503);
    assert.equal(down.body.error.code, 'shop_db_unavailable');
    assert.equal((await b.owner.get('/api/products')).status, 200, 'shop B is unaffected');
    assert.equal((await a.owner.get('/api/me')).status, 200, 'signing in and the main site still work');
    const list = (await a.admin.get('/api/admin/shops')).body.shops;
    const sa = list.find((s) => s.name === 'Shop A');
    assert.equal(sa.database.status, 'error');
    assert.match(sa.database.error, /blocked/i);
    assert.ok(!sa.database.error.includes('libsql') && !sa.database.error.includes('local-file'), 'no address or token in the message');

    // Fixed: after the retry pause (or the admin's Retry), the shop works again.
    f.faults.delete(urlA);
    const retry = await a.admin.post(`/api/admin/shops/${sa.code}/database/retry`);
    assert.equal(retry.body.database.status, 'ready');
    assert.equal((await a.owner.get('/api/products')).status, 200);
  } finally { await srv.close(); }
});

test('a wrong or expired token: refused when added, and fixable by pasting a new one', async () => {
  const f = faultyOpener();
  const srv = await startServer({ openShopDb: f.open });
  try {
    const a = await openShop(srv, { name: 'Shop A', owner: 'owner-a' });
    const url = srv.shopDbUrl();
    f.faults.set(url, new Error('SERVER_ERROR: HTTP status 401 Unauthorized: invalid JWT token'));
    const bad = await a.admin.post('/api/admin/shops', { shop: { name: 'Shop C', stateCode: '23' }, owner: { username: 'owner-c', name: 'C', password: 'river lamp quiet 42' },
      database: { url, token: 'expired' } });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error.message, /refused the token/);
    assert.equal((await srv.db.all("SELECT 1 FROM shops WHERE name = 'Shop C'")).length, 0, 'nothing saved');

    // The token of a working shop expires later: the admin pastes a new one.
    const code = a.shop.code;
    const urlA = (await srv.db.get('SELECT db_url FROM shops WHERE code = ?', code)).db_url;
    f.faults.set(urlA, new Error('SERVER_ERROR: HTTP status 401 Unauthorized'));
    srv.pool.forget((await srv.db.get('SELECT id FROM shops WHERE code = ?', code)).id);
    assert.equal((await a.owner.get('/api/products')).status, 503);
    f.faults.delete(urlA);
    const fixed = await a.admin.put(`/api/admin/shops/${code}/database`, { url: urlA, token: 'new-token' });
    assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
    assert.equal(fixed.body.database.status, 'ready');
    assert.equal((await a.owner.get('/api/products')).status, 200);
  } finally { await srv.close(); }
});

test('a migration that fails on one shop leaves that shop as it was, and the others are brought up to date', async () => {
  const srv = await startServer();
  try {
    const a = await openShop(srv, { name: 'Shop A', owner: 'owner-a' });
    const b = await openShop(srv, { name: 'Shop B', owner: 'owner-b', gstin: withCheck('23AAACB1234A1Z'), admin: a.admin });
    await addProduct(a.owner);
    // Shop A's database already has a table the next migration wants to create, so that migration fails there only.
    const urlA = (await srv.db.get("SELECT db_url FROM shops WHERE name = 'Shop A'")).db_url;
    const raw = await openDatabase(urlA, { kind: 'shop', migrateNow: false });
    await raw.run('CREATE TABLE test_conflict (x)');
    raw.close();
    const file = new URL('../src/db/migrations/shop/999_test.sql', import.meta.url);
    fs.writeFileSync(file, 'CREATE TABLE extra_one (id INTEGER PRIMARY KEY);\nCREATE TABLE test_conflict (y);\n');
    try {
      srv.pool.closeAll();
      assert.equal((await a.owner.get('/api/products')).status, 503, 'shop A stops safely');
      assert.equal((await b.owner.get('/api/products')).status, 200, 'shop B migrated and works');
      const dbA = await openDatabase(urlA, { kind: 'shop', migrateNow: false });
      assert.equal((await dbA.all("SELECT name FROM sqlite_master WHERE name = 'extra_one'")).length, 0, 'the failed file left nothing behind');
      assert.equal((await dbA.all("SELECT name FROM schema_migrations WHERE name = '999_test.sql'")).length, 0);
      assert.equal((await dbA.all('SELECT * FROM products')).length, 1, 'shop A keeps its data');
      dbA.close();
      const err = (await a.admin.get('/api/admin/shops')).body.shops.find((s) => s.name === 'Shop A').database.error;
      assert.match(err, /tables failed/);
    } finally { fs.rmSync(file); }
  } finally { await srv.close(); }
});

test('migrations run once each and can be repeated safely', async () => {
  const db = await openDatabase(':memory:', { kind: 'shop' });
  await migrate(db, 'shop'); await migrate(db, 'shop');
  const n = (await db.all('SELECT * FROM schema_migrations')).length;
  assert.equal(n, fs.readdirSync(new URL('../src/db/migrations/shop/', import.meta.url)).filter((x) => x.endsWith('.sql')).length);
  db.close();
});

test('only so many shop databases stay open at once', async () => {
  const srv = await startServer({ env: { MAX_OPEN_SHOPS: '2' } });
  try {
    const a = await openShop(srv, { name: 'Shop A', owner: 'owner-a' });
    const owners = [a.owner];
    for (const [i, n] of ['B', 'C', 'D'].entries()) owners.push((await openShop(srv, { name: `Shop ${n}`, owner: `owner-${n.toLowerCase()}`, gstin: withCheck(`23AAAC${n}123${i}A1Z`), admin: a.admin })).owner);
    for (const o of owners) assert.equal((await o.get('/api/products')).status, 200);
    assert.ok(srv.pool.size <= 2, `pool size ${srv.pool.size}`);
    for (const o of owners) assert.equal((await o.get('/api/products')).status, 200, 'evicted shops reopen');
    void login; void NEW_PW;
  } finally { await srv.close(); }
});

test("a database that already holds another shop's data is refused, for a new shop and as a replacement", async () => {
  const srv = await startServer();
  try {
    const a = await openShop(srv, { name: 'Shop One', owner: 'one' });
    const b = await openShop(srv, { name: 'Shop Two', owner: 'two', admin: a.admin });
    await addProduct(a.owner, { designs: ['Blue Star'], stock: 2 });
    // A copy of shop one's database at a new address (as after a restore) is still shop one's data.
    const copyUrl = srv.shopDbUrl();
    fs.copyFileSync(a.shop.database.url.slice(5), copyUrl.slice(5));
    const asNew = await a.admin.post('/api/admin/shops', {
      shop: { name: 'Shop Three', stateCode: '23' },
      owner: { username: 'three', name: 'Three', password: 'river lamp quiet 42' },
      database: { url: copyUrl, token: 'local-file' },
    });
    assert.equal(asNew.status, 400);
    assert.match(asNew.body.error.message, /another shop/);
    const asReplacement = await a.admin.put(`/api/admin/shops/${b.shop.code}/database`, { url: copyUrl, token: 'local-file' });
    assert.equal(asReplacement.status, 400);
    // Shop one itself may move to its own copy.
    const own = await a.admin.put(`/api/admin/shops/${a.shop.code}/database`, { url: copyUrl, token: 'local-file' });
    assert.equal(own.status, 200);
    assert.equal(own.body.database.status, 'ready');
    assert.equal((await a.owner.get('/api/products')).body.products.length, 1);
    assert.equal((await b.owner.get('/api/products')).body.products.length, 0);
  } finally { await srv.close(); }
});
