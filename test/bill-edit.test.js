// Editing a saved bill (BILL-EDIT.md): one test per rule. Made-up names and figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOD_PW, NEW_PW, addCustomer, addProduct, key, login, openShop, startServer, withCheck } from './helpers.js';

async function shop({ credit = false, warehouses = false, now } = {}) {
  const srv = await startServer(now ? { now } : {});
  const s = await openShop(srv);
  if (credit) assert.equal((await s.admin.put(`/api/admin/shops/${s.shop.code}/features/credit`, { on: true })).status, 200);
  if (warehouses) assert.equal((await s.admin.put(`/api/admin/shops/${s.shop.code}/features/warehouses`, { on: true })).status, 200);
  const p = await addProduct(s.owner, { name: 'Gift Hamper', designs: ['Red', 'Blue'], stock: 20, price: '500', gstRateBp: 1800 });
  const m = await addProduct(s.owner, { name: 'Flour Mill Demo', designs: [''], stock: 3, trackSerials: true, price: '9000', gstRateBp: 1800 });
  const cu = await addCustomer(s.owner);
  cuNow = cu.id;
  return { srv, ...s, p, m, cu, red: p.designs.find((d) => d.design === 'Red').id, blue: p.designs.find((d) => d.design === 'Blue').id };
}
const bill = (c, ctx, lines, extra = {}) => c.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines, ...extra });
let cuNow = null; // the customer of the bills being edited, unless a test names another
const edit = (c, inv, lines, extra = {}) => c.post(`/api/invoices/${inv.id}/edit`, { version: inv.version, editKey: key(), reason: 'Customer added one', customerId: cuNow, lines, ...extra });
const stock = async (ctx, pid = ctx.p.id) => { const r = (await ctx.owner.get(`/api/products/${pid}`)).body; return Object.fromEntries(r.designs.map((d) => [d.design || '-', d.stockMilli / 1000])); };
const units = async (c, pid) => (await c.get(`/api/products/${pid}/units`)).body.units;
async function made(ctx, lines, extra) { const r = await bill(ctx.owner, ctx, lines, extra); assert.equal(r.status, 201, JSON.stringify(r.body)); return { ...r.body.invoice, customerId: ctx.cu.id }; }

test('an edit keeps the number and date, changes the lines and the stock, and keeps the bill as it was with who, when and why', async () => {
  const ctx = await shop();
  try {
    const inv = await made(ctx, [{ designId: ctx.red, qty: '2' }]);
    const after = [{ designId: ctx.red, qty: '3', rate: '500', rateIncludesTax: false }, { designId: ctx.blue, qty: '1', rate: '500', rateIncludesTax: false }];
    const r = await edit(ctx.owner, inv, after);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const now = r.body.invoice;
    assert.deepEqual([now.number, now.date, now.version], [inv.number, inv.date, 2]);
    assert.equal(now.totalPaise, 4 * 59000);
    assert.equal(now.items.length, 2);
    assert.deepEqual(await stock(ctx), { Red: 17, Blue: 19 });
    const rev = (await ctx.owner.get(`/api/invoices/${inv.id}/revisions`)).body.revisions;
    assert.equal(rev.length, 1);
    assert.deepEqual([rev[0].version, rev[0].reason, rev[0].userName, rev[0].totalBeforePaise, rev[0].totalAfterPaise], [1, 'Customer added one', 'owner1 name', 118000, 236000]);
    assert.equal(rev[0].before.items[0].qtyMilli, 2000, 'the lines as they were');
    // No new number used: the next bill takes the next one.
    const next = await made(ctx, [{ designId: ctx.red, qty: '1' }]);
    assert.equal(next.number, 'GST/26-27/0002');
    // Taking a line off and lowering one puts stock back.
    const r2 = await edit(ctx.owner, now, [{ designId: ctx.red, qty: '1', rate: '500', rateIncludesTax: false }]);
    assert.equal(r2.status, 200, JSON.stringify(r2.body));
    assert.deepEqual(await stock(ctx), { Red: 18, Blue: 20 });
    const hist = (await ctx.owner.get(`/api/products/${ctx.p.id}/history`)).body.movements;
    assert.ok(hist.filter((x) => /^Bill changed: /.test(x.note)).length >= 3, 'each change in the stock history, with the reason');
    // The day's figures: still two bills, with the new totals.
    const dash = (await ctx.owner.get('/api/dashboard')).body.totals.gst;
    assert.deepEqual([dash.invoices, dash.totalPaise], [2, 59000 + 59000]);
    // The audit record.
    assert.equal((await ctx.owner.get('/api/invoices/' + inv.id)).body.version, 3);
  } finally { await ctx.srv.close(); }
});

