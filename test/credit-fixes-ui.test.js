// Credit: the agency's code check of c3a8e63, list A, on the pages (fixes 1, 3, 7, 8 and 10). Server side in
// credit-fixes.test.js. Made-up names and figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from './ui-harness.js';
import { NEW_PW, addCustomer, addProduct, key, openShop, startServer } from './helpers.js';

async function shop() {
  const srv = await startServer();
  const s = await openShop(srv);
  assert.equal((await s.admin.put(`/api/admin/shops/${s.shop.code}/features/credit`, { on: true })).status, 200);
  const p = await addProduct(s.owner, { name: 'Gift Hamper', designs: ['Red'], stock: 500, price: '500', gstRateBp: 0 });
  const cu = await addCustomer(s.owner);
  return { srv, ...s, p, cu };
}
const bill = (c, ctx, payment, qty = '40') => c.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines: [{ designId: ctx.p.designs[0].id, qty }], payment });
async function signIn(page) { await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today'); }
/** The next request that matches is carried out, and its answer lost on the way back. */
function loseAnswer(page, match) {
  const f = globalThis.fetch; let armed = true;
  const lossy = async (u, o = {}) => { const r = await f(u, o); if (armed && (o.method || 'GET') !== 'GET' && match.test(String(u))) { armed = false; throw new TypeError('Failed to fetch'); } return r; };
  globalThis.fetch = lossy; page.w.fetch = lossy;
}

/** Taps the customer in New bill's search list (with credit on, the mobile and city follow the name). */
async function pickCustomer(page, cu) {
  const b = await page.waitFor(() => [...page.doc.querySelectorAll('.pick-list button')].find((x) => x.textContent.startsWith(`${cu.name} · ${cu.gstin}`)), 'the customer');
  b.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(20);
}

test('fix 1: after a lost answer the form is emptied, so the changed amount is not saved as a second payment', async () => {
  const ctx = await shop();
  let page;
  try {
    assert.equal((await bill(ctx.owner, ctx, { mode: 'credit', paid: '0', how: '' })).status, 201, 'owes 20,000');
    const a = (await ctx.owner.get('/api/credit?side=in')).body.accounts[0].id;
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#credit-account/${a}`);
    await page.waitText('Add payment');
    await page.fill('Amount (₹)', '5000');
    await page.fill('Day', '2026-12-25');
    loseAnswer(page, /\/payments$/);
    await page.click('Save');
    await page.sleep(200);
    await page.fill('Amount (₹)', '5500');
    await page.click('Save');
    await page.waitText('₹5,000.00 was saved before the internet dropped. To change it, press Correct on that line.');
    assert.equal(page.value('Amount (₹)'), '', 'the form is empty');
    await page.click('Save');
    await page.sleep(200);
    const d = (await ctx.owner.get(`/api/credit/accounts/${a}`)).body;
    assert.deepEqual(d.history.filter((h) => h.kind === 'payment').map((h) => h.amountPaise), [-500000], 'one payment of 5,000');
    assert.equal(d.account.balancePaise, 1500000);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('fix 3: Add stock offers "It\'s the money already with them": owed 0, one payment in the history', async () => {
  const ctx = await shop();
  let page;
  try {
    const sup = (await ctx.owner.post('/api/credit/accounts', { supplier: 'Sample Mills Ltd.' })).body.id;
    assert.equal((await ctx.owner.post(`/api/credit/accounts/${sup}/payments`, { amount: '5000', how: 'bank', requestKey: key(), okExtra: 500000 })).status, 201, '5,000 in advance');
    ctx.srv.clock.advance(864e5);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go('#stock');
    await page.click('Add stock');
    await page.fill('Supplier (optional)', 'Sample Mills Ltd.');
    await page.fill("Supplier's bill no. (optional)", 'SM-7');
    await page.fill('Bill date (optional)', '2026-12-26');
    await page.fill("Supplier bill's total (₹), with GST (optional)", '5000');
    await page.click('Paid in full');
    await page.fill('Line 1 quantity', '1');
    await page.click('Save stock');
    await page.waitFor(() => page.dialogText()?.includes('already with this supplier'), 'asked');
    await page.answer("It's the money already with them");
    await page.waitText('Saved.');
    const d = (await ctx.owner.get(`/api/credit/accounts/${sup}`)).body;
    assert.equal(d.account.balancePaise, 0, 'owed 0');
    assert.equal(d.history.filter((h) => h.kind === 'payment').length, 1, 'one payment');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('fix 7: a cancel whose answer was lost says what was saved, never "cancelled" alone', async () => {
  const ctx = await shop();
  let page;
  try {
    const b = await bill(ctx.owner, ctx, { mode: 'full', how: 'cash' }, '30');
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#bill/${b.body.invoice.id}`);
    await page.click('Cancel bill');
    await page.waitText('What happens to it?');
    page.doc.querySelectorAll('input[name="cm"]')[1].click(); // Keep it for them
    await page.fill('Why is it cancelled?', 'Wrong customer');
    loseAnswer(page, /\/cancel$/);
    await page.click('Cancel this bill');
    await page.sleep(200);
    page.doc.querySelectorAll('input[name="cm"]')[0].click(); // then "Given back now"
    await page.click('Cancel this bill');
    await page.waitText('₹15,000 was kept for them. Don\'t hand money over unless you record it under Give money back.');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('fix 10: clearing the list of bills without a payment asks first; Back leaves it', async () => {
  const ctx = await shop();
  let page;
  try {
    for (let i = 0; i < 2; i += 1) assert.equal((await bill(ctx.owner, ctx, undefined, '1')).status, 201);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go('#credit-not-recorded');
    await page.waitText('Start this list again from today');
    await page.click('Start this list again from today');
    await page.waitFor(() => page.dialogText()?.includes('2 bills have no payment recorded. Clear them from this list?'), 'asked');
    await page.answer('Back');
    await page.sleep(100);
    assert.equal((await ctx.owner.get('/api/credit/not-recorded')).body.notRecorded.length, 2, 'the list stands');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('the two missing screens: To pay, Add a bill (no stock); Add an old balance for a supplier with no bill yet', async () => {
  const ctx = await shop();
  let page;
  try {
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go('#credit?side=out');
    await page.waitText('Add an old balance');
    await page.click('Add an old balance');
    await page.fill('Supplier', 'Sample Mills Ltd.');
    await page.fill('What you owed them (₹)', '12000');
    await page.fill('Day', '2026-12-01');
    await page.click('Save old balance');
    await page.waitText('Still owed');
    await page.waitText('₹12,000.00');
    await page.go('#credit?side=out');
    await page.click('Add a bill');
    await page.fill('Supplier', 'Sample Mills Ltd.');
    await page.fill('Bill number (optional)', 'TR-9');
    await page.fill('Bill date', '2026-12-20');
    await page.fill('Total with GST (₹)', '800');
    await page.click('Some on credit');
    await page.fill('Paid now (₹)', '0');
    await page.click('Save bill');
    await page.waitText('₹12,800.00');
    const out = (await ctx.owner.get('/api/credit?side=out')).body;
    assert.equal(out.totals.owedPaise, 1280000);
    assert.equal((await ctx.owner.get('/api/stock/receipts')).body?.receipts?.length ?? 0, 0, 'no stock added');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('fix 8 and Correct: taking an old balance off asks about money added for it later; Back changes nothing; Correct changes the day too', async () => {
  const ctx = await shop();
  let page;
  try {
    const sup = (await ctx.owner.post('/api/credit/accounts', { supplier: 'Sample Mills Ltd.' })).body.id;
    assert.equal((await ctx.owner.post(`/api/credit/accounts/${sup}/opening`, { amount: '5000', day: '2026-12-01', requestKey: key() })).status, 201);
    const item = (await ctx.owner.get(`/api/credit/accounts/${sup}`)).body.open[0].itemId;
    ctx.srv.clock.advance(864e5);
    assert.equal((await ctx.owner.post(`/api/credit/accounts/${sup}/payments`, { amount: '2000', how: 'bank', itemId: item, requestKey: key() })).status, 201);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#credit-account/${sup}`);
    await page.waitText('History');
    const corrects = () => [...page.doc.querySelectorAll('button')].filter((b) => b.textContent === 'Correct');
    // The old balance is the oldest line: the last Correct button.
    corrects().at(-1).dispatchEvent(new page.w.MouseEvent('click', { bubbles: true }));
    await page.waitText('Correct: Old balance');
    await page.fill('Right amount (₹)', '0');
    await page.fill('Why is it corrected?', 'Typed twice');
    await page.click('Correct it');
    await page.waitFor(() => page.dialogText()?.includes('was added for this later. Take it off too, or leave it on this account?'), 'asked');
    await page.answer('Back');
    await page.sleep(200);
    assert.equal((await ctx.owner.get(`/api/credit/accounts/${sup}`)).body.account.balancePaise, 300000, 'Back: nothing changed');
    // The payment's day corrected: the right line has the new day.
    await page.click('Back');
    corrects()[0].dispatchEvent(new page.w.MouseEvent('click', { bubbles: true }));
    await page.waitText('Correct: Payment');
    await page.fill('Day', '2026-12-24');
    await page.fill('Why is it corrected?', 'Wrong day');
    await page.click('Correct it');
    await page.waitText('Corrected.');
    const d = (await ctx.owner.get(`/api/credit/accounts/${sup}`)).body;
    assert.equal(d.history.find((h) => h.kind === 'payment' && !h.undone).day, '2026-12-24');
    assert.equal(d.account.balancePaise, 300000);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('fix 2: Add stock forgets a "Yes, new money" when the supplier changes; the next supplier\'s own question comes', async () => {
  const ctx = await shop();
  let page;
  try {
    const money5 = async (name, extra) => {
      const id = (await ctx.owner.post('/api/credit/accounts', { supplier: name })).body.id;
      assert.equal((await ctx.owner.post(`/api/credit/accounts/${id}/opening`, { amount: '1000', day: '2026-12-24', requestKey: key() })).status, 201);
      assert.equal((await ctx.owner.post(`/api/credit/accounts/${id}/payments`, { amount: String(1000 + extra), how: 'bank', requestKey: key(), okExtra: extra * 100 })).status, 201);
      return id;
    };
    await money5('Alpha Mills', 5000);
    const beta = await money5('Beta Mills', 3000);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go('#stock');
    await page.click('Add stock');
    await page.fill('Supplier (optional)', 'Alpha Mills');
    await page.fill("Supplier's bill no. (optional)", 'A-1');
    await page.fill('Bill date (optional)', '2026-12-20');
    await page.fill("Supplier bill's total (₹), with GST (optional)", '3000');
    await page.click('Paid in full');
    await page.fill('Line 1 quantity', '1');
    await page.click('Save stock');
    await page.waitFor(() => page.dialogText()?.includes('already with this supplier'), 'Alpha asked');
    await page.answer("It's new money");
    await page.waitFor(() => page.dialogText()?.includes('The old balance'), 'then the old balance');
    await page.answer('Cancel'); // not saved
    await page.sleep(100);
    await page.fill('Supplier (optional)', 'Beta Mills');
    await page.fill("Supplier's bill no. (optional)", 'B-1');
    await page.fill('Bill date (optional)', '2026-12-25');
    await page.click('Save stock');
    await page.waitFor(() => page.dialogText()?.includes('already with this supplier'), 'Beta\'s own question');
    await page.answer('Back');
    await page.sleep(100);
    assert.equal((await ctx.owner.get(`/api/credit/accounts/${beta}`)).body.account.balancePaise, -300000, 'nothing saved for Beta');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('fix 4: New bill forgets "It\'s new money" when the total changes, and asks again', async () => {
  const ctx = await shop();
  let page;
  try {
    assert.equal((await ctx.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines: [{ designId: ctx.p.designs[0].id, qty: '2' }], payment: { mode: 'credit', paid: '0', how: '' } })).status, 201);
    const a = (await ctx.owner.get('/api/credit?side=in')).body.accounts[0].id;
    assert.equal((await ctx.owner.post(`/api/credit/accounts/${a}/payments`, { amount: '6000', how: 'cash', requestKey: key(), okExtra: 500000 })).status, 201, '5,000 of theirs is here');
    ctx.srv.clock.advance(2 * 864e5);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go('#new?book=gst');
    await page.fill('Customer with GSTIN', ctx.cu.name.slice(0, 5));
    await pickCustomer(page, ctx.cu);
    await page.select('Line 1 product', 'Gift Hamper');
    await page.fill('Line 1 quantity', '2');
    await page.click('Paid in full');
    await page.click('Save bill');
    await page.waitText('of theirs is already with you');
    await page.click("It's new money");
    await page.fill('Line 1 quantity', '3');
    await page.click('Save bill');
    await page.sleep(400);
    await page.waitText('of theirs is already with you');
    const n = (await ctx.owner.get('/api/invoices?book=gst&from=2026-12-01&to=2026-12-31')).body.invoices.length;
    assert.equal(n, 1, 'not saved without being asked again');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('fix 5: after "Save without recording the payment", picking Some on credit again records the bill on the account', async () => {
  const ctx = await shop();
  let page;
  try {
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go('#new?book=gst');
    await page.fill('Customer with GSTIN', ctx.cu.name.slice(0, 5));
    await pickCustomer(page, ctx.cu);
    await page.select('Line 1 product', 'Gift Hamper');
    await page.fill('Line 1 quantity', '2');
    await page.click('Some on credit');
    await page.fill('Paid now (₹)', '0');
    const off = (on) => { const f = globalThis.fetch; globalThis.fetch = globalThis.__realFetch; return ctx.admin.put(`/api/admin/shops/${ctx.shop.code}/features/credit`, { on }).finally(() => { globalThis.fetch = f; }); };
    assert.equal((await off(false)).status, 200);
    await page.click('Save bill');
    await page.waitText('Save without recording the payment');
    await page.click('Save without recording the payment');
    assert.equal((await off(true)).status, 200);
    await page.click('Paid in full');
    await page.click('Some on credit');
    await page.fill('Paid now (₹)', '0');
    await page.click('Save bill');
    await page.waitFor(async () => true, 'a moment');
    for (let i = 0; i < 30; i += 1) { if ((await ctx.owner.get('/api/invoices?book=gst&from=2026-12-01&to=2026-12-31')).body.invoices?.length) break; await page.sleep(100); }
    const list = (await ctx.owner.get('/api/credit?side=in')).body;
    assert.equal(list.totals.owedPaise, 100000, 'the account got the bill');
  } finally { page?.close(); await ctx.srv.close(); }
});
