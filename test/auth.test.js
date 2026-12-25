import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOD_PW, NEW_PW, addProduct, client, login, openShop, startServer } from './helpers.js';

test('login: success sets a hashed, HttpOnly session; wrong password and unknown user get one message', async () => {
  const srv = await startServer();
  try {
    const c = client(srv.base);
    const ok = await c.post('/api/auth/login', { username: 'ADMIN ', password: GOOD_PW });
    assert.equal(ok.status, 200);
    const cookie = ok.setCookie[0];
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    const token = cookie.split(';')[0].split('=')[1];
    const rows = await srv.db.all('SELECT token_hash FROM sessions');
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].token_hash, token, 'only a hash of the token is stored');
    assert.equal(ok.body.user.mustChangePassword, false);

    const wrong = await client(srv.base).post('/api/auth/login', { username: 'admin', password: 'nope nope nope' });
    const unknown = await client(srv.base).post('/api/auth/login', { username: 'nobody', password: 'nope nope nope' });
    assert.equal(wrong.status, 401); assert.equal(unknown.status, 401);
    assert.equal(wrong.body.error.message, unknown.body.error.message);
  } finally { await srv.close(); }
});

test('login: 10 failures lock the username for 15 minutes, also for usernames that do not exist', async () => {
  const srv = await startServer();
  try {
    for (const u of ['admin', 'ghost']) {
      for (let i = 0; i < 10; i++) assert.equal((await client(srv.base).post('/api/auth/login', { username: u, password: `bad pass ${i}` })).status, 401);
      const locked = await client(srv.base).post('/api/auth/login', { username: u, password: GOOD_PW });
      assert.equal(locked.status, 429);
      assert.ok(Number(locked.headers.get('retry-after')) > 0);
    }
    srv.clock.advance(15 * 60_000 + 1);
    assert.equal((await client(srv.base).post('/api/auth/login', { username: 'admin', password: GOOD_PW })).status, 200);
  } finally { await srv.close(); }
});

test('login: bad input shapes are refused without crashing', async () => {
  const srv = await startServer();
  try {
    const c = client(srv.base);
    assert.equal((await c.post('/api/auth/login', { username: 5, password: [] })).status, 400);
    assert.equal((await c.post('/api/auth/login', '[1,2]')).status, 400);
    assert.equal((await c.post('/api/auth/login', '{bad json')).status, 400);
    assert.equal((await c.post('/api/auth/login', { username: 'admin', password: 'x'.repeat(5000) })).status, 401);
    assert.equal((await c.post('/api/auth/login', { username: "admin' OR '1'='1", password: "' OR 1=1 --" })).status, 401);
    const big = await c.post('/api/auth/login', { username: 'a', password: 'x'.repeat(70_000) });
    assert.equal(big.status, 413);
  } finally { await srv.close(); }
});

test('writes must be JSON from this site; pages carry strict security headers', async () => {
  const srv = await startServer();
  try {
    const evil = client(srv.base, { origin: 'https://evil.example' });
    assert.equal((await evil.post('/api/auth/login', { username: 'admin', password: GOOD_PW })).status, 403);
    const form = await client(srv.base).post('/api/auth/login', 'username=admin', { 'content-type': 'application/x-www-form-urlencoded' });
    assert.equal(form.status, 415);
    const crossSite = await client(srv.base).post('/api/auth/login', { username: 'admin', password: GOOD_PW }, { 'sec-fetch-site': 'cross-site' });
    assert.equal(crossSite.status, 403);
    const h = (await client(srv.base).get('/api/health')).headers;
    assert.match(h.get('content-security-policy'), /default-src 'self'/);
    assert.match(h.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(h.get('x-frame-options'), 'DENY');
    assert.equal(h.get('x-content-type-options'), 'nosniff');
    assert.equal(h.get('x-powered-by'), null);
  } finally { await srv.close(); }
});

test('a new account must change its password before doing anything else', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const add = await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW });
    assert.equal(add.status, 201);
    const ravi = await login(srv.base, 'ravi');
    assert.equal((await ravi.get('/api/me')).body.user.mustChangePassword, true);
    const blocked = await ravi.get('/api/products');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'password_change_required');
    assert.equal((await ravi.post('/api/me/password', { currentPassword: 'wrong one here', newPassword: NEW_PW })).status, 400);
    assert.equal((await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: 'password123' })).status, 400, 'common password refused');
    assert.equal((await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: 'ravi' })).status, 400);
    assert.equal((await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW })).status, 200);
    assert.equal((await ravi.get('/api/products')).status, 200);
  } finally { await srv.close(); }
});

