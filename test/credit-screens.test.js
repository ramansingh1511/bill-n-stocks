// Credit's screens (CREDIT.md section 8), driven in a page: the administrator's switch, the owner's staff setting, the
// cancelled bills nobody was asked about, the line about money paid ahead (agency, second reading A), set off, and a
// counter bill that was really on credit. Made-up names and figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from './ui-harness.js';
import { NEW_PW, addCustomer, addProduct, key, login, openShop, startServer } from './helpers.js';

async function shop({ on = true } = {}) {
  const srv = await startServer();
  const s = await openShop(srv);
  if (on) assert.equal((await s.admin.put(`/api/admin/shops/${s.shop.code}/features/credit`, { on: true })).status, 200);
  const p = await addProduct(s.owner, { name: 'Gift Hamper', designs: ['Red'], stock: 500, price: '500', gstRateBp: 0 });
  const cu = await addCustomer(s.owner);
  return { srv, ...s, p, cu };
}
const bill = (c, ctx, payment, qty = '6', customerId = ctx.cu.id) => c.post('/api/invoices', { book: customerId ? 'gst' : 'ng', clientKey: key(), ...(customerId ? { customerId } : { buyer: { name: 'Cash customer', stateCode: '23' } }), lines: [{ designId: ctx.p.designs[0].id, qty }], payment });
/** A call by another user while a page is open (the page's fetch carries the page's own sign-in). */
const asIs = async (fn) => { const f = globalThis.fetch; globalThis.fetch = globalThis.__realFetch || f; try { return await fn(); } finally { globalThis.fetch = f; } };
async function signIn(page, username = 'owner1') {
  await page.waitText('Sign in'); await page.fill('Username', username); await page.fill('Password', NEW_PW); await page.click('Sign in');
}

/** Taps the customer in New bill's search list (with credit on, the mobile and city follow the name). */
async function pickCustomer(page, cu) {
  const b = await page.waitFor(() => [...page.doc.querySelectorAll('.pick-list button')].find((x) => x.textContent.startsWith(`${cu.name} · ${cu.gstin}`)), 'the customer');
  b.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(20);
}

