// The check of the bill layout (30 Dec 2026): each point it found, made to fail on 23b86d5 and pass now. Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import { NEW_PW, addCustomer, addProduct, key, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';
import { billLines } from '../shared/gst.js';
import { renderBillPdf } from '../src/lib/billPdf.js';

async function shop() {
  const srv = await startServer();
  const { owner } = await openShop(srv);
  const mill = await addProduct(owner, { name: 'Flour Mill Deluxe', designs: ['Blue Star', 'Rose Red'], stock: 3, trackSerials: true, price: '14500', gstRateBp: 1800 });
  const hamper = await addProduct(owner, { name: 'Gift Hamper', designs: ['Red', 'Green'], stock: 5, price: '500', gstRateBp: 1800 });
  return { srv, owner, mill, hamper };
}
const signIn = async (page) => { await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today'); };
const box = (page, label) => page.doc.querySelector(`[aria-label="${label}"]`);
const pickSerial = async (page, label, serial) => {
  await page.matches(label, serial);
  await page.waitFor(() => [...page.doc.querySelectorAll('[role="option"]')].some((o) => o.textContent.includes(`Serial ${serial}`)), 'the piece is found');
  [...page.doc.querySelectorAll('[role="option"]')].find((o) => o.textContent.includes(`Serial ${serial}`)).dispatchEvent(new page.w.MouseEvent('click', { bubbles: true }));
  await page.sleep(60);
};
const billCount = async (owner) => (await owner.get('/api/invoices?from=2026-01-01&to=2027-12-31')).body.invoices?.length ?? 0;
const ticked = (page, line) => [...page.doc.querySelectorAll('.line-row')][line].querySelectorAll('.pieces input:checked').length;

test('point 1: a mistyped quantity of one colour stops Save and names the colour; nothing is left off the bill', async () => {
  const { srv, owner } = await shop();
  let page;
  try {
    page = await openPage(srv.base);
    await signIn(page);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Gift Hamper');
    await page.fill('Line 1 Red quantity', '3');
    for (const wrong of ['2.', '.5', '2x', '1.2345']) {
      await page.fill('Line 1 Green quantity', wrong);
      assert.equal(box(page, 'Line 1 Green quantity').getAttribute('aria-invalid'), 'true', `${wrong} is marked at the box`);
      await page.click('Save bill');
      await page.waitText('Line 1: check the quantity of Green.');
      assert.equal(page.w.location.hash.startsWith('#bill/'), false, `${wrong}: not saved`);
    }
    assert.equal(await billCount(owner), 0);
    // A plain 0 is no quantity of that colour: the bill is 3 Red.
    await page.fill('Line 1 Green quantity', '0');
    await page.click('Save bill');
    await page.waitText('saved');
    const id = page.w.location.hash.split('/')[1].split('?')[0];
    assert.deepEqual((await owner.get(`/api/invoices/${id}`)).body.items.map((i) => [i.design, i.qtyMilli]), [['Red', 3000]]);
  } finally { page?.close(); await srv.close(); }
});

test('point 1, the lost check, and point 9: no quantity in any colour marks the first box as wrong and puts the cursor there', async () => {
  const { srv } = await shop();
  let page;
  try {
    page = await openPage(srv.base);
    await signIn(page);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Gift Hamper');
    await page.click('Save bill');
    await page.waitText('Line 1: type how many of each design of Gift Hamper.');
    // The first colour in the list (they are listed by name).
    const first = page.doc.querySelector('.designs-qty input').getAttribute('aria-label');
    assert.equal(first, 'Line 1 Green quantity');
    assert.equal(box(page, first).getAttribute('aria-invalid'), 'true');
    assert.equal(page.doc.activeElement?.getAttribute('aria-label'), first);
  } finally { page?.close(); await srv.close(); }
});

test('point 2: in the PDF an 8-digit HSN code and a quantity like "100.25 Metre" fit their columns', async () => {
  const { srv, owner } = await shop();
  try {
    const r = await owner.post('/api/products', { name: 'Belt', price: '50', gstRateBp: 1800, hsn: '84378090', unit: 'Metre', designs: ['Black'], trackSerials: false, lowStock: '' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    await owner.post('/api/stock/receipts', { supplier: 'Maker Ltd', billNo: 'B-2', lines: [{ designId: r.body.designs[0].id, qty: '300', cost: '40' }] });
    const b = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: r.body.designs[0].id, qty: '100.25' }] });
    assert.equal(b.status, 201, JSON.stringify(b.body));
    const shopNow = (await owner.get('/api/me')).body.shop;
    assert.ok(shopNow.gstin);
    const cu = await addCustomer(owner);
    const g = await owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: cu.id, lines: [{ designId: r.body.designs[0].id, qty: '100.25' }] });
    assert.equal(g.status, 201, JSON.stringify(g.body));
    const calls = []; const orig = PDFDocument.prototype.text;
    PDFDocument.prototype.text = function text(t, x, y, o) {
      if (typeof x === 'number' && o?.width) calls.push({ t: String(t), fits: this.widthOfString(String(t)) <= o.width + 0.01 });
      return orig.call(this, t, x, y, o);
    };
    try { await renderBillPdf(g.body.invoice); } finally { PDFDocument.prototype.text = orig; }
    for (const want of ['84378090', '100.25 Metre']) {
      const c = calls.find((x) => x.t === want);
      assert.ok(c, `${want} is written`);
      assert.ok(c.fits, `${want} fits on one line`);
    }
  } finally { await srv.close(); }
});