test('changing a password signs out other devices; log out ends the session', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const other = await login(srv.base, 'owner1', NEW_PW);
    assert.equal((await other.get('/api/me')).status, 200);
    assert.equal((await owner.post('/api/me/password', { currentPassword: NEW_PW, newPassword: 'fresh tiger lamp 9' })).status, 200);
    assert.equal((await other.get('/api/me')).status, 401);
    assert.equal((await owner.get('/api/me')).status, 200);
    assert.equal((await owner.post('/api/auth/logout')).status, 200);
    assert.equal((await owner.get('/api/me')).status, 401);
  } finally { await srv.close(); }
});

test('roles: staff cannot change products, settings, people or stock corrections; shop users cannot open the admin portal', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner);
    await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW });
    const ravi = await login(srv.base, 'ravi');
    await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
    assert.equal((await ravi.post('/api/products', { name: 'X', price: '1', gstRateBp: 1800, unit: 'No.' })).status, 403);
    assert.equal((await ravi.patch(`/api/products/${p.id}`, { version: p.version, name: 'Y' })).status, 403);
    assert.equal((await ravi.put('/api/shop', { version: 1, phone: '1' })).status, 403);
    assert.equal((await ravi.put('/api/shop/flags/allow_negative_stock', { on: true })).status, 403);
    assert.equal((await ravi.post('/api/shop/users', { username: 'x1', name: 'X', password: GOOD_PW })).status, 403);
    assert.equal((await ravi.post('/api/stock/adjustments', { designId: p.designs[0].id, kind: 'correction', qty: '-1', reason: 'count' })).status, 403);
    assert.equal((await ravi.get('/api/exports/b2b.csv?from=2026-12-01&to=2026-12-31')).status, 403);
    assert.equal((await ravi.post('/api/stock/receipts', { lines: [{ designId: p.designs[0].id, qty: '1' }] })).status, 201, 'staff may receive stock');
    for (const c of [ravi, owner]) assert.equal((await c.get('/api/admin/shops')).status, 403);
    const admin = await login(srv.base, 'admin', NEW_PW);
    assert.equal((await admin.get('/api/products')).status, 403, 'the platform admin has no shop');
    assert.equal((await client(srv.base).get('/api/products')).status, 401);
  } finally { await srv.close(); }
});

test('switching off a person or closing a shop signs them out at once and blocks login', async () => {
  const srv = await startServer();
  try {
    const { owner, shop, admin } = await openShop(srv);
    await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW });
    const ravi = await login(srv.base, 'ravi');
    const staff = (await owner.get('/api/shop/users')).body.users.find((u) => u.username === 'ravi');
    assert.equal((await owner.patch(`/api/shop/users/${staff.id}`, { active: false })).status, 200);
    assert.equal((await ravi.get('/api/me')).status, 401);
    assert.equal((await client(srv.base).post('/api/auth/login', { username: 'ravi', password: GOOD_PW })).status, 401);
    assert.equal((await owner.patch(`/api/shop/users/${(await owner.get('/api/me')).body.user.id}`, { active: false })).status, 400, 'not yourself');

    const close = await admin.put(`/api/admin/shops/${shop.code}`, { version: shop.version, active: false });
    assert.equal(close.status, 200, JSON.stringify(close.body));
    assert.equal((await owner.get('/api/me')).status, 401);
    assert.equal((await client(srv.base).post('/api/auth/login', { username: 'owner1', password: NEW_PW })).status, 401);
  } finally { await srv.close(); }
});

test('expired sessions end; sessions in use are renewed', async () => {
  const srv = await startServer();
  try {
    const c = await login(srv.base, 'admin');
    srv.clock.advance(20 * 24 * 3600_000);
    const r = await c.get('/api/me');
    assert.equal(r.status, 200);
    assert.ok(r.setCookie.length, 'cookie renewed');
    srv.clock.advance(31 * 24 * 3600_000);
    assert.equal((await c.get('/api/me')).status, 401);
  } finally { await srv.close(); }
});
