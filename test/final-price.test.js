// Final price with GST inside (draft plan step 1, 27 Dec 2026): the split, the server, the screens and the paper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOD_PW, NEW_PW, addProduct, key, login, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';
import { GST_RATES_BP, computeInvoice, priceLine, printedRate, splitIncluded } from '../shared/gst.js';

test('F2: the split of a price with GST inside always adds up exactly, with equal halves, at every rate, both kinds of GST', () => {
  let n = 0;
  for (const mode of ['intra', 'inter']) {
    for (const bp of GST_RATES_BP) {
      for (let r = 1; r <= 100000; r += 1) {
        const s = splitIncluded(r * 100, bp, mode); n += 1;
        if (s.taxable + s.cgst + s.sgst + s.igst !== r * 100 || s.cgst !== s.sgst || s.taxable < 0) assert.fail(`${r} at ${bp} ${mode}: ${JSON.stringify(s)}`);
      }
    }
  }
  assert.equal(n, 2 * GST_RATES_BP.length * 100000);
  assert.deepEqual(splitIncluded(5000000, 1800, 'intra'), { taxable: 4237288, cgst: 381356, sgst: 381356, igst: 0 });
  assert.deepEqual(splitIncluded(5000000, 1800, 'inter'), { taxable: 4237288, cgst: 0, sgst: 0, igst: 762712 });
});

test('F2: random bills of up to 100 lines, with quantities, discounts and mixed rates: every line with GST inside adds up to its price, and the total is their sum rounded', () => {
  let seed = 7; const rnd = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
  for (let b = 0; b < 3000; b += 1) {
    const mode = rnd(2) ? 'intra' : 'inter';
    const lines = Array.from({ length: 1 + rnd(100) }, () => ({ qtyMilli: (1 + rnd(50)) * (rnd(4) ? 1000 : 250), ratePaise: 1 + rnd(10000000),
      discountBp: rnd(3) ? 0 : rnd(10001), gstRateBp: GST_RATES_BP[rnd(GST_RATES_BP.length)], rateIncludesTax: Boolean(rnd(2)) }));
    const s = computeInvoice(lines, mode);
    for (const l of s.lines) {
      if (l.rateIncludesTax) assert.equal(l.taxablePaise + l.cgstPaise + l.sgstPaise + l.igstPaise, l.grossPaise - l.discountPaise);
      assert.equal(l.cgstPaise, l.sgstPaise);
    }
    const exact = s.lines.reduce((t, l) => t + l.amountPaise, 0);
    assert.equal(s.totalPaise, Math.round(exact / 100) * 100);
  }
  // 50 equal lines of ₹1 with GST inside come to ₹50, not ₹51 (today's way could be a rupee off).
  const fifty = computeInvoice(Array.from({ length: 50 }, () => ({ qtyMilli: 1000, ratePaise: 100, discountBp: 0, gstRateBp: 1800, rateIncludesTax: true })), 'intra');
  assert.equal(fifty.totalPaise, 5000);
});

test('F3: the rate printed before GST and the line under the product can be followed by hand; old lines print as before', () => {
  const [l] = computeInvoice([{ qtyMilli: 4000, ratePaise: 2466100, discountBp: 1000, gstRateBp: 1800, rateIncludesTax: true, unit: 'No.' }], 'intra').lines;
  const it = { ...l, unit: 'No.', serials: [] };
  assert.equal(priceLine(it), '₹24,661.00 each, GST included, less 10%');
  // Rate x quantity less the discount meets the amount before GST within half a paisa a piece, plus 3 paise.
  const byHand = Math.round(printedRate(it) * 4 * 0.9);
  assert.ok(Math.abs(byHand - it.taxablePaise) <= Math.ceil(0.5 * 4) + 3, `${byHand} against ${it.taxablePaise}`);
  // Price with GST x quantity less the discount is exact.
  assert.equal(2466100 * 4 * 0.9, it.amountPaise);
  // GST extra: no line on the page, "less 10%" in the PDF only; Kg says "per Kg".
  const [x] = computeInvoice([{ qtyMilli: 2500, ratePaise: 10000, discountBp: 1000, gstRateBp: 500, rateIncludesTax: false }], 'intra').lines;
  assert.equal(priceLine({ ...x, unit: 'Kg' }), '');
  assert.equal(priceLine({ ...x, unit: 'Kg' }, { discountToo: true }), 'less 10%');
  const [k] = computeInvoice([{ qtyMilli: 2500, ratePaise: 10000, discountBp: 0, gstRateBp: 500, rateIncludesTax: true }], 'intra').lines;
  assert.equal(priceLine({ ...k, unit: 'Kg' }), '₹100.00 per Kg, GST included');
  // 0% and no GST: no line.
  const [z] = computeInvoice([{ qtyMilli: 1000, ratePaise: 10000, discountBp: 0, gstRateBp: 0, rateIncludesTax: true }], 'intra').lines;
  assert.equal(priceLine({ ...z, unit: 'No.' }), '');
  // A line saved before this change (no rate before GST): Rate as saved, no line, in the PDF too.
  const old = { ratePaise: 5000000, rateIncludesTax: true, gstRateBp: 1800, discountBp: 1000, unit: 'No.', rateBeforeTaxPaise: null };
  assert.equal(printedRate(old), 5000000); assert.equal(priceLine(old), ''); assert.equal(priceLine(old, { discountToo: true }), '');
});

