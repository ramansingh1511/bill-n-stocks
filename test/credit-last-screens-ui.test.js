// Credit: the last parts of CREDIT.md section 8 built after the agency's second check. Made-up names and figures only.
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
  const cu2 = (await s.owner.patch(`/api/customers/${cu.id}`, { ...cu, phone: '98765 44444', city: 'Gwalior' })).body;
  return { srv, ...s, p, cu: cu2 };
}
async function signIn(page) { await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today'); }

test('New bill: the search shows mobile and city beside the name; the phone bar shows what goes on credit', async () => {
  const ctx = await shop();
  let page;
  try {
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go('#new?book=gst');
    await page.fill('Customer with GSTIN', ctx.cu.name.slice(0, 5));
    const b = await page.waitFor(() => [...page.doc.querySelectorAll('.pick-list button')].find((x) => x.textContent.startsWith(ctx.cu.name)), 'the list');
    assert.match(b.textContent, /98765 44444 · Gwalior/);
    b.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true }));
    await page.select('Line 1 product', 'Gift Hamper');
    await page.fill('Line 1 quantity', '4');
    await page.click('Some on credit');
    await page.fill('Paid now (₹)', '500');
    await page.waitFor(() => page.doc.querySelector('.phone-bar')?.textContent.includes('₹1,500.00 on credit'), 'the phone bar');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('Add stock: "No, the same bill" saves the stock as another part of the bill already here, its total counted once', async () => {
  const ctx = await shop();
  let page;
  try {
    assert.equal((await ctx.owner.post('/api/stock/receipts', { requestKey: key(), supplier: 'Alpha Mills', billNo: 'SM/101/26-27', billDate: '2026-12-20', lines: [{ designId: ctx.p.designs[0].id, qty: '1' }], money: { total: '2000', mode: 'credit', paid: '0', how: '' } })).status, 201);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go('#stock');
    await page.click('Add stock');
    await page.fill('Supplier (optional)', 'Alpha Mills');
    await page.fill("Supplier's bill no. (optional)", '101');
    await page.fill('Bill date (optional)', '2026-12-20');
    await page.fill("Supplier bill's total (₹), with GST (optional)", '2000');
    await page.click('Some on credit');
    await page.fill('Paid now (₹)', '0');
    await page.fill('Line 1 quantity', '2');
    await page.click('Save stock');
    await page.waitFor(() => page.dialogText()?.includes('SM/101/26-27'), 'asked, naming the other bill');
    await page.answer('No, the same bill');
    await page.click('Yes, another part'); // the stock's own question: the same bill, saved before
    await page.waitText('Saved.');
    assert.equal((await ctx.owner.get('/api/credit?side=out')).body.totals.owedPaise, 200000, 'counted once');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('a bill recorded afterwards on the wrong account: the owner takes it off, asked first, and its payment shows as not recorded', async () => {
  const ctx = await shop();
  let page;
  try {
    const b = await ctx.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines: [{ designId: ctx.p.designs[0].id, qty: '4' }] }); // saved by an older page: not recorded
    assert.equal((await ctx.owner.post(`/api/invoices/${b.body.invoice.id}/money`, { paid: '0', how: '', requestKey: key() })).status, 200, 'recorded afterwards');
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#bill/${b.body.invoice.id}`);
    await page.waitText('Take it off the account');
    await page.click('Take it off the account');
    await page.waitFor(() => page.dialogText()?.includes('The bill stays as it is.'), 'asked');
    await page.fill('Reason', 'Paid at the counter');
    await page.answer('Take it off');
    await page.waitText('Taken off the account. Its payment shows as not recorded.');
    assert.equal((await ctx.owner.get('/api/credit?side=in')).body.totals.owedPaise, 0);
  } finally { page?.close(); await ctx.srv.close(); }
});