test('the administrator switches credit on and off in the admin page, asked first, and sees counts only', async () => {
  const ctx = await shop({ on: false });
  let page;
  try {
    page = await openPage(ctx.srv.base);
    await signIn(page, 'admin');
    await page.click('Manage');
    await page.waitText('Switch on credit…');
    await page.click('Switch on credit…');
    await page.waitFor(() => page.dialogText()?.includes('Nothing about money is printed on a bill'), 'the question');
    await page.answer('Switch on');
    await page.waitText(`Credit is on for ${ctx.shop.name}.`);
    assert.deepEqual((await asIs(() => ctx.owner.get('/api/me'))).body.credit, { staff: true });
    assert.equal((await asIs(() => bill(ctx.owner, ctx, { mode: 'credit', paid: '0', how: '' }))).status, 201);
    await page.waitText('Switch off credit…');
    await page.waitFor(() => !page.doc.querySelector('button.danger')?.disabled, 'the counts');
    await page.click('Switch off credit…');
    await page.waitFor(() => page.dialogText()?.includes('1 customer has a balance. It stays saved, but nobody can see it.'), 'counts, no amounts');
    assert.equal(/₹/.test(page.dialogText()), false);
    await page.answer('Switch off');
    await page.waitText(`Credit is off for ${ctx.shop.name}.`);
    assert.equal('credit' in (await asIs(() => ctx.owner.get('/api/me'))).body, false);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('the owner\'s "Staff can use credit" shows only while credit is on, and changes /me', async () => {
  const ctx = await shop();
  let page;
  try {
    page = await openPage(ctx.srv.base);
    await signIn(page); await page.waitText('Today');
    await page.go('#settings');
    await page.waitText('Staff can use credit');
    page.doc.querySelector('[aria-label="Staff can use credit"]').dispatchEvent(new page.w.MouseEvent('click', { bubbles: true }));
    for (let i = 0; i < 50 && (await ctx.owner.get('/api/me')).body.credit.staff; i += 1) await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual((await ctx.owner.get('/api/me')).body.credit, { staff: false });
    const offr = await asIs(() => ctx.admin.put(`/api/admin/shops/${ctx.shop.code}/features/credit`, { on: false }));
    assert.equal(offr.status, 200, JSON.stringify(offr.body));
    page.close();
    page = await openPage(ctx.srv.base);
    await signIn(page); await page.waitText('Today');
    await page.go('#settings');
    await page.waitText('Switches');
    assert.equal(page.text().includes('Staff can use credit'), false, 'not shown while credit is off');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('a cancelled bill nobody was asked about is answered on the Credit page: Given back, with the amount', async () => {
  const ctx = await shop();
  let page;
  try {
    const paid = await bill(ctx.owner, ctx, { mode: 'full', how: 'cash' });
    assert.equal((await ctx.owner.post(`/api/invoices/${paid.body.invoice.id}/cancel`, { reason: 'Wrong bill' })).status, 200, 'an older page: no answer');
    page = await openPage(ctx.srv.base);
    await signIn(page); await page.waitText('Today');
    await page.go('#credit');
    await page.waitText('Cancelled bills: was the money given back?');
    await page.waitText(`₹3,000.00 was paid on ${paid.body.invoice.number}`);
    await page.click('Given back…');
    await page.fill('Given back (₹)', '3000');
    await page.click('Save');
    await page.waitFor(() => page.dialogText()?.includes('₹3000 was given back'), 'asked first');
    await page.answer('Save answer');
    await page.waitText(`Saved for ${paid.body.invoice.number}.`);
    await page.waitFor(() => !page.text().includes('Cancelled bills: was the money given back?'), 'the question gone');
    const a = (await ctx.owner.get('/api/credit?side=in')).body;
    assert.deepEqual(a.cancelled, []);
    // A new bill on credit is no longer asked about it.
    assert.equal((await bill(ctx.owner, ctx, { mode: 'credit', paid: '0', how: '' })).status, 201);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('agency A on the page: money paid today without a bill named is a line beside Paid now, not a question', async () => {
  const ctx = await shop();
  let page;
  try {
    const acc = (await ctx.owner.post('/api/credit/accounts', { customerId: ctx.cu.id })).body.id;
    assert.equal((await bill(ctx.owner, ctx, { mode: 'credit', paid: '0', how: '' }, '20')).status, 201);
    assert.equal((await ctx.owner.post(`/api/credit/accounts/${acc}/payments`, { amount: '3000', how: 'cash', requestKey: key() })).status, 201);
    page = await openPage(ctx.srv.base);
    await signIn(page); await page.waitText('Today');
    const me = (await ctx.owner.get('/api/me')).body;
    const k = `new-bill-${me.shop.id || me.shop.code}-${me.user.id}`;
    void k;
    await page.go('#new?book=gst');
    await page.fill('Customer with GSTIN', ctx.cu.name.slice(0, 5));
    await pickCustomer(page, ctx.cu);
    await page.waitText('already owes');
    await page.click('Paid in full');
    // "today" by the device's own clock; the test server's clock is 25 Dec.
    await page.waitFor(() => /₹3,000\.00 was paid (today|on 25 Dec)\. If it was for this bill, don't count it again\./.test(page.text()), 'the line');
    assert.equal(page.doc.querySelector('.paid-ahead button'), null, 'nothing to tap');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('set off: one person who buys and supplies, from their account page; and a counter bill that was really on credit', async () => {
  const ctx = await shop();
  let page;
  try {
    // The same name on both sides.
    const acc = (await ctx.owner.post('/api/credit/accounts', { customerId: ctx.cu.id })).body.id;
    assert.equal((await bill(ctx.owner, ctx, { mode: 'credit', paid: '0', how: '' }, '8')).status, 201, 'owes 4,000');
    const sup = (await ctx.owner.post('/api/credit/accounts', { supplier: ctx.cu.name })).body.id;
    const op = await ctx.owner.post(`/api/credit/accounts/${sup}/opening`, { amount: '6000', day: '2026-12-01', requestKey: key() });
    assert.equal(op.status, 201, JSON.stringify(op.body));
    const counter = await bill(ctx.owner, ctx, { mode: 'full', how: 'cash' }, '2', null);
    assert.equal(counter.status, 201, JSON.stringify(counter.body));
    page = await openPage(ctx.srv.base);
    await signIn(page); await page.waitText('Today');
    await page.go(`#credit-account/${acc}`);
    await page.waitText('Still owed');
    if (!page.text().includes('Set off against what you owe them')) { assert.fail(`no set off: ${page.text().slice(0, 600)}`); }
    await page.select('More', 'Set off against what you owe them');
    await page.waitText('Up to ₹4,000.00.');
    await page.fill('Amount (₹)', '4000');
    await page.fill('Day', '2026-12-25'); // the test clock's today
    await page.click('Set off');
    await page.waitText('Set off saved, on both accounts.');
    assert.equal((await ctx.owner.get(`/api/credit/accounts/${acc}`)).body.account.balancePaise, 0);
    assert.equal((await ctx.owner.get(`/api/credit/accounts/${sup}`)).body.account.balancePaise, 200000);
    // A bill paid at the counter that was really on credit.
    await page.go(`#bill/${counter.body.invoice.id}`);
    await page.waitText('This was on credit');
    await page.click('This was on credit');
    await page.fill('Who owes it?', ctx.cu.name.slice(0, 5));
    await page.waitText(ctx.cu.name);
    await page.click(ctx.cu.name);
    await page.click(`Save on ${ctx.cu.name}'s account`);
    await page.waitText('Saved on the customer\'s account.');
    assert.equal((await ctx.owner.get(`/api/credit/accounts/${acc}`)).body.account.balancePaise, 100000);
  } finally { page?.close(); await ctx.srv.close(); }
});
