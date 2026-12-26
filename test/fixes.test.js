import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOD_PW, NEW_PW, addProduct, client, login, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';

test('a paused login says how long, and a new temporary password ends the pause at once', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW, role: 'staff' });
    for (let i = 0; i < 10; i++) await client(srv.base).post('/api/auth/login', { username: 'ravi', password: 'wrong password 1' });
    const locked = await client(srv.base).post('/api/auth/login', { username: 'ravi', password: GOOD_PW });
    assert.equal(locked.status, 429);
    assert.match(locked.body.error.message, /paused for 15 more minute/);
    assert.match(locked.body.error.message, /temporary password/);
    const staff = (await owner.get('/api/shop/users')).body.users.find((u) => u.username === 'ravi');
    assert.equal((await owner.post(`/api/shop/users/${staff.id}/password`, { password: 'fresh temp pass 9' })).status, 200);
    assert.equal((await client(srv.base).post('/api/auth/login', { username: 'ravi', password: 'fresh temp pass 9' })).status, 200);
  } finally { await srv.close(); }
});

test('staff see purchase costs in stock history only when the owner switches it on', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { designs: [], stock: 3 }); // added with a cost of 9000
    await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW, role: 'staff' });
    const ravi = await login(srv.base, 'ravi');
    await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
    const costOf = async (c) => (await c.get(`/api/products/${p.id}/history`)).body.movements.find((m) => m.kind === 'purchase').costPaise;
    assert.equal(await costOf(owner), 900000);
    assert.equal(await costOf(ravi), null, 'hidden from staff by default');
    assert.equal((await owner.put('/api/shop/flags/staff_see_costs', { on: true })).status, 200);
    srv.clock.advance(31_000); // the shop's settings are cached for 30 seconds
    assert.equal(await costOf(ravi), 900000);
  } finally { await srv.close(); }
});

test('screens: a stock line without its design is not saved silently, and a product changed on another device shows the newest version', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { name: 'Two Colours', designs: ['Red', 'Green'], stock: 0 });
    page = await openPage(srv.base);
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
    await page.waitText('Dashboard');
    await page.go(`#stock?do=add&product=${p.id}`);
    await page.waitText('Add stock received');
    await page.fill('Line 1 quantity', '4'); // the design is not picked
    await page.click('Save stock');
    await page.waitText('Product 1: pick the design or colour of Two Colours.');
    const before = (await owner.get(`/api/products/${p.id}/history`)).body.movements.length;
    assert.equal(before, 0, 'nothing was saved');
    await page.select('Line 1 design', 'Red');
    await page.click('Save stock');
    await page.waitText('Stock saved.');

    // Someone else renames the product while it is open here.
    await page.go('#products');
    await page.click('Edit');
    await page.waitText('Edit Two Colours');
    const cur = (await owner.get(`/api/products/${p.id}`)).body;
    assert.equal((await owner.patch(`/api/products/${p.id}`, { name: 'Two Colours Deluxe', price: '1', gstRateBp: 1800, unit: 'No.', hsn: '8437', version: cur.version })).status, 200);
    await page.fill('Sale price (₹)', '2');
    await page.click('Save product');
    await page.waitText('Someone else changed this product a moment ago');
    await page.waitFor(() => page.value('Product name') === 'Two Colours Deluxe', 'the newest name is in the form');
    // Opening another product clears the message: it was about the first one.
    await addProduct(owner, { name: 'Another Item', designs: [], stock: 0 });
    await page.go('#dashboard'); await page.answer('Leave and discard').catch(() => {});
    await page.go('#products');
    await page.waitText('Another Item');
    const edits = [...page.doc.querySelectorAll('table tbody tr')].find((tr) => tr.textContent.includes('Another Item')).querySelector('button');
    edits.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(50);
    await page.waitText('Edit Another Item');
    assert.ok(!page.text().includes('Someone else changed'), 'old message gone');
  } finally { page?.close(); await srv.close(); }
});

test('screens: after a conflict on a customer, opening another customer clears the message', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    const { addCustomer, withCheck } = await import('./helpers.js');
    const a = await addCustomer(owner, { name: 'First Buyer' });
    await addCustomer(owner, { name: 'Second Buyer', gstin: withCheck('23AAPFS5678B1Z') });
    page = await openPage(srv.base);
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
    await page.waitText('Dashboard');
    await page.go('#customers');
    await page.waitText('First Buyer');
    const editRow = (name) => [...page.doc.querySelectorAll('table tbody tr')].find((tr) => tr.textContent.includes(name)).querySelector('button');
    editRow('First Buyer').dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(50);
    await page.waitText('Edit First Buyer');
    const cur = (await owner.get('/api/customers?book=gst&q=First')).body.customers[0];
    assert.equal((await owner.patch(`/api/customers/${a.id}`, { ...cur, city: 'Indore', version: cur.version })).status, 200);
    await page.fill('City', 'Bhopal');
    await page.click('Save customer');
    await page.waitText('Someone else changed this customer');
    editRow('Second Buyer').dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(50);
    await page.answer('Leave and discard').catch(() => {});
    await page.waitText('Edit Second Buyer');
    assert.ok(!page.text().includes('Someone else changed'), 'old message gone');
  } finally { page?.close(); await srv.close(); }
});
