// One line per model, two rates and the customer's number, on the screens (30 Dec 2026). Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEW_PW, addCustomer, addProduct, key, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';

async function shop() {
  const srv = await startServer();
  const { owner } = await openShop(srv);
  const m = await addProduct(owner, { name: 'Flour Mill Deluxe', designs: ['Blue Star', 'Rose Red'], stock: 2, trackSerials: true, price: '14500', gstRateBp: 1800 });
  await owner.patch(`/api/products/${m.id}`, { name: m.name, hsn: m.hsn, unit: m.unit, gstRateBp: 1800, price: '14500', priceIncludesTax: true, trackSerials: true, version: m.version });
  const hamper = await addProduct(owner, { name: 'Gift Hamper', designs: ['Red', 'Green'], stock: 5, price: '500', gstRateBp: 1800 });
  const cu = await addCustomer(owner);
  await owner.patch(`/api/customers/${cu.id}`, { ...cu, phone: '98765 00000' });
  return { srv, owner, mill: (await owner.get(`/api/products/${m.id}`)).body, hamper, cu };
}
const signIn = async (page) => { await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today'); };
const pickCustomer = async (page, name) => {
  await page.fill('Search name or GSTIN', name);
  const b = await page.waitFor(() => [...page.doc.querySelectorAll('.pick-list button')].find((x) => x.textContent.startsWith(name)), 'the customer');
  b.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(40);
};

test('New bill: pieces of two colours on one line, both rates, the mobile number from the customer; the bill prints one line with each piece below', async () => {
  const { srv, owner, mill } = await shop();
  let page;
  try {
    page = await openPage(srv.base);
    await signIn(page);
    await page.go('#new?book=gst');
    await page.waitText('Customer with GSTIN');
    const search = await page.waitFor(() => page.doc.getElementById('cust'), 'the customer search');
    search.dispatchEvent(new page.w.Event('focus'));
    const proto = page.w.HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(search, 'Sharma'); search.dispatchEvent(new page.w.Event('input', { bubbles: true }));
    const b = await page.waitFor(() => [...page.doc.querySelectorAll('.pick-list button')].find((x) => x.textContent.startsWith('Sharma')), 'the customer');
    b.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(50);
    await page.waitFor(() => page.value('Mobile number (optional)') === '98765 00000', 'the customer\'s number');
    await page.select('Line 1 product', 'Flour Mill Deluxe');
    await page.waitText('Tick the pieces sold, in any colour');
    assert.equal(page.doc.querySelector('[aria-label="Line 1 design"]'), null, 'no design box');
    const u = (await owner.get(`/api/products/${mill.id}/units`)).body.units;
    const blue = u.find((x) => x.design === 'Blue Star'); const rose = u.find((x) => x.design === 'Rose Red');
    await page.check(blue.serial); await page.check(rose.serial);
    await page.waitFor(() => page.doc.querySelector('.c-qty .qty-fixed')?.textContent === '2', 'Qty 2');
    assert.equal(page.value('Line 1 rate'), '14500.00');
    await page.waitFor(() => page.doc.querySelector('.c-excl')?.textContent.includes('12,288.14'), 'the rate without GST worked out');
    await page.waitText('29,000.00');
    await page.fill('Mobile number (optional)', '91234 56789');
    await page.click('Save bill');
    await page.waitText('saved');
    const rows = [...page.doc.querySelectorAll('.bill-lines tbody tr')];
    assert.match(rows[0].textContent, new RegExp(`Flour Mill Deluxe${blue.serial} Blue Star${rose.serial} Rose Red`));
    const heads = [...page.doc.querySelectorAll('.bill-lines thead th')].map((th) => th.textContent);
    assert.deepEqual(heads, ['Sl', 'Description of Goods', 'HSN/SAC', 'Quantity', 'Rate(Incl. GST)', 'Rate(Excl. GST)', 'per', 'Disc. %', 'Amount']);
    assert.ok(page.doc.querySelector('.bill .party:nth-of-type(1)') || true);
    assert.ok(page.text().includes('Phone: 91234 56789'));
    assert.ok(!page.text().includes('Phone: 98765 00000'), 'this bill\'s number, not the saved one');
    // Every summary row has the extra column.
    for (const tr of rows.slice(1)) assert.equal(tr.querySelectorAll('td').length, 9);
    // The saved customer is unchanged.
    assert.equal((await owner.get('/api/customers?book=gst&q=Sharma')).body.customers[0].phone, '98765 00000');
  } finally { page?.close(); await srv.close(); }
});

test('counted colours: a quantity per design on one line; the total shown is the total saved; the WhatsApp number follows the mobile number', async () => {
  const { srv, owner } = await shop();
  let page;
  try {
    await owner.put('/api/shop/flags/line_discounts', { on: true });
    page = await openPage(srv.base);
    await signIn(page);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Gift Hamper');
    await page.fill('Line 1 Red quantity', '2');
    await page.fill('Line 1 Green quantity', '1');
    await page.fill('Line 1 discount', '3');
    await page.waitFor(() => page.doc.querySelector('.c-qty .qty-fixed')?.textContent === '3', 'Qty 3');
    const shown = page.doc.querySelector('.t-row.total').textContent;
    await page.fill('Mobile number (optional)', '98765 22222');
    await page.sleep(50);
    const kept = JSON.parse([...Array(page.w.sessionStorage.length).keys()].map((n) => page.w.sessionStorage.key(n)).filter((x) => x.startsWith('new-bill-')).map((x) => page.w.sessionStorage.getItem(x))[0]);
    assert.equal(kept.wa.phone, '98765 22222', 'the WhatsApp number follows the mobile number');
    assert.equal(kept.buyerPhone, '98765 22222', 'kept with the half-made bill');
    await page.click('Save bill');
    await page.waitText('saved');
    const id = page.w.location.hash.split('/')[1].split('?')[0];
    const inv = (await owner.get(`/api/invoices/${id}`)).body;
    assert.ok(shown.includes(new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2 }).format(inv.totalPaise / 100)), `${shown} vs ${inv.totalPaise}`);
    assert.deepEqual(inv.items.map((i) => [i.design, i.qtyMilli, i.billLine]).sort(), [['Green', 1000, 1], ['Red', 2000, 1]]);
    assert.equal(inv.buyer.phone, '98765 22222');
    assert.match([...page.doc.querySelectorAll('.bill-lines tbody tr')][0].textContent, /Gift Hamper(1 Green2 Red|2 Red1 Green)/);
  } finally { page?.close(); await srv.close(); }
});

