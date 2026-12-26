import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addCustomer, addProduct, key, login, GOOD_PW, NEW_PW, openShop, startServer, withCheck } from './helpers.js';

const bill = (c, body) => c.post('/api/invoices', { clientKey: key(), ...body });

test('a GST bill within the state charges CGST and SGST; to another state IGST; amounts match a real invoice', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const mill = await addProduct(owner, { name: 'Atta Chakki Classic 200', price: '10338.98', designs: ['Blue Star'], stock: 20 });
    const talky = await addProduct(owner, { name: 'Atta Chakki Pro 300', price: '10932.20', designs: ['Purple Star'], stock: 20 });
    const hamper = await addProduct(owner, { name: 'Hamper', price: '254.24', designs: [], stock: 20 });
    const local = await addCustomer(owner);
    const gujarat = await addCustomer(owner, { name: 'Ahmedabad Buyer', gstin: withCheck('24AAACK4821F1Z') });
    const lines = [{ designId: mill.designs[0].id, qty: '5' }, { designId: talky.designs[0].id, qty: '5' }, { designId: hamper.designs[0].id, qty: '10' }];

    const inter = (await bill(owner, { book: 'gst', customerId: gujarat.id, lines })).body.invoice;
    // The same figures as a sample invoice: 1,08,898.30 + IGST 19,601.69, round off 0.01, total 1,28,500.
    assert.equal(inter.taxablePaise, 10889830);
    assert.equal(inter.igstPaise, 1960169);
    assert.equal(inter.cgstPaise + inter.sgstPaise, 0);
    assert.equal(inter.roundOffPaise, 1);
    assert.equal(inter.totalPaise, 12850000);
    assert.equal(inter.taxMode, 'inter');
    assert.equal(inter.placeOfSupply, '24');

    const intra = (await bill(owner, { book: 'gst', customerId: local.id, lines })).body.invoice;
    assert.equal(intra.taxMode, 'intra');
    assert.equal(intra.igstPaise, 0);
    assert.equal(intra.cgstPaise, intra.sgstPaise);
    assert.equal(intra.items.length, 3);
    assert.equal(intra.items[0].hsn, '8437');
    assert.equal(intra.number, 'GST/26-27/0002');
  } finally { await srv.close(); }
});

test('numbers run 0001, 0002… per book, restart each April, and never repeat for a retried save', async () => {
  const srv = await startServer({ now: Date.UTC(2027, 2, 31, 10) }); // 31 March 2027, India time
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { stock: 50 });
    const c = await addCustomer(owner);
    const d = p.designs[0].id;
    const n1 = (await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: d, qty: '1' }] })).body.invoice;
    const ng1 = (await bill(owner, { book: 'ng', buyer: { name: 'Walk-in' }, lines: [{ designId: d, qty: '1' }] })).body.invoice;
    const k = key();
    const n2 = await bill(owner, { book: 'gst', customerId: c.id, clientKey: k, lines: [{ designId: d, qty: '1' }] });
    const again = await bill(owner, { book: 'gst', customerId: c.id, clientKey: k, lines: [{ designId: d, qty: '1' }] });
    assert.deepEqual([n1.number, ng1.number, n2.body.invoice.number], ['GST/26-27/0001', 'NG/26-27/0001', 'GST/26-27/0002']);
    assert.equal(n2.status, 201); assert.equal(again.status, 200);
    assert.equal(again.body.replayed, true);
    assert.equal(again.body.invoice.id, n2.body.invoice.id, 'a retried save returns the same bill');
    assert.equal((await owner.get(`/api/products/${p.id}`)).body.stockMilli, 100000 - 3000, 'stock taken once');
    srv.clock.advance(24 * 3600_000); // 1 April 2027
    const april = (await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: d, qty: '1' }] })).body.invoice;
    assert.equal(april.number, 'GST/27-28/0001');
    assert.equal(april.date, '2027-04-01');
    assert.ok(april.number.length <= 16, 'GST rules allow 16 characters');
  } finally { await srv.close(); }
});

