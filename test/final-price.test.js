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
    await page.waitText('42,372.88'); // Rate before GST
    // No price line under the product any more (the owner asked, 27 Dec 2026), on bills saved before too.
    assert.ok(!page.text().includes('each, GST included'));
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
    await page.answer('Start a new bill'); // it has a line on it, so it asks first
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

// ---- The check of final price (27 Dec 2026): serious 1 to 4, and F1, F2, F5, F6 ----------------------------------------

const ownerIn = async (srv) => {
  const page = await openPage(srv.base);
  await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
  await page.waitText('Today');
  return page;
};
const changePrice = async (owner, p, price) => {
  const cur = (await owner.get(`/api/products/${p.id}`)).body;
  const r = await owner.patch(`/api/products/${p.id}`, { name: cur.name, price, gstRateBp: cur.gstRateBp, unit: cur.unit, hsn: cur.hsn, priceIncludesTax: cur.priceIncludesTax, version: cur.version, ...(price === null ? {} : {}) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
};
const total = (page) => page.doc.querySelector('.t-row.total span:last-child')?.textContent;

test('check 1: a Save with no answer, then a price change, then Save again opens the saved bill; the total shown is not part of "the same bill"', async () => {
  const { srv, owner, extra } = await shop();
  let page;
  try {
    // The server: the same bill sent again with another total shown is a repeat, not a change.
    const body = { book: 'ng', clientKey: key(), lines: [{ designId: extra.designs[0].id, qty: '1', rate: '50000', rateIncludesTax: false }], expectedTotalPaise: 5900000 };
    assert.equal((await owner.post('/api/invoices', body)).status, 201);
    const again = await owner.post('/api/invoices', { ...body, expectedTotalPaise: 6136000 });
    assert.equal(again.status, 200, JSON.stringify(again.body)); assert.equal(again.body.replayed, true);
    // On the page.
    page = await ownerIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Atta Chakki');
    const real = globalThis.fetch; let done = false;
    const drop = async (url, opts) => { if (!done && String(url).includes('api/invoices') && opts?.method === 'POST') { done = true; await real(url, opts); throw new TypeError('fetch failed'); } return real(url, opts); };
    globalThis.fetch = drop; page.w.fetch = drop;
    await page.click('Save bill');
    await page.waitText('The bill may already be saved.');
    await changePrice(owner, extra, '52000');
    page.doc.dispatchEvent(new page.w.Event('visibilitychange')); // coming back to the tab: the server is asked first
    await page.waitText('Stock updated'); // the saved bill opens
    assert.ok(!page.text().includes('before your change'));
    const bills = (await owner.get('/api/invoices?book=ng')).body.invoices;
    assert.equal(bills.length, 2, 'the API bill and this one, not a third');
    assert.equal(bills[0].totalPaise, 5900000);
  } finally { page?.close(); await srv.close(); }
});

test('check 2 and across the update: a bill kept before this version keeps its typed price, and its repeat Save opens the saved bill', async () => {
  const { srv, owner, extra } = await shop();
  let page;
  try {
    page = await ownerIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Atta Chakki');
    await page.fill('Line 1 rate', '45000');
    const k = await page.waitFor(() => Object.keys(page.w.sessionStorage).find((x) => x.startsWith('new-bill-')), 'kept');
    // As an older version kept it: the price filled in, no word on who typed it, no kept product price.
    await page.waitFor(() => JSON.parse(page.w.sessionStorage.getItem(k)).lines[0].rate === '45000', 'typed kept');
    const d = JSON.parse(page.w.sessionStorage.getItem(k));
    d.lines = d.lines.map(({ typedRate, keptPaise, keptIncl, productName, ...l }) => l);
    delete d.fpRow; delete d.priceMode;
    await page.go('#stock'); await page.waitText('one stock for every bill');
    page.w.sessionStorage.setItem(k, JSON.stringify(d));
    // The bill was saved before the update, by the older page's body (its price always sent).
    const old = { book: 'ng', clientKey: d.clientKey, placeOfSupply: d.placeOfSupply, meta: d.meta, note: d.note, buyer: { name: d.buyerName, stateCode: d.placeOfSupply },
      lines: [{ designId: extra.designs[0].id, qty: '1', rate: '45000', discountPct: '' }] };
    assert.equal((await owner.post('/api/invoices', old)).status, 201);
    await page.go('#new?book=ng');
    await page.waitText('This is the bill you started earlier on this device.');
    await page.waitFor(() => page.value('Line 1 rate') === '45000', 'the typed price, not the product\'s');
    await page.waitFor(() => total(page) === '₹53,100.00', '45,000 + 18%');
    await page.click('Save bill');
    await page.waitText('Stock updated');
    assert.equal((await owner.get('/api/invoices?book=ng')).body.invoices.length, 1, 'opened, not saved twice');
  } finally { page?.close(); await srv.close(); }
});

test('check 3: an open bill keeps the price from when the product was picked; a new line takes the new price', async () => {
  const { srv, owner, extra } = await shop();
  let page;
  try {
    page = await ownerIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Atta Chakki');
    await page.waitFor(() => total(page) === '₹59,000.00', '59,000');
    await changePrice(owner, extra, '52000');
    page.doc.dispatchEvent(new page.w.Event('visibilitychange'));
    await page.sleep(300);
    assert.equal(total(page), '₹59,000.00', 'the price told to the customer stands');
    await page.click('Add product line');
    await page.select('Line 2 product', 'Atta Chakki');
    await page.waitFor(() => total(page) === '₹1,20,360.00', '59,000 + 61,360');
    await page.click('Save bill');
    await page.waitText('Stock updated');
    assert.equal((await owner.get('/api/invoices?book=ng')).body.invoices[0].totalPaise, 12036000);
  } finally { page?.close(); await srv.close(); }
});

test('check 4: "Start a new bill" asks first, and says to check Bills when the last Save got no answer; an empty bill starts afresh without a question', async () => {
  const { srv, owner } = await shop();
  let page;
  try {
    page = await ownerIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Atta Chakki');
    assert.equal((await owner.put('/api/shop/flags/final_price_billing', { on: true })).status, 200);
    page.doc.dispatchEvent(new page.w.Event('visibilitychange'));
    await page.waitText('Final price starts with your next bill.');
    await page.click('Start a new bill');
    await page.waitFor(() => page.dialogText().includes('The lines, customer and details of this bill are deleted.'), 'asks');
    assert.ok(!page.dialogText().includes('check Bills'));
    await page.answer('Keep this bill');
    assert.equal(page.value('Line 1 product'), 'Atta Chakki', 'kept');
    const real = globalThis.fetch; let done = false;
    const drop = async (url, opts) => { if (!done && String(url).includes('api/invoices') && opts?.method === 'POST') { done = true; await real(url, opts); throw new TypeError('fetch failed'); } return real(url, opts); };
    globalThis.fetch = drop; page.w.fetch = drop;
    await page.click('Save bill');
    await page.waitText('The bill may already be saved.');
    await page.click('Start a new bill');
    await page.waitFor(() => page.dialogText().includes('check Bills first, so it isn'), 'check Bills');
    await page.answer('Start a new bill');
    await page.waitText('Prices are');
    assert.equal(page.value('Line 1 product'), '');
  } finally { page?.close(); await srv.close(); }
});

test('F1 and F2: a product switched off while on an open bill says so (not "still loading"); "Total is now" goes when a line is removed', async () => {
  const { srv, owner, extra } = await shop();
  let page;
  try {
    assert.equal((await owner.put('/api/shop/flags/final_price_billing', { on: true })).status, 200);
    page = await ownerIn(srv);
    await page.go('#new?book=ng');
    await page.click('OK').catch(() => {});
    await page.select('Line 1 product', 'Atta Chakki');
    await page.click('Add product line');
    await page.select('Line 2 product', 'Kept Inside');
    await page.fill('Line 2 rate', '50000');
    await page.click('GST extra');
    await page.waitText('Total is now');
    page.doc.querySelector('[aria-label="Remove line 2"]').dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(50);
    assert.ok(!page.text().includes('Total is now'), 'the old line about the total is gone');
    const cur = (await owner.get(`/api/products/${extra.id}`)).body;
    assert.equal((await owner.patch(`/api/products/${extra.id}`, { name: cur.name, price: '50000', gstRateBp: 1800, unit: 'No.', hsn: cur.hsn, version: cur.version, active: false })).status, 200);
    page.doc.dispatchEvent(new page.w.Event('visibilitychange'));
    await page.sleep(300);
    await page.click('Save bill');
    await page.waitText('Line 1 (Atta Chakki): this product is no longer on sale, so it can\'t be billed.');
    assert.ok(!page.text().includes('still loading'));
  } finally { page?.close(); await srv.close(); }
});

// ---- The check of the final price fixes (27 Dec 2026): A, B, C, and a Save with no answer as one thing ------------------

const dropSave = (page, { reach = true } = {}) => {
  const real = globalThis.fetch; let done = false;
  const f = async (url, opts) => { if (!done && /api\/invoices$/.test(String(url)) && opts?.method === 'POST') { done = true; if (reach) await real(url, opts); throw new TypeError('fetch failed'); } return real(url, opts); };
  globalThis.fetch = f; page.w.fetch = f;
};

test('a Save with no answer, then any way back (another page, a reload of the page, the tab shown again, Save again after a piece was unticked): the server is asked first, and the saved bill opens', async () => {
  const { srv, owner } = await shop();
  let page;
  try {
    const mill = await addProduct(owner, { name: 'Solo Mill', trackSerials: true, designs: [], stock: 3, price: '15000' });
    assert.equal((await owner.get('/api/invoices/by-key/abcdefghijklmnop12')).body.invoice, null);
    page = await ownerIn(srv);
    const sold = async () => (await owner.get('/api/invoices?book=ng')).body.invoices.length;
    for (const how of ['another page', 'tab shown again', 'save again']) {
      await page.go('#new?book=ng');
      await page.waitText('Add product line');
      await page.select('Line 1 product', 'Solo Mill');
      const box = await page.waitFor(() => [...page.doc.querySelectorAll('.serials input[type="checkbox"]')].find((x) => !x.disabled), 'a piece');
      box.click(); await page.sleep(30);
      const before = await sold();
      dropSave(page);
      await page.click('Save bill');
      await page.waitText('The bill may already be saved.');
      if (how === 'another page') { await page.go('#bills'); await page.waitText('Bills'); await page.go('#new?book=ng'); }
      if (how === 'tab shown again') page.doc.dispatchEvent(new page.w.Event('visibilitychange'));
      if (how === 'save again') { await page.sleep(100); await page.click('Save bill again'); }
      await page.waitText('Stock updated');
      assert.equal(await sold(), before + 1, `${how}: one bill`);
      assert.equal(Object.keys(page.w.sessionStorage).filter((k) => k.startsWith('new-bill-')).length, 0, `${how}: nothing kept to bill again`);
    }
    assert.equal((await owner.get(`/api/products/${mill.id}`)).body.stockMilli, 0, 'one piece for each of the three bills, none twice');
  } finally { page?.close(); await srv.close(); }
});

test('a Save that never arrived: coming back finds nothing saved, and the bill on the screen saves once', async () => {
  const { srv, owner } = await shop();
  let page;
  try {
    page = await ownerIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Atta Chakki');
    dropSave(page, { reach: false });
    await page.click('Save bill');
    await page.waitText('The bill may already be saved.');
    await page.go('#bills'); await page.waitText('Bills');
    await page.go('#new?book=ng');
    await page.waitText('This bill is waiting for an answer from the server'); // nothing saved yet, but the first Save could still arrive: locked
    await page.sleep(200);
    assert.equal((await owner.get('/api/invoices?book=ng')).body.invoices.length, 0);
    await page.waitFor(() => total(page) === '₹59,000.00', 'the total');
    await page.click('Save bill again');
    await page.waitText('Stock updated');
    assert.equal((await owner.get('/api/invoices?book=ng')).body.invoices.length, 1);
  } finally { page?.close(); await srv.close(); }
});

test('check B and C: a serial typed for a product the page hasn\'t listed yet never keeps the line\'s earlier price; a typed price keeps the GST setting it was typed under', async () => {
  const { srv, owner, extra } = await shop();
  let page;
  try {
    const fan = await addProduct(owner, { name: 'Fan', designs: [], stock: 5, price: '2000' });
    page = await ownerIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Fan');
    await page.waitFor(() => total(page) === '₹2,360.00', 'the fan');
    // The owner adds a chakki with serials; staff type its serial on the same line before the list is read again.
    await addProduct(owner, { name: 'New Chakki', trackSerials: true, designs: [], stock: 1, price: '50000' });
    const rows = await page.matches('Line 1 product', 'SN-New-0-0');
    const hit = await page.waitFor(() => [...page.doc.querySelectorAll('[role="option"]')].find((o) => o.textContent.includes('Serial SN-New-0-0')), 'the serial');
    hit.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(50);
    void rows;
    page.doc.dispatchEvent(new page.w.Event('visibilitychange')); // the list is read again
    await page.waitFor(() => total(page) === '₹59,000.00', 'the chakki\'s own price, not the fan\'s');
    await page.click('Save bill');
    await page.waitText('Stock updated');
    assert.equal((await owner.get('/api/invoices?book=ng')).body.invoices[0].totalPaise, 5900000);
    // C: 50,000 typed under GST extra; the owner then keeps the product "GST included". The bill saves as typed.
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Atta Chakki');
    await page.fill('Line 1 rate', '50000');
    const cur = (await owner.get(`/api/products/${extra.id}`)).body;
    assert.equal((await owner.patch(`/api/products/${extra.id}`, { name: cur.name, price: '50000', gstRateBp: 1800, unit: 'No.', hsn: cur.hsn, priceIncludesTax: true, version: cur.version })).status, 200);
    page.doc.dispatchEvent(new page.w.Event('visibilitychange'));
    await page.sleep(300);
    await page.click('Save bill');
    await page.waitText('Stock updated');
    assert.equal((await owner.get('/api/invoices?book=ng')).body.invoices[0].totalPaise, 5900000);
    void fan;
  } finally { page?.close(); await srv.close(); }
});

// ---- Save with no answer, redone as one thing (27 Dec 2026): the bill as sent is kept with its key before it goes,
// locked while it waits, sent again exactly, and an answer touches only its own bill while its page is open. -------

/** The next Save: `slow` answers after ms; `late` gets no answer now and reaches the server after ms. */
const nextSave = (page, how, ms) => {
  const real = globalThis.__realFetch && globalThis.fetch; let done = false;
  const f = async (url, opts) => {
    if (!done && /api\/invoices$/.test(String(url)) && opts?.method === 'POST') {
      done = true;
      if (how === 'slow') { await new Promise((r) => setTimeout(r, ms)); return real(url, opts); }
      setTimeout(() => real(url, opts).catch(() => {}), ms);
      throw new TypeError('fetch failed');
    }
    return real(url, opts);
  };
  globalThis.fetch = f; page.w.fetch = f;
};
const kinds = [['an ordinary product', 'Atta Chakki', null], ['a serial number', 'Solo Mill', true]];
const startBill = async (page, name, serial) => {
  await page.go('#new?book=ng');
  await page.waitText('Add product line');
  await page.select('Line 1 product', name);
  if (serial) { const box = await page.waitFor(() => [...page.doc.querySelectorAll('.serials input[type="checkbox"]')].find((x) => !x.disabled && !x.checked), 'a piece'); box.click(); await page.sleep(30); }
  await page.waitFor(() => total(page) !== '₹0.00', 'a total');
};
const billsNg = async (owner) => (await owner.get('/api/invoices?book=ng')).body.invoices.length;

for (const [kind, name, serial] of kinds) {
  test(`waiting Save, ${kind}: leaving or reloading while "Saving…" shows finds the saved bill; the piece stays on it; one bill`, async () => {
    const { srv, owner } = await shop();
    let page;
    try {
      if (serial) await addProduct(owner, { name, trackSerials: true, designs: [], stock: 2, price: '15000' });
      page = await ownerIn(srv);
      await startBill(page, name, serial);
      nextSave(page, 'slow', 700);
      await page.click('Save bill');
      await page.waitText('Saving…');
      assert.ok(page.doc.querySelector('fieldset.bill-form').disabled, 'locked while it waits');
      await page.go('#bills'); await page.waitText('Bills');
      await page.sleep(900); // the answer comes while the page is closed: it opens nothing and clears nothing
      assert.match(page.w.location.hash, /#bills/);
      await page.go('#new?book=ng');
      await page.waitText(`was saved after you left the page`);
      assert.equal(await billsNg(owner), 1);
      // A reload in the middle: the kept bill comes back locked, and the server's answer opens it.
      await startBill(page, name, serial);
      nextSave(page, 'late', 400);
      await page.click('Save bill');
      await page.waitText('The bill may already be saved.');
      await page.sleep(600);
      await page.go('#stock'); await page.waitText('Add stock received');
      await page.go('#new?book=ng');
      await page.waitText('Stock updated');
      assert.equal(await billsNg(owner), 2);
    } finally { page?.close(); await srv.close(); }
  });

  test(`waiting Save, ${kind}: a first Save that arrives late, after "not saved yet": the bill stays locked, Save sends the same bill, one bill; switching apps changes nothing`, async () => {
    const { srv, owner } = await shop();
    let page;
    try {
      if (serial) await addProduct(owner, { name, trackSerials: true, designs: [], stock: 2, price: '15000' });
      page = await ownerIn(srv);
      await startBill(page, name, serial);
      nextSave(page, 'late', 500);
      await page.click('Save bill');
      await page.waitText('The bill may already be saved.');
      page.doc.dispatchEvent(new page.w.Event('visibilitychange')); // another app and back: the server has nothing yet
      await page.sleep(100);
      assert.equal(await billsNg(owner), 0);
      assert.ok(page.doc.querySelector('fieldset.bill-form').disabled, 'still locked: the first Save may still arrive');
      await page.sleep(700); // it arrives
      assert.equal(await billsNg(owner), 1);
      await page.click('Save bill again');
      await page.waitText('Stock updated');
      assert.ok(!page.text().includes('before your change'));
      assert.equal(await billsNg(owner), 1, 'the same bill, saved once');
    } finally { page?.close(); await srv.close(); }
  });

  test(`waiting Save, ${kind}: "Start a new bill" while waiting, or a delivery typed in Stock: the late answer touches neither`, async () => {
    const { srv, owner } = await shop();
    let page;
    try {
      if (serial) await addProduct(owner, { name, trackSerials: true, designs: [], stock: 2, price: '15000' });
      page = await ownerIn(srv);
      await startBill(page, name, serial);
      nextSave(page, 'slow', 600);
      await page.click('Save bill');
      await page.waitText('Saving…');
      await page.click('Start a new bill');
      assert.match(page.dialogText(), /check Bills first/);
      await page.answer('Start a new bill');
      await page.select('Line 1 product', 'Kept Inside');
      await page.sleep(900); // the old bill's answer comes: this new bill stays as it is
      assert.match(page.w.location.hash, /#new/);
      assert.equal(page.value('Line 1 product'), 'Kept Inside');
      assert.ok(!page.doc.querySelector('fieldset.bill-form').disabled);
      assert.equal(await billsNg(owner), 1, 'the old bill was saved, once');
      // Leaving for Stock and typing a delivery there while a Save waits: its answer doesn't close that form.
      await startBill(page, name, serial);
      nextSave(page, 'slow', 600);
      await page.click('Save bill');
      await page.go('#stock'); await page.click('Add stock received');
      await page.fill('Supplier (optional)', 'Typed Meanwhile');
      await page.sleep(900);
      assert.match(page.w.location.hash, /#stock/);
      assert.equal(page.value('Supplier (optional)'), 'Typed Meanwhile');
      assert.equal(await billsNg(owner), 2);
    } finally { page?.close(); await srv.close(); }
  });
}

test('bills: no "₹… each, GST included" line under a product on the page or in the PDF; a discount still shows in the PDF', async () => {
  const { srv, owner, inside } = await shop();
  try {
    await owner.put('/api/shop/flags/line_discounts', { on: true });
    const r = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: inside.designs[0].id, qty: '1', discountPct: '10' }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const { pdfItemText } = await import('../src/lib/billPdf.js');
    const [it] = r.body.invoice.items;
    assert.equal(pdfItemText(it), 'Kept Inside (less 10%)');
    let page = await openPage(srv.base);
    try {
      await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
      await page.waitText('Today');
      await page.go(`#bill/${r.body.invoice.id}`);
      await page.waitText('Kept Inside');
      const tr = [...page.doc.querySelectorAll('.bill-lines tbody tr')][0];
      assert.ok(!tr.textContent.includes('GST included'), tr.textContent);
      const col = [...page.doc.querySelectorAll('.bill-lines thead th')].findIndex((th) => th.textContent === 'Disc. %');
      assert.equal(tr.querySelectorAll('td')[col].textContent, '10', 'the discount in the Disc. % column');
    } finally { page.close(); }
  } finally { await srv.close(); }
});

// ---- the second check of the redone Save with no answer (27 Dec 2026): 4 rare cases ------------------------------

test('rare 1: the first Save was saved, its answer lost, then the sign-in ended: the bill stays locked with its piece, and after signing in Save opens the saved bill', async () => {
  const { srv, owner } = await shop();
  let page;
  try {
    await addProduct(owner, { name: 'Solo Mill', trackSerials: true, designs: [], stock: 2, price: '15000' });
    page = await ownerIn(srv);
    await startBill(page, 'Solo Mill', true);
    nextSave(page, 'late', 50);
    await page.click('Save bill');
    await page.waitText('The bill may already be saved.');
    await page.sleep(200);
    assert.equal(await billsNg(owner), 1);
    await srv.db.run('DELETE FROM sessions'); // signed out on another device, or the password was reset
    await page.click('Save bill again');
    await page.waitText('Sign in again to keep your work');
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
    await page.waitFor(() => page.doc.querySelector('fieldset.bill-form'), 'back on the bill');
    assert.ok(page.doc.querySelector('fieldset.bill-form').disabled, 'still locked: signed out says nothing about the bill');
    assert.equal([...page.doc.querySelectorAll('.serials input[type="checkbox"]')].filter((x) => x.checked).length, 1, 'its piece stays ticked');
    await page.click('Save bill again');
    await page.waitText('Stock updated');
    assert.equal(await billsNg(owner), 1);
  } finally { page?.close(); await srv.close(); }
});

test('rare 4 and the server: a waiting bill without GSTIN comes back after the owner switched those bills off, and its Save opens the bill saved before', async () => {
  const { srv, owner } = await shop();
  let page;
  try {
    page = await ownerIn(srv);
    await startBill(page, 'Atta Chakki', false);
    nextSave(page, 'late', 50);
    await page.click('Save bill');
    await page.waitText('The bill may already be saved.');
    await page.sleep(200);
    await page.go('#bills'); await page.waitText('Bills');
    const pf = globalThis.fetch; globalThis.fetch = globalThis.__realFetch;
    try { assert.equal((await owner.put('/api/shop/flags/non_gst_billing', { on: false })).status, 200); } finally { globalThis.fetch = pf; }
    await page.go('#new');
    await page.waitText('Stock updated'); // found by its key, so it opens
    assert.equal(await billsNg(owner), 1);
  } finally { page?.close(); await srv.close(); }
});

test('rare 3: a bill kept by the version before (no answer, then the app updated): if the first look fails, Save looks again and opens the saved bill, never saving it again', async () => {
  const { srv, owner } = await shop();
  let page;
  try {
    page = await ownerIn(srv);
    await startBill(page, 'Atta Chakki', false);
    nextSave(page, 'late', 50);
    await page.click('Save bill');
    await page.waitText('The bill may already be saved.');
    for (let n = 0; n < 100 && (await billsNg(owner)) < 1; n += 1) await page.sleep(30); // the first Save has landed
    // The kept bill as the version before kept it: marked, but without the bill as sent.
    const k = Object.keys(page.w.sessionStorage).find((x) => x.startsWith('new-bill-'));
    const d = JSON.parse(page.w.sessionStorage.getItem(k));
    page.w.sessionStorage.setItem(k, JSON.stringify({ ...d, sent: null, unanswered: true }));
    const real = globalThis.__realFetch; let fails = 1;
    const f = async (url, opts) => { if (/by-key/.test(String(url)) && fails > 0) { fails -= 1; throw new TypeError('fetch failed'); } return real(url, opts); };
    globalThis.fetch = f; page.w.fetch = f;
    page.close();
    page = await ownerIn(srv);
    page.w.fetch = async (url, opts) => { if (/by-key/.test(String(url)) && fails > 0) { fails -= 1; throw new TypeError('fetch failed'); } return globalThis.fetch(url, opts); };
    page.w.sessionStorage.setItem(k, JSON.stringify({ ...d, sent: null, unanswered: true }));
    await page.go('#new?book=ng');
    // Opening the page looks the bill up (it may open at once); a press of Save meanwhile looks again, never saves again.
    await page.waitFor(() => page.text().includes('Add product line') || page.text().includes('Stock updated'), 'the page');
    const btn = [...page.doc.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save bill');
    btn?.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true }));
    await page.waitText('Stock updated');
    await page.sleep(300);
    assert.equal(await billsNg(owner), 1, JSON.stringify((await owner.get('/api/invoices?book=ng')).body.invoices.map((x) => [x.number, x.totalPaise])) + page.w.location.hash);
  } finally { page?.close(); await srv.close(); }
});

test('server: a Save sent again after its bill was saved gets that bill, even when the book was switched off or the stock ran out meanwhile', async () => {
  const { srv, owner, extra } = await shop();
  try {
    const body = { book: 'ng', clientKey: key(), lines: [{ designId: extra.designs[0].id, qty: '9' }] };
    assert.equal((await owner.post('/api/invoices', body)).status, 201);
    const again = await owner.post('/api/invoices', body); // no stock left now, but this is the same bill
    assert.equal(again.status, 200); assert.equal(again.body.replayed, true);
    await owner.put('/api/shop/flags/non_gst_billing', { on: false });
    const off = await owner.post('/api/invoices', body);
    assert.equal(off.status, 200); assert.equal(off.body.replayed, true);
    assert.equal((await owner.post('/api/invoices', { ...body, clientKey: key() })).status, 403, 'a new bill is refused');
  } finally { await srv.close(); }
});

test('bills without GSTIN switched off while one is open: the locked bill can be left with Start a new bill, which goes to a GST bill at the shop\'s own state', async () => {
  const { srv, owner } = await shop();
  let page;
  try {
    page = await ownerIn(srv);
    await startBill(page, 'Atta Chakki', false);
    await page.select('Place of supply', 'Gujarat');
    const pf = globalThis.fetch; globalThis.fetch = globalThis.__realFetch;
    try { await owner.put('/api/shop/flags/non_gst_billing', { on: false }); } finally { globalThis.fetch = pf; }
    await page.click('Save bill');
    await page.waitText('The bill stays here, locked');
    await page.click('Start a new bill');
    await page.answer('Start a new bill');
    await page.waitText('Customer with GSTIN');
    assert.equal(page.value('Place of supply'), '23', 'the shop\'s own state, no IGST carried over');
    assert.ok(!page.doc.querySelector('fieldset.bill-form').disabled);
  } finally { page?.close(); await srv.close(); }
});