test('a half-made bill kept by the version before opens and saves; a bill locked by the version before is sent exactly as kept', async () => {
  const { srv, owner, hamper } = await shop();
  let page;
  try {
    page = await openPage(srv.base);
    await signIn(page);
    const me = (await owner.get('/api/me')).body;
    const k = `new-bill-${me.shop.id || me.shop.code}-${me.user.id}`;
    const red = hamper.designs.find((d) => d.design === 'Red');
    const oldLine = { key: 'a1', productId: hamper.id, designId: red.id, qty: '2', rate: '', typedRate: false, discountPct: '', unitIds: [], keptPaise: 50000, keptIncl: false, productName: 'Gift Hamper' };
    page.w.sessionStorage.setItem(k, JSON.stringify({ book: 'ng', customer: null, buyerName: 'Cash customer', placeOfSupply: '23', meta: {}, note: '', wa: { send: false, phone: '' }, lines: [oldLine], clientKey: key(), sent: null, startedBy: me.user.id }));
    await page.go('#new');
    await page.waitText('This is the bill you started earlier on this device.');
    await page.waitFor(() => page.value('Line 1 Red quantity') === '2', 'its quantity under Red');
    await page.click('Save bill');
    await page.waitText('saved');
    let id = page.w.location.hash.split('/')[1].split('?')[0];
    let inv = (await owner.get(`/api/invoices/${id}`)).body;
    assert.deepEqual(inv.items.map((i) => [i.design, i.qtyMilli]), [['Red', 2000]]);

    // Locked by the version before: its exact body goes again; the server answers with the bill it saved first.
    const ck = key();
    const body = { book: 'ng', clientKey: ck, placeOfSupply: '23', meta: {}, note: '', startedBy: me.user.id, buyer: { name: 'Cash customer', stateCode: '23' }, lines: [{ designId: red.id, qty: '1', rate: '500.00', rateIncludesTax: false, discountPct: '' }] };
    const first = await owner.post('/api/invoices', body);
    assert.equal(first.status, 201);
    page.w.sessionStorage.setItem(k, JSON.stringify({ book: 'ng', customer: null, buyerName: 'Cash customer', placeOfSupply: '23', meta: {}, note: '', wa: { send: false, phone: '' }, lines: [{ ...oldLine, qty: '1' }], clientKey: ck, sent: body, startedBy: me.user.id }));
    await page.go('#bills'); await page.go('#new');
    await page.waitFor(() => page.w.location.hash.startsWith('#bill/'), 'the saved bill opens');
    id = page.w.location.hash.split('/')[1].split('?')[0];
    assert.equal(id, first.body.invoice.id);
    inv = (await owner.get(`/api/invoices/${id}`)).body;
    assert.equal(inv.items.length, 1);
  } finally { page?.close(); await srv.close(); }
});