async function shop() {
  const srv = await startServer();
  const { owner } = await openShop(srv);
  const extra = await addProduct(owner, { name: 'Atta Chakki', designs: [], stock: 9, price: '50000' }); // kept at 50,000 GST extra
  const r = await owner.post('/api/products', { name: 'Kept Inside', price: '50000', hsn: '8437', unit: 'No.', gstRateBp: 1800, priceIncludesTax: true });
  assert.equal(r.status, 201);
  await owner.post('/api/stock/receipts', { lines: [{ designId: r.body.designs[0].id, qty: '9' }] });
  return { srv, owner, extra, inside: r.body };
}

test('F1 and the server: the owner switches it on; 50,000 typed as final price saves at exactly 50,000; a price nobody typed keeps its meaning; a different total is refused', async () => {
  const { srv, owner, extra, inside } = await shop();
  try {
    assert.equal((await owner.get('/api/me')).body.flags.final_price_billing, false, 'off until the owner switches it on');
    assert.equal((await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW })).status, 201);
    const ravi = await login(srv.base, 'ravi');
    assert.equal((await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW })).status, 200);
    assert.equal((await ravi.put('/api/shop/flags/final_price_billing', { on: true })).status, 403, 'staff can\'t change it');
    assert.equal((await owner.put('/api/shop/flags/final_price_billing', { on: true })).status, 200);
    const d = extra.designs[0].id;
    const bill = (lines, extraBody = {}) => owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines, ...extraBody });
    let r = await bill([{ designId: d, qty: '1', rate: '50000', rateIncludesTax: true }], { expectedTotalPaise: 5000000 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const [it] = r.body.invoice.items;
    assert.equal(r.body.invoice.totalPaise, 5000000);
    assert.deepEqual([it.taxablePaise, it.cgstPaise, it.sgstPaise, it.rateBeforeTaxPaise, it.rateIncludesTax], [4237288, 381356, 381356, 4237288, true]);
    // Another state: IGST.
    r = await bill([{ designId: d, qty: '1', rate: '50000', rateIncludesTax: true }], { placeOfSupply: '27', buyer: { name: 'Far Away', stateCode: '27' } });
    assert.equal(r.body.invoice.totalPaise, 5000000); assert.equal(r.body.invoice.igstPaise, 762712);
    // A typed rate without the choice keeps the product's own setting, as before; the choice without a rate is refused.
    r = await bill([{ designId: d, qty: '1', rate: '50000' }]);
    assert.equal(r.body.invoice.totalPaise, 5900000);
    r = await bill([{ designId: d, qty: '1', rateIncludesTax: true }]);
    assert.equal(r.status, 400); assert.match(r.body.error.message, /goes only with a typed rate/);
    // Nobody typed the price: the stored price with the product's own setting, for any quantity.
    r = await bill([{ designId: d, qty: '3' }, { designId: inside.designs[0].id, qty: '1000' === '1000' ? '2' : '2' }]);
    assert.equal(r.body.invoice.totalPaise, 3 * 5900000 + 2 * 5000000);
    // The total on the screen must match.
    r = await bill([{ designId: d, qty: '1' }], { expectedTotalPaise: 5000000 });
    assert.equal(r.status, 409); assert.equal(r.body.error.code, 'total_changed');
    assert.equal(r.body.error.message, 'The total is now ₹59,000.00, not ₹50,000.00: the price or GST rate changed a moment ago. Check the bill and save again.');
    // The product kept "GST included" gets the exact split and the line on new bills (choice 3).
    r = await bill([{ designId: inside.designs[0].id, qty: '1' }]);
    assert.equal(r.body.invoice.items[0].rateBeforeTaxPaise, 4237288); assert.equal(r.body.invoice.totalPaise, 5000000);
  } finally { await srv.close(); }
});

