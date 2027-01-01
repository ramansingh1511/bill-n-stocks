// Faults 5 to 29 from the full test run of 862223f (26 is left as it is; see the report).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GOOD_PW, NEW_PW, addCustomer, addProduct, key, login, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';

const signIn = async (srv, user = 'owner1') => {
  const page = await openPage(srv.base);
  await page.waitText('Sign in');
  await page.fill('Username', user); await page.fill('Password', NEW_PW); await page.click('Sign in');
  await page.waitText('Today');
  return page;
};
const stockOf = async (c, id) => (await c.get(`/api/products/${id}`)).body.stockMilli / 1000;

test('fault 5: signed out with a half-typed bill, the person signs in over the page and the bill is still there', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 5 });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Plain Item');
    await page.fill('Line 1 quantity', '2');
    await srv.db.run('DELETE FROM sessions'); // the session ran out, or the password changed on another device
    await page.click('Save bill');
    await page.waitText('Sign in again to keep your work');
    assert.equal(page.value('Line 1 product'), 'Plain Item'); assert.equal(page.value('Line 1 quantity'), '2');
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW);
    await page.click('Sign in');
    await page.waitFor(() => !page.text().includes('Sign in again'), 'back on the bill');
    // Signed out is no answer about the bill: it stays locked as sent, and Save sends that same bill.
    await page.click('Save bill again');
    await page.waitText('saved');
  } finally { page?.close(); await srv.close(); }
});

test('fault 6: a new customer sent twice is added once', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const body = { book: 'ng', name: 'Anil Kumar', stateCode: '23', requestKey: key() };
    const [a, b] = await Promise.all([owner.post('/api/customers', body), owner.post('/api/customers', body)]);
    assert.equal(a.body.id, b.body.id);
    assert.equal((await owner.get('/api/customers?book=ng')).body.counts.ng, 1);
  } finally { await srv.close(); }
});

test('faults 7 and 8: every customer can be reached page by page, also with shared names; any word of the name and the phone number find them', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    for (let k = 0; k < 70; k++) await addCustomer(owner, { book: 'ng', gstin: '', name: k >= 45 && k < 57 ? 'Same Name' : `Buyer ${String(k).padStart(2, '0')}` });
    const seen = new Set(); let next = null; let pages = 0;
    do {
      const r = (await owner.get(`/api/customers?book=ng${next ? `&after=${encodeURIComponent(next)}` : ''}`)).body;
      r.customers.forEach((c) => seen.add(c.id)); next = r.next; pages += 1;
    } while (next && pages < 5);
    assert.equal(seen.size, 70);
    await owner.post('/api/customers', { book: 'ng', name: 'Ramesh Chouhan', stateCode: '23', phone: '91111 22222' });
    for (const q of ['chouhan', 'ram chou', '9111122222', '22222']) {
      const r = (await owner.get(`/api/customers?book=ng&q=${encodeURIComponent(q)}`)).body.customers;
      assert.deepEqual(r.map((c) => c.name), ['Ramesh Chouhan'], q);
    }
    page = await signIn(srv);
    await page.go('#customers');
    await page.waitText('Without GSTIN · 71');
    await page.click('Without GSTIN · 71');
    await page.waitText('Show more customers');
    await page.click('Show more customers');
    await page.waitText('Same Name');
    await page.waitFor(() => page.doc.querySelectorAll('main table tbody tr').length === 71, 'all 71 listed');
  } finally { page?.close(); await srv.close(); }
});

test('faults 9 and 10: a serial taken off by mistake comes back as the same piece; capitals don\'t make a second piece', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { trackSerials: true, designs: [], stock: 0 });
    const d = p.designs[0].id;
    assert.equal((await owner.post('/api/stock/receipts', { lines: [{ designId: d, serials: ['SN1', 'SN9'] }] })).status, 201);
    const sn1 = (await owner.get(`/api/products/${p.id}/units`)).body.units.find((u) => u.serial === 'SN1');
    assert.equal((await owner.post('/api/stock/adjustments', { designId: d, kind: 'correction', unitIds: [sn1.id], reason: 'By mistake' })).status, 201);
    assert.equal((await owner.post('/api/stock/receipts', { lines: [{ designId: d, serials: ['sn1'] }] })).status, 201);
    const back = (await owner.get(`/api/products/${p.id}/units`)).body.units.find((u) => u.serial === 'SN1');
    assert.equal(back.id, sn1.id, 'the same piece, its history kept');
    assert.equal(await stockOf(owner, p.id), 2);
    const dup = await owner.post('/api/stock/receipts', { lines: [{ designId: d, serials: ['sn9'] }] });
    assert.equal(dup.status, 409); assert.match(dup.body.error.message, /already in stock or sold: SN9/);
    const twice = await owner.post('/api/stock/receipts', { lines: [{ designId: d, serials: ['AB1', 'ab1'] }] });
    assert.equal(twice.status, 400);
    const kinds = (await owner.get(`/api/products/${p.id}/history`)).body.movements.map((m) => m.kind);
    assert.deepEqual(kinds, ['purchase', 'correction', 'purchase']);
  } finally { await srv.close(); }
});

