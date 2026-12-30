import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEW_PW, addProduct, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';

// A product's row in a line's search list, as the shopkeeper sees it when the box is tapped.
const option = async (page, label, text) => {
  const row = (await page.matches(label)).find((o) => o.textContent.includes(text));
  return row && { textContent: row.textContent, disabled: row.getAttribute('aria-disabled') === 'true' };
};
const designOption = (page, label, text) => [...page.doc.querySelector(`[aria-label="${label}"]`).options].find((o) => o.textContent.includes(text));
const box = (page, text) => [...page.doc.querySelectorAll('.serials label')].filter((l) => l.textContent.includes(text));
const signIn = async (srv) => {
  const page = await openPage(srv.base);
  await page.waitText('Sign in');
  await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW);
  await page.click('Sign in');
  await page.waitText('Dashboard');
  await page.go('#new?book=ng');
  await page.waitText('Add product line');
  return page;
};

test('a serial ticked on one line is not offered on another, and a product with nothing left cannot be picked again', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Solo Mill', trackSerials: true, stock: 1, designs: [] });
    await addProduct(owner, { name: 'Pair Mill', trackSerials: true, stock: 2, designs: [] });
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 4 });
    page = await signIn(srv);

    await page.select('Line 1 product', 'Solo Mill');
    await page.check('SN-Sol-0-0');
    await page.click('Add product line');
        const solo = await option(page, 'Line 2 product', 'Solo Mill');
    assert.ok(solo.disabled, 'nothing left, so it cannot be picked again');
    assert.match(solo.textContent, /none left, the rest is on this bill/);

    // Two pieces: the one on line 2 shows as already on this bill in line 3.
    await page.select('Line 2 product', 'Pair Mill');
    await page.check('SN-Pai-0-0');
    await page.click('Add product line');
    assert.match((await option(page, 'Line 3 product', 'Pair Mill')).textContent, /1 left after this bill's other lines/);
    await page.select('Line 3 product', 'Pair Mill');
    await page.waitFor(() => box(page, 'SN-Pai-0-0').length === 2, 'both lists');
    const onLine3 = box(page, 'SN-Pai-0-0')[1];
    assert.match(onLine3.textContent, /already on line 2/);
    assert.ok(onLine3.querySelector('input').disabled);

    // Changing line 2 to another product frees the piece for line 3.
    await page.select('Line 2 product', 'Plain Item');
    await page.waitFor(() => box(page, 'SN-Pai-0-0').length === 1 && !box(page, 'SN-Pai-0-0')[0].querySelector('input').disabled, 'freed after changing the line');
    page.doc.querySelector('[aria-label="Remove line 2"]').click(); await page.sleep(30);
    assert.ok((await option(page, 'Line 2 product', 'Solo Mill')).disabled, 'line 1 still holds the only Solo Mill');
    await page.check('SN-Pai-0-0');
    await page.click('Save bill');
    await page.waitText('saved');
  } finally { page?.close(); await srv.close(); }
});

test('lines of the same product share its stock; designs count on their own; too much is stopped before saving with the lines named', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 4 });
    await addProduct(owner, { name: 'Colour Fan', designs: ['Red', 'Green'], stock: 2 });
    page = await signIn(srv);

    await page.select('Line 1 product', 'Plain Item');
    await page.fill('Line 1 quantity', '3');
    await page.click('Add product line');
        assert.match((await option(page, 'Line 2 product', 'Plain Item')).textContent, /1 left after this bill's other lines/);
    await page.select('Line 2 product', 'Plain Item'); // a second line, for example at another rate
    await page.waitText('Also on line 1 of this bill.');
    await page.fill('Line 2 quantity', '2');
    await page.waitText('Only 1 left after line 1.');
    await page.click('Save bill');
    await page.waitText('Plain Item: lines 1 and 2 together ask for 5, but only 4 is in stock. Lower the quantity, or add the stock you received first.');

    await page.fill('Line 2 quantity', '1');
    await page.click('Add product line');
    await page.select('Line 3 product', 'Colour Fan');
    // One line per product (30 Dec 2026): a quantity box for each design.
    await page.fill('Line 3 Red quantity', '2');
    await page.click('Add product line');
    await page.select('Line 4 product', 'Colour Fan');
    const label = (d) => page.waitFor(() => [...page.doc.querySelectorAll('.design-qty label')].find((l) => l.htmlFor.startsWith('l3-') && l.textContent.startsWith(d)), `${d} on line 4`);
    assert.match((await label('Red')).textContent, /none left, the rest is on this bill/, 'all of Red is on line 3');
    assert.match((await label('Green')).textContent, /2 in stock/);
    await page.fill('Line 4 Green quantity', '1');
    await page.click('Save bill');
    await page.waitText('saved');
  } finally { page?.close(); await srv.close(); }
});

test('a piece sold on another device meanwhile is named, taken off this bill, and the rest saves', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { name: 'Pair Mill', trackSerials: true, stock: 2, designs: [] });
    page = await signIn(srv);
    await page.select('Line 1 product', 'Pair Mill');
    await page.check('SN-Pai-0-0');
    await page.check('SN-Pai-0-1');

    // Another counter sells SN-Pai-0-0 first.
    const units = (await owner.get(`/api/products/${p.id}/units`)).body.units;
    const sold = units.find((u) => u.serial === 'SN-Pai-0-0');
    assert.equal((await owner.post('/api/invoices', { book: 'ng', clientKey: 'k'.repeat(32), lines: [{ designId: p.designs[0].id, unitIds: [sold.id] }] })).status, 201);

    await page.click('Save bill');
    await page.waitText('serial SN-Pai-0-0 of Pair Mill was sold or removed a moment ago, so it is taken off this bill');
    await page.waitFor(() => box(page, 'SN-Pai-0-0').length === 0, 'the sold piece is gone from the list');
    await page.click('Save bill');
    await page.waitText('saved');
  } finally { page?.close(); await srv.close(); }
});

test('the server still refuses one piece on two lines, and says which piece and which lines', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { name: 'Pair Mill', trackSerials: true, stock: 2, designs: [] });
    const u = (await owner.get(`/api/products/${p.id}/units`)).body.units[0];
    const line = { designId: p.designs[0].id, unitIds: [u.id] };
    const r = await owner.post('/api/invoices', { book: 'ng', clientKey: 'd'.repeat(32), lines: [line, line] });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.message, `Serial ${u.serial} of Pair Mill is ticked on lines 1 and 2. One piece can be sold only once: untick it on one line and save again.`);
  } finally { await srv.close(); }
});
