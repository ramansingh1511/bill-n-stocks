// Editing a saved bill on the page (BILL-EDIT.md). Made-up names and figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from './ui-harness.js';
import { NEW_PW, addCustomer, addProduct, key, openShop, startServer } from './helpers.js';

async function shop({ credit = false } = {}) {
  const srv = await startServer();
  const s = await openShop(srv);
  if (credit) assert.equal((await s.admin.put(`/api/admin/shops/${s.shop.code}/features/credit`, { on: true })).status, 200);
  const p = await addProduct(s.owner, { name: 'Gift Hamper', designs: ['Red'], stock: 20, price: '500', gstRateBp: 1800 });
  const m = await addProduct(s.owner, { name: 'Flour Mill Demo', designs: [''], stock: 3, trackSerials: true, price: '9000', gstRateBp: 1800 });
  const cu = await addCustomer(s.owner);
  return { srv, ...s, p, m, cu };
}
async function signIn(page) { await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today'); }
const stockOf = async (ctx, id) => (await ctx.owner.get(`/api/products/${id}`)).body.stockMilli / 1000;

test('Edit bill: the saved bill opens in the bill screen, a quantity is raised, and the bill keeps its number, says it was changed and when, with the stock following', async () => {
  const ctx = await shop();
  let page;
  try {
    const b = await ctx.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines: [{ designId: ctx.p.designs[0].id, qty: '2' }] });
    const inv = b.body.invoice;
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#bill/${inv.id}`);
    await page.click('Edit bill');
    await page.waitText(`Edit bill ${inv.number}`);
    await page.waitText('Sharma Traders');
    await page.waitText('₹1,180.00');
    assert.equal(page.value('Line 1 quantity'), '2');
    assert.equal(page.value('Bill number'), inv.number);
    assert.equal(page.text().includes('Paid in full'), false, 'no payment question');
    await page.fill('Line 1 quantity', '3');
    await page.waitText('₹1,770.00');
    await page.click('Save changes');
    await page.waitText('Write why this bill is changed.');
    await page.fill('Why is it changed?', 'Customer added one');
    await page.click('Save changes');
    await page.waitText(`✓ Bill ${inv.number} changed`);
    await page.waitText('Changed once');
    await page.waitText('Revised on 25-Dec-26');
    assert.equal(await stockOf(ctx, ctx.p.id), 17);
    const now = (await ctx.owner.get(`/api/invoices/${inv.id}`)).body;
    assert.deepEqual([now.number, now.totalPaise, now.version], [inv.number, 177000, 2]);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('Edit bill with serial numbers: the pieces on the bill show ticked and stay; one more can be ticked', async () => {
  const ctx = await shop();
  let page;
  try {
    const units = (await ctx.owner.get(`/api/products/${ctx.m.id}/units`)).body.units;
    const b = await ctx.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines: [{ designId: ctx.m.designs[0].id, unitIds: [units[0].id] }] });
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#edit-bill/${b.body.invoice.id}`);
    await page.waitText(units[0].serial);
    const box = (serial) => [...page.doc.querySelectorAll('.pieces label')].find((l) => l.textContent.includes(serial))?.querySelector('input');
    await page.waitFor(() => box(units[1].serial), 'the other pieces');
    assert.equal(box(units[0].serial).checked, true, 'the piece on the bill is ticked');
    box(units[1].serial).dispatchEvent(new page.w.MouseEvent('click', { bubbles: true }));
    await page.fill('Why is it changed?', 'One more mill');
    await page.click('Save changes');
    await page.waitText(' changed', 8000); await page.waitText('Changed once');
    const now = (await ctx.owner.get(`/api/invoices/${b.body.invoice.id}`)).body;
    assert.deepEqual(now.items.flatMap((it) => it.serials.map((x) => x.serial)).sort(), [units[0].serial, units[1].serial].sort());
    assert.equal(await stockOf(ctx, ctx.m.id), 1);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('Edit bill with credit: what changes on the account is asked before saving; Go back leaves the bill as it was', async () => {
  const ctx = await shop({ credit: true });
  let page;
  try {
    const b = await ctx.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines: [{ designId: ctx.p.designs[0].id, qty: '4' }], payment: { mode: 'credit', paid: '1000', how: 'cash' } });
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#edit-bill/${b.body.invoice.id}`);
    await page.waitText(`Edit bill ${b.body.invoice.number}`);
    await page.waitText('₹2,360.00');
    await page.fill('Line 1 quantity', '1');
    await page.waitText('₹590.00');
    await page.fill('Why is it changed?', 'Returned three');
    await page.click('Save changes');
    await page.waitFor(() => page.dialogText()?.includes('₹1,000.00 was paid for this bill, more than its new total of ₹590.00'), 'asked');
    await page.answer('Go back to the bill');
    await page.sleep(200);
    assert.equal((await ctx.owner.get(`/api/invoices/${b.body.invoice.id}`)).body.version, 1, 'nothing saved');
    await page.click('Save changes');
    await page.waitFor(() => page.dialogText()?.includes('more than its new total'), 'asked again');
    await page.answer('Save the change');
    await page.waitText(' changed', 8000); await page.waitText('Changed once');
    assert.equal((await ctx.owner.get(`/api/invoices/${b.body.invoice.id}`)).body.totalPaise, 59000);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('Edit bill on a bill of an earlier month, within 30 days: it opens, warns about a filed GSTR-1, and saves', async () => {
  const ctx = await shop();
  let page;
  try {
    const b = await ctx.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines: [{ designId: ctx.p.designs[0].id, qty: '2' }] });
    ctx.srv.clock.advance(8 * 864e5); // 2 Jan
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#bill/${b.body.invoice.id}`);
    await page.click('Edit bill');
    await page.waitText(`Edit bill ${b.body.invoice.number}`);
    await page.waitText('If that month\'s GSTR-1 is already filed, changing the bill here doesn\'t change the return');
    await page.waitText('₹1,180.00');
    await page.fill('Line 1 quantity', '3');
    await page.fill('Why is it changed?', 'One more');
    await page.click('Save changes');
    await page.waitText('Changed once');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('Edit bill more than 30 days after the bill\'s date: not offered, and the page says why with the last day', async () => {
  const ctx = await shop();
  let page;
  try {
    const b = await ctx.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines: [{ designId: ctx.p.designs[0].id, qty: '2' }] });
    ctx.srv.clock.advance(31 * 864e5); // 25 Jan
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#bill/${b.body.invoice.id}`);
    await page.click('Edit bill');
    await page.waitText('This bill is more than 30 days old (the last day to change it was 24-Jan-27)');
    assert.equal(page.w.location.hash, `#bill/${b.body.invoice.id}`);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('Edit bill, the answer lost after Save: the page stays locked and says so; Save changes again sends the same change, saved once', async () => {
  const ctx = await shop();
  let page;
  try {
    const b = await ctx.owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines: [{ designId: ctx.p.designs[0].id, qty: '2' }] });
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#edit-bill/${b.body.invoice.id}`);
    await page.waitText('₹1,180.00');
    await page.fill('Line 1 quantity', '5');
    await page.fill('Why is it changed?', 'Three more');
    // The change reaches the server, but its answer is lost on the way back.
    const f = globalThis.fetch; let lose = true;
    const w = async (u, o = {}) => { const r = await f(u, o); if (lose && /\/edit$/.test(String(u)) && o.method === 'POST') { lose = false; throw new TypeError('Failed to fetch'); } return r; };
    globalThis.fetch = w; page.w.fetch = w;
    await page.click('Save changes');
    await page.waitText('The change may already be saved. Press Save changes again');
    assert.ok(page.doc.querySelector('fieldset.bill-form').disabled, 'locked');
    await page.click('Save changes again');
    await page.waitText('Changed once');
    assert.equal(await stockOf(ctx, ctx.p.id), 15, 'three more, once');
    assert.equal((await ctx.owner.get(`/api/invoices/${b.body.invoice.id}/revisions`)).body.revisions.length, 1);
  } finally { page?.close(); await ctx.srv.close(); }
});