test('fault 11: a switch changed on one device reaches the other without a refresh', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 5 });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    await page.waitText('Disc %');
    await owner.put('/api/shop/flags/line_discounts', { on: false });
    srv.clock.advance(31_000);
    page.doc.dispatchEvent(new page.w.Event('visibilitychange')); // as when the shopkeeper comes back to the tab; also every half minute
    await page.waitFor(() => !page.text().includes('Disc %'), 'the discount column goes');
  } finally { page?.close(); await srv.close(); }
});

test('fault 12: a bill number from another month is found with one tap', async () => {
  const srv = await startServer({ now: Date.UTC(2026, 9, 10, 6, 30) }); // a bill in October
  let page;
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { designs: [], stock: 5 });
    const inv = (await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: p.designs[0].id, qty: '1' }] })).body.invoice;
    srv.clock.advance(60 * 864e5); // looked for in December
    page = await signIn(srv);
    await page.go('#bills');
    await page.click('Customers without GSTIN');
    await page.fill('Search', inv.number);
    await page.waitText('The search looks only in these dates.');
    await page.click('Search all dates');
    await page.waitFor(() => page.doc.querySelector('main table tbody td')?.textContent === inv.number, 'found');
  } finally { page?.close(); await srv.close(); }
});

test('fault 13: product history goes back past 50 changes', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { name: 'Busy Item', designs: [], stock: 0 });
    for (let k = 0; k < 60; k++) await owner.post('/api/stock/receipts', { lines: [{ designId: p.designs[0].id, qty: '1' }] });
    const first = (await owner.get(`/api/products/${p.id}/history`)).body;
    assert.equal(first.movements.length, 50); assert.ok(first.next);
    const second = (await owner.get(`/api/products/${p.id}/history?before=${first.next}`)).body;
    assert.equal(second.movements.length, 10); assert.equal(second.next, null);
    page = await signIn(srv);
    await page.go(`#product/${p.id}`);
    await page.click('Show older changes');
    await page.waitFor(() => page.doc.querySelectorAll('main table tbody tr').length === 60, 'all 60');
  } finally { page?.close(); await srv.close(); }
});

test('faults 14, 15, 17 and 18: SKU, design and length messages are right and stand at the right box', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    await owner.post('/api/products', { name: 'First', sku: 'A1', price: '10', gstRateBp: 1800, unit: 'No.', designs: ['Blue Star'] });
    let r = await owner.post('/api/products', { name: 'Second', sku: 'A1', price: '10', gstRateBp: 1800, unit: 'No.' });
    assert.equal(r.status, 409); assert.ok(r.body.error.fields.sku); assert.ok(!r.body.error.fields.name);
    r = await owner.post('/api/products', { name: 'Second', sku: 'B1', price: '10', gstRateBp: 1800, unit: 'No.' });
    const second = r.body;
    r = await owner.patch(`/api/products/${second.id}`, { name: 'Second', sku: 'A1', price: '10', gstRateBp: 1800, unit: 'No.', version: second.version });
    assert.equal(r.status, 409); assert.equal(r.body.error.message, 'A product with this SKU already exists.'); assert.ok(r.body.error.fields.sku);
    const first = (await owner.get('/api/products')).body.products.find((p) => p.name === 'First');
    r = await owner.patch(`/api/products/${first.id}`, { name: 'First', sku: 'A1', price: '10', gstRateBp: 1800, unit: 'No.', version: first.version, addDesigns: ['blue star', 'Red', 'RED'] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.designs.map((d) => d.design).sort(), ['Blue Star', 'Red']);
    r = await owner.post('/api/products', { name: 'x'.repeat(101), price: '10', gstRateBp: 1800, unit: 'No.' });
    assert.match(r.body.error.fields.name, /100 letters or fewer/);
    const s = await addProduct(owner, { name: 'Serial One', trackSerials: true, designs: [], stock: 0 });
    r = await owner.post('/api/stock/receipts', { lines: [{ designId: s.designs[0].id, serials: Array.from({ length: 501 }, (_, k) => `S${k}`) }] });
    assert.match(r.body.error.message, /at most 500 serial numbers/);
    const p = await addProduct(owner, { name: 'Plain', designs: [], stock: 3 });
    const inv = (await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: p.designs[0].id, qty: '1' }] })).body.invoice;
    r = await owner.post(`/api/invoices/${inv.id}/cancel`, { reason: 'x'.repeat(250) });
    assert.match(r.body.error.message, /200 letters or fewer/);
    r = await owner.post('/api/customers', { book: 'ng', name: 'y'.repeat(81), stateCode: '23' });
    assert.match(r.body.error.fields.name, /80 letters or fewer/);
  } finally { await srv.close(); }
});