test('a bill can\'t take stock below zero; nothing is saved then, not even its number', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { stock: 2, designs: ['Blue'] });
    const q = await addProduct(owner, { name: 'Other', stock: 10, designs: [] });
    const c = await addCustomer(owner);
    const r = await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: q.designs[0].id, qty: '1' }, { designId: p.designs[0].id, qty: '3' }] });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'insufficient_stock');
    assert.match(r.body.error.message, /Atta Chakki Classic 200 \(Blue\) has only 2 left/);
    assert.equal((await owner.get(`/api/products/${q.id}`)).body.stockMilli, 10000, 'the other line was not taken either');
    const ok = await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: p.designs[0].id, qty: '2' }] });
    assert.equal(ok.body.invoice.number, 'GST/26-27/0001', 'the failed bill used no number');
    // The owner may allow selling into negative stock.
    assert.equal((await owner.put('/api/shop/flags/allow_negative_stock', { on: true })).status, 200);
    const neg = await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: p.designs[0].id, qty: '1' }] });
    assert.equal(neg.status, 201);
    assert.equal((await owner.get(`/api/products/${p.id}`)).body.stockMilli, -1000);
  } finally { await srv.close(); }
});

test('serial-numbered pieces: each sold once, listed under the product, back in stock when the bill is cancelled', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { trackSerials: true, stock: 3, designs: ['Blue Star', 'Amber'] });
    assert.equal(p.stockMilli, 6000);
    const units = (await owner.get(`/api/products/${p.id}/units`)).body.units;
    assert.equal(units.length, 6);
    const c = await addCustomer(owner);
    const blue = units.filter((u) => u.design === 'Blue Star').slice(0, 2);
    const r = await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: blue[0].variantId, unitIds: blue.map((u) => u.id) }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.invoice.items[0].serials.map((s) => s.serial), blue.map((u) => u.serial));
    assert.equal(r.body.invoice.items[0].qtyMilli, 2000);
    const twice = await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: blue[0].variantId, unitIds: [blue[0].id] }] });
    assert.equal(twice.status, 409);
    const wrongDesign = units.find((u) => u.design === 'Amber');
    assert.equal((await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: blue[0].variantId, unitIds: [wrongDesign.id] }] })).status, 400);
    assert.equal((await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: blue[0].variantId, qty: '1' }] })).status, 400, 'serials must be picked');
    assert.equal((await owner.get(`/api/products/${p.id}/units`)).body.units.length, 4);
    const dup = await owner.post('/api/stock/receipts', { lines: [{ designId: blue[0].variantId, serials: [blue[0].serial] }] });
    assert.equal(dup.status, 409, 'a serial already known can\'t be added again');
    const cancel = await owner.post(`/api/invoices/${r.body.invoice.id}/cancel`, { reason: 'Customer returned' });
    assert.equal(cancel.status, 200);
    assert.equal((await owner.get(`/api/products/${p.id}/units`)).body.units.length, 6);
  } finally { await srv.close(); }
});

test('cancelling: keeps the number, returns stock, fixes the day\'s totals, once only, owners only unless allowed', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { stock: 5, designs: [] });
    const c = await addCustomer(owner);
    const inv = (await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: p.designs[0].id, qty: '2' }] })).body.invoice;
    let dash = (await owner.get('/api/dashboard')).body;
    assert.equal(dash.totals.gst.invoices, 1);
    assert.equal(dash.totals.gst.totalPaise, inv.totalPaise);
    await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW });
    const ravi = await login(srv.base, 'ravi'); await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
    assert.equal((await ravi.post(`/api/invoices/${inv.id}/cancel`, { reason: 'x' })).status, 403);
    assert.equal((await owner.post(`/api/invoices/${inv.id}/cancel`, { reason: '' })).status, 400, 'a reason is needed');
    const done = await owner.post(`/api/invoices/${inv.id}/cancel`, { reason: 'Wrong customer' });
    assert.equal(done.body.status, 'cancelled');
    assert.equal(done.body.number, inv.number);
    assert.equal((await owner.post(`/api/invoices/${inv.id}/cancel`, { reason: 'again' })).status, 409);
    assert.equal((await owner.get(`/api/products/${p.id}`)).body.stockMilli, 5000);
    dash = (await owner.get('/api/dashboard')).body;
    assert.equal(dash.totals.gst.invoices, 0);
    assert.equal(dash.totals.gst.totalPaise, 0);
    const hist = (await owner.get(`/api/products/${p.id}/history`)).body.movements.map((m) => m.kind);
    assert.deepEqual(hist, ['sale_cancelled', 'sale', 'purchase']);
    // The owner can let staff cancel.
    const inv2 = (await bill(ravi, { book: 'gst', customerId: c.id, lines: [{ designId: p.designs[0].id, qty: '1' }] })).body.invoice;
    await owner.put('/api/shop/flags/staff_can_cancel', { on: true });
    assert.equal((await ravi.post(`/api/invoices/${inv2.id}/cancel`, { reason: 'mistake' })).status, 200);
  } finally { await srv.close(); }
});