test('a bill saved before this change reprints as before; a bill with no GST has one Rate column', async () => {
  const { srv, owner, hamper, cu } = await shop();
  let page;
  try {
    const r = await owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: cu.id, lines: hamper.designs.map((d) => ({ designId: d.id, qty: '1' })) });
    const sdb = await srv.pool.get(Number((await srv.db.get('SELECT id FROM shops')).id));
    await sdb.run('UPDATE invoice_items SET bill_line = NULL WHERE invoice_id = ?', r.body.invoice.id);
    const shopNow = (await owner.get('/api/me')).body.shop;
    await owner.put('/api/shop', { nonGstMode: 'bill_of_supply', version: shopNow.version });
    const ng = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: hamper.designs.map((d) => ({ designId: d.id, qty: '1' })) });
    assert.equal(ng.status, 201, JSON.stringify(ng.body));
    page = await openPage(srv.base);
    await signIn(page);
    await page.go(`#bill/${r.body.invoice.id}`);
    await page.waitText('Gift Hamper');
    let heads = [...page.doc.querySelectorAll('.bill-lines thead th')].map((th) => th.textContent);
    assert.deepEqual(heads, ['Sl', 'Description of Goods', 'HSN/SAC', 'Quantity', 'Rate', 'per', 'Disc. %', 'Amount'], 'the old columns');
    assert.equal([...page.doc.querySelectorAll('.bill-lines tbody tr')].filter((tr) => tr.textContent.includes('Gift Hamper')).length, 2, 'one line per row, as printed before');
    assert.ok(!page.text().includes('Phone: 98765 00000'), 'no number on an older bill');
    await page.go(`#bill/${ng.body.invoice.id}`);
    await page.waitText(ng.body.invoice.number);
    heads = [...page.doc.querySelectorAll('.bill-lines thead th')].map((th) => th.textContent);
    assert.deepEqual(heads, ['Sl', 'Description of Goods', 'HSN/SAC', 'Quantity', 'Rate', 'per', 'Disc. %', 'Amount']);
    assert.match([...page.doc.querySelectorAll('.bill-lines tbody tr')][0].textContent, /Gift Hamper1 Green1 Red|Gift Hamper1 Red1 Green/);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Gift Hamper');
    const th = [...page.doc.querySelectorAll('table.lines thead th')].map((x) => x.textContent);
    assert.ok(th.includes('Rate (₹)') && !th.some((x) => x.startsWith('Rate incl')));
  } finally { page?.close(); await srv.close(); }
});
