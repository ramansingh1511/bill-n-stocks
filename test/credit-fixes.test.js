// Credit: the agency's code check of c3a8e63, list A (12 money faults). Server side here; the pages in
// credit-fixes-ui.test.js. Made-up names and figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOD_PW, NEW_PW, addCustomer, addProduct, key, login, openShop, startServer } from './helpers.js';

async function shop() {
  const srv = await startServer();
  const s = await openShop(srv);
  assert.equal((await s.admin.put(`/api/admin/shops/${s.shop.code}/features/credit`, { on: true })).status, 200);
  const p = await addProduct(s.owner, { name: 'Gift Hamper', designs: ['Red'], stock: 500, price: '500', gstRateBp: 0 });
  const cu = await addCustomer(s.owner);
  return { srv, ...s, p, cu };
}
const bill = (c, ctx, payment, qty = '6') => c.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines: [{ designId: ctx.p.designs[0].id, qty }], payment });
async function staff(ctx, { credit = true, cancel = false } = {}) {
  assert.equal((await ctx.owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW })).status, 201);
  const c = await login(ctx.srv.base, 'ravi');
  await c.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
  if (!credit) assert.equal((await ctx.owner.put('/api/shop/settings/staff-credit', { on: false })).status, 200);
  if (cancel) assert.equal((await ctx.owner.put('/api/shop/flags/staff_can_cancel', { on: true })).status, 200);
  return c;
}

test('fix 6: two devices at the same moment never count one 3,000 twice, nor one supplier bill twice', async () => {
  const ctx = await shop();
  try {
    const ravi = await staff(ctx, { credit: false });
    // 3,000 kept for the customer after a cancel; staff who may not give credit make two bills of 3,000 at once on it.
    const paid = await bill(ctx.owner, ctx, { mode: 'full', how: 'cash' });
    assert.equal((await ctx.owner.post(`/api/invoices/${paid.body.invoice.id}/cancel`, { reason: 'Wrong', answer: 'keep', seenPaid: 300000 })).status, 200);
    const both = await Promise.all([1, 2].map(() => bill(ravi, ctx, { mode: 'credit', paid: '0', how: '' })));
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 400], JSON.stringify(both.map((r) => r.body.error?.code)));
    assert.equal(both.find((r) => r.status === 400).body.error.code, 'credit_owner_only');
    const acc = (await ctx.owner.get('/api/credit?side=in')).body;
    assert.equal(acc.totals.owedPaise, 0, 'no credit that nobody allowed');
    // One supplier bill of 5,000 without a number, saved on two devices at once, the supplier new: 5,000 owed, not 10,000.
    const two = await Promise.all([1, 2].map(() => ctx.owner.post('/api/stock/receipts', { requestKey: key(), supplier: 'Sample Mills Ltd.', lines: [{ designId: ctx.p.designs[0].id, qty: '1' }], money: { total: '5000', mode: 'credit', paid: '0', how: '' } })));
    assert.equal(two.filter((r) => r.status === 201 || r.status === 200).length, 1, JSON.stringify(two.map((r) => [r.status, r.body.error?.code])));
    assert.ok(['looks_repeated', 'account_changed'].includes(two.find((r) => r.status >= 400).body.error.code));
    assert.equal((await ctx.owner.get('/api/credit?side=out')).body.totals.owedPaise, 500000);
  } finally { await ctx.srv.close(); }
});

test('fix 9: staff who may only cancel get no owed figure, so no "Paid in full" on a credit bill', async () => {
  const ctx = await shop();
  try {
    const ravi = await staff(ctx, { credit: false, cancel: true });
    const b = await bill(ctx.owner, ctx, { mode: 'credit', paid: '1000', how: 'cash' });
    const m = (await ravi.get(`/api/invoices/${b.body.invoice.id}/money`)).body;
    assert.equal('owedPaise' in m, false);
    assert.equal(m.cancelMoney.paidPaise, 100000, 'the Cancel box still shows what was paid');
  } finally { await ctx.srv.close(); }
});

test('fix 11 and 12: no set off on a customer who is not a supplier; amounts sent as bare numbers are refused', async () => {
  const ctx = await shop();
  try {
    assert.equal((await bill(ctx.owner, ctx, { mode: 'credit', paid: '0', how: '' })).status, 201);
    const lst = (await ctx.owner.get('/api/credit?side=in')).body; const a = lst.accounts?.[0]?.id; assert.ok(a, JSON.stringify(lst).slice(0, 300));
    const r = await ctx.owner.post(`/api/credit/accounts/${a}/settle`, { amount: '100', note: 'x', how: 'cash', requestKey: key() });
    assert.equal(r.status, 400);
    for (const amount of [1000, 100000]) assert.equal((await ctx.owner.post(`/api/credit/accounts/${a}/payments`, { amount, how: 'cash', requestKey: key() })).status, 400, String(amount));
    assert.equal((await ctx.owner.post(`/api/credit/accounts/${a}/payments`, { amount: '1000', how: 'cash', requestKey: key() })).status, 201);
    // The Cancel box's "Given back now" (paise, checked by the cancel itself) still works.
    const p = await bill(ctx.owner, ctx, { mode: 'full', how: 'cash' }, '3');
    assert.equal(p.status, 201, JSON.stringify(p.body));
    assert.equal((await ctx.owner.post(`/api/invoices/${p.body.invoice.id}/cancel`, { reason: 'Wrong', answer: 'back', givenBack: 150000, seenPaid: 150000 })).status, 200);
  } finally { await ctx.srv.close(); }
});

