// The four high faults from the full test run of 862223f.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDiscount } from '../shared/gst.js';
import { NEW_PW, addCustomer, addProduct, key, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';

const stockOf = async (c, id) => (await c.get(`/api/products/${id}`)).body.stockMilli / 1000;

test('fault 1 and 2: Add stock and Correct stock sent twice (double press, retry, two at once) are saved once', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { designs: [], stock: 0 });
    const body = { requestKey: key(), supplier: 'Maker Ltd', lines: [{ designId: p.designs[0].id, qty: '10' }] };
    const [a, b] = await Promise.all([owner.post('/api/stock/receipts', body), owner.post('/api/stock/receipts', body)]);
    assert.deepEqual([a.status, b.status], [201, 201]);
    const again = await owner.post('/api/stock/receipts', body);
    assert.equal(again.body.replayed, true);
    assert.equal(await stockOf(owner, p.id), 10);
    const hist = (await owner.get(`/api/products/${p.id}/history`)).body.movements.filter((m) => m.kind === 'purchase');
    assert.equal(hist.length, 1, 'the delivery shows once');

    const fix = { requestKey: key(), designId: p.designs[0].id, kind: 'correction', qty: '-2', reason: 'Recount' };
    await Promise.all([owner.post('/api/stock/adjustments', fix), owner.post('/api/stock/adjustments', fix)]);
    await owner.post('/api/stock/adjustments', fix);
    assert.equal(await stockOf(owner, p.id), 8);
    // A new key is a new delivery; a key reused for another kind of save is refused.
    await owner.post('/api/stock/receipts', { ...body, requestKey: key() });
    assert.equal(await stockOf(owner, p.id), 18);
    assert.equal((await owner.post('/api/stock/adjustments', { ...fix, requestKey: body.requestKey })).status, 400);
  } finally { await srv.close(); }
});

test('fault 1 and 2 on screen: a double click on Save stock or Save correction saves once', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { name: 'Plain Item', designs: [], stock: 0 });
    page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
    await page.waitText('Today');
    const dbl = async (label) => {
      const b = [...page.doc.querySelectorAll('button')].find((x) => x.textContent.trim() === label);
      b.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); b.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true }));
      await page.sleep(20);
    };
    await page.go(`#stock?do=add&product=${p.id}`);
    await page.waitText('Add stock received');
    await page.fill('Line 1 quantity', '10');
    await dbl('Save stock');
    await page.waitText('Saved. Added');
    assert.equal(await stockOf(owner, p.id), 10);
    await page.go(`#stock?do=fix&product=${p.id}`);
    await page.waitText('Save correction');
    await page.waitText('In stock now: 10');
    await page.fill('How many are there now?', '8');
    await page.waitText('10 to 8 (-2)');
    await page.fill('Reason', 'Recount');
    await dbl('Save correction');
    await page.waitText('Saved: Plain Item went from 10 to 8 (-2).');
    assert.equal(await stockOf(owner, p.id), 8);
  } finally { page?.close(); await srv.close(); }
});

test('fault 3: every list gets its phone layout, also when the page first opened on Loading or Sign in', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { designs: [], stock: 3 });
    await addCustomer(owner, { book: 'ng', name: 'Anil', gstin: '' });
    await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: p.designs[0].id, qty: '1' }] });
    page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
    await page.waitText('Today');
    const stacked = async (hash, text) => {
      if (page.w.location.hash !== hash) await page.go(hash);
      await page.waitText(text);
      await page.waitFor(() => { const t = page.doc.querySelector('main table:not(.lines)'); return t && t.classList.contains('stack') && t.querySelector('tbody td[data-label]'); }, `${hash} list as cards`);
    };
    await stacked('#dashboard', 'Recent bills');
    await page.go('#bills'); await page.waitText('Customers without GSTIN');
    await page.click('Customers without GSTIN');
    await stacked('#bills', 'NG/');
    await page.go('#customers'); await page.waitText('Without GSTIN · 1');
    await page.click('Without GSTIN · 1');
    await stacked('#customers', 'Anil');
    await stacked('#stock', 'one stock for every bill');
    await stacked('#products', 'Atta Chakki');
    await stacked(`#product/${p.id}`, 'Stock after');
    const label = page.doc.querySelector('main table.stack tbody td').getAttribute('data-label');
    assert.ok(label, 'each cell carries its column name');
  } finally { page?.close(); await srv.close(); }
});

test('fault 4: every discount from 0.01% to 100% with up to 2 decimals is taken exactly; 1.1% on ₹1,000 + 18% is ₹1,167.00', async () => {
  for (let bp = 0; bp <= 10000; bp += 1) {
    const text = (bp / 100).toString();
    assert.equal(parseDiscount(text), bp, text);
  }
  for (const bad of ['100.01', '-1', 'abc', '1.234', '1e2', '101']) assert.equal(parseDiscount(bad), null, bad);
  assert.equal(parseDiscount('2.5%'), 250);
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { designs: [], stock: 10, price: '1000' });
    for (const [d, total] of [['1.1', 116700], ['2.2', 115404], ['4.35', 112867]]) {
      const r = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: p.designs[0].id, qty: '1', discountPct: d }] });
      assert.equal(r.status, 201, `${d}: ${JSON.stringify(r.body)}`);
      if (d === '1.1') assert.equal(r.body.invoice.totalPaise, total);
    }
    const bad = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: p.designs[0].id, qty: '1', discountPct: '150' }] });
    assert.equal(bad.status, 400); assert.match(bad.body.error.message, /percent from 0 to 100/);
  } finally { await srv.close(); }
});
