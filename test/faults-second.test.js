// Faults 30 to 38 from the second full test run (b63ac1b).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GOOD_PW, NEW_PW, addProduct, key, login, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';

const signIn = async (srv, user = 'owner1', pw = NEW_PW) => {
  const page = await openPage(srv.base);
  await page.waitText('Sign in');
  await page.fill('Username', user); await page.fill('Password', pw); await page.click('Sign in');
  await page.waitText('Today');
  return page;
};
const stockOf = async (c, id) => (await c.get(`/api/products/${id}`)).body.stockMilli / 1000;
const css = () => fs.readFileSync(new URL('../client/src/styles.css', import.meta.url), 'utf8');

test('fault 30: on the printed bill only the name wraps inside a word; HSN, No., Sl and per stay whole', async () => {
  assert.match(css(), /\.bill \.bill-lines th, \.bill \.bill-lines td:not\(\.desc\) \{ white-space: nowrap; \}/);
  assert.ok(!/\.bill td, \.bill th \{ overflow-wrap: anywhere/.test(css()));
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { name: 'Atta Chakki Classic 200 with stainless steel hopper and copper motor, five years guarantee', hsn: '84378090', designs: [], stock: 2 });
    const inv = (await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: p.designs[0].id, qty: '1' }] })).body.invoice;
    page = await signIn(srv);
    await page.go(`#bill/${inv.id}`);
    await page.waitText('84378090');
    const td = [...page.doc.querySelectorAll('.bill-lines td.desc')];
    assert.equal(td.length, 1); assert.match(td[0].textContent, /five years guarantee/);
  } finally { page?.close(); await srv.close(); }
});

test('fault 31: the same Save sent again with changed details is refused with what was saved first, never answered "saved"', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { name: 'Plain Item', designs: [], stock: 0 });
    const k = key();
    const first = { requestKey: k, lines: [{ designId: p.designs[0].id, qty: '10' }] };
    assert.equal((await owner.post('/api/stock/receipts', first)).status, 201);
    assert.equal((await owner.post('/api/stock/receipts', first)).body.replayed, true, 'a plain retry gets the first answer');
    const changed = await owner.post('/api/stock/receipts', { ...first, lines: [{ designId: p.designs[0].id, qty: '12' }] });
    assert.equal(changed.status, 409);
    assert.match(changed.body.error.message, /already saved a moment ago, before your change: 10 Plain Item\. Your change was not saved/);
    assert.equal(await stockOf(owner, p.id), 10);

    const ck = key();
    const bill = { book: 'ng', clientKey: ck, lines: [{ designId: p.designs[0].id, qty: '1' }] };
    const b1 = (await owner.post('/api/invoices', bill)).body.invoice;
    assert.equal((await owner.post('/api/invoices', bill)).body.replayed, true);
    const b2 = await owner.post('/api/invoices', { ...bill, lines: [{ designId: p.designs[0].id, qty: '3' }] });
    assert.equal(b2.status, 409);
    assert.match(b2.body.error.message, new RegExp(`Bill ${b1.number.replace(/\//g, '\\/')} was already saved a moment ago, before your change`));
    assert.equal(b2.body.error.invoiceId, b1.id);
    assert.equal(await stockOf(owner, p.id), 9, 'only the first bill took stock');
    // A new key (what the page uses after this message) makes the new bill.
    assert.equal((await owner.post('/api/invoices', { ...bill, clientKey: key(), lines: [{ designId: p.designs[0].id, qty: '3' }] })).status, 201);
    assert.equal(await stockOf(owner, p.id), 6);

    const fix = { requestKey: key(), designId: p.designs[0].id, kind: 'correction', qty: '-1', reason: 'Recount' };
    await owner.post('/api/stock/adjustments', fix);
    const fix2 = await owner.post('/api/stock/adjustments', { ...fix, qty: '-2' });
    assert.equal(fix2.status, 409); assert.match(fix2.body.error.message, /-1 Plain Item, Recount/);
    const cust = { book: 'ng', name: 'Anil', stateCode: '23', requestKey: key() };
    await owner.post('/api/customers', cust);
    assert.equal((await owner.post('/api/customers', { ...cust, name: 'Anil Kumar' })).status, 409);
  } finally { await srv.close(); }
});

