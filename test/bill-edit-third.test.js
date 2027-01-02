// Edit bill: the agency's third check (1 Jan 2027), points 1 and 2. Each fails without its fix. Made-up names and figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from './ui-harness.js';
import { NEW_PW, addCustomer, addProduct, key, openShop, startServer } from './helpers.js';

async function shop({ credit = false, warehouses = false } = {}) {
  const srv = await startServer();
  const s = await openShop(srv);
  if (credit) assert.equal((await s.admin.put(`/api/admin/shops/${s.shop.code}/features/credit`, { on: true })).status, 200);
  if (warehouses) assert.equal((await s.admin.put(`/api/admin/shops/${s.shop.code}/features/warehouses`, { on: true })).status, 200);
  const p = await addProduct(s.owner, { name: 'Gift Hamper', designs: [''], stock: 50, price: '500', gstRateBp: 1800 });
  const q = await addProduct(s.owner, { name: 'Tea Box', designs: [''], stock: 50, price: '100', gstRateBp: 1800 });
  const cu = await addCustomer(s.owner);
  return { srv, ...s, p, q, cu, d: p.designs[0].id, t: q.designs[0].id };
}
/** Taps a warehouse under "Goods from" at the top of the bill. */
async function pickTop(page, name) {
  const b = await page.waitFor(() => [...page.doc.querySelectorAll('[aria-label="Goods from"] button')].find((x) => x.textContent.includes(name)), 'Goods from');
  b.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(50);
}
async function signIn(page) { await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today'); }
const newBill = async (ctx, lines, extra = {}) => { const r = await ctx.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines, ...extra }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.invoice; };
const L = (designId, qty) => ({ designId, qty: String(qty), rate: '500', rateIncludesTax: false });
const edit = (ctx, inv, lines, extra = {}) => ctx.owner.post(`/api/invoices/${inv.id}/edit`, { version: inv.version ?? 1, editKey: key(), reason: 'Changed', customerId: ctx.cu.id, lines, ...extra });
async function counts(ctx, designId) {
  const w = (await ctx.owner.get('/api/places')).body;
  const d = w.designs.find((x) => x.designId === designId);
  return Object.fromEntries(w.places.filter((p) => p.state === 'open').map((p) => [p.name, d ? d.places.find((x) => x.placeId === p.id).stockMilli / 1000 : 0]));
}
const record = async (ctx, inv) => (await ctx.owner.get(`/api/invoices/${inv.id}/places`)).body.lines.map((l) => `${l.productName} ${l.place} ${l.qtyMilli / 1000}`).sort();
async function godown(ctx, designId) {
  assert.equal((await ctx.owner.post('/api/places', { name: 'Godown' })).status, 201);
  const w = (await ctx.owner.get('/api/places')).body.places; const main = w.find((x) => x.isFirst).id; const g = w.find((x) => !x.isFirst).id;
  await ctx.owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: g, lines: [{ designId, qty: '20' }] });
  return { main, g };
}

test('point 1, the page: "Goods from" at the top changed for a new item leaves the goods already on the bill where they left', async () => {
  const ctx = await shop({ warehouses: true });
  let page;
  try {
    const { g } = await godown(ctx, ctx.d);
    const inv = await newBill(ctx, [{ designId: ctx.d, qty: '5' }], { placeId: g });
    assert.deepEqual(await counts(ctx, ctx.d), { 'Main shop': 30, Godown: 15 });
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#edit-bill/${inv.id}`);
    await page.waitText('₹2,950.00');
    await pickTop(page, 'Main shop');
    await page.click('Add product line');
    await page.select('Line 2 product', 'Tea Box');
    await page.waitText('₹3,068.00');
    await page.fill('Why is it changed?', 'Tea box added');
    await page.click('Save changes');
    await page.waitText('Changed once');
    assert.deepEqual(await counts(ctx, ctx.d), { 'Main shop': 30, Godown: 15 }, 'the hampers stay from the Godown');
    assert.deepEqual(await record(ctx, inv), ['Gift Hamper Godown 5', 'Tea Box Main shop 1']);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 1, the page: only "Goods from" at the top changed: the page says how to put the warehouse right, and saves nothing', async () => {
  const ctx = await shop({ warehouses: true });
  let page;
  try {
    const { g } = await godown(ctx, ctx.d);
    const inv = await newBill(ctx, [{ designId: ctx.d, qty: '5' }], { placeId: g });
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#edit-bill/${inv.id}`);
    await page.waitText('₹2,950.00');
    await pickTop(page, 'Main shop');
    await page.fill('Why is it changed?', 'Wrong room');
    await page.click('Save changes');
    await page.waitText('To put the warehouse right, use Wrong warehouse? on the bill.');
    assert.equal((await ctx.owner.get(`/api/invoices/${inv.id}`)).body.version, 1);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 2: a paid bill lowered, the extra given back, then raised again: the rise is asked about, and the bill shows what is owed', async () => {
  const ctx = await shop({ credit: true });
  try {
    let inv = await newBill(ctx, [{ designId: ctx.d, qty: '2' }], { payment: { mode: 'full', how: 'cash' } });
    const down = await edit(ctx, inv, [L(ctx.d, 1)]);
    const low = await edit(ctx, inv, [L(ctx.d, 1)], { okAsks: down.body.error.asks.join('\n') });
    assert.equal(low.status, 200, JSON.stringify(low.body));
    inv = low.body.invoice;
    const a = (await ctx.owner.get('/api/credit?side=in')).body.accounts?.[0]?.id ?? (await ctx.owner.get('/api/credit?side=in&show=settled')).body.accounts?.[0]?.id;
    assert.ok(a, 'the account');
    const back = await ctx.owner.post(`/api/credit/accounts/${a}/returns`, { amount: '590', how: 'cash', requestKey: key() });
    assert.equal(back.status, 201, JSON.stringify(back.body));
    const up = await edit(ctx, inv, [L(ctx.d, 2)]);
    assert.equal(up.body.error?.code, 'edit_paid_now', 'the ₹590 given back no longer covers it');
    assert.equal(up.body.error.morePaise, 59000);
    const r = await edit(ctx, inv, [L(ctx.d, 2)], { paidNow: '0' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const m = (await ctx.owner.get(`/api/invoices/${inv.id}/money`)).body;
    assert.deepEqual([m.paidPaise, m.owedPaise], [59000, 59000], 'the bill shows ₹590 owed, not paid in full');
  } finally { await ctx.srv.close(); }
});