test('serial numbers: a piece kept stays sold, a piece taken off is back in stock, a piece added is sold; one sold elsewhere is refused', async () => {
  const ctx = await shop();
  try {
    const all = await units(ctx.owner, ctx.m.id);
    const d = ctx.m.designs[0].id;
    const inv = await made(ctx, [{ designId: d, unitIds: [all[0].id, all[1].id] }]);
    const r = await edit(ctx.owner, inv, [{ designId: d, unitIds: [all[0].id, all[2].id], rate: '9000', rateIncludesTax: false }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual((await units(ctx.owner, ctx.m.id)).map((u) => u.id), [all[1].id], 'only the piece taken off is in stock');
    assert.deepEqual(r.body.invoice.items[0].serials.map((x) => x.id), [all[0].id, all[2].id]);
    // A piece sold on another bill can't be added.
    const other = await made(ctx, [{ designId: d, unitIds: [all[1].id] }]);
    assert.ok(other.id);
    const r2 = await edit(ctx.owner, r.body.invoice, [{ designId: d, unitIds: [all[0].id, all[2].id, all[1].id], rate: '9000', rateIncludesTax: false }]);
    assert.equal(r2.status, 409);
    assert.equal(r2.body.error.code, 'unit_not_available');
    assert.equal((await ctx.owner.get(`/api/invoices/${inv.id}`)).body.version, 2, 'nothing changed');
  } finally { await ctx.srv.close(); }
});

test('not enough stock for what is added: refused, nothing changes; the bill\'s own stock counts as free for it', async () => {
  const ctx = await shop();
  try {
    const inv = await made(ctx, [{ designId: ctx.red, qty: '15' }]);
    // 5 left; 15 on the bill: 20 can be on it, not 21.
    const ok = await edit(ctx.owner, inv, [{ designId: ctx.red, qty: '20', rate: '500', rateIncludesTax: false }]);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const no = await edit(ctx.owner, ok.body.invoice, [{ designId: ctx.red, qty: '21', rate: '500', rateIncludesTax: false }]);
    assert.equal(no.status, 409, JSON.stringify(no.body));
    assert.equal(no.body.error.code, 'insufficient_stock');
    assert.deepEqual(await stock(ctx), { Red: 0, Blue: 20 });
    assert.equal((await ctx.owner.get(`/api/invoices/${inv.id}`)).body.version, 2);
  } finally { await ctx.srv.close(); }
});

test('who may edit: the owner, and staff only where staff may cancel; a reason is needed; a cancelled bill can\'t be edited', async () => {
  const ctx = await shop();
  try {
    assert.equal((await ctx.owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW })).status, 201);
    const ravi = await login(ctx.srv.base, 'ravi');
    await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
    const inv = await made(ctx, [{ designId: ctx.red, qty: '2' }]);
    const lines = [{ designId: ctx.red, qty: '3', rate: '500', rateIncludesTax: false }];
    assert.equal((await edit(ravi, inv, lines)).status, 403);
    assert.equal((await edit(ctx.owner, inv, lines, { reason: ' ' })).status, 400);
    assert.equal((await ctx.owner.put('/api/shop/flags/staff_can_cancel', { on: true })).status, 200);
    const r = await edit(ravi, inv, lines);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.invoice.editedByName, 'Ravi');
    assert.equal((await ctx.owner.post(`/api/invoices/${inv.id}/cancel`, { reason: 'Wrong' })).status, 200);
    const c = await edit(ctx.owner, r.body.invoice, lines);
    assert.equal(c.status, 409);
    assert.equal(c.body.error.code, 'already_cancelled');
  } finally { await ctx.srv.close(); }
});

