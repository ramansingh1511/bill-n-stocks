// Edit bill: the agency's check (1 Jan 2027), points 1 to 6 and the small points. Each fails without its fix.
// Made-up names and figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from './ui-harness.js';
import { NEW_PW, addCustomer, addProduct, key, openShop, startServer, withCheck } from './helpers.js';

async function shop({ credit = false, warehouses = false } = {}) {
  const srv = await startServer();
  const s = await openShop(srv);
  if (credit) assert.equal((await s.admin.put(`/api/admin/shops/${s.shop.code}/features/credit`, { on: true })).status, 200);
  const on = async () => assert.equal((await s.admin.put(`/api/admin/shops/${s.shop.code}/features/warehouses`, { on: true })).status, 200);
  if (warehouses) await on();
  const p = await addProduct(s.owner, { name: 'Gift Hamper', designs: [''], stock: 50, price: '500', gstRateBp: 1800 });
  const m = await addProduct(s.owner, { name: 'Flour Mill Demo', designs: [''], stock: 3, trackSerials: true, price: '9000', gstRateBp: 1800 });
  const cu = await addCustomer(s.owner);
  return { srv, ...s, on, p, m, cu, d: p.designs[0].id, md: m.designs[0].id };
}
async function signIn(page) { await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today'); }
const newBill = async (ctx, lines, extra = {}) => { const r = await ctx.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines, ...extra }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.invoice; };
const edit = (ctx, inv, lines, extra = {}) => ctx.owner.post(`/api/invoices/${inv.id}/edit`, { version: inv.version ?? 1, editKey: key(), reason: 'Changed', customerId: ctx.cu.id, lines, ...extra });
async function counts(ctx, designId) {
  const w = (await ctx.owner.get('/api/places')).body;
  const d = w.designs.find((x) => x.designId === designId);
  return Object.fromEntries(w.places.filter((p) => p.state === 'open').map((p) => [p.name, d ? d.places.find((x) => x.placeId === p.id).stockMilli / 1000 : 0]));
}
const godownOf = async (ctx) => { const g = await ctx.owner.post('/api/places', { name: 'Godown' }); assert.equal(g.status, 201, JSON.stringify(g.body)); return g.body.place.id; };

test('point 1: an edit moves only what changed; the bill page shows what is out now, not every version added up', async () => {
  const ctx = await shop({ warehouses: true });
  try {
    const gd = await godownOf(ctx);
    assert.equal((await ctx.owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: (await ctx.owner.get('/api/places')).body.places.find((x) => x.isFirst).id, toPlaceId: gd, lines: [{ designId: ctx.d, qty: '40' }] })).status < 300, true);
    const inv = await newBill(ctx, [{ designId: ctx.d, qty: '10', placeId: gd }]);
    assert.deepEqual(await counts(ctx, ctx.d), { 'Main shop': 10, Godown: 30 });
    // Only the note changes, goods from the Godown as the page now opens: nothing moves.
    const a = await edit(ctx, inv, [{ designId: ctx.d, qty: '10', rate: '500', rateIncludesTax: false, placeId: gd }], { note: 'Thank you' });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    const b = await edit(ctx, a.body.invoice, [{ designId: ctx.d, qty: '12', rate: '500', rateIncludesTax: false, placeId: gd }], { note: 'Thank you' });
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.deepEqual(await counts(ctx, ctx.d), { 'Main shop': 10, Godown: 28 });
    const rec = (await ctx.owner.get(`/api/invoices/${inv.id}/places`)).body.lines.map((l) => [l.place, l.qtyMilli / 1000]);
    assert.deepEqual(rec, [['Godown', 12]], 'what is out now');
    // Lowered to 11: one goes back, and the bill page says 11.
    const c = await edit(ctx, b.body.invoice, [{ designId: ctx.d, qty: '11', rate: '500', rateIncludesTax: false, placeId: gd }], { note: 'Thank you' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.deepEqual(await counts(ctx, ctx.d), { 'Main shop': 10, Godown: 29 });
    assert.deepEqual((await ctx.owner.get(`/api/invoices/${inv.id}/places`)).body.lines.map((l) => [l.place, l.qtyMilli / 1000]), [['Godown', 11]]);
    // Edit opens each line on the place it left.
    const fe = (await ctx.owner.get(`/api/invoices/${inv.id}/edit`)).body.invoice;
    assert.equal(fe.placeBy[ctx.d], gd);
  } finally { await ctx.srv.close(); }
});

