// Edit bill: the agency's second check (1 Jan 2027), points 1 to 5, with sequences for the warehouse points. Each fails
// without its fix. Made-up names and figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from './ui-harness.js';
import { NEW_PW, addCustomer, addProduct, key, openShop, startServer } from './helpers.js';

async function shop({ credit = false, warehouses = false } = {}) {
  const srv = await startServer();
  const s = await openShop(srv);
  if (credit) assert.equal((await s.admin.put(`/api/admin/shops/${s.shop.code}/features/credit`, { on: true })).status, 200);
  const on = async () => assert.equal((await s.admin.put(`/api/admin/shops/${s.shop.code}/features/warehouses`, { on: true })).status, 200);
  if (warehouses) await on();
  const p = await addProduct(s.owner, { name: 'Gift Hamper', designs: ['Red', 'Blue'], stock: 50, price: '500', gstRateBp: 1800 });
  const cu = await addCustomer(s.owner);
  return { srv, ...s, on, p, cu, red: p.designs.find((d) => d.design === 'Red').id, blue: p.designs.find((d) => d.design === 'Blue').id };
}
async function signIn(page) { await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today'); }
const newBill = async (ctx, lines, extra = {}) => { const r = await ctx.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines, ...extra }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.invoice; };
const L = (designId, qty, extra = {}) => ({ designId, qty: String(qty), rate: '500', rateIncludesTax: false, ...extra });
async function edit(ctx, inv, lines, extra = {}) {
  const r = await ctx.owner.post(`/api/invoices/${inv.id}/edit`, { version: inv.version ?? 1, editKey: key(), reason: 'Changed', customerId: ctx.cu.id, lines, ...extra });
  return r;
}
async function ok(ctx, inv, lines, extra) { const r = await edit(ctx, inv, lines, extra); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.invoice; }
async function counts(ctx, designId) {
  const w = (await ctx.owner.get('/api/places')).body;
  const d = w.designs.find((x) => x.designId === designId);
  return Object.fromEntries(w.places.filter((p) => p.state === 'open').map((p) => [p.name, d ? d.places.find((x) => x.placeId === p.id).stockMilli / 1000 : 0]));
}
const record = async (ctx, inv) => (await ctx.owner.get(`/api/invoices/${inv.id}/places`)).body.lines.map((l) => `${l.design} ${l.place} ${l.qtyMilli / 1000}`).sort();
const places = async (ctx) => { const w = (await ctx.owner.get('/api/places')).body.places; return { main: w.find((x) => x.isFirst).id, godown: w.find((x) => !x.isFirst)?.id }; };

test('point 1: a bill from before warehouses: several edits in a row, an item taken off and added back, then a cancel; the record is the bill each time', async () => {
  const ctx = await shop();
  try {
    let inv = await newBill(ctx, [{ designId: ctx.red, qty: '10' }, { designId: ctx.blue, qty: '3' }]);
    await ctx.on();
    assert.equal((await ctx.owner.post('/api/places', { name: 'Godown' })).status, 201);
    inv = await ok(ctx, inv, [L(ctx.red, 10)]); // Blue taken off
    assert.deepEqual(await record(ctx, inv), ['Red Main shop 10']);
    inv = await ok(ctx, inv, [L(ctx.red, 11)]); // the change that failed before
    assert.deepEqual(await record(ctx, inv), ['Red Main shop 11']);
    inv = await ok(ctx, inv, [L(ctx.red, 11), L(ctx.blue, 2)]); // Blue back
    assert.deepEqual(await record(ctx, inv), ['Blue Main shop 2', 'Red Main shop 11']);
    inv = await ok(ctx, inv, [L(ctx.red, 9), L(ctx.blue, 2)]);
    assert.deepEqual(await record(ctx, inv), ['Blue Main shop 2', 'Red Main shop 9']);
    assert.deepEqual(await counts(ctx, ctx.red), { 'Main shop': 41, Godown: 0 });
    assert.equal((await ctx.owner.post(`/api/invoices/${inv.id}/cancel`, { reason: 'Wrong' })).status, 200);
    assert.deepEqual(await counts(ctx, ctx.red), { 'Main shop': 50, Godown: 0 });
    assert.deepEqual(await counts(ctx, ctx.blue), { 'Main shop': 50, Godown: 0 });
  } finally { await ctx.srv.close(); }
});