test('customer without GSTIN: a registered shop charges GST by default; a bill of supply only when the owner picks it', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { price: '1000', stock: 10, designs: [] });
    // Default for a shop with a GSTIN: a tax invoice with CGST and SGST inside the state.
    const b2c = (await bill(owner, { book: 'ng', buyer: { name: 'Walk-in' }, lines: [{ designId: p.designs[0].id, qty: '2' }] })).body.invoice;
    assert.equal(b2c.kind, 'tax_invoice');
    assert.equal(b2c.number, 'NG/26-27/0001');
    assert.equal(b2c.cgstPaise, 18000);
    assert.equal(b2c.sgstPaise, 18000);
    assert.equal(b2c.totalPaise, 236000);
    // To another state: IGST.
    const far = (await bill(owner, { book: 'ng', buyer: { name: 'Traveller', stateCode: '27' }, placeOfSupply: '27', lines: [{ designId: p.designs[0].id, qty: '1' }] })).body.invoice;
    assert.equal(far.igstPaise, 18000);
    assert.equal(far.cgstPaise + far.sgstPaise, 0);
    // The owner can choose bills of supply (exempt goods or composition dealer): no tax, printed as a bill of supply.
    const shop = (await owner.get('/api/me')).body.shop;
    assert.equal(shop.nonGstMode, 'tax_invoice');
    assert.equal((await owner.put('/api/shop', { version: shop.version, nonGstMode: 'bill_of_supply' })).status, 200);
    const bos = (await bill(owner, { book: 'ng', buyer: { name: 'Walk-in' }, lines: [{ designId: p.designs[0].id, qty: '2' }] })).body.invoice;
    assert.equal(bos.kind, 'bill_of_supply');
    assert.equal(bos.totalPaise, 200000);
    // Bills saved before the change keep their tax.
    assert.equal((await owner.get(`/api/invoices/${b2c.id}`)).body.cgstPaise, 18000);
    const ngCust = await addCustomer(owner, { book: 'ng', name: 'Anil Kumar', gstin: '' });
    assert.equal(ngCust.gstin, null);
    assert.equal((await bill(owner, { book: 'gst', customerId: ngCust.id, lines: [{ designId: p.designs[0].id, qty: '1' }] })).status, 400, 'with-GSTIN bills need a customer with GSTIN');
    await owner.put('/api/shop/flags/non_gst_billing', { on: false });
    assert.equal((await bill(owner, { book: 'ng', buyer: { name: 'X' }, lines: [{ designId: p.designs[0].id, qty: '1' }] })).status, 403);
  } finally { await srv.close(); }
});

test('a shop with no GSTIN charges no GST, whatever the setting, and cannot bill as a registered seller', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv, { gstin: '' });
    const p = await addProduct(owner, { price: '1000', stock: 10, designs: [] });
    const r = await bill(owner, { book: 'ng', buyer: { name: 'Walk-in' }, lines: [{ designId: p.designs[0].id, qty: '2' }] });
    assert.equal(r.status, 201);
    assert.equal(r.body.invoice.kind, 'bill_of_supply');
    assert.equal(r.body.invoice.cgstPaise + r.body.invoice.sgstPaise + r.body.invoice.igstPaise, 0);
    assert.equal(r.body.invoice.totalPaise, 200000);
  } finally { await srv.close(); }
});