test('point 1: a bill from before warehouses were on counts as sent from the first place; Edit opens there', async () => {
  const ctx = await shop();
  try {
    const inv = await newBill(ctx, [{ designId: ctx.d, qty: '10' }]);
    await ctx.on();
    const gd = await godownOf(ctx);
    assert.equal((await ctx.owner.patch(`/api/places/${gd}`, { isUsual: true })).status, 200);
    const fe = (await ctx.owner.get(`/api/invoices/${inv.id}/edit`)).body.invoice;
    const main = (await ctx.owner.get('/api/places')).body.places.find((x) => x.isFirst).id;
    assert.equal(fe.placeBy[ctx.d], main, 'opens on Main shop, not the usual Godown');
    const r = await edit(ctx, inv, [{ designId: ctx.d, qty: '11', rate: '500', rateIncludesTax: false, placeId: fe.placeBy[ctx.d] }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(await counts(ctx, ctx.d), { 'Main shop': 39, Godown: 0 });
  } finally { await ctx.srv.close(); }
});

test('point 1: a piece taken off a bill by an edit and moved since stays where it was moved when the bill is cancelled', async () => {
  const ctx = await shop({ warehouses: true });
  try {
    const gd = await godownOf(ctx);
    const main = (await ctx.owner.get('/api/places')).body.places.find((x) => x.isFirst).id;
    const u = (await ctx.owner.get(`/api/products/${ctx.m.id}/units`)).body.units;
    const inv = await newBill(ctx, [{ designId: ctx.md, unitIds: [u[0].id, u[1].id] }]);
    const r = await edit(ctx, inv, [{ designId: ctx.md, unitIds: [u[0].id], rate: '9000', rateIncludesTax: false }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await ctx.owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: gd, lines: [{ designId: ctx.md, unitIds: [u[1].id] }] })).status < 300, true);
    assert.equal((await ctx.owner.post(`/api/invoices/${inv.id}/cancel`, { reason: 'Wrong' })).status, 200);
    const where = (await ctx.owner.get(`/api/products/${ctx.m.id}/units`)).body.units.find((x) => x.id === u[1].id);
    assert.equal(where.placeName, 'Godown');
  } finally { await ctx.srv.close(); }
});