test('point 2: one product from two warehouses keeps both through edits: note only, more, less, taken off and added back, then a cancel', async () => {
  const ctx = await shop({ warehouses: true });
  try {
    assert.equal((await ctx.owner.post('/api/places', { name: 'Godown' })).status, 201);
    const { main, godown } = await places(ctx);
    await ctx.owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: godown, lines: [{ designId: ctx.red, qty: '20' }] });
    let inv = await newBill(ctx, [{ designId: ctx.red, qty: '6', placeId: godown }, { designId: ctx.red, qty: '4', placeId: main }]);
    assert.deepEqual(await counts(ctx, ctx.red), { 'Main shop': 26, Godown: 14 });
    inv = await ok(ctx, inv, [L(ctx.red, 10)], { note: 'Thank you' });
    assert.deepEqual(await counts(ctx, ctx.red), { 'Main shop': 26, Godown: 14 }, 'nothing moved');
    assert.deepEqual(await record(ctx, inv), ['Red Godown 6', 'Red Main shop 4']);
    inv = await ok(ctx, inv, [L(ctx.red, 12)], { note: 'Thank you' });
    assert.deepEqual(await record(ctx, inv), ['Red Godown 8', 'Red Main shop 4'], 'more goes out of the place most left');
    inv = await ok(ctx, inv, [L(ctx.red, 5)], { note: 'Thank you' });
    assert.deepEqual(await record(ctx, inv), ['Red Godown 1', 'Red Main shop 4'], 'less comes back there first');
    inv = await ok(ctx, inv, [L(ctx.blue, 1)], { note: 'Thank you' }); // Red taken off
    assert.deepEqual(await counts(ctx, ctx.red), { 'Main shop': 30, Godown: 20 });
    inv = await ok(ctx, inv, [L(ctx.blue, 1), L(ctx.red, 3, { placeId: main })], { note: 'Thank you' }); // Red back, from Main shop
    assert.deepEqual(await record(ctx, inv), ['Blue Main shop 1', 'Red Main shop 3']);
    // A picked place with nothing else changed isn't a change to the bill: the page says how to put it right.
    const only = await edit(ctx, inv, [L(ctx.blue, 1), L(ctx.red, 3, { placeId: godown })], { note: 'Thank you' });
    assert.equal(only.body.error?.code, 'edit_place_only');
    assert.match(only.body.error.message, /use Wrong warehouse\? on the bill/);
    assert.equal((await ctx.owner.post(`/api/invoices/${inv.id}/cancel`, { reason: 'Wrong' })).status, 200);
    assert.deepEqual(await counts(ctx, ctx.red), { 'Main shop': 30, Godown: 20 });
    assert.deepEqual(await counts(ctx, ctx.blue), { 'Main shop': 50, Godown: 0 });
  } finally { await ctx.srv.close(); }
});