test('points 3 and 4: a typed serial joins only a line at full price, says so, and empties the line it was typed on', async () => {
  const { srv, owner, mill } = await shop();
  let page;
  try {
    await owner.put('/api/shop/flags/line_discounts', { on: true });
    const u = (await owner.get(`/api/products/${mill.id}/units`)).body.units;
    page = await openPage(srv.base);
    await signIn(page);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Flour Mill Deluxe');
    await page.check(u[0].serial);
    await page.fill('Line 1 discount', '10');
    // Point 3: line 1 has 10% off; a serial typed on line 2 stays on line 2, at full price.
    await page.click('Add product line');
    await pickSerial(page, 'Line 2 product', u[1].serial);
    assert.equal(box(page, 'Line 2 product').value, 'Flour Mill Deluxe');
    assert.equal(ticked(page, 0), 1, 'line 1 keeps its one piece');
    assert.equal(ticked(page, 1), 1);
    await page.click('Save bill');
    await page.waitText('saved');
    let id = page.w.location.hash.split('/')[1].split('?')[0];
    let inv = (await owner.get(`/api/invoices/${id}`)).body;
    assert.deepEqual(inv.items.map((i) => i.discountBp).sort(), [0, 1000]);
    assert.equal(billLines(inv).length, 2);

    // Point 4: line 2 is a Gift Hamper; a Mill serial typed over it goes to line 1 (no discount), and line 2 is emptied.
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Flour Mill Deluxe');
    await page.check(u[2].serial);
    await page.click('Add product line');
    await page.select('Line 2 product', 'Gift Hamper');
    await page.fill('Line 2 Red quantity', '1');
    await pickSerial(page, 'Line 2 product', u[3].serial);
    await page.waitText(`${u[3].serial} added to line 1`);
    assert.equal(box(page, 'Line 2 product').value, '');
    assert.equal(ticked(page, 0), 2);
    await page.click('Save bill');
    await page.waitText('saved');
    id = page.w.location.hash.split('/')[1].split('?')[0];
    inv = (await owner.get(`/api/invoices/${id}`)).body;
    assert.deepEqual(inv.items.map((i) => i.description).every((n) => n === 'Flour Mill Deluxe'), true, 'no Gift Hamper on the bill');
    assert.equal(inv.items.reduce((a, i) => a + i.qtyMilli, 0), 2000);
  } finally { page?.close(); await srv.close(); }
});

test('point 5: a colour switched off while a bill is open: the quantity of the colour left is kept; a quantity of the colour gone stops Save', async () => {
  const { srv, owner } = await shop();
  let page;
  try {
    const lamp = await addProduct(owner, { name: 'Desk Lamp', designs: ['White'], stock: 9, price: '300', gstRateBp: 1800 });
    page = await openPage(srv.base);
    await signIn(page);
    const me = (await owner.get('/api/me')).body;
    const k = `new-bill-${me.shop.id || me.shop.code}-${me.user.id}`;
    const keep = (lines) => page.w.sessionStorage.setItem(k, JSON.stringify({ book: 'ng', customer: null, buyerName: 'Cash customer', placeOfSupply: '23', meta: {}, note: '', wa: { send: false, phone: '' }, lines, clientKey: key(), sent: null, startedBy: me.user.id }));
    const white = lamp.designs[0].id;
    // Typed per colour as 5 White and 2 of a colour since switched off: the lamp has one colour now.
    const line = { key: 'a1', productId: lamp.id, designId: '', qty: '1', qtyBy: { [white]: '5', 'gone-colour': '2' }, rate: '', typedRate: false, discountPct: '', unitIds: [], keptPaise: 30000, keptIncl: false, productName: 'Desk Lamp' };
    keep([line]);
    await page.go('#new');
    await page.waitText('This is the bill you started earlier on this device.');
    await page.waitFor(() => box(page, 'Line 1 quantity')?.value === '5', 'the quantity typed for White');
    await page.click('Save bill');
    await page.waitText('Line 1: a colour of Desk Lamp with a quantity typed is no longer offered');
    assert.equal(await billCount(owner), 0);
    // Only White typed: 5 is saved, not 1.
    keep([{ ...line, qtyBy: { [white]: '5' } }]);
    await page.go('#bills'); await page.go('#new');
    await page.waitFor(() => box(page, 'Line 1 quantity')?.value === '5', 'the quantity 5');
    await page.click('Save bill');
    await page.waitText('saved');
    const id = page.w.location.hash.split('/')[1].split('?')[0];
    assert.deepEqual((await owner.get(`/api/invoices/${id}`)).body.items.map((i) => i.qtyMilli), [5000]);
  } finally { page?.close(); await srv.close(); }
});