test('GSTR-1 exports: taxed bills without GSTIN go to B2CS, or to B2CL when inter-state above 1 lakh; B2B stays GSTIN only', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { price: '100000', stock: 10, designs: [] }); // 1,18,000 with GST
    const line = [{ designId: p.designs[0].id, qty: '1' }];
    const local = (await bill(owner, { book: 'ng', buyer: { name: 'Local' }, lines: line })).body.invoice;
    const large = (await bill(owner, { book: 'ng', buyer: { name: 'Far', stateCode: '27' }, placeOfSupply: '27', lines: line })).body.invoice;
    const cheap = await addProduct(owner, { name: 'Small', price: '100', stock: 10, designs: [] });
    (await bill(owner, { book: 'ng', buyer: { name: 'Far small', stateCode: '27' }, placeOfSupply: '27', lines: [{ designId: cheap.designs[0].id, qty: '1' }] }));
    const q = `from=${local.date}&to=${local.date}`;
    const b2cs = (await owner.get(`/api/exports/b2cs.csv?${q}`)).text;
    const b2cl = (await owner.get(`/api/exports/b2cl.csv?${q}`)).text;
    const b2b = (await owner.get(`/api/exports/b2b.csv?${q}`)).text;
    assert.match(b2cs, /OE,23-Madhya Pradesh,,18\.00,100000\.00/);
    assert.match(b2cs, /OE,27-Maharashtra,,18\.00,100\.00/);
    assert.ok(!b2cs.includes('100100'), 'the large inter-state bill is not summed into B2CS');
    assert.ok(b2cl.includes(large.number) && b2cl.includes('118000.00'));
    assert.ok(!b2cl.includes(local.number), 'a bill inside the state is never B2CL');
    assert.equal(b2b.trim().split('\n').length, 1, 'no B2B rows without a GSTIN');
  } finally { await srv.close(); }
});

test('bad bills are refused with a clear message and change nothing', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { stock: 5, designs: [] });
    const c = await addCustomer(owner);
    const d = p.designs[0].id;
    const cases = [
      { book: 'xx', customerId: c.id, lines: [{ designId: d, qty: '1' }] },
      { book: 'gst', lines: [{ designId: d, qty: '1' }] },
      { book: 'gst', customerId: c.id, lines: [] },
      { book: 'gst', customerId: c.id, lines: [{ designId: d, qty: '0' }] },
      { book: 'gst', customerId: c.id, lines: [{ designId: d, qty: '-2' }] },
      { book: 'gst', customerId: c.id, lines: [{ designId: d, qty: '1e5' }] },
      { book: 'gst', customerId: c.id, lines: [{ designId: d, qty: '1', rate: 'abc' }] },
      { book: 'gst', customerId: c.id, lines: [{ designId: d, qty: '1', discountPct: 150 }] },
      { book: 'gst', customerId: c.id, lines: [{ designId: 'nope', qty: '1' }] },
      { book: 'gst', customerId: c.id, lines: Array.from({ length: 101 }, () => ({ designId: d, qty: '1' })) },
      { book: 'gst', customerId: c.id, lines: [{ designId: d, qty: '1' }], meta: { vehicleNo: 'x'.repeat(101) } },
      { book: 'gst', customerId: c.id, lines: [{ designId: d, qty: '1' }], clientKey: 'short' },
    ];
    for (const body of cases) {
      const r = await owner.post('/api/invoices', { clientKey: key(), ...body });
      assert.ok([400, 403].includes(r.status), `${JSON.stringify(body).slice(0, 80)} → ${r.status}`);
    }
    assert.equal((await owner.get(`/api/products/${p.id}`)).body.stockMilli, 5000);
    // Text is stored as text: markup is kept literally, never run.
    const x = await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: d, qty: '1' }], note: '<script>alert(1)</script>', meta: { vehicleNo: "MP07'; DROP TABLE invoices;--" } });
    assert.equal(x.status, 201);
    const got = (await owner.get(`/api/invoices/${x.body.invoice.id}`)).body;
    assert.equal(got.note, '<script>alert(1)</script>');
    assert.equal(got.meta.vehicleNo, "MP07'; DROP TABLE invoices;--");
    assert.equal(got.number, 'GST/26-27/0001');
  } finally { await srv.close(); }
});

