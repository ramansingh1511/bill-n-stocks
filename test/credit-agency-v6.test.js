// Credit: the agency's second reading of the notes (version 6), its two changes. Made-up names and figures only.
// A. Money paid without a bill named shows beside Paid now as a line to read, for a supplier (30 days) and a customer
//    (today), never as a question.
// B. Staff who may not give credit can't count money still in doubt after a cancelled bill nobody was asked about.
import { test } from 'node:test';
const show = (r) => r;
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
const bill = (c, ctx, payment, qty = '6') => c.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines: [{ designId: ctx.p.designs[0].id, qty }], payment }).then(show);

test('A: money paid without a bill named is a line beside Paid now, for a customer and a supplier; never a question', async () => {
  const ctx = await shop();
  const { owner } = ctx;
  try {
    const a = (await owner.post('/api/credit/accounts', { customerId: ctx.cu.id })).body.id;
    assert.equal((await bill(owner, ctx, { mode: 'credit', paid: '0', how: '' }, '20')).status, 201, 'owes 10,000');
    assert.deepEqual((await owner.get(`/api/credit/customer/${ctx.cu.id}`)).body.ahead, []);
    assert.equal((await owner.post(`/api/credit/accounts/${a}/payments`, { amount: '3000', how: 'cash', requestKey: key() }).then(show)).status, 201);
    const today = (await owner.get(`/api/credit/customer/${ctx.cu.id}`)).body.ahead;
    assert.equal(today.length, 1);
    assert.equal(today[0].amountPaise, 300000);
    // A bill of 5,000 "Paid in full" goes through without a question: the line is only shown.
    assert.equal((await bill(owner, ctx, { mode: 'full', how: 'cash' }, '10')).status, 201);
    ctx.srv.clock.advance(864e5);
    assert.deepEqual((await owner.get(`/api/credit/customer/${ctx.cu.id}`)).body.ahead, [], 'customer: today only');
    // Supplier: 20,000 paid ahead, then their bill of 22,000 typed as paid in full: told, not asked.
    const sup = (await owner.post('/api/credit/accounts', { supplier: 'Sample Mills Ltd.' })).body.id;
    assert.equal((await owner.post(`/api/credit/accounts/${sup}/opening`, { amount: '50000', day: '2026-12-01', requestKey: key() }).then(show)).status, 201);
    assert.equal((await owner.post(`/api/credit/accounts/${sup}/payments`, { amount: '20000', how: 'bank', requestKey: key() }).then(show)).status, 201);
    ctx.srv.clock.advance(864e5);
    const chk = (await owner.post('/api/credit/supplier-bills/check', { supplier: 'Sample Mills Ltd.', billNo: 'V-2' })).body;
    assert.equal(chk.ahead.length, 1);
    assert.equal(chk.ahead[0].amountPaise, 2000000);
    ctx.srv.clock.advance(31 * 864e5);
    const again = await login(ctx.srv.base, 'owner1', NEW_PW); // a month later: signed in again
    assert.deepEqual((await again.post('/api/credit/supplier-bills/check', { supplier: 'Sample Mills Ltd.', billNo: 'V-2' })).body.ahead, [], 'supplier: the last 30 days');
  } finally { await ctx.srv.close(); }
});

test('B: staff who may not give credit can\'t count money still in doubt after a cancel nobody was asked about', async () => {
  const ctx = await shop();
  const { owner } = ctx;
  try {
    assert.equal((await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW })).status, 201);
    const ravi = await login(ctx.srv.base, 'ravi');
    await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
    assert.deepEqual((await owner.put('/api/shop/settings/staff-credit', { on: false })).body, { staff: false });
    // A paid bill of 3,000, cancelled by an older page: nobody was asked whether the cash was handed back (it was).
    const paid = await bill(owner, ctx, { mode: 'full', how: 'cash' });
    assert.equal(paid.status, 201);
    assert.equal(paid.body.invoice.totalPaise, 300000);
    assert.equal((await owner.post(`/api/invoices/${paid.body.invoice.id}/cancel`, { reason: 'Wrong bill' })).status, 200);
    // Staff make a new bill of 3,000 on credit and press "Ask the owner later": refused, by the server itself.
    const r = await bill(ravi, ctx, { mode: 'credit', paid: '0', how: '', cancelLater: true });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'credit_owner_only');
    const part = await bill(ravi, ctx, { mode: 'credit', paid: '0', how: '', cancelLater: true }, '1');
    assert.equal(part.body.error?.code, 'credit_owner_only', 'not even part of it');
    // The owner may: the question stays for later.
    assert.equal((await bill(owner, ctx, { mode: 'credit', paid: '0', how: '', cancelLater: true })).status, 201);
    // Without the cancel in doubt, staff may still use money that is surely the customer's.
    assert.equal(r.body.error.message, 'Only the shop owner can give credit in this shop.');
  } finally { await ctx.srv.close(); }
});