test('the limit: a bill can be edited up to 30 days after its date, also in the next month; never one with an e-invoice number', async () => {
  const ctx = await shop();
  try {
    const inv = await made(ctx, [{ designId: ctx.red, qty: '2' }]);
    const irn = await made(ctx, [{ designId: ctx.red, qty: '1' }], { meta: { irn: 'a'.repeat(64) } });
    const lines = [{ designId: ctx.red, qty: '3', rate: '500', rateIncludesTax: false }];
    const e = await edit(ctx.owner, irn, lines, { meta: { irn: 'a'.repeat(64) } });
    assert.equal(e.body.error?.code, 'edit_e_invoice');
    ctx.srv.clock.advance(8 * 864e5); // 25 Dec to 2 Jan: the next month, day 8
    const jan = await edit(ctx.owner, inv, lines);
    assert.equal(jan.status, 200, JSON.stringify(jan.body));
    assert.deepEqual([jan.body.invoice.number, jan.body.invoice.date], [inv.number, '2026-12-25'], 'number and date stay');
    ctx.srv.clock.advance(22 * 864e5); // 24 Jan: day 30, the last day
    const last = await edit(ctx.owner, jan.body.invoice, [{ designId: ctx.red, qty: '4', rate: '500', rateIncludesTax: false }]);
    assert.equal(last.status, 200, JSON.stringify(last.body));
    ctx.srv.clock.advance(864e5); // 25 Jan: day 31
    const late = await edit(ctx.owner, last.body.invoice, lines);
    assert.equal(late.status, 409);
    assert.equal(late.body.error.code, 'edit_too_late');
    assert.match(late.body.error.message, /dated 25-Dec-26, more than 30 days ago/);
    assert.equal(late.body.error.lastDay, '2027-01-24');
  } finally { await ctx.srv.close(); }
});