test('discounts, rates that include GST, decimal quantities, and the discount switch', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const wire = await addProduct(owner, { name: 'Copper wire', price: '118', stock: 100, designs: [] });
    const c = await addCustomer(owner);
    const r = (await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: wire.designs[0].id, qty: '2.5', rate: '100', discountPct: 10 }] })).body.invoice;
    assert.equal(r.items[0].taxablePaise, 22500); // 2.5 × 100 = 250, less 10%
    assert.equal(r.cgstPaise, 2025);
    await owner.put('/api/shop/flags/line_discounts', { on: false });
    assert.equal((await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: wire.designs[0].id, qty: '1', discountPct: 5 }] })).status, 400);
    const incl = (await owner.post('/api/products', { name: 'Fan', price: '1180', gstRateBp: 1800, unit: 'No.', priceIncludesTax: true })).body;
    await owner.post('/api/stock/receipts', { lines: [{ designId: incl.designs[0].id, qty: '3' }] });
    const t = (await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: incl.designs[0].id, qty: '1' }] })).body.invoice;
    assert.equal(t.taxablePaise, 100000);
    assert.equal(t.totalPaise, 118000);
  } finally { await srv.close(); }
});

test('GST return files: B2B lines per rate, HSN summary, and formulas made harmless', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { price: '1000', stock: 10, designs: [] });
    const c = await addCustomer(owner, { name: '=HYPERLINK("http://evil")' });
    await bill(owner, { book: 'gst', customerId: c.id, lines: [{ designId: p.designs[0].id, qty: '2' }] });
    const b2b = await owner.get('/api/exports/b2b.csv?from=2026-12-01&to=2026-12-31');
    assert.equal(b2b.status, 200);
    assert.match(b2b.headers.get('content-type'), /text\/csv/);
    const rows = b2b.text.trim().split('\r\n');
    assert.equal(rows.length, 2);
    assert.match(rows[1], /GST\/26-27\/0001,25-Dec-2026,2360\.00,23-Madhya Pradesh,N,,Regular B2B,,18\.00,2000\.00,0\.00/);
    assert.match(rows[1], /"'=HYPERLINK\(""http:\/\/evil""\)"/, 'a formula is turned into text');
    // A sale to a customer without GSTIN goes to the B2C part of the HSN summary, never the B2B part.
    await bill(owner, { book: 'ng', buyer: { name: 'Walk-in' }, lines: [{ designId: p.designs[0].id, qty: '1' }] });
    const hsn = (await owner.get('/api/exports/hsn_b2b.csv?from=2026-12-01&to=2026-12-31')).text.trim().split('\r\n');
    assert.equal(hsn.length, 2);
    assert.match(hsn[1], /^8437,Atta Chakki Classic 200,NOS-NUMBERS,2,2360\.00,18\.00,2000\.00,0\.00,180\.00,180\.00,0\.00$/);
    const hsnB2c = (await owner.get('/api/exports/hsn_b2c.csv?from=2026-12-01&to=2026-12-31')).text.trim().split('\r\n');
    assert.equal(hsnB2c.length, 2);
    assert.match(hsnB2c[1], /^8437,Atta Chakki Classic 200,NOS-NUMBERS,1,1180\.00,18\.00,1000\.00/);
    assert.equal((await owner.get('/api/exports/hsn.csv?from=2026-12-01&to=2026-12-31')).status, 400);
    assert.equal((await owner.get('/api/exports/b2b.csv?from=bad&to=2026-12-31')).status, 400);
  } finally { await srv.close(); }
});