test('faults 16 and 19: every design has a name in Add stock; a wrong discount shows a word at the box, not an odd total', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { name: 'Fan', designs: [], stock: 2, price: '100' });
    const cur = (await owner.get(`/api/products/${p.id}`)).body;
    await owner.patch(`/api/products/${p.id}`, { name: 'Fan', price: '100', gstRateBp: 1800, unit: 'No.', hsn: '8437', version: cur.version, addDesigns: ['Red'] });
    page = await signIn(srv);
    await page.go(`#stock?do=add&product=${p.id}`);
    await page.waitText('Add stock received');
    const opts = [...(await page.waitFor(() => page.doc.querySelector('[aria-label="Line 1 design"]'), 'the design box')).options].map((o) => o.textContent);
    assert.deepEqual(opts, ['Pick the design…', 'Default', 'Red']);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Fan');
    await page.fill('Line 1 Red quantity', '1'); // no stock, but the preview is what is checked
    await page.fill('Line 1 discount', '150');
    await page.waitText('A percent from 0 to 100, like 2.5.');
    assert.ok(!page.text().includes('−') && !page.text().includes('-59'), 'no negative total');
    await page.fill('Line 1 discount', 'abc');
    await page.waitText('A percent from 0 to 100, like 2.5.');
  } finally { page?.close(); await srv.close(); }
});

test('faults 20, 22 and 23: long words break, big amounts and long names stay inside, phone targets are at least 40 high', () => {
  const css = fs.readFileSync(new URL('../client/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.bill \.desc, \.bill \.party \{ overflow-wrap: anywhere; \}/);
  assert.match(css, /\.stat \.value \{ overflow-wrap: anywhere;/);
  assert.match(css, /\.low-item \{ flex-wrap: wrap; \}/);
  assert.match(css, /\.btn\.small \{ min-height: 40px;/);
  assert.match(css, /\.switch::after \{ content: ''; position: absolute; inset: -7px -4px; \}/);
});

test('fault 21: the dashboard counts every product running low', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    for (let k = 0; k < 10; k++) await addProduct(owner, { name: `Low ${k}`, designs: [], stock: 1, lowStock: '5' });
    const d = (await owner.get('/api/dashboard')).body;
    assert.equal(d.lowCount, 10); assert.equal(d.lowStock.length, 8);
  } finally { await srv.close(); }
});

test('faults 25, 27, 28 and 29: bad email, made-up state or switch, an empty line and a long note are refused in plain words', async () => {
  const srv = await startServer();
  try {
    const { owner, admin } = await openShop(srv);
    const me = (await owner.get('/api/me')).body.shop;
    let r = await owner.put('/api/shop', { ...me, email: 'not an email', version: me.version });
    assert.equal(r.status, 400); assert.match(r.body.error.fields.email, /like shop@example.com/);
    r = await owner.put('/api/shop', { ...me, email: 'shop@example.com', version: me.version });
    assert.equal(r.status, 200);
    assert.equal((await owner.put('/api/shop/flags/toString', { on: true })).status, 404);
    assert.equal((await owner.put('/api/shop/flags/constructor', { on: true })).status, 404);
    const p = await addProduct(owner, { designs: [], stock: 3 });
    const line = { designId: p.designs[0].id, qty: '1' };
    r = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [line], placeOfSupply: 'constructor' });
    assert.equal(r.status, 201); assert.equal(r.body.invoice.placeOfSupply, '23', 'a made-up state is not taken');
    r = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [line], buyer: { name: 'X', stateCode: 'constructor' } });
    assert.equal(r.status, 400);
    r = await admin.post('/api/admin/shops', { shop: { name: 'Bad State', stateCode: 'constructor' }, owner: { username: 'zz9', name: 'Zed', password: GOOD_PW }, database: { url: srv.shopDbUrl(), token: 'x' } });
    assert.equal(r.status, 400);
    r = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [null] });
    assert.equal(r.status, 400); assert.match(r.body.error.message, /Line 1: pick a product/);
    r = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [line], note: 'n'.repeat(301) });
    assert.equal(r.status, 400); assert.match(r.body.error.message, /300 letters or fewer/);
    void login;
  } finally { await srv.close(); }
});