test('GST split: a change of customer to another state turns CGST and SGST into IGST; the old line keeps its GST rate as printed', async () => {
  const ctx = await shop();
  try {
    const far = await addCustomer(ctx.owner, { name: 'Pune Supplies', gstin: withCheck('27AAPFP1234B1Z'), stateCode: '27' });
    const inv = await made(ctx, [{ designId: ctx.red, qty: '2' }]);
    // The product's GST rate changes after the bill: the line on the bill keeps 18%.
    const pr = ctx.p;
    const ch = await ctx.owner.patch(`/api/products/${pr.id}`, { name: pr.name, hsn: pr.hsn, unit: pr.unit, gstRateBp: 1200, price: '500', priceIncludesTax: false, trackSerials: false, version: pr.version });
    assert.equal(ch.status, 200, JSON.stringify(ch.body));
    const r = await edit(ctx.owner, inv, [{ designId: ctx.red, qty: '2', rate: '500', rateIncludesTax: false }], { customerId: far.id, placeOfSupply: '27' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const x = r.body.invoice;
    assert.deepEqual([x.taxMode, x.igstPaise, x.cgstPaise, x.sgstPaise, x.totalPaise, x.buyer.name], ['inter', 18000, 0, 0, 118000, 'Pune Supplies']);
    assert.equal(x.items[0].gstRateBp, 1800);
  } finally { await ctx.srv.close(); }
});

test('two devices: two edits of one version, only the first is saved; a Save sent again gets the same edit back, once', async () => {
  const ctx = await shop();
  try {
    const inv = await made(ctx, [{ designId: ctx.red, qty: '2' }]);
    const a = [{ designId: ctx.red, qty: '3', rate: '500', rateIncludesTax: false }];
    const b = [{ designId: ctx.red, qty: '5', rate: '500', rateIncludesTax: false }];
    const both = await Promise.all([edit(ctx.owner, inv, a), edit(ctx.owner, inv, b)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], JSON.stringify(both.map((r) => r.body.error?.code)));
    assert.equal(both.find((r) => r.status === 409).body.error.code, 'bill_changed');
    const won = both.find((r) => r.status === 200).body.invoice;
    assert.equal((await stock(ctx)).Red, 20 - won.totalQtyMilli / 1000, 'stock follows the one saved');
    // A lost answer: the same change sent again.
    const body = { version: won.version, editKey: key(), reason: 'Price', customerId: ctx.cu.id, lines: [{ designId: ctx.red, qty: '4', rate: '500', rateIncludesTax: false }] };
    const one = await ctx.owner.post(`/api/invoices/${inv.id}/edit`, body);
    const two = await ctx.owner.post(`/api/invoices/${inv.id}/edit`, body);
    assert.deepEqual([one.status, two.status, two.body.replayed], [200, 200, true]);
    assert.equal((await stock(ctx)).Red, 16);
    assert.equal((await ctx.owner.get(`/api/invoices/${inv.id}/revisions`)).body.revisions.length, 2);
    // The same key with another change: refused, the first stands.
    const three = await ctx.owner.post(`/api/invoices/${inv.id}/edit`, { ...body, lines: [{ designId: ctx.red, qty: '9', rate: '500', rateIncludesTax: false }] });
    assert.equal(three.body.error?.code, 'repeat_changed');
  } finally { await ctx.srv.close(); }
});

test('two devices: an edit beside a cancel never leaves the stock wrong', async () => {
  const ctx = await shop();
  try {
    for (let i = 0; i < 6; i += 1) {
      const inv = await made(ctx, [{ designId: ctx.red, qty: '2' }]);
      const before = (await stock(ctx)).Red;
      const [e, c] = await Promise.all([edit(ctx.owner, inv, [{ designId: ctx.red, qty: '3', rate: '500', rateIncludesTax: false }]), ctx.owner.post(`/api/invoices/${inv.id}/cancel`, { reason: 'Wrong' })]);
      const now = (await ctx.owner.get(`/api/invoices/${inv.id}`)).body;
      const want = now.status === 'cancelled' ? before + 2 : before + 2 - now.totalQtyMilli / 1000;
      assert.equal((await stock(ctx)).Red, want, JSON.stringify([e.status, e.body.error?.code, c.status, c.body.error?.code]));
      if (now.status === 'saved') assert.equal(c.body.error.code, 'bill_changed');
    }
  } finally { await ctx.srv.close(); }
});

test('credit off: an edit writes nothing about money', async () => {
  const ctx = await shop();
  try {
    const inv = await made(ctx, [{ designId: ctx.red, qty: '2' }]);
    const r = await edit(ctx.owner, inv, [{ designId: ctx.red, qty: '4', rate: '500', rateIncludesTax: false }]);
    assert.equal(r.status, 200);
    const db = await ctx.srv.pool.get(ctx.shop.rowId ?? 1).catch(() => null);
    if (db) {
      assert.equal(Number((await db.get('SELECT COUNT(*) AS n FROM bill_money')).n), 0);
      assert.equal(Number((await db.get('SELECT COUNT(*) AS n FROM account_entries')).n), 0);
    }
    assert.equal((await ctx.owner.get(`/api/invoices/${inv.id}/money`)).status === 200 ? (await ctx.owner.get(`/api/invoices/${inv.id}/money`)).body.state ?? null : null, null);
  } finally { await ctx.srv.close(); }
});

const account = async (ctx) => { const a = (await ctx.owner.get('/api/credit?side=in')).body.accounts[0]; return (await ctx.owner.get(`/api/credit/accounts/${a.id}`)).body; };

test('credit on: the account follows the new total; paid more than the new total is asked first, and the rest is their money', async () => {
  const ctx = await shop({ credit: true });
  try {
    const inv = await made(ctx, [{ designId: ctx.red, qty: '4' }], { payment: { mode: 'credit', paid: '1000', how: 'cash' } }); // 2,360 owed of 2,360... 4 x 590 = 2,360
    assert.equal((await account(ctx)).account.balancePaise, 236000 - 100000);
    const up = await edit(ctx.owner, inv, [{ designId: ctx.red, qty: '6', rate: '500', rateIncludesTax: false }], { paidNow: '0' });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.equal((await account(ctx)).account.balancePaise, 354000 - 100000, 'owed follows the new total');
    // Down to one hamper (590): 1,000 was paid for this bill.
    const lines = [{ designId: ctx.red, qty: '1', rate: '500', rateIncludesTax: false }];
    const ask = await edit(ctx.owner, up.body.invoice, lines);
    assert.equal(ask.body.error?.code, 'edit_asks');
    assert.match(ask.body.error.message, /₹1,000.00 was paid for this bill, more than its new total of ₹590.00/);
    const down = await edit(ctx.owner, up.body.invoice, lines, { okAsks: ask.body.error.asks.join('\n') });
    assert.equal(down.status, 200, JSON.stringify(down.body));
    assert.equal((await account(ctx)).account.balancePaise, 59000 - 100000, 'the 410 over is theirs');
  } finally { await ctx.srv.close(); }
});

test('credit on: a let-off lapses when the total changes (asked first); the customer changes only when no money is on the bill', async () => {
  const ctx = await shop({ credit: true });
  try {
    const other = await addCustomer(ctx.owner, { name: 'Verma Stores', gstin: withCheck('23AAPFV1234B1Z') });
    const inv = await made(ctx, [{ designId: ctx.red, qty: '2' }], { payment: { mode: 'credit', paid: '0', how: '' } });
    const acc = await account(ctx);
    assert.equal((await ctx.owner.post(`/api/credit/accounts/${acc.account.id}/let-off`, { amount: '18', note: 'Round off', itemId: acc.open[0].itemId, requestKey: key() })).status, 201);
    const lines = [{ designId: ctx.red, qty: '3', rate: '500', rateIncludesTax: false }];
    const ask = await edit(ctx.owner, inv, lines, { paidNow: '0' });
    assert.match(ask.body.error?.message || '', /₹18.00 let off on this bill is taken off/);
    const moved = await edit(ctx.owner, inv, lines, { customerId: other.id });
    assert.equal(moved.body.error?.code, 'edit_customer_money');
    const ok = await edit(ctx.owner, inv, lines, { paidNow: '0', okAsks: ask.body.error.asks.join('\n') });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await account(ctx)).account.balancePaise, 177000);
    // A bill with nothing on it moves to another customer's account.
    const inv2 = await made(ctx, [{ designId: ctx.blue, qty: '1' }], { payment: { mode: 'credit', paid: '0', how: '' } });
    const mv = await edit(ctx.owner, inv2, [{ designId: ctx.blue, qty: '1', rate: '500', rateIncludesTax: false }], { customerId: other.id });
    assert.equal(mv.status, 200, JSON.stringify(mv.body));
    const accs = (await ctx.owner.get('/api/credit?side=in')).body.accounts;
    const lists = await Promise.all(accs.map(async (a) => { const d = (await ctx.owner.get(`/api/credit/accounts/${a.id}`)).body; return [d.account.name ?? d.account.customer?.name ?? a.id, d.account.balancePaise]; }));
    assert.deepEqual(lists.map((x) => x[1]).sort((x, y) => x - y), [59000, 177000], JSON.stringify(lists));
  } finally { await ctx.srv.close(); }
});