test('point 6: a repeated Save is compared with the number on the saved bill, not the customer\'s number now', async () => {
  const { srv, owner, hamper } = await shop();
  try {
    let cu = await addCustomer(owner);
    cu = (await owner.patch(`/api/customers/${cu.id}`, { ...cu, phone: '98765 00000' })).body;
    const lines = [{ designId: hamper.designs[0].id, qty: '1' }];
    const ck = key();
    const first = await owner.post('/api/invoices', { book: 'gst', clientKey: ck, customerId: cu.id, buyerPhone: '98765 00000', lines });
    assert.equal(first.status, 201);
    const ch = await owner.patch(`/api/customers/${cu.id}`, { ...cu, phone: '98765 11111' });
    assert.equal(ch.status, 200, JSON.stringify(ch.body));
    cu = ch.body;
    const again = await owner.post('/api/invoices', { book: 'gst', clientKey: ck, customerId: cu.id, buyerPhone: '98765 00000', lines });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.invoice.id, first.body.invoice.id);
    // A number changed between the presses is still a change.
    const other = await owner.post('/api/invoices', { book: 'gst', clientKey: ck, customerId: cu.id, buyerPhone: '98765 11111', lines });
    assert.equal(other.status, 409);
    assert.equal(other.body.error.code, 'repeat_changed');
    const cleared = await owner.post('/api/invoices', { book: 'gst', clientKey: ck, customerId: cu.id, buyerPhone: '', lines });
    assert.equal(cleared.body.error?.code, 'repeat_changed');
    // A number typed for this bill only, sent again after the customer's own number changed: the same bill.
    const ck2 = key();
    assert.equal((await owner.post('/api/invoices', { book: 'gst', clientKey: ck2, customerId: cu.id, buyerPhone: '91234 56789', lines })).status, 201);
    assert.equal((await owner.patch(`/api/customers/${cu.id}`, { ...cu, phone: '91234 56789' })).status, 200);
    assert.equal((await owner.post('/api/invoices', { book: 'gst', clientKey: ck2, customerId: cu.id, buyerPhone: '91234 56789', lines })).status, 200);
  } finally { await srv.close(); }
});

test('points 7 and 11: a mobile number typed first stays when a customer without a number is picked; clearing it keeps the WhatsApp number', async () => {
  const { srv, owner } = await shop();
  let page;
  try {
    const withNo = await addCustomer(owner, { book: 'ng', name: 'Verma Stores', gstin: '' });
    await owner.patch(`/api/customers/${withNo.id}`, { ...withNo, phone: '98765 33333' });
    await addCustomer(owner, { book: 'ng', name: 'Gupta Sons', gstin: '' });
    page = await openPage(srv.base);
    await signIn(page);
    await page.go('#new?book=ng');
    const pick = async (name) => {
      const search = await page.waitFor(() => page.doc.getElementById('cust'), 'the customer search');
      search.dispatchEvent(new page.w.Event('focus'));
      Object.getOwnPropertyDescriptor(page.w.HTMLInputElement.prototype, 'value').set.call(search, name); search.dispatchEvent(new page.w.Event('input', { bubbles: true }));
      const b = await page.waitFor(() => [...page.doc.querySelectorAll('.pick-list button')].find((x) => x.textContent.startsWith(name)), name);
      b.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(60);
    };
    await page.fill('Mobile number (optional)', '91234 56789');
    await pick('Gupta Sons');
    assert.equal(page.value('Mobile number (optional)'), '91234 56789', 'kept');
    const kept = () => JSON.parse([...Array(page.w.sessionStorage.length).keys()].map((n) => page.w.sessionStorage.key(n)).filter((x) => x.startsWith('new-bill-')).map((x) => page.w.sessionStorage.getItem(x))[0]);
    assert.equal(kept().wa.phone, '91234 56789');
    // Point 11: cleared, the WhatsApp number stays.
    await page.fill('Mobile number (optional)', '');
    await page.sleep(40);
    assert.equal(kept().wa.phone, '91234 56789');
    // A customer with a number brings it; then one without clears it (it came from the customer).
    const clear = page.doc.querySelector('[aria-label="Change customer"]') || [...page.doc.querySelectorAll('button')].find((x) => /Change|Remove customer/.test(x.textContent));
    clear?.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(40);
    await pick('Verma Stores');
    assert.equal(page.value('Mobile number (optional)'), '98765 33333');
  } finally { page?.close(); await srv.close(); }
});