test('fault 32: two devices putting the same taken-off serial back at once: the database lets one through', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { trackSerials: true, designs: [], stock: 0 });
    const d = p.designs[0].id;
    await owner.post('/api/stock/receipts', { lines: [{ designId: d, serials: ['TW1'] }] });
    const u = (await owner.get(`/api/products/${p.id}/units`)).body.units[0];
    await owner.post('/api/stock/adjustments', { designId: d, kind: 'correction', unitIds: [u.id], reason: 'Mistake' });
    const res = await Promise.all([1, 2].map(() => owner.post('/api/stock/receipts', { requestKey: key(), lines: [{ designId: d, serials: ['TW1'] }] })));
    assert.deepEqual(res.map((r) => r.status).sort(), [201, 409]);
    assert.equal(await stockOf(owner, p.id), 1);
    assert.equal((await owner.get(`/api/products/${p.id}/units`)).body.units.length, 1);
  } finally { await srv.close(); }
});

test('fault 33: discounts switched off while a bill with a discount is typed: the bill saves at the total shown', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 5, price: '100' });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Plain Item');
    await page.fill('Line 1 discount', '10');
    await owner.put('/api/shop/flags/line_discounts', { on: false });
    srv.clock.advance(31_000);
    page.doc.dispatchEvent(new page.w.Event('visibilitychange'));
    await page.waitFor(() => !page.text().includes('Disc %'), 'the discount column goes');
    await page.click('Save bill');
    await page.waitText('saved');
    const bills = (await owner.get('/api/invoices?book=ng')).body.invoices;
    assert.equal(bills[0].totalPaise, 11800, 'no discount, as shown');
  } finally { page?.close(); await srv.close(); }
});

test('fault 34 and 37: a temporary password is changed inside the box and the typed bill stays; Tab stays inside the box', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 5 });
    await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW, role: 'staff' });
    const ravi = await login(srv.base, 'ravi');
    await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
    page = await signIn(srv, 'ravi');
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Plain Item');
    await page.fill('Line 1 quantity', '2');
    // The test page routes fetch through its own signed-in cookies; the owner's call goes out as the owner.
    const pageFetch = globalThis.fetch; globalThis.fetch = globalThis.__realFetch;
    try {
      const staff = (await owner.get('/api/shop/users')).body.users.find((x) => x.username === 'ravi');
      assert.equal((await owner.post(`/api/shop/users/${staff.id}/password`, { password: 'temporary pass 77' })).status, 200);
    } finally { globalThis.fetch = pageFetch; }
    await page.click('Save bill');
    await page.waitText('Sign in again to keep your work');
    // Tab from the last control goes back to the first, not to the page behind.
    const box = page.doc.querySelector('.modal');
    const controls = [...box.querySelectorAll('input, button')];
    controls[controls.length - 1].focus();
    box.dispatchEvent(new page.w.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    assert.equal(page.doc.activeElement, controls[0]);
    controls[0].focus();
    box.dispatchEvent(new page.w.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    assert.equal(page.doc.activeElement, controls[controls.length - 1]);

    await page.fill('Username', 'ravi'); await page.fill('Password', 'temporary pass 77');
    await page.click('Sign in');
    await page.waitText('Choose your own password');
    await page.fill('Temporary password', 'temporary pass 77');
    await page.fill('New password', 'ravi new words 55'); await page.fill('New password again', 'ravi new words 55');
    await page.click('Save password');
    await page.waitFor(() => !page.doc.querySelector('.modal'), 'the box closes');
    assert.equal(page.value('Line 1 product'), 'Plain Item'); assert.equal(page.value('Line 1 quantity'), '2');
    await page.click('Save bill again');
    await page.waitText('saved');
  } finally { page?.close(); await srv.close(); }
});

test('fault 35: history and activity read every row shown again, so nothing falls out between pages', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { designs: [], stock: 0 });
    for (let k = 0; k < 60; k++) await owner.post('/api/stock/receipts', { lines: [{ designId: p.designs[0].id, qty: '1' }] });
    const h = (await owner.get(`/api/products/${p.id}/history?limit=100`)).body;
    assert.equal(h.movements.length, 60); assert.equal(h.next, null);
    assert.equal((await owner.get(`/api/products/${p.id}/history`)).body.movements.length, 50);
    const a = (await owner.get('/api/shop/activity?limit=100')).body;
    assert.ok(a.entries.length > 50); assert.equal(a.next, null);
  } finally { await srv.close(); }
});

test('fault 36 and 38: a product\'s only design shows in Stock; on phone cards a number keeps its word', async () => {
  assert.match(css(), /table\.stack td \{ display: block;/);
  assert.match(css(), /table\.stack td::before \{ content: attr\(data-label\); float: left;/);
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Steel Bowl', designs: ['Steel'], stock: 4 });
    page = await signIn(srv);
    await page.go('#stock');
    await page.waitText('Steel Bowl');
    await page.waitText('Steel 4');
  } finally { page?.close(); await srv.close(); }
});