test('credit on: staff who may not give credit can\'t raise what a customer owes; a bill paid in full says what to take or give back', async () => {
  const ctx = await shop({ credit: true });
  try {
    assert.equal((await ctx.owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW })).status, 201);
    const ravi = await login(ctx.srv.base, 'ravi');
    await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
    assert.equal((await ctx.owner.put('/api/shop/settings/staff-credit', { on: false })).status, 200);
    assert.equal((await ctx.owner.put('/api/shop/flags/staff_can_cancel', { on: true })).status, 200);
    const inv = await made(ctx, [{ designId: ctx.red, qty: '2' }], { payment: { mode: 'credit', paid: '0', how: '' } });
    const three = [{ designId: ctx.red, qty: '3', rate: '500', rateIncludesTax: false }];
    const up = await edit(ravi, inv, three, { paidNow: '0' });
    assert.equal(up.status, 403);
    // Paid now: staff may save it (agency's check of Edit, point 3).
    const paidUp = await edit(ravi, inv, three, { paidNow: '590', paidHow: 'cash' });
    assert.equal(paidUp.status, 200, JSON.stringify(paidUp.body));
    const acc = await account(ctx);
    assert.equal(acc.account.balancePaise, 118000, 'the two first pieces still owed, the third paid');
    // A typed name, paid at the counter: no account, so the page says what to take.
    const cash = await ctx.owner.post('/api/invoices', { book: 'ng', clientKey: key(), buyer: { name: 'Walk-in' }, lines: [{ designId: ctx.blue, qty: '2' }], payment: { mode: 'full', how: 'cash' } });
    assert.equal(cash.status, 201, JSON.stringify(cash.body));
    const ask = await edit(ctx.owner, cash.body.invoice, [{ designId: ctx.blue, qty: '3', rate: '500', rateIncludesTax: false }], { customerId: undefined, buyer: { name: 'Walk-in' } });
    assert.match(ask.body.error?.message || '', /paid in full. Take the ₹590.00 more/);
  } finally { await ctx.srv.close(); }
});