test('fix 6, made to happen: another device adds a line between the read and the save; the save reads again and asks', async () => {
  const ctx = await shop();
  try {
    const ravi = await staff(ctx, { credit: false });
    const paid = await bill(ctx.owner, ctx, { mode: 'full', how: 'cash' });
    assert.equal((await ctx.owner.post(`/api/invoices/${paid.body.invoice.id}/cancel`, { reason: 'Wrong', answer: 'keep', seenPaid: 300000 })).status, 200);
    // The shop's database as the server uses it: right after the staff bill reads the account's last line, the owner's
    // other device saves a bill of 3,000 on credit that uses the same kept money.
    const sdb = await ctx.srv.pool.get(Number((await ctx.srv.db.get('SELECT id FROM shops')).id));
    const batch = sdb.batch.bind(sdb); let once = true;
    sdb.batch = async (st, ...a) => {
      if (once && st.some((x) => /'since'/.test(Array.isArray(x) ? x[0] : x?.sql || ''))) {
        once = false; const o = await bill(ctx.owner, ctx, { mode: 'credit', paid: '0', how: '' }); assert.equal(o.status, 201, JSON.stringify(o.body));
      }
      return batch(st, ...a);
    };
    const r = await bill(ravi, ctx, { mode: 'credit', paid: '0', how: '' });
    sdb.batch = batch;
    assert.equal(once, false, 'the other device saved in between');
    assert.equal(r.status, 400, 'read again: the 3,000 is used, so staff may not give it');
    assert.equal(r.body.error.code, 'credit_owner_only');
    assert.equal((await ctx.owner.get('/api/credit?side=in')).body.totals.owedPaise, 0);
  } finally { await ctx.srv.close(); }
});

test('fix 6 for a supplier: one bill of 5,000 saved on another device in between is not counted twice', async () => {
  const ctx = await shop();
  try {
    const sdb = await ctx.srv.pool.get(Number((await ctx.srv.db.get('SELECT id FROM shops')).id));
    const save = () => ctx.owner.post('/api/stock/receipts', { requestKey: key(), supplier: 'Sample Mills Ltd.', lines: [{ designId: ctx.p.designs[0].id, qty: '1' }], money: { total: '5000', mode: 'credit', paid: '0', how: '' } });
    // The supplier known, owing 100.
    assert.equal((await ctx.owner.post('/api/stock/receipts', { requestKey: key(), supplier: 'Sample Mills Ltd.', billNo: 'OLD-1', billDate: '2026-12-01', lines: [{ designId: ctx.p.designs[0].id, qty: '1' }], money: { total: '100', mode: 'credit', paid: '0', how: '' } })).status, 201);
    const batch = sdb.batch.bind(sdb); let once = true;
    sdb.batch = async (st, ...a) => {
      if (once && st.some((x) => /'since'/.test(Array.isArray(x) ? x[0] : x?.sql || ''))) { once = false; const o = await save(); assert.equal(o.status, 201, JSON.stringify(o.body)); }
      return batch(st, ...a);
    };
    const r = await save();
    sdb.batch = batch;
    assert.equal(once, false);
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'account_changed');
    assert.equal((await ctx.owner.get('/api/credit?side=out')).body.totals.owedPaise, 510000, '5,100, not 10,100');
    // Saved again, it reads again and is asked whether it is the same bill.
    assert.equal((await save()).body.error?.code, 'looks_repeated');
  } finally { await ctx.srv.close(); }
});

test('C: stock from a file carries the supplier bill\'s money too, with the same questions as Add stock', async () => {
  const ctx = await shop();
  try {
    const { readRows, rowsKey } = await import('../shared/importCsv.js');
    const file = async (qty) => { const r = readRows(`Product,Design,Qty\r\nGift Hamper,Red,${qty}\r\n`); return { rows: r.rows, rowsKey: await rowsKey(r.rows) }; };
    const send = async (f, bill, money) => {
      const body = { ...f, bill, choices: [], newProducts: [], switchOn: [], seen: [], pricesIncludeTax: false };
      const ck = await ctx.owner.post('/api/stock/imports/check', body);
      assert.equal(ck.status, 200, JSON.stringify(ck.body));
      return ctx.owner.post('/api/stock/imports', { ...body, proof: ck.body.proof, requestKey: key(), money });
    };
    const r1 = await send(await file(2), { supplier: 'Sample Mills Ltd.', billNo: 'F-1', billDate: '2026-12-20' }, { total: '1000', mode: 'credit', paid: '0', how: '' });
    assert.ok([200, 201].includes(r1.status), JSON.stringify(r1.body));
    assert.equal((await ctx.owner.get('/api/credit?side=out')).body.totals.owedPaise, 100000);
    // 5,000 paid ahead, then a file bill of 5,000 paid in full: asked, as on Add stock.
    const sup = (await ctx.owner.get('/api/credit?side=out')).body.accounts[0].id;
    assert.equal((await ctx.owner.post(`/api/credit/accounts/${sup}/payments`, { amount: '6000', how: 'bank', requestKey: key(), okExtra: 500000 })).status, 201);
    ctx.srv.clock.advance(864e5);
    const r2 = await send(await file(3), { supplier: 'Sample Mills Ltd.', billNo: 'F-2', billDate: '2026-12-25' }, { total: '5000', mode: 'full', paid: '', how: 'bank' });
    assert.equal(r2.body.error?.code, 'has_extra', JSON.stringify(r2.body));
  } finally { await ctx.srv.close(); }
});
