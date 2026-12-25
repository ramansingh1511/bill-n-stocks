import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addCustomer, addProduct, key, login, NEW_PW, openShop, startServer, withCheck } from './helpers.js';
import { openDatabase } from '../src/db/index.js';
import { checkShopDbUrl } from '../src/db/shopPool.js';

test('one shop can never read or change another shop\'s products, stock, customers or bills', async () => {
  const srv = await startServer();
  try {
    const a = await openShop(srv, { name: 'Shop A', owner: 'owner-a' });
    const b = await openShop(srv, { name: 'Shop B', owner: 'owner-b', gstin: withCheck('23AAACB1234A1Z'), admin: a.admin });
    const pa = await addProduct(a.owner);
    const ca = await addCustomer(a.owner);
    const inv = (await a.owner.post('/api/invoices', { book: 'gst', customerId: ca.id, clientKey: key(), lines: [{ designId: pa.designs[0].id, qty: '1' }] })).body.invoice;

    // B sees none of A's things in its lists ...
    assert.equal((await b.owner.get('/api/products')).body.products.length, 0);
    assert.equal((await b.owner.get('/api/customers?book=gst')).body.customers.length, 0);
    assert.equal((await b.owner.get('/api/invoices?book=gst&from=2026-01-01&to=2027-12-31')).body.invoices.length, 0);
    // ... and A's ids lead nowhere from B.
    assert.equal((await b.owner.get(`/api/products/${pa.id}`)).status, 404);
    assert.equal((await b.owner.get(`/api/products/${pa.id}/history`)).status, 404);
    assert.equal((await b.owner.get(`/api/invoices/${inv.id}`)).status, 404);
    assert.equal((await b.owner.post(`/api/invoices/${inv.id}/cancel`, { reason: 'x' })).status, 404);
    assert.equal((await b.owner.patch(`/api/products/${pa.id}`, { version: pa.version, name: 'Hijack', price: '1', gstRateBp: 1800, unit: 'No.' })).status, 404);
    assert.equal((await b.owner.patch(`/api/customers/${ca.id}`, { version: 1, name: 'Hijack', gstin: ca.gstin })).status, 404);
    assert.equal((await b.owner.post('/api/stock/receipts', { lines: [{ designId: pa.designs[0].id, qty: '5' }] })).status, 400);
    const cb = await addCustomer(b.owner);
    const sell = await b.owner.post('/api/invoices', { book: 'gst', customerId: cb.id, clientKey: key(), lines: [{ designId: pa.designs[0].id, qty: '1' }] });
    assert.equal(sell.status, 400, 'B cannot sell A\'s stock');
    assert.equal((await b.owner.post('/api/invoices', { book: 'gst', customerId: ca.id, clientKey: key(), lines: [{ designId: pa.designs[0].id, qty: '1' }] })).status, 400);
    // A shop id sent by the browser changes nothing: the shop comes from the session.
    assert.equal((await b.owner.get(`/api/products?shopId=${a.shop.code}`)).body.products.length, 0);
    // Users of one shop cannot be managed from another.
    const aUsers = (await a.owner.get('/api/shop/users')).body.users;
    assert.equal((await b.owner.patch(`/api/shop/users/${aUsers[0].id}`, { active: false })).status, 404);
    assert.equal((await b.owner.post(`/api/shop/users/${aUsers[0].id}/password`, { password: 'some new pass 1' })).status, 404);
    // A's stock is untouched.
    assert.equal((await a.owner.get(`/api/products/${pa.id}`)).body.stockMilli, 9000);
    // Each shop has its own invoice series.
    const pb = await addProduct(b.owner);
    const invB = (await b.owner.post('/api/invoices', { book: 'gst', customerId: cb.id, clientKey: key(), lines: [{ designId: pb.designs[0].id, qty: '1' }] })).body.invoice;
    assert.equal(invB.number, 'GST/26-27/0001');
    assert.equal(invB.seller.name, 'Shop B');
  } finally { await srv.close(); }
});

test('each shop\'s data lives in its own database', async () => {
  const srv = await startServer();
  try {
    const a = await openShop(srv, { name: 'Shop A', owner: 'owner-a' });
    await addProduct(a.owner, { name: 'Only in A' });
    const shops = await srv.db.all('SELECT code, db_url, db_token_enc FROM shops');
    const dbA = await openDatabase(shops[0].db_url, { kind: 'shop' });
    assert.equal((await dbA.all("SELECT name FROM products")).map((r) => r.name).join(), 'Only in A');
    dbA.close();
    const mainTables = (await srv.db.all("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name);
    assert.ok(!mainTables.includes('products') && !mainTables.includes('invoices'), 'the main database holds no stock or bills');
  } finally { await srv.close(); }
});

test('database addresses: only Turso, never shared, token kept encrypted and never shown', async () => {
  assert.equal(checkShopDbUrl('libsql://shop-a-owner.aws-ap-south-1.turso.io'), null);
  for (const bad of ['http://169.254.169.254/latest', 'libsql://evil.example.com', 'libsql://x.turso.io.evil.com', 'https://x.turso.io',
    'libsql://user:pw@x.turso.io', 'file:/etc/passwd', 'libsql://x.turso.io/../', ' libsql://x.turso.io', 'ws://x.turso.io']) {
    assert.ok(checkShopDbUrl(bad), `${bad} must be refused`);
  }
  const srv = await startServer({ env: { ALLOW_LOCAL_SHOP_DB: 'false' } });
  try {
    const a = await openShop(srv, { name: 'Shop A', owner: 'owner-a' }).catch((e) => e);
    assert.match(String(a.message), /turso\.io/, 'local files refused when not allowed');
  } finally { await srv.close(); }

  const srv2 = await startServer();
  try {
    const a = await openShop(srv2, { name: 'Shop A', owner: 'owner-a' });
    const row = await srv2.db.get('SELECT db_url, db_token_enc FROM shops');
    assert.ok(row.db_token_enc.startsWith('v1:') && !row.db_token_enc.includes('local-file'), 'token encrypted');
    const list = await a.admin.get('/api/admin/shops');
    assert.ok(!JSON.stringify(list.body).includes(row.db_token_enc) && !JSON.stringify(list.body).includes('local-file'));
    assert.equal(list.body.shops[0].database.hasToken, true);
    const again = await a.admin.post('/api/admin/shops', { shop: { name: 'Copy', stateCode: '23' }, owner: { username: 'copy1', name: 'Copy', password: 'river lamp quiet 42' },
      database: { url: row.db_url, token: 't' } });
    assert.equal(again.status, 409, 'two shops cannot share a database');
    const me = await login(srv2.base, 'owner-a', NEW_PW);
    assert.ok(!JSON.stringify((await me.get('/api/me')).body).includes('db_'), 'shop users never see database details');
  } finally { await srv2.close(); }
});
