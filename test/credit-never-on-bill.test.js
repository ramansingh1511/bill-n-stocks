// Credit, rule M9: nothing about money paid, owed or credit is on the bill's page data, print, PDF (the WhatsApp copy is
// the same PDF), or the GST files. Two bills with the same lines, one with "Some on credit, ₹1,000 paid now" and one with
// no payment recorded, differ only in their number, ids and times. Made-up names and figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { addCustomer, addProduct, key, openShop, startServer } from './helpers.js';
import { renderBillPdf } from '../src/lib/billPdf.js';

async function pdfTexts(inv) {
  const texts = []; const orig = PDFDocument.prototype.text;
  PDFDocument.prototype.text = function text(t, ...a) { texts.push(String(t)); return orig.call(this, t, ...a); };
  try { await renderBillPdf(inv); } finally { PDFDocument.prototype.text = orig; }
  return texts;
}

test('M9: a bill on credit and the same bill with nothing recorded look the same everywhere outside the shop\'s own record', async () => {
  const srv = await startServer();
  try {
    const { owner, admin, shop } = await openShop(srv);
    assert.equal((await admin.put(`/api/admin/shops/${shop.code}/features/credit`, { on: true })).status, 200);
    const p = await addProduct(owner, { name: 'Gift Hamper', designs: ['Red'], stock: 50, price: '500', gstRateBp: 1800 });
    const cu = await addCustomer(owner);
    const body = (payment) => ({ book: 'gst', clientKey: key(), customerId: cu.id, lines: [{ designId: p.designs[0].id, qty: '4' }], paymentTerms: '15 days', ...(payment ? { payment } : {}) });
    const a = await owner.post('/api/invoices', body({ mode: 'credit', paid: '1000', how: 'upi' }));
    const b = await owner.post('/api/invoices', body(null));
    assert.equal(a.status, 201); assert.equal(b.status, 201);
    const ga = (await owner.get(`/api/invoices/${a.body.invoice.id}`)).body;
    const gb = (await owner.get(`/api/invoices/${b.body.invoice.id}`)).body;
    const clean = (x, inv) => JSON.stringify(x).replaceAll(inv.number, 'N').replaceAll(inv.id, 'ID').replace(/\d{13}/g, 'T').replace(/"(clientKey|seq|requestHash)":("[^"]*"|\d+)/g, '"$1":0');
    assert.equal(clean(ga, a.body.invoice), clean(gb, b.body.invoice), 'the bill\'s own data');
    assert.equal(/paid|credit|owe/i.test(JSON.stringify(ga).replace(/15 days/g, '')), false, JSON.stringify(ga).slice(0, 400));
    const ta = (await pdfTexts(ga.invoice || ga)).join('\n').replaceAll(a.body.invoice.number, 'N');
    const tb = (await pdfTexts(gb.invoice || gb)).join('\n').replaceAll(b.body.invoice.number, 'N');
    assert.equal(ta, tb, 'the PDF, and so the WhatsApp copy');
    assert.equal(/1,000|1000\.00|Paid now|on credit/i.test(ta), false);
    for (const k of ['b2b', 'b2cs', 'b2cl', 'hsn_b2b', 'hsn_b2c']) {
      const t = (await owner.get(`/api/exports/${k}.csv?from=2026-12-01&to=2026-12-31`)).text;
      assert.equal(/credit|paid/i.test(t), false, k);
      if (k === 'b2b') assert.equal(t.split('\n').filter((l) => l.includes(a.body.invoice.number) || l.includes(b.body.invoice.number)).map((l) => l.replace(a.body.invoice.number, 'N').replace(b.body.invoice.number, 'N')).reduce((s, l, i, all) => s && l === all[0], true), true, 'the same row');
    }
    // The money is in the shop's own record.
    const m = (await owner.get(`/api/invoices/${a.body.invoice.id}/money`)).body;
    assert.equal(m.paidPaise, 100000);
  } finally { await srv.close(); }
});