test('point 3: a product whose GST rate changed keeps the bill\'s rate for a design added now, on the server', async () => {
  const ctx = await shop();
  try {
    const inv = await newBill(ctx, [{ designId: ctx.red, qty: '2' }]);
    const pr = ctx.p;
    assert.equal((await ctx.owner.patch(`/api/products/${pr.id}`, { name: pr.name, hsn: pr.hsn, unit: pr.unit, gstRateBp: 1200, price: '500', priceIncludesTax: false, trackSerials: false, version: pr.version })).status, 200);
    const r = await edit(ctx, inv, [L(ctx.red, 2), L(ctx.blue, 1)], { expectedTotalPaise: 177000 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.invoice.items.map((it) => it.gstRateBp), [1800, 1800]);
  } finally { await ctx.srv.close(); }
});

test('their own money: a paid bill lowered, then raised back, asks only for what their money doesn\'t cover; nothing changed in another order makes no version', async () => {
  const ctx = await shop({ credit: true });
  try {
    let inv = await newBill(ctx, [{ designId: ctx.red, qty: '2' }, { designId: ctx.blue, qty: '1' }], { payment: { mode: 'full', how: 'cash' } });
    const same = await edit(ctx, inv, [L(ctx.blue, 1), L(ctx.red, 2)], { placeOfSupply: '23', buyerPhone: '' });
    assert.equal(same.body.unchanged, true, JSON.stringify(same.body));
    const down = await edit(ctx, inv, [L(ctx.red, 2)]);
    inv = await ok(ctx, inv, [L(ctx.red, 2)], { okAsks: down.body.error.asks.join('\n') });
    // Back up to 3: their 590 covers it, so nothing is asked and nothing is owed.
    inv = await ok(ctx, inv, [L(ctx.red, 3)]);
    // One more: only the 590 their money doesn't cover is asked about.
    const up = await edit(ctx, inv, [L(ctx.red, 4)]);
    assert.equal(up.body.error?.code, 'edit_paid_now');
    assert.equal(up.body.error.morePaise, 59000);
  } finally { await ctx.srv.close(); }
});

// ---- the page ----------------------------------------------------------------------------------------------------

test('point 3, the page: more of a product whose GST rate changed, another design on its line and the same on a new line, saves at the bill\'s rate', async () => {
  const ctx = await shop();
  let page;
  try {
    const inv = await newBill(ctx, [{ designId: ctx.red, qty: '2' }]);
    const pr = ctx.p;
    assert.equal((await ctx.owner.patch(`/api/products/${pr.id}`, { name: pr.name, hsn: pr.hsn, unit: pr.unit, gstRateBp: 1200, price: '500', priceIncludesTax: false, trackSerials: false, version: pr.version })).status, 200);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#edit-bill/${inv.id}`);
    await page.waitText('₹1,180.00');
    await page.fill('Line 1 Blue quantity', '1');
    await page.waitText('₹1,770.00');
    // The same product on a new line too.
    await page.click('Add product line');
    await page.select('Line 2 product', 'Gift Hamper');
    await page.fill('Line 2 Red quantity', '1');
    await page.waitText('₹2,360.00');
    await page.fill('Why is it changed?', 'One blue');
    await page.click('Save changes');
    await page.waitText('Changed once');
    assert.equal((await ctx.owner.get(`/api/invoices/${inv.id}`)).body.totalPaise, 236000);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 4, the page: changed meanwhile on another device: the message has its words, with the button to open the bill', async () => {
  const ctx = await shop();
  let page;
  try {
    const inv = await newBill(ctx, [{ designId: ctx.red, qty: '2' }]);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#edit-bill/${inv.id}`);
    await page.waitText('₹1,180.00');
    await ok(ctx, inv, [L(ctx.red, 4)]); // the other phone
    await page.fill('Line 1 Red quantity', '3').catch(() => page.fill('Line 1 quantity', '3'));
    await page.fill('Why is it changed?', 'One more');
    await page.click('Save changes');
    await page.waitText('This bill was changed a moment ago');
    const box = page.doc.querySelector('.error');
    assert.ok(box && /changed a moment ago/.test(box.textContent), 'the red box has words');
    await page.waitText('Open the bill as it is now');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 5, the page: money paid now with the change is recorded the way it was paid', async () => {
  const ctx = await shop({ credit: true });
  let page;
  try {
    const inv = await newBill(ctx, [{ designId: ctx.red, qty: '2' }], { payment: { mode: 'full', how: 'cash' } });
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#edit-bill/${inv.id}`);
    await page.waitText('₹1,180.00');
    await page.fill('Line 1 Red quantity', '3').catch(() => page.fill('Line 1 quantity', '3'));
    await page.waitText('₹1,770.00');
    await page.fill('Why is it changed?', 'One more');
    await page.click('Save changes');
    await page.waitFor(() => page.dialogText()?.includes('₹590.00 more: paid now, or on credit?'), 'asked');
    const upi = [...page.doc.querySelectorAll('.modal label')].find((l) => l.textContent.trim() === 'UPI').querySelector('input');
    upi.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true }));
    await page.answer('Paid now');
    await page.waitText('Changed once');
    const a = (await ctx.owner.get('/api/credit?side=in&show=all')).body.accounts?.[0];
    const db = await ctx.srv.pool.get(ctx.shop.rowId ?? ctx.shop.id ?? 1).catch(() => null);
    const hows = db ? (await db.all("SELECT how FROM account_entries WHERE kind = 'payment' ORDER BY id")).map((r) => r.how) : null;
    if (hows) assert.deepEqual(hows, ['cash', 'upi']);
    else { const d = (await ctx.owner.get(`/api/credit/accounts/${a.id}`)).body; assert.ok(JSON.stringify(d.history).includes('upi')); }
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 2, the page: one product from two warehouses, note changed on the page: nothing moves', async () => {
  const ctx = await shop({ warehouses: true });
  let page;
  try {
    assert.equal((await ctx.owner.post('/api/places', { name: 'Godown' })).status, 201);
    const { main, godown } = await places(ctx);
    await ctx.owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: godown, lines: [{ designId: ctx.red, qty: '20' }] });
    const inv = await newBill(ctx, [{ designId: ctx.red, qty: '6', placeId: godown }, { designId: ctx.red, qty: '4', placeId: main }]);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#edit-bill/${inv.id}`);
    await page.waitText('₹5,900.00');
    await page.fill('Note on the bill (optional)', 'Thank you');
    await page.fill('Why is it changed?', 'Note');
    await page.click('Save changes');
    await page.waitText('Changed once');
    assert.deepEqual(await counts(ctx, ctx.red), { 'Main shop': 26, Godown: 14 });
    assert.deepEqual(await record(ctx, inv), ['Red Godown 6', 'Red Main shop 4']);
  } finally { page?.close(); await ctx.srv.close(); }
});
