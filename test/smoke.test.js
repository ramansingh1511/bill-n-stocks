import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addCustomer, addProduct, key, openShop, startServer } from './helpers.js';

test('a shop can be opened, stocked and can bill', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner);
    assert.equal(p.stockMilli, 10000);
    const cust = await addCustomer(owner);
    const r = await owner.post('/api/invoices', { book: 'gst', customerId: cust.id, clientKey: key(),
      lines: [{ designId: p.designs[0].id, qty: '2' }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.invoice.number, 'GST/26-27/0001');
    console.log(r.body.invoice.totalPaise, r.body.invoice.cgstPaise);
  } finally { await srv.close(); }
});
