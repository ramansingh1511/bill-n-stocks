import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addProduct, openShop, startServer } from './helpers.js';

test('add stock: one delivery with a line per design, every change in the history with who and why', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { stock: 0, designs: ['Blue Star', 'Gold Leaf'], lowStock: '3' });
    assert.equal(p.isLow, true, 'no stock is low stock');
    const r = await owner.post('/api/stock/receipts', { supplier: 'Sample Kitchen Works', billNo: 'SKW/26-27/0042', billDate: '2026-09-09',
      lines: [{ designId: p.designs[0].id, qty: '5', cost: '9800' }, { designId: p.designs[1].id, qty: '2' }] });
    assert.equal(r.status, 201);
    const got = (await owner.get(`/api/products/${p.id}`)).body;
    assert.equal(got.stockMilli, 7000);
    assert.deepEqual(got.designs.map((d) => d.stockMilli), [5000, 2000]);
    assert.equal(got.isLow, false);
    const h = (await owner.get(`/api/products/${p.id}/history`)).body.movements;
    assert.equal(h.length, 2);
    assert.equal(h[1].supplier, 'Sample Kitchen Works');
    assert.equal(h[1].billNo, 'SKW/26-27/0042');
    assert.equal(h[1].costPaise, 980000);
    assert.equal(h[1].userName, 'owner1 name');
    assert.equal(h[0].stockAfterMilli, 2000);
  } finally { await srv.close(); }
});

test('corrections and damage need a reason, can\'t go below zero, and are logged', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { stock: 4, designs: [] });
    const d = p.designs[0].id;
    assert.equal((await owner.post('/api/stock/adjustments', { designId: d, kind: 'correction', qty: '-1', reason: '' })).status, 400);
    assert.equal((await owner.post('/api/stock/adjustments', { designId: d, kind: 'correction', qty: '-1', reason: 'Recount found 3' })).status, 201);
    assert.equal((await owner.post('/api/stock/adjustments', { designId: d, kind: 'damaged', qty: '1', reason: 'Motor burnt' })).status, 201);
    const tooMany = await owner.post('/api/stock/adjustments', { designId: d, kind: 'damaged', qty: '5', reason: 'flood' });
    assert.equal(tooMany.status, 409);
    assert.equal((await owner.post('/api/stock/adjustments', { designId: d, kind: 'correction', qty: '+2', reason: 'Found in godown' })).status, 201);
    const got = (await owner.get(`/api/products/${p.id}`)).body;
    assert.equal(got.stockMilli, 4000);
    const notes = (await owner.get(`/api/products/${p.id}/history`)).body.movements.map((m) => `${m.kind}:${m.qtyMilli}:${m.note}`);
    assert.deepEqual(notes, ['correction:2000:Found in godown', 'damaged:-1000:Motor burnt', 'correction:-1000:Recount found 3', 'purchase:4000:']);
    const act = (await owner.get('/api/shop/activity')).body.entries.map((e) => e.action);
    assert.ok(act.includes('stock_correction') && act.includes('stock_damaged') && act.includes('product_added'));
  } finally { await srv.close(); }
});

test('products: names unique per shop, designs added and switched off only when empty, serials switch only at zero stock', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { stock: 2, designs: ['Blue'] });
    assert.equal((await owner.post('/api/products', { name: 'atta chakki classic 200', price: '1', gstRateBp: 1800, unit: 'No.' })).status, 409);
    assert.equal((await owner.post('/api/products', { name: 'Bad', price: '1', gstRateBp: 1700, unit: 'No.' })).status, 400);
    assert.equal((await owner.post('/api/products', { name: 'Bad', price: '1', gstRateBp: 1800, unit: 'No.', hsn: '12' })).status, 400);
    const base = { name: p.name, price: '10338.98', gstRateBp: 1800, unit: 'No.', hsn: '8437' };
    const add = await owner.patch(`/api/products/${p.id}`, { ...base, version: p.version, addDesigns: ['Amber', 'Silver'] });
    assert.equal(add.status, 200);
    assert.deepEqual(add.body.designs.map((d) => d.design), ['Amber', 'Blue', 'Silver']);
    const blue = add.body.designs.find((d) => d.design === 'Blue');
    assert.equal((await owner.patch(`/api/products/${p.id}`, { ...base, version: add.body.version, designsActive: { [blue.id]: false } })).status, 400);
    assert.equal((await owner.patch(`/api/products/${p.id}`, { ...base, version: add.body.version, trackSerials: true })).status, 400);
    const apple = add.body.designs.find((d) => d.design === 'Amber');
    const off = await owner.patch(`/api/products/${p.id}`, { ...base, version: add.body.version, designsActive: { [apple.id]: false } });
    assert.equal(off.status, 200);
    assert.ok(!(await owner.get('/api/products')).body.products[0].designs.some((d) => d.design === 'Amber'), 'switched-off design hidden from billing');
    // The product listing switch stops product changes.
    await owner.put('/api/shop/flags/product_listing', { on: false });
    assert.equal((await owner.post('/api/products', { name: 'New', price: '1', gstRateBp: 1800, unit: 'No.' })).status, 403);
  } finally { await srv.close(); }
});
