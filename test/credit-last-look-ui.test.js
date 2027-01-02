// Credit: the agency's last look before live (1 Jan 2027), points 1 to 3. Each page test fails without its fix.
// Made-up names and figures only.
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
async function signIn(page) { await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today'); }
const stockIn = (ctx, more) => ctx.owner.post('/api/stock/receipts', { requestKey: key(), supplier: 'Alpha Mills', lines: [{ designId: ctx.p.designs[0].id, qty: '1' }], ...more });
const supplierAccount = async (ctx) => (await ctx.owner.get(`/api/credit/accounts/${(await ctx.owner.get('/api/credit?side=out')).body.accounts[0].id}`)).body;
/** The supplier check answers slowly: a Save pressed meanwhile goes before it (slow internet). */
function slowCheck(page) {
  const f = globalThis.fetch; let slow = false;
  const w = async (u, o = {}) => { if (slow && /supplier-bills\/check/.test(String(u))) await new Promise((r) => setTimeout(r, 4000)); return f(u, o); };
  globalThis.fetch = w; page.w.fetch = w;
  return { on: () => { slow = true; } };
}

test('point 1, Add stock: "No, the same bill" with money typed says the payment wasn\'t recorded', async () => {
  const ctx = await shop();
  let page;
  try {
    assert.equal((await stockIn(ctx, { billNo: 'SM/101/26-27', billDate: '2026-12-20', money: { total: '5000', mode: 'credit', paid: '0', how: '' } })).status, 201);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go('#stock');
    await page.click('Add stock');
    await page.fill('Supplier (optional)', 'Alpha Mills');
    await page.fill("Supplier's bill no. (optional)", '101');
    await page.fill('Bill date (optional)', '2026-12-20');
    await page.fill("Supplier bill's total (₹), with GST (optional)", '5000');
    await page.click('Paid in full');
    await page.fill('Line 1 quantity', '1');
    await page.click('Save stock');
    await page.waitFor(() => page.dialogText()?.includes('SM/101/26-27'), 'asked');
    await page.answer('No, the same bill');
    await page.click('Yes, another part');
    await page.waitText("The stock is saved, but ₹5,000.00 paid wasn't recorded: press Add payment on this supplier under Credit.");
    assert.equal((await supplierAccount(ctx)).account.balancePaise, 500000, 'still owed: nothing counted as paid');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 1, Add stock on slow internet: the number changed from a known bill to a new one, Save before the check answers: the new bill\'s money is recorded', async () => {
  const ctx = await shop();
  let page;
  try {
    assert.equal((await stockIn(ctx, { billNo: 'K-1', billDate: '2026-12-20', money: { total: '2000', mode: 'credit', paid: '0', how: '' } })).status, 201);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    const net = slowCheck(page);
    await page.go('#stock');
    await page.click('Add stock');
    await page.fill('Supplier (optional)', 'Alpha Mills');
    await page.fill('Bill date (optional)', '2026-12-20');
    await page.fill("Supplier bill's total (₹), with GST (optional)", '7000');
    await page.click('Paid in full');
    await page.fill('Line 1 quantity', '1');
    await page.fill("Supplier's bill no. (optional)", 'K-1');
    await page.waitText('is already recorded, so it isn\'t asked again');
    net.on();
    await page.fill("Supplier's bill no. (optional)", 'N-2');
    await page.click('Save stock');
    await page.waitText('Saved.', 8000);
    const d = await supplierAccount(ctx);
    assert.ok(d.history.some((h) => h.kind === 'supplier_bill' && h.amountPaise === 700000), 'the new bill is recorded');
    assert.equal(d.account.balancePaise, 200000, 'and paid in full');
  } finally { page?.close(); await ctx.srv.close(); }
});

/** Stock from a file: rows pasted and checked, the supplier bill typed. */
async function fileWith(page, supplier, billNo) {
  await page.go('#stock-file');
  await page.click('Paste rows');
  await page.fill('Rows, with the headings first', 'Product,Design,Qty\nGift Hamper,Red,2\n');
  await page.click('Check rows');
  await page.waitText("The supplier's bill");
  await page.fill('Supplier', supplier); await page.blur('Supplier');
  await page.fill('Bill no.', billNo); await page.blur('Bill no.');
  await page.fill('Bill date', '2026-12-20');
}

test('point 1, Stock from a file: a bill already recorded hides the money boxes', async () => {
  const ctx = await shop();
  let page;
  try {
    assert.equal((await stockIn(ctx, { billNo: 'K-1', billDate: '2026-12-20', money: { total: '2000', mode: 'credit', paid: '0', how: '' } })).status, 201);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await fileWith(page, 'Alpha Mills', 'K-1');
    await page.waitText('is already recorded, so it isn\'t asked again');
    assert.equal(Boolean(page.doc.querySelector('[aria-label="Supplier bill\'s total (₹), with GST (optional)"]')), false, 'no box to type money that would be left out');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 1, Stock from a file on slow internet: the number changed to a new bill before the check answers: its money is sent', async () => {
  const ctx = await shop();
  let page;
  try {
    assert.equal((await stockIn(ctx, { billNo: 'K-1', billDate: '2026-12-20', money: { total: '2000', mode: 'credit', paid: '0', how: '' } })).status, 201);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    const net = slowCheck(page);
    await fileWith(page, 'Alpha Mills', 'N-0');
    await page.fill("Supplier bill's total (₹), with GST (optional)", '7000');
    await page.click('Paid in full');
    await page.fill('Bill no.', 'K-1'); await page.blur('Bill no.');
    await page.waitText('is already recorded, so it isn\'t asked again');
    net.on();
    await page.fill('Bill no.', 'N-2'); await page.blur('Bill no.');
    for (let i = 0; i < 30 && !/#stock$/.test(page.w.location.hash); i += 1) { await page.click('Save stock'); await page.sleep(400); }
    const d = await supplierAccount(ctx);
    assert.ok(d.history.some((h) => h.kind === 'supplier_bill' && h.amountPaise === 700000), 'the new bill\'s 7,000 is recorded');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 2: a bill taken off its account while the Cancel box is open: the box closes, and the server refuses "Given back" on it', async () => {
  const ctx = await shop();
  let page;
  try {
    const b = await ctx.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines: [{ designId: ctx.p.designs[0].id, qty: '6' }] });
    assert.equal((await ctx.owner.post(`/api/invoices/${b.body.invoice.id}/money`, { paid: '0', how: '', requestKey: key() })).status, 200, 'recorded afterwards');
    const a = (await ctx.owner.get('/api/credit?side=in')).body.accounts[0].id;
    const item = (await ctx.owner.get(`/api/credit/accounts/${a}`)).body.open[0].itemId;
    assert.equal((await ctx.owner.post(`/api/credit/accounts/${a}/payments`, { amount: '3000', how: 'cash', itemId: item, requestKey: key() })).status, 201);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#bill/${b.body.invoice.id}`);
    await page.click('Cancel bill');
    await page.waitText('₹3,000 was paid on this bill. What happens to it?');
    await page.click('Take it off the account');
    await page.fill('Reason', 'Wrong customer');
    await page.answer('Take it off');
    await page.waitFor(() => page.dialogText()?.includes('Take it off too, or leave it on this account?'), 'asked');
    await page.answer('Leave it on the account');
    await page.waitText('Taken off the account.');
    assert.equal(page.text().includes('What happens to it?'), false, 'the Cancel box closed');
    // Another device, with the box still open there: refused, with 0.
    const r = await ctx.owner.post(`/api/invoices/${b.body.invoice.id}/cancel`, { reason: 'Wrong', answer: 'back', givenBack: 300000, seenPaid: 300000 });
    assert.equal(r.status, 409);
    assert.deepEqual([r.body.error.code, r.body.error.paidPaise], ['give_back_changed', 0]);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 3: after correcting an older line, the history on the page is right at once', async () => {
  const ctx = await shop();
  let page;
  try {
    assert.equal((await ctx.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines: [{ designId: ctx.p.designs[0].id, qty: '200' }], payment: { mode: 'credit', paid: '0', how: '' } })).status, 201);
    const a = (await ctx.owner.get('/api/credit?side=in')).body.accounts[0].id;
    assert.equal((await ctx.owner.post(`/api/credit/accounts/${a}/payments`, { amount: '105', how: 'cash', requestKey: key() })).status, 201);
    for (let i = 0; i < 52; i += 1) assert.equal((await ctx.owner.post(`/api/credit/accounts/${a}/payments`, { amount: String(200 + i), how: 'cash', requestKey: key(), okRepeat: true })).status, 201);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#credit-account/${a}`);
    await page.waitText('Show more');
    await page.click('Show more');
    await page.waitText('₹105.00');
    const row105 = () => [...page.doc.querySelectorAll('tbody tr')].find((tr) => tr.textContent.includes('Payment') && tr.textContent.includes('₹105.00') && !tr.classList.contains('undone'));
    row105().querySelector('button').dispatchEvent(new page.w.MouseEvent('click', { bubbles: true }));
    await page.waitText('Correct: Payment ₹105.00');
    await page.fill('Right amount (₹)', '150');
    await page.fill('Why is it corrected?', 'Typed wrong');
    await page.click('Correct it');
    await page.waitText('Corrected.');
    await page.sleep(200);
    const rows = [...page.doc.querySelectorAll('tbody tr')].map((tr) => tr.textContent);
    const d = (await ctx.owner.get(`/api/credit/accounts/${a}`)).body;
    assert.equal(rows.filter((t) => t.includes('Payment')).length <= d.history.length, true);
    assert.equal(Boolean(row105()), false, 'the ₹105 line is not shown as a live line');
    await page.click('Show more');
    await page.waitText('₹150.00');
    assert.ok([...page.doc.querySelectorAll('tbody tr.undone')].some((tr) => tr.textContent.includes('Payment') && tr.textContent.includes('₹105.00')), 'read again: the ₹105 line crossed out');
  } finally { page?.close(); await ctx.srv.close(); }
});

// The agency's final check: money half typed, then a bill number that is already recorded. The boxes go, and Save must not ask about them.
const halfTyped = [
  ['nothing picked', async () => {}],
  ['Some on credit with Paid now empty', async (page) => { await page.click('Some on credit'); }],
  ['Some on credit with Paid now mistyped', async (page) => { await page.click('Some on credit'); await page.fill('Paid now (₹)', '5O0'); }],
];
for (const [what, finish] of halfTyped) {
  test(`final check, Add stock: total typed, ${what}, then a known bill number: the stock saves`, async () => {
    const ctx = await shop();
    let page;
    try {
      assert.equal((await stockIn(ctx, { billNo: 'K-1', billDate: '2026-12-20', money: { total: '2000', mode: 'credit', paid: '0', how: '' } })).status, 201);
      page = await openPage(ctx.srv.base);
      await signIn(page);
      await page.go('#stock');
      await page.click('Add stock');
      await page.fill('Supplier (optional)', 'Alpha Mills');
      await page.fill('Bill date (optional)', '2026-12-20');
      await page.fill("Supplier bill's total (₹), with GST (optional)", '7000');
      await finish(page);
      await page.fill('Line 1 quantity', '1');
      await page.fill("Supplier's bill no. (optional)", 'K-1');
      await page.waitText('is already recorded, so it isn\'t asked again');
      await page.click('Save stock');
      await page.waitText('Is this another part of that bill?');
      await page.click('Yes, another part');
      await page.waitText('Saved.');
      assert.equal(page.text().includes('paid in full, or is some on credit?'), false);
      const d = await supplierAccount(ctx);
      assert.equal(d.account.balancePaise, 200000, 'the known bill as it was: nothing added');
    } finally { page?.close(); await ctx.srv.close(); }
  });
  test(`final check, Stock from a file: total typed, ${what}, then a known bill number: the stock saves`, async () => {
    const ctx = await shop();
    let page;
    try {
      assert.equal((await stockIn(ctx, { billNo: 'K-1', billDate: '2026-12-20', money: { total: '2000', mode: 'credit', paid: '0', how: '' } })).status, 201);
      page = await openPage(ctx.srv.base);
      await signIn(page);
      await fileWith(page, 'Alpha Mills', 'N-0');
      await page.fill("Supplier bill's total (₹), with GST (optional)", '7000');
      await finish(page);
      await page.fill('Bill no.', 'K-1'); await page.blur('Bill no.');
      await page.waitText('is already recorded, so it isn\'t asked again');
      for (let i = 0; i < 10 && !/#stock$/.test(page.w.location.hash); i += 1) {
        const yes = [...page.doc.querySelectorAll('button')].find((b) => /Yes, another part|^Another part/.test(b.textContent));
        if (yes) yes.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true }));
        else await page.click('Save stock');
        await page.sleep(500);
      }
      assert.equal(page.w.location.hash, '#stock', `saved, back on Stock: ${page.text().slice(page.text().indexOf("The supplier's bill"), page.text().indexOf("The supplier's bill") + 900)}`);
      const d = await supplierAccount(ctx);
      assert.equal(d.account.balancePaise, 200000, 'the known bill as it was: nothing added');
    } finally { page?.close(); await ctx.srv.close(); }
  });
}
