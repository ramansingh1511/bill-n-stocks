// One line per model, two rates and the customer's number on the bill (30 Dec 2026). Made-up names and numbers only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { addCustomer, addProduct, key, openShop, startServer } from './helpers.js';
import { billLines, computeInvoice, printedRates } from '../shared/gst.js';
import { renderBillPdf } from '../src/lib/billPdf.js';

/** Every text the PDF writer is given for one bill. */
async function pdfTexts(inv) {
  const texts = []; const orig = PDFDocument.prototype.text;
  PDFDocument.prototype.text = function text(t, ...a) { texts.push(String(t)); return orig.call(this, t, ...a); };
  try { await renderBillPdf(inv); } finally { PDFDocument.prototype.text = orig; }
  return texts;
}

async function shop() {
  const srv = await startServer();
  const { owner, shop: s, admin } = await openShop(srv);
  // GST inside the price, as the sample invoice: ₹14,500 a piece with 18% GST.
  const mill = await addProduct(owner, { name: 'Flour Mill Deluxe', designs: ['Blue Star', 'Rose Red'], stock: 6, trackSerials: true, price: '14500', gstRateBp: 1800 });
  await owner.patch(`/api/products/${mill.id}`, { name: mill.name, hsn: mill.hsn, unit: mill.unit, gstRateBp: 1800, price: '14500', priceIncludesTax: true, trackSerials: true, version: mill.version });
  const fan = await addProduct(owner, { name: 'Gift Hamper', designs: ['Red', 'Green'], stock: 5, price: '500', gstRateBp: 1800 });
  const cu = await addCustomer(owner);
  return { srv, owner, admin, code: s.code, mill: (await owner.get(`/api/products/${mill.id}`)).body, fan, cu };
}
const units = async (c, id) => (await c.get(`/api/products/${id}/units`)).body.units;
const bill = (c, body) => c.post('/api/invoices', { book: 'gst', clientKey: key(), ...body });