test('F4: a bill saved before this change prints exactly as before, on the page', async () => {
  const { srv, owner, inside } = await shop();
  let page;
  try {
    const r = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: inside.designs[0].id, qty: '1' }] });
    const id = r.body.invoice.id;
    page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
    await page.waitText('Today');
    await page.go(`#bill/${id}`);
    await page.waitText('₹50,000.00 each, GST included');
    assert.ok(page.text().includes('42,372.88'), 'Rate before GST');
    // The same bill as one saved before: no rate before GST.
    const sid = Number((await srv.db.get('SELECT id FROM shops')).id);
    const sdb = await srv.pool.get(sid);
    await sdb.run('UPDATE invoice_items SET rate_before_tax_paise = NULL WHERE invoice_id = ?', id);
    page.close(); page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
    await page.waitText('Today');
    await page.go(`#bill/${id}`);
    await page.waitText('Atta Chakki' === 'x' ? 'x' : 'Kept Inside');
    const rows = [...page.doc.querySelectorAll('.bill-lines tbody tr')][0].textContent;
    assert.ok(rows.includes('50,000.00'), 'Rate as saved'); assert.ok(!page.text().includes('GST included'), 'no new line');
  } finally { page?.close(); await srv.close(); }
});

test('F1a on New bill: the choice starts on Final price; a price nobody typed shows turned and keeps the total; a typed price stays and the total moves, with a line saying so; a kept bill remembers both; the WhatsApp-free shop without the switch sees nothing new', async () => {
  const { srv, owner } = await shop();
  let page;
  try {
    page = await openPage(srv.base);
    const signIn = async () => { await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today'); };
    await signIn();
    // Switch off: as before.
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Atta Chakki');
    await page.waitFor(() => page.value('Line 1 rate') === '50000.00', 'the stored price');
    assert.ok(!page.text().includes('Prices are'));
    // The owner switches it on; this open bill goes on as it was started.
    assert.equal((await owner.put('/api/shop/flags/final_price_billing', { on: true })).status, 200);
    page.doc.dispatchEvent(new page.w.Event('visibilitychange'));
    await page.waitText('Final price starts with your next bill.');
    await page.click('Start a new bill');
    await page.waitText('Prices are');
    await page.waitText('New: the price you type is now what the customer pays, GST included.');
    await page.click('OK');
    await page.select('Line 1 product', 'Atta Chakki');
    await page.waitFor(() => page.value('Line 1 rate') === '59000.00', 'shown with GST');
    await page.waitText('per No., GST included. Kept as ₹50,000.00, GST extra.');
    await page.waitText('59,000.00');
    await page.click('GST extra');
    await page.waitFor(() => page.value('Line 1 rate') === '50000.00', 'back as kept');
    await page.waitText('Prices now show GST extra. The total is the same.');
    await page.click('Final price');
    // Typed: 50,000 is what the customer pays.
    await page.fill('Line 1 rate', '50000');
    await page.waitFor(() => page.text().includes('Total50,000.00') || page.text().includes('₹50,000.00'), 'total 50,000');
    await page.click('GST extra');
    await page.waitText('Total is now ₹59,000.00. It was ₹50,000.00.');
    assert.equal(page.value('Line 1 rate'), '50000', 'stays as typed');
    await page.click('Final price');
    // Kept on the device: leave and come back.
    await page.go('#stock'); await page.waitText('one stock for every bill');
    await page.go('#new?book=ng');
    await page.waitText('This is the bill you started earlier on this device.');
    await page.waitFor(() => page.value('Line 1 rate') === '50000', 'the typed price is kept');
    assert.equal(page.doc.querySelector('[aria-label="Prices are"] [aria-pressed="true"]').textContent, 'Final price');
    // Pressed before the product list has loaded on a kept bill: it waits, never saves a total of 0.
    await page.waitFor(() => page.text().includes('Total') && !page.text().includes('₹0.00'), 'the total shown');
    await page.click('Save bill');
    await page.waitText('Stock updated');
    const [b] = (await owner.get('/api/invoices?book=ng')).body.invoices;
    assert.equal(b.totalPaise, 5000000);
  } finally { page?.close(); await srv.close(); }
});
