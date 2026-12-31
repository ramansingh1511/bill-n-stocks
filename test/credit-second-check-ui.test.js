// Credit: the agency's second check of credit 87c3df4 ("Credit fixes check.md"), points 1 to 7, and a page test for
// fault 9 of the first check. Each page test here fails without its fix. Made-up names and figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openPage } from './ui-harness.js';
import { GOOD_PW, NEW_PW, addCustomer, addProduct, key, login, openShop, startServer } from './helpers.js';

async function shop() {
  const srv = await startServer();
  const s = await openShop(srv);
  assert.equal((await s.admin.put(`/api/admin/shops/${s.shop.code}/features/credit`, { on: true })).status, 200);
  const p = await addProduct(s.owner, { name: 'Gift Hamper', designs: ['Red'], stock: 500, price: '500', gstRateBp: 0 });
  const cu = await addCustomer(s.owner);
  return { srv, ...s, p, cu };
}
const bill = (c, ctx, payment, qty = '10') => c.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: ctx.cu.id, lines: [{ designId: ctx.p.designs[0].id, qty }], payment });
async function signIn(page, user = 'owner1') { await page.waitText('Sign in'); await page.fill('Username', user); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today'); }
function loseAnswer(page, match) {
  const f = globalThis.fetch; let armed = true;
  const lossy = async (u, o = {}) => { const r = await f(u, o); if (armed && (o.method || 'GET') !== 'GET' && match.test(String(u))) { armed = false; throw new TypeError('Failed to fetch'); } return r; };
  globalThis.fetch = lossy; page.w.fetch = lossy;
}
const click = (page, el) => el.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true }));
const corrects = (page) => [...page.doc.querySelectorAll('button')].filter((b) => b.textContent === 'Correct');

test('point 1: Correct on one line, then on another without going back: the form is the second line\'s', async () => {
  const ctx = await shop();
  let page;
  try {
    assert.equal((await bill(ctx.owner, ctx, { mode: 'credit', paid: '0', how: '' }, '20')).status, 201);
    const a = (await ctx.owner.get('/api/credit?side=in')).body.accounts[0].id;
    for (const amount of ['5000', '700']) assert.equal((await ctx.owner.post(`/api/credit/accounts/${a}/payments`, { amount, how: 'cash', requestKey: key() })).status, 201);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#credit-account/${a}`);
    await page.waitText('History');
    click(page, corrects(page)[0]); // the newest line: 700
    await page.waitText('Correct: Payment ₹700.00');
    click(page, corrects(page)[1]); // then 5,000, without Back
    await page.waitText('Correct: Payment ₹5,000.00');
    assert.equal(page.value('Right amount (₹)'), '5000', 'the box shows the line in the heading');
  } finally { page?.close(); await ctx.srv.close(); }
});

/** Stock from a file: rows pasted and checked, the supplier bill typed. */
async function fileWith(page, rows, supplier) {
  await page.go('#stock-file');
  await page.click('Paste rows');
  await page.fill('Rows, with the headings first', rows);
  await page.click('Check rows');
  await page.waitText("The supplier's bill");
  await page.fill('Supplier', supplier); await page.blur('Supplier');
}