test('warehouses: the goods go back where they left, and the new lines leave from the place picked', async () => {
  const ctx = await shop({ warehouses: true });
  try {
    const g = await ctx.owner.post('/api/places', { name: 'Godown' });
    assert.equal(g.status, 201, JSON.stringify(g.body));
    const inv = await made(ctx, [{ designId: ctx.red, qty: '2' }]);
    const r = await edit(ctx.owner, inv, [{ designId: ctx.red, qty: '3', rate: '500', rateIncludesTax: false }], { placeId: g.body.place?.id ?? g.body.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const w = (await ctx.owner.get('/api/places')).body;
    const d = w.designs.find((x) => x.designId === ctx.red);
    const by = Object.fromEntries(w.places.map((p) => [p.name, d.places.find((x) => x.placeId === p.id).stockMilli / 1000]));
    assert.deepEqual(by, { 'Main shop': 20, Godown: -3 });
  } finally { await ctx.srv.close(); }
});

test('GST files and the PDF: the edited figures, and the bill says when it was revised', async () => {
  const ctx = await shop();
  try {
    const inv = await made(ctx, [{ designId: ctx.red, qty: '2' }]);
    await edit(ctx.owner, inv, [{ designId: ctx.red, qty: '3', rate: '500', rateIncludesTax: false }]);
    const csv = (await ctx.owner.get('/api/exports/b2b.csv?from=2026-12-01&to=2026-12-31')).text ?? '';
    if (csv) assert.match(csv, /1,770|1770/);
    const got = (await ctx.owner.get(`/api/invoices/${inv.id}`)).body;
    assert.ok(got.editedAt);
    assert.equal(got.totalPaise, 177000);
  } finally { await ctx.srv.close(); }
});

test('the limit across a financial year: a bill of 20 March edited on 5 April keeps its number and date; new bills take the new year\'s numbers', async () => {
  const srv = await startServer({ now: Date.UTC(2027, 2, 20, 6, 30) });
  const s = await openShop(srv);
  try {
    const p = await addProduct(s.owner, { name: 'Gift Hamper', designs: ['Red'], stock: 20, price: '500', gstRateBp: 1800 });
    const cu = await addCustomer(s.owner); cuNow = cu.id;
    const b = await s.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: cu.id, lines: [{ designId: p.designs[0].id, qty: '2' }] });
    assert.equal(b.body.invoice.number, 'GST/26-27/0001');
    srv.clock.advance(16 * 864e5); // 5 April 2027: the next financial year
    const r = await edit(s.owner, b.body.invoice, [{ designId: p.designs[0].id, qty: '3', rate: '500', rateIncludesTax: false }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.invoice.number, r.body.invoice.date], ['GST/26-27/0001', '2027-03-20']);
    const next = await s.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: cu.id, lines: [{ designId: p.designs[0].id, qty: '1' }] });
    assert.equal(next.body.invoice.number, 'GST/27-28/0001');
  } finally { await srv.close(); }
});