test('point 10: on a phone the two rates share one row, with discounts on or off', () => {
  const css = readFileSync(new URL('../client/src/styles.css', import.meta.url), 'utf8');
  const block = css.slice(css.lastIndexOf('@media (max-width: 860px)'));
  const order = (cls) => Number(new RegExp(`td\\.${cls} \\{ order: (\\d+); \\}`).exec(block)?.[1]);
  // The product takes a row of its own; then two cells a row. The rates must be the first pair, whatever comes after.
  assert.equal(order('c-product'), 1);
  assert.deepEqual([order('c-incl'), order('c-excl')], [2, 3]);
  for (const c of ['c-qty', 'c-disc', 'c-gst', 'c-amt']) assert.ok(order(c) > 3, c);
});

test('point 12: a colour whose name starts with a number reads "2 x 12 Inch"', () => {
  const item = (o) => ({ billLine: 1, productId: 'p', name: 'Pipe', hsn: '7306', unit: 'No.', gstRateBp: 1800, ratePaise: 10000, rateIncludesTax: false, discountBp: 0, serials: [], taxablePaise: 20000, cgstPaise: 1800, sgstPaise: 1800, igstPaise: 0, amountPaise: 23600, ...o });
  const [l] = billLines({ taxMode: 'intra', items: [item({ design: '12 Inch', qtyMilli: 2000 }), item({ design: 'Red', qtyMilli: 1000 })] });
  assert.deepEqual(l.subs, ['2 x 12 Inch', '1 Red']);
});