test('point 2: Stock from a file forgets the last file\'s supplier bill total when another file is chosen', async () => {
  const ctx = await shop();
  let page;
  try {
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await fileWith(page, 'Product,Design,Qty\nGift Hamper,Red,2\n', 'Alpha Mills');
    await page.fill("Supplier bill's total (₹), with GST (optional)", '9000');
    await page.click('Paid in full');
    await page.click('Choose another file');
    await page.answer('Choose another file');
    await page.sleep(100);
    if (!page.doc.getElementById('paste-rows')) await page.click('Paste rows');
    await page.fill('Rows, with the headings first', 'Product,Design,Qty\nGift Hamper,Red,5\n');
    await page.click('Check rows');
    await page.waitText("The supplier's bill");
    assert.equal(page.value("Supplier bill's total (₹), with GST (optional)"), '', 'the new file starts empty');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 3: Stock from a file reads the server\'s question: the figure of money already with the supplier', async () => {
  const ctx = await shop();
  let page;
  try {
    const sup = (await ctx.owner.post('/api/credit/accounts', { supplier: 'Alpha Mills' })).body.id;
    assert.equal((await ctx.owner.post(`/api/credit/accounts/${sup}/payments`, { amount: '5000', how: 'bank', requestKey: key(), okExtra: 500000 })).status, 201);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await fileWith(page, 'Product,Design,Qty\nGift Hamper,Red,2\n', 'Alpha Mills');
    await page.fill("Supplier bill's total (₹), with GST (optional)", '5000');
    await page.click('Paid in full');
    for (let i = 0; i < 20 && !page.dialogText(); i += 1) { await page.click('Save stock'); await page.sleep(300); } // after the check of the typed supplier
    await page.waitFor(() => page.dialogText()?.includes('₹5,000.00 of yours is already with this supplier'), 'the real figure', 4000).catch((e) => { throw new Error(`${e.message} END: ${page.text().slice(-700)}`); });
    await page.answer('Back');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 4: Add a bill typed again after its total was taken off: asked about the money already on this bill, not the old balance', async () => {
  const ctx = await shop();
  let page;
  try {
    assert.equal((await ctx.owner.post('/api/credit/supplier-bills', { supplier: 'Alpha Mills', billNo: 'V-1', billDate: '2026-12-20', total: '9000', mode: 'credit', paid: '0', how: '', requestKey: key() })).status, 201);
    const sup = (await ctx.owner.get('/api/credit?side=out')).body.accounts[0].id;
    const d = (await ctx.owner.get(`/api/credit/accounts/${sup}`)).body;
    assert.equal((await ctx.owner.post(`/api/credit/accounts/${sup}/payments`, { amount: '4000', how: 'bank', itemId: d.open[0].itemId, requestKey: key() })).status, 201);
    const billLine = (await ctx.owner.get(`/api/credit/accounts/${sup}`)).body.history.find((h) => h.kind === 'supplier_bill').id;
    assert.equal((await ctx.owner.post(`/api/credit/entries/${billLine}/correct`, { reason: 'Wrong total', with: null, moneyToo: false, requestKey: key() })).status, 200);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go('#credit?side=out');
    await page.click('Add a bill');
    await page.fill('Supplier', 'Alpha Mills');
    await page.fill('Bill number (optional)', 'V-1');
    await page.fill('Bill date', '2026-12-20');
    await page.fill('Total with GST (₹)', '9000');
    await page.click('Some on credit');
    await page.fill('Paid now (₹)', '4000');
    await page.click('Save bill');
    await page.waitFor(() => /already recorded as paid for this bill\. Type only what was paid besides it/.test(page.dialogText() || ''), 'the bill\'s words');
    assert.equal(/old balance/i.test(page.dialogText()), false);
    await page.answer('Back');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 5: a cancel whose answer was lost tells what was saved: paid through Add payment and kept', async () => {
  const ctx = await shop();
  let page;
  try {
    const b = await bill(ctx.owner, ctx, { mode: 'credit', paid: '0', how: '' });
    const a = (await ctx.owner.get('/api/credit?side=in')).body.accounts[0].id;
    assert.equal((await ctx.owner.post(`/api/credit/accounts/${a}/payments`, { amount: '5000', how: 'cash', requestKey: key() })).status, 201);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#bill/${b.body.invoice.id}`);
    await page.click('Cancel bill');
    await page.waitText('What happens to it?');
    [...page.doc.querySelectorAll('input[name="cm"]')].find((x) => x.parentElement.textContent.includes('Keep it for them')).click();
    await page.fill('Why is it cancelled?', 'Wrong customer');
    loseAnswer(page, /\/cancel$/);
    await page.click('Cancel this bill');
    await page.sleep(200);
    await page.click('Cancel this bill');
    await page.waitText('₹5,000 was kept for them. Don\'t hand money over unless you record it under Give money back.');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 6: Add an old balance after a lost answer: told it is already saved, never asked in a circle', async () => {
  const ctx = await shop();
  let page;
  try {
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go('#credit?side=out');
    await page.click('Add an old balance');
    await page.fill('Supplier', 'Alpha Mills');
    await page.fill('What you owed them (₹)', '8000');
    await page.fill('Day', '2026-12-01');
    loseAnswer(page, /\/opening$/);
    await page.click('Save old balance');
    await page.waitText('Old balance'); // the account opens with the form filled in
    await page.click('Save');
    await page.waitText('The old balance is already saved: ₹8,000.00. To change it, press Correct on that line.');
    assert.equal(page.dialogText() || '', '', 'no question');
    assert.equal((await ctx.owner.get('/api/credit?side=out')).body.totals.owedPaise, 800000);
  } finally { page?.close(); await ctx.srv.close(); }
});

test('point 7: on a phone any open form, Correct and those under More too, comes above the history', async () => {
  const ctx = await shop();
  let page;
  try {
    const css = readFileSync(new URL('../client/src/styles.css', import.meta.url), 'utf8');
    assert.match(css, /@media screen and \(max-width: 860px\) \{[^}]*\.credit-grid \{ grid-template-columns: minmax\(0, 1fr\); \}\s*\.credit-grid\.pay-first > form \{ order: -1; \}/);
    assert.equal((await bill(ctx.owner, ctx, { mode: 'credit', paid: '0', how: '' })).status, 201);
    const a = (await ctx.owner.get('/api/credit?side=in')).body.accounts[0].id;
    assert.equal((await ctx.owner.post(`/api/credit/accounts/${a}/payments`, { amount: '100', how: 'cash', requestKey: key() })).status, 201);
    page = await openPage(ctx.srv.base);
    await signIn(page);
    await page.go(`#credit-account/${a}`);
    await page.waitText('History');
    const grid = () => page.doc.querySelector('.credit-grid');
    assert.equal(grid().classList.contains('pay-first'), false, 'nothing open: history first');
    await page.select('More', 'Let off');
    await page.waitFor(() => grid().classList.contains('pay-first'), 'a form under More');
    await page.select('More', 'More');
    await page.waitFor(() => !grid().classList.contains('pay-first'), 'closed');
    click(page, corrects(page)[0]);
    await page.waitFor(() => grid().classList.contains('pay-first') && grid().querySelector(':scope > form h2')?.textContent.startsWith('Correct'), 'Correct');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('fault 9 on the page: staff who may only cancel see no money card, and the Cancel box still shows what was paid', async () => {
  const ctx = await shop();
  let page;
  try {
    assert.equal((await ctx.owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW })).status, 201);
    const r = await login(ctx.srv.base, 'ravi'); await r.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
    assert.equal((await ctx.owner.put('/api/shop/settings/staff-credit', { on: false })).status, 200);
    assert.equal((await ctx.owner.put('/api/shop/flags/staff_can_cancel', { on: true })).status, 200);
    const b = await bill(ctx.owner, ctx, { mode: 'credit', paid: '1000', how: 'cash' });
    page = await openPage(ctx.srv.base);
    await signIn(page, 'ravi');
    await page.go(`#bill/${b.body.invoice.id}`);
    await page.waitText('Cancel bill');
    await page.sleep(300);
    assert.equal(page.doc.querySelector('.bill-money'), null, 'no money card');
    assert.equal(/Paid in full|still owed/.test(page.text()), false);
    await page.click('Cancel bill');
    await page.waitText('₹1,000 was paid on this bill. What happens to it?');
  } finally { page?.close(); await ctx.srv.close(); }
});