test('two colours of one model are one printed line, with each piece and colour below; totals and tax are as before', async () => {
  const { srv, owner, mill, cu } = await shop();
  try {
    const u = await units(owner, mill.id);
    const blue = u.find((x) => x.design === 'Blue Star'); const rose = u.find((x) => x.design === 'Rose Red');
    const r = await bill(owner, { customerId: cu.id, lines: [{ designId: blue.variantId, unitIds: [blue.id] }, { designId: rose.variantId, unitIds: [rose.id] }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const inv = r.body.invoice;
    assert.deepEqual(inv.items.map((i) => i.billLine), [1, 1]);
    const [l] = billLines(inv);
    assert.equal(l.qtyMilli, 2000);
    assert.deepEqual(l.subs, [`${blue.serial} Blue Star`, `${rose.serial} Rose Red`]);
    assert.equal(l.rateIncl, 1450000);
    assert.equal(l.rateExcl, 1228814);
    // The same two rows, worked out as before this change: the same total and tax.
    const before = computeInvoice(inv.items.map((i) => ({ qtyMilli: i.qtyMilli, ratePaise: i.ratePaise, discountBp: i.discountBp, gstRateBp: i.gstRateBp, rateIncludesTax: i.rateIncludesTax, hsn: i.hsn })), 'intra');
    assert.deepEqual([inv.taxablePaise, inv.cgstPaise, inv.totalPaise], [before.taxablePaise, before.cgstPaise, before.totalPaise]);
    assert.equal(l.taxablePaise, inv.taxablePaise);
    // The PDF: the name once, each piece below, both rates.
    const t = await pdfTexts(inv);
    assert.equal(t.filter((x) => x === 'Flour Mill Deluxe').length, 1);
    assert.ok(t.includes(`${blue.serial} Blue Star`) && t.includes(`${rose.serial} Rose Red`));
    assert.ok(t.includes('Rate incl. GST') && t.includes('Rate') && !t.includes('Rate excl. GST') && t.includes('14,500.00') && t.includes('12,288.14'));
    // Cancelling puts each piece back.
    assert.equal((await owner.post(`/api/invoices/${inv.id}/cancel`, { reason: 'Test' })).status, 200);
    assert.equal((await units(owner, mill.id)).length, u.length);
  } finally { await srv.close(); }
});

test('other price, GST setting or discount makes another line; the same product sent twice at one price is one line; colours without serials read "2 Red"', async () => {
  const { srv, owner, fan, mill, cu } = await shop();
  try {
    await owner.put('/api/shop/flags/line_discounts', { on: true });
    const red = fan.designs.find((x) => x.design === 'Red'); const green = fan.designs.find((x) => x.design === 'Green');
    let r = await bill(owner, { customerId: cu.id, lines: [{ designId: red.id, qty: '2' }, { designId: green.id, qty: '1' }, { designId: red.id, qty: '1', rate: '450' }, { designId: green.id, qty: '1', discountPct: '5' }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.invoice.items.map((i) => i.billLine), [1, 1, 2, 3]);
    const ls = billLines(r.body.invoice);
    assert.deepEqual(ls[0].subs, ['2 Red', '1 Green']);
    assert.deepEqual(ls[1].subs, ['Red']);
    assert.equal(ls[0].rateIncl, 59000); assert.equal(ls[0].rateExcl, 50000);
    // The same product on two body lines at one price: one printed line (an older page, or a line added twice).
    r = await bill(owner, { customerId: cu.id, lines: [{ designId: red.id, qty: '1' }, { designId: red.id, qty: '1' }] });
    assert.deepEqual(r.body.invoice.items.map((i) => i.billLine), [1, 1]);
    assert.deepEqual(billLines(r.body.invoice)[0].subs, ['1 Red', '1 Red']);
    // More than 10 pieces: serials of one design share a row.
    await owner.post('/api/stock/receipts', { lines: [{ designId: mill.designs[0].id, serials: Array.from({ length: 10 }, (_, k) => `ZX-${100 + k}`) }] });
    const u = (await units(owner, mill.id)).filter((x) => x.design === 'Blue Star').slice(0, 11);
    r = await bill(owner, { customerId: cu.id, lines: [{ designId: mill.designs[0].id, unitIds: u.map((x) => x.id) }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const [big] = billLines(r.body.invoice);
    assert.equal(big.subs.length, 1);
    assert.match(big.subs[0], /, .* Blue Star$/);
  } finally { await srv.close(); }
});

test('rates: GST extra, GST inside, IGST, 0% and a bill with no GST; the sample invoice comes out to the paisa', () => {
  const rows = (o) => [{ qtyMilli: 1000, ratePaise: 1320000, discountBp: 0, gstRateBp: 1800, rateIncludesTax: true, hsn: '843780', ...o }];
  // The user's sample: ₹13,200 and ₹13,900 with GST inside, IGST.
  for (const [rate, excl] of [[1320000, 1118644], [1390000, 1177966]]) {
    const c = computeInvoice(rows({ ratePaise: rate }), 'inter');
    assert.equal(printedRates(c.lines, 'inter').rateExcl, excl);
    assert.equal(printedRates(c.lines, 'inter').rateIncl, rate);
  }
  const extra = computeInvoice(rows({ rateIncludesTax: false, ratePaise: 50000 }), 'intra');
  assert.deepEqual(printedRates(extra.lines, 'intra'), { rateIncl: 59000, rateExcl: 50000 });
  const zero = computeInvoice(rows({ gstRateBp: 0, ratePaise: 50000 }), 'intra');
  assert.deepEqual(printedRates(zero.lines, 'intra'), { rateIncl: 50000, rateExcl: 50000 });
  const none = computeInvoice(rows({ ratePaise: 50000 }), 'none');
  assert.deepEqual(printedRates(none.lines, 'none'), { rateIncl: 50000, rateExcl: 50000 });
  // Three colours at ₹100 with GST inside: the rate without GST is worked out row by row (84.74 × 3 = 254.22).
  const three = computeInvoice([1, 2, 3].map(() => rows({ ratePaise: 10000 })[0]), 'intra');
  assert.equal(printedRates(three.lines, 'intra').rateExcl, 8474);
  assert.equal(three.taxablePaise, 25422);
});

test('random bills of many designs: the total the page shows is the total saved; grouped sums are the bill\'s sums', async () => {
  const { srv, owner, fan, cu } = await shop();
  try {
    await owner.post('/api/stock/receipts', { lines: fan.designs.map((d) => ({ designId: d.id, qty: '500' })) });
    let s = 3; const rnd = (n) => { s = (s * 1103515245 + 12345) % 2147483648; return s % n; };
    for (let t = 0; t < 25; t += 1) {
      const lines = []; const rate = (100 + rnd(50000) / 100).toFixed(2);
      for (const d of fan.designs) if (rnd(3)) lines.push({ designId: d.id, qty: String(1 + rnd(4)), rate, rateIncludesTax: Boolean(rnd(2)) });
      if (!lines.length) continue;
      const shown = computeInvoice(lines.map((l) => ({ qtyMilli: Number(l.qty) * 1000, ratePaise: Math.round(Number(l.rate) * 100), discountBp: 0, gstRateBp: 1800, rateIncludesTax: l.rateIncludesTax, hsn: fan.hsn })), 'intra');
      const r = await bill(owner, { customerId: cu.id, lines, expectedTotalPaise: shown.totalPaise });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const g = billLines(r.body.invoice);
      assert.equal(g.reduce((a, l) => a + l.taxablePaise, 0), r.body.invoice.taxablePaise);
      assert.equal(g.reduce((a, l) => a + l.amountPaise, 0), r.body.invoice.totalPaise - r.body.invoice.roundOffPaise);
    }
  } finally { await srv.close(); }
});

test('GST files are the same whether a bill has the new line numbers or not', async () => {
  const { srv, owner, fan, cu } = await shop();
  try {
    await bill(owner, { customerId: cu.id, lines: fan.designs.map((d) => ({ designId: d.id, qty: '1' })) });
    await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: fan.designs.map((d) => ({ designId: d.id, qty: '1' })) });
    const files = async () => Promise.all(['b2b', 'b2cs', 'b2cl', 'hsn_b2b', 'hsn_b2c'].map(async (k) => (await owner.get(`/api/exports/${k}.csv?from=2026-12-01&to=2026-12-31`)).text));
    const now = await files();
    const sdb = await srv.pool.get(Number((await srv.db.get('SELECT id FROM shops')).id));
    await sdb.run('UPDATE invoice_items SET bill_line = NULL');
    assert.deepEqual(await files(), now);
  } finally { await srv.close(); }
});

test('the customer\'s number: the saved one by default, changed or cleared for this bill only, checked; an older page\'s Save is the same bill', async () => {
  const { srv, owner, fan, cu } = await shop();
  try {
    const d = fan.designs[0].id;
    await owner.patch(`/api/customers/${cu.id}`, { ...cu, phone: '98765 00000' });
    let r = await bill(owner, { customerId: cu.id, lines: [{ designId: d, qty: '1' }] });
    assert.equal(r.body.invoice.buyer.phone, '98765 00000', 'left out: the saved number, as before');
    r = await bill(owner, { customerId: cu.id, buyerPhone: ' 91234 56789 ', lines: [{ designId: d, qty: '1' }] });
    assert.equal(r.body.invoice.buyer.phone, '91234 56789');
    r = await bill(owner, { customerId: cu.id, buyerPhone: '', lines: [{ designId: d, qty: '1' }] });
    assert.equal(r.body.invoice.buyer.phone, '');
    assert.equal((await owner.get(`/api/customers?book=gst&q=Sharma`)).body.customers[0].phone, '98765 00000', 'the saved customer never changes');
    r = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), buyer: { name: 'Walk-in', stateCode: '23' }, buyerPhone: '98765 11111', lines: [{ designId: d, qty: '1' }] });
    assert.equal(r.body.invoice.buyer.phone, '98765 11111');
    r = await bill(owner, { customerId: cu.id, buyerPhone: 'call me', lines: [{ designId: d, qty: '1' }] });
    assert.equal(r.status, 400); assert.ok(r.body.error.fields.buyerPhone);
    // A Save from an older page (no number sent), then the same bill sent again by this page with the saved number: one bill.
    const k = key();
    const first = await owner.post('/api/invoices', { book: 'gst', clientKey: k, customerId: cu.id, lines: [{ designId: d, qty: '1' }] });
    const again = await owner.post('/api/invoices', { book: 'gst', clientKey: k, customerId: cu.id, buyerPhone: '98765 00000', lines: [{ designId: d, qty: '1' }] });
    assert.equal(again.status, 200); assert.equal(again.body.invoice.id, first.body.invoice.id);
    const changed = await owner.post('/api/invoices', { book: 'gst', clientKey: k, customerId: cu.id, buyerPhone: '90000 00000', lines: [{ designId: d, qty: '1' }] });
    assert.equal(changed.body.error.code, 'repeat_changed');
    // On paper: printed only on a bill in the new layout, and no empty label.
    const t = await pdfTexts(first.body.invoice);
    assert.ok(t.includes('Phone: 98765 00000'));
    const old = { ...first.body.invoice, items: first.body.invoice.items.map((i) => ({ ...i, billLine: null })) };
    const ot = await pdfTexts(old);
    assert.ok(!ot.some((x) => x.includes('98765 00000')), 'an older bill reprints as before');
    assert.ok(ot.includes('Rate') && !ot.includes('Rate incl. GST'));
    const none = await pdfTexts({ ...first.body.invoice, buyer: { ...first.body.invoice.buyer, phone: '' } });
    assert.ok(!none.some((x) => x.startsWith('Phone: ') && x.trim() === 'Phone:'));
  } finally { await srv.close(); }
});

test('warehouses on: two colours on one line leave and come back per design', async () => {
  const { srv, owner, admin, code, fan, cu } = await shop();
  try {
    await admin.put(`/api/admin/shops/${code}/features/warehouses`, { on: true });
    const godown = (await owner.post('/api/places', { name: 'Godown' })).body.place.id;
    const red = fan.designs.find((x) => x.design === 'Red'); const green = fan.designs.find((x) => x.design === 'Green');
    const r = await bill(owner, { customerId: cu.id, lines: [{ designId: red.id, qty: '2', placeId: godown }, { designId: green.id, qty: '1' }] });
    assert.equal(r.status, 201);
    const card = (await owner.get(`/api/invoices/${r.body.invoice.id}/places`)).body;
    assert.deepEqual(card.lines.map((l) => [l.design, l.place, l.qtyMilli]).sort(), [['Green', 'Main shop', 1000], ['Red', 'Godown', 2000]]);
    await owner.post(`/api/invoices/${r.body.invoice.id}/cancel`, { reason: 'Test' });
    const des = (await owner.get('/api/places')).body.designs;
    assert.equal(des.find((x) => x.designId === red.id).places.find((x) => x.placeId === godown).stockMilli, 0);
  } finally { await srv.close(); }
});