test('second check A: a number that belongs to one customer never stays for another; every way the customer can change', async () => {
  const { srv, owner } = await shop();
  let page;
  try {
    for (const name of ['Anil Traders', 'Bina Stores']) await addCustomer(owner, { book: 'ng', name, gstin: '' });
    const v = await addCustomer(owner, { book: 'ng', name: 'Verma Stores', gstin: '' });
    await owner.patch(`/api/customers/${v.id}`, { ...v, phone: '98765 33333' });
    page = await openPage(srv.base);
    await signIn(page);
    const pick = async (name) => {
      const search = await page.waitFor(() => page.doc.getElementById('cust'), 'the customer search');
      Object.getOwnPropertyDescriptor(page.w.HTMLInputElement.prototype, 'value').set.call(search, name.split(' ')[0]); search.dispatchEvent(new page.w.Event('input', { bubbles: true }));
      const b = await page.waitFor(() => [...page.doc.querySelectorAll('.pick-list button')].find((x) => x.textContent.startsWith(name)), name);
      b.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(60);
    };
    const change = async () => { await page.click('Change'); await page.sleep(40); };
    const kept = () => JSON.parse([...Array(page.w.sessionStorage.length).keys()].map((n) => page.w.sessionStorage.key(n)).filter((x) => x.startsWith('new-bill-')).map((x) => page.w.sessionStorage.getItem(x))[0] || 'null');
    const numbers = () => [page.value('Mobile number (optional)'), kept()?.wa?.phone ?? ''];
    const fresh = async () => { await page.go('#bills'); await page.sleep(40); page.w.sessionStorage.clear(); await page.go('#new?book=ng'); await page.waitText('Customer (optional)'); };

    // 1. Anil, a number typed for him, then Bina: cleared, WhatsApp too.
    await fresh(); await pick('Anil Traders'); await page.fill('Mobile number (optional)', '91234 56789'); await page.sleep(40);
    assert.deepEqual(numbers(), ['91234 56789', '91234 56789']);
    await change(); assert.deepEqual(numbers(), ['', ''], 'taken off: cleared');
    await pick('Bina Stores'); assert.deepEqual(numbers(), ['', ''], 'another customer: still empty');
    // 2. Anil with a number, then a typed name instead.
    await fresh(); await pick('Anil Traders'); await page.fill('Mobile number (optional)', '91234 56789');
    await change(); await page.fill('Buyer name', 'Walk-in buyer'); assert.deepEqual(numbers(), ['', '']);
    // 3. Typed before any customer, then Bina (no number): it stays, WhatsApp too.
    await fresh(); await page.fill('Mobile number (optional)', '91234 56789'); await page.sleep(40);
    await pick('Bina Stores'); assert.deepEqual(numbers(), ['91234 56789', '91234 56789'], 'typed first: stays');
    // ...and then Anil instead: it was Bina's now, so it goes.
    await change(); await pick('Anil Traders'); assert.deepEqual(numbers(), ['', '']);
    // 4. Anil with a number, then a new customer added without one.
    await fresh(); await pick('Anil Traders'); await page.fill('Mobile number (optional)', '91234 56789');
    await change(); await page.click('Add new customer'); await page.fill('Name', 'Chetan Kumar'); await page.click('Save customer');
    await page.waitFor(() => page.text().includes('Chetan Kumar') && !page.doc.querySelector('.quick'), 'the new customer picked');
    assert.deepEqual(numbers(), ['', '']);
    // 5. A customer with a saved number, then Bina: Verma's number goes.
    await fresh(); await pick('Verma Stores'); assert.equal(numbers()[0], '98765 33333');
    await change(); await pick('Bina Stores'); assert.deepEqual(numbers(), ['', '']);
    // 6. Another book takes the customer off, and the number with it.
    await fresh(); await pick('Anil Traders'); await page.fill('Mobile number (optional)', '91234 56789');
    [...page.doc.querySelectorAll('.segmented button')].find((b) => b.textContent === 'Customer with GSTIN').dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(60);
    assert.equal(page.doc.querySelector('.segmented [aria-pressed="true"]').textContent, 'Customer with GSTIN');
    assert.deepEqual(numbers(), ['', '']);
    // 7. A kept bill for Anil with his typed number, opened again, then Bina: cleared.
    const me = (await owner.get('/api/me')).body;
    const anil = (await owner.get('/api/customers?book=ng&q=Anil')).body.customers[0];
    await page.go('#bills'); await page.sleep(40);
    page.w.sessionStorage.clear();
    page.w.sessionStorage.setItem(`new-bill-${me.shop.id || me.shop.code}-${me.user.id}`, JSON.stringify({ book: 'ng', customer: anil, buyerName: 'Cash customer', buyerPhone: '91234 56789', buyerPhoneTyped: true, placeOfSupply: '23', meta: {}, note: '',
      wa: { send: false, phone: '91234 56789' }, lines: [{ key: 'a1', productId: '', designId: '', qty: '1', rate: '', typedRate: false, discountPct: '', unitIds: [] }], clientKey: key(), sent: null, startedBy: me.user.id }));
    await page.go('#new');
    await page.waitText('This is the bill you started earlier on this device.');
    assert.deepEqual(numbers(), ['91234 56789', '91234 56789'], 'opened as it was kept');
    await change(); await pick('Bina Stores');
    assert.deepEqual(numbers(), ['', '']);
    // Saved now, Bina's bill carries no number.
    await page.select('Line 1 product', 'Gift Hamper'); await page.fill('Line 1 Red quantity', '1');
    await page.click('Save bill'); await page.waitText('saved');
    const id = page.w.location.hash.split('/')[1].split('?')[0];
    const inv = (await owner.get(`/api/invoices/${id}`)).body;
    assert.equal(inv.buyer.name, 'Bina Stores');
    assert.equal(inv.buyer.phone, '');
  } finally { page?.close(); await srv.close(); }
});

test('second check C: a serial already on the bill, typed on another line, says where it is and changes nothing', async () => {
  const { srv, owner, mill } = await shop();
  let page;
  try {
    const u = (await owner.get(`/api/products/${mill.id}/units`)).body.units;
    page = await openPage(srv.base);
    await signIn(page);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Flour Mill Deluxe');
    await page.check(u[0].serial);
    await page.click('Add product line');
    await page.select('Line 2 product', 'Gift Hamper');
    await page.fill('Line 2 Red quantity', '1');
    await pickSerial(page, 'Line 2 product', u[0].serial);
    await page.waitText(`${u[0].serial} is already on line 1.`);
    assert.equal(box(page, 'Line 2 product').value, 'Gift Hamper', 'line 2 keeps its product');
    assert.equal(box(page, 'Line 2 Red quantity').value, '1');
    assert.equal(ticked(page, 0), 1);
  } finally { page?.close(); await srv.close(); }
});