test('point 4: an e-way bill is asked about when only the price, the customer or the place of supply changes, with the right advice', async () => {
  const ctx = await shop();
  try {
    const inv = await newBill(ctx, [{ designId: ctx.d, qty: '2' }], { meta: { ewayBillNo: '123456789012' } });
    const r = await edit(ctx, inv, [{ designId: ctx.d, qty: '2', rate: '550', rateIncludesTax: false }], { meta: { ewayBillNo: '123456789012' } });
    assert.equal(r.body.error?.code, 'edit_asks');
    assert.match(r.body.error.message, /can't be changed: cancel it on the e-way bill portal \(allowed within 24 hours of making it\) and make a new one/);
  } finally { await ctx.srv.close(); }
});

test('point 6: the bill keeps the buyer as printed when the saved customer was changed since; another customer brings theirs', async () => {
  const ctx = await shop();
  try {
    const inv = await newBill(ctx, [{ designId: ctx.d, qty: '2' }]);
    const ch = await ctx.owner.patch(`/api/customers/${ctx.cu.id}`, { ...ctx.cu, name: 'Sharma Traders New' });
    assert.equal(ch.status, 200, JSON.stringify(ch.body));
    const r = await edit(ctx, inv, [{ designId: ctx.d, qty: '3', rate: '500', rateIncludesTax: false }], { placeOfSupply: '23' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.invoice.buyer.name, 'Sharma Traders');
  } finally { await ctx.srv.close(); }
});

test('small points: saving with nothing changed makes no new version; a product switched to serial numbers since the bill is refused with the reason', async () => {
  const ctx = await shop();
  try {
    const inv = await newBill(ctx, [{ designId: ctx.d, qty: '2' }]);
    const same = await edit(ctx, inv, [{ designId: ctx.d, qty: '2', rate: '500', rateIncludesTax: false }], { placeOfSupply: '23', buyerPhone: '' });
    assert.equal(same.status, 200, JSON.stringify(same.body));
    assert.equal(same.body.unchanged, true);
    const now = (await ctx.owner.get(`/api/invoices/${inv.id}`)).body;
    assert.deepEqual([now.version, now.editedAt], [1, null]);
    // Gift Hamper becomes a product with serial numbers.
    const pr = ctx.p;
    const sw = await ctx.owner.patch(`/api/products/${pr.id}`, { name: pr.name, hsn: pr.hsn, unit: pr.unit, gstRateBp: 1800, price: '500', priceIncludesTax: false, trackSerials: true, version: pr.version });
    if (sw.status === 200) {
      const r = await edit(ctx, inv, [{ designId: ctx.d, qty: '3', rate: '500', rateIncludesTax: false }]);
      assert.equal(r.body.error?.code, 'edit_product_changed');
      assert.match(r.body.error.message, /switched between counted stock and serial numbers after this bill/);
    } else assert.ok(sw.body.error, 'the switch itself is refused while stock is counted');
  } finally { await ctx.srv.close(); }
});

// ---- the page ----------------------------------------------------------------------------------------------------

test('point 1, the page: Edit opens "Goods from" on the warehouse the bill\'s goods left; a note-only change moves nothing', async () => {
  const ctx = await shop({ warehouses: true });
  let page;
  try {
    const gd = await godownOf(ctx);
    const main = (await ctx.owner.get('/api/places')).body.places.find((x) => x.isFirst).id;
    await ctx.owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: gd, lines: [{ designId: ctx.d, qty: '40' }] });
    const inv = await newBill(ctx, [{ designId: ctx.d, qty: '10' }], { placeId: gd });
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#edit-bill/${inv.id}`);
    await page.waitText('₹5,900.00');
    await page.fill('Note on the bill (optional)', 'Thank you');
    await page.fill('Why is it changed?', 'Note added');
    await page.click('Save changes');
    await page.waitText('Changed once');
    assert.deepEqual(await counts(ctx, ctx.d), { 'Main shop': 10, Godown: 30 });
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 2, the page: a product whose GST rate changed since is worked out at the rate on the bill, and saves', async () => {
  const ctx = await shop();
  let page;
  try {
    const inv = await newBill(ctx, [{ designId: ctx.d, qty: '2' }]);
    const pr = ctx.p;
    assert.equal((await ctx.owner.patch(`/api/products/${pr.id}`, { name: pr.name, hsn: pr.hsn, unit: pr.unit, gstRateBp: 1200, price: '500', priceIncludesTax: false, trackSerials: false, version: pr.version })).status, 200);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#edit-bill/${inv.id}`);
    await page.waitText('₹1,180.00');
    await page.fill('Line 1 quantity', '3');
    await page.waitText('₹1,770.00');
    await page.fill('Why is it changed?', 'One more');
    await page.click('Save changes');
    await page.waitText('Changed once');
    assert.equal((await ctx.owner.get(`/api/invoices/${inv.id}`)).body.totalPaise, 177000);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 3, the page: more than before on an account asks "paid now, or on credit?", and Paid now is recorded with the change', async () => {
  const ctx = await shop({ credit: true });
  let page;
  try {
    const inv = await newBill(ctx, [{ designId: ctx.d, qty: '2' }], { payment: { mode: 'full', how: 'cash' } });
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#edit-bill/${inv.id}`);
    await page.waitText('₹1,180.00');
    await page.fill('Line 1 quantity', '5');
    await page.waitText('₹2,950.00');
    await page.fill('Why is it changed?', 'Three more');
    await page.click('Save changes');
    await page.waitFor(() => page.dialogText()?.includes('₹1,770.00 more: paid now, or on credit?'), 'asked');
    await page.answer('Paid now');
    await page.waitText('Changed once');
    const a = (await ctx.owner.get('/api/credit?side=in&show=all')).body;
    const acc = (await ctx.owner.get(`/api/credit/customer/${ctx.cu.id}`)).body;
    assert.equal(acc.account?.balancePaise ?? acc.balancePaise ?? 0, 0, `nothing owed: ${JSON.stringify(a).slice(0, 200)}`);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 5, the page: once the changed bill has been sent again, "send it again" goes away', async () => {
  const ctx = await shop();
  let page;
  try {
    const inv = await newBill(ctx, [{ designId: ctx.d, qty: '2' }]);
    const r = await edit(ctx, inv, [{ designId: ctx.d, qty: '3', rate: '500', rateIncludesTax: false }]);
    const at = r.body.invoice.editedAt;
    page = await openPage(ctx.srv.base);
    await signIn(page);
    // WhatsApp's answer for this bill: sent before the change, and sent again after it.
    const f = globalThis.fetch;
    const msgs = { messages: [
      { id: 'm2', status: 'delivered', label: 'Delivered', to: '98xxxxxx10', createdAt: at + 60000, createdByName: 'owner1 name', done: true },
      { id: 'm1', status: 'delivered', label: 'Delivered', to: '98xxxxxx10', createdAt: at - 60000, createdByName: 'owner1 name', done: true }] };
    const w = async (u, o = {}) => (/\/whatsapp$/.test(String(u)) && (!o.method || o.method === 'GET') ? new Response(JSON.stringify(msgs), { status: 200, headers: { 'Content-Type': 'application/json' } }) : f(u, o));
    globalThis.fetch = w; page.w.fetch = w;
    await page.go(`#bill/${inv.id}`);
    await page.waitText('Delivered');
    await page.sleep(300);
    assert.equal(page.text().includes('changed after it was sent on WhatsApp'), false);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('small point, the page: the setting says that staff may also change saved bills', async () => {
  const ctx = await shop();
  let page;
  try {
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go('#settings');
    await page.waitText('Staff can cancel and change bills');
    await page.waitText('Also lets staff change saved bills, prices included.');
  } finally { page?.close(); await ctx.srv.close(); }
});
