import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addCustomer, addProduct, key, login, NEW_PW, openShop, startServer } from './helpers.js';

test('two devices sell the last piece at the same moment: exactly one bill is saved', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const second = await login(srv.base, 'owner1', NEW_PW); // the same shop on another device
    const p = await addProduct(owner, { stock: 1, designs: [] });
    const c = await addCustomer(owner);
    for (let round = 0; round < 10; round++) {
      const results = await Promise.all([owner, second].map((dev) => dev.post('/api/invoices', {
        book: 'gst', customerId: c.id, clientKey: key(), lines: [{ designId: p.designs[0].id, qty: '1' }] })));
      const statuses = results.map((r) => r.status).sort();
      assert.deepEqual(statuses, [201, 409], `round ${round}: ${statuses}`);
      assert.equal((await owner.get(`/api/products/${p.id}`)).body.stockMilli, 0);
      await owner.post('/api/stock/receipts', { lines: [{ designId: p.designs[0].id, qty: '1' }] });
    }
  } finally { await srv.close(); }
});

test('the same serial number picked on two devices at once is sold only once', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const second = await login(srv.base, 'owner1', NEW_PW);
    const p = await addProduct(owner, { trackSerials: true, stock: 1, designs: ['Blue'] });
    const [u] = (await owner.get(`/api/products/${p.id}/units`)).body.units;
    const c = await addCustomer(owner);
    const results = await Promise.all([owner, second].map((dev) => dev.post('/api/invoices', {
      book: 'gst', customerId: c.id, clientKey: key(), lines: [{ designId: u.variantId, unitIds: [u.id] }] })));
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  } finally { await srv.close(); }
});

test('40 bills saved at once from several devices get 40 different, gap-free numbers and exact stock', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const devices = [owner, await login(srv.base, 'owner1', NEW_PW), await login(srv.base, 'owner1', NEW_PW)];
    const p = await addProduct(owner, { stock: 100, designs: [] });
    const c = await addCustomer(owner);
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => devices[i % 3].post('/api/invoices', {
      book: i % 4 === 0 ? 'ng' : 'gst', customerId: i % 4 === 0 ? undefined : c.id, buyer: { name: 'Walk-in' }, clientKey: key(),
      lines: [{ designId: p.designs[0].id, qty: '1' }] })));
    assert.ok(results.every((r) => r.status === 201), results.map((r) => r.status).join());
    for (const [book, prefix, count] of [['gst', 'GST', 30], ['ng', 'NG', 10]]) {
      const nums = results.map((r) => r.body.invoice).filter((i) => i.book === book).map((i) => Number(i.number.split('/')[2])).sort((a, b) => a - b);
      assert.deepEqual(nums, Array.from({ length: count }, (_, i) => i + 1), `${prefix} numbers`);
    }
    assert.equal((await owner.get(`/api/products/${p.id}`)).body.stockMilli, 60000);
  } finally { await srv.close(); }
});

test('two people saving the same product or customer: the second is told it changed, nothing is overwritten', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const second = await login(srv.base, 'owner1', NEW_PW);
    const p = await addProduct(owner, { stock: 0, designs: [] });
    const base = { name: p.name, price: '100', gstRateBp: 1800, unit: 'No.', hsn: '8437', version: p.version };
    assert.equal((await owner.patch(`/api/products/${p.id}`, { ...base, price: '111' })).status, 200);
    const late = await second.patch(`/api/products/${p.id}`, { ...base, price: '222' });
    assert.equal(late.status, 409);
    assert.equal(late.body.error.current.pricePaise, 11100);
    const c = await addCustomer(owner);
    assert.equal((await owner.patch(`/api/customers/${c.id}`, { ...c, city: 'Morena' })).status, 200);
    assert.equal((await second.patch(`/api/customers/${c.id}`, { ...c, city: 'Bhind' })).status, 409);
  } finally { await srv.close(); }
});
