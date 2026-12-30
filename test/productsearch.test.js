import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEW_PW, addProduct, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';
import { buildIndex, searchProducts } from '../client/src/productSearch.js';

const P = (name, { designs = [''], sku = '', hsn = '' } = {}) => ({ id: name, name, sku, hsn, designs: designs.map((d) => ({ id: `${name}-${d}`, design: d })) });

test('search: first letters of any word, any order, any capitals; designs, codes and HSN count; one typing slip forgiven', () => {
  const idx = buildIndex([
    P('Atta Chakki Classic 200', { designs: ['Blue Star', 'Amber'], sku: 'AC200', hsn: '8437' }),
    P('Ceiling Fan Deluxe', { designs: ['White'], sku: 'CF-48' }),
    P('Mixer Grinder 750W'),
    P('आटा चक्की मिनी'),
  ]);
  const names = (q) => searchProducts(idx, q).map((p) => p.name);
  assert.deepEqual(names('cha'), ['Atta Chakki Classic 200']);
  assert.deepEqual(names('blu ATT'), ['Atta Chakki Classic 200'], 'any order and capitals, design words count');
  assert.deepEqual(names('cf'), ['Ceiling Fan Deluxe'], 'its code');
  assert.deepEqual(names('8437'), ['Atta Chakki Classic 200'], 'its HSN');
  assert.deepEqual(names('fan whi'), ['Ceiling Fan Deluxe']);
  assert.deepEqual(names('chaki'), ['Atta Chakki Classic 200'], 'one letter missing');
  assert.deepEqual(names('grinedr'), ['Mixer Grinder 750W'], 'two letters swapped');
  assert.deepEqual(names('चक्की'), ['आटा चक्की मिनी'], 'Hindi names');
  assert.deepEqual(names('xyz'), []);
  assert.equal(names('').length, 4, 'nothing typed lists all');
  assert.deepEqual(names('fan'), ['Ceiling Fan Deluxe']);
});

test('search stays quick with 5,000 products', () => {
  const many = Array.from({ length: 5000 }, (_, k) => P(`Product ${k} ${['Mixer', 'Fan', 'Cooler', 'Iron'][k % 4]} Model ${k % 97}`, { designs: ['Red', 'Blue'], sku: `SKU${k}` }));
  const t0 = performance.now();
  const idx = buildIndex(many);
  for (const q of ['f', 'fa', 'fan', 'fan mod', 'fan model 4', 'coolr', 'sku4999']) searchProducts(idx, q);
  const ms = performance.now() - t0;
  assert.ok(ms < 1500, `took ${Math.round(ms)} ms`);
  assert.deepEqual(searchProducts(idx, 'sku4999').map((p) => p.name), ['Product 4999 Iron Model 52']);
});

const signIn = async (srv) => {
  const page = await openPage(srv.base);
  await page.waitText('Sign in');
  await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW);
  await page.click('Sign in');
  await page.waitText('Today');
  return page;
};
const box = (page, label) => page.doc.querySelector(`[aria-label="${label}"]`);
const key = async (page, label, k) => { box(page, label).dispatchEvent(new page.w.KeyboardEvent('keydown', { key: k, bubbles: true })); await page.sleep(30); };

test('screens: New bill finds a product from a few letters, with price and stock; keys work; nothing found offers to add one; a serial finds its piece', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Atta Chakki Classic 200', designs: ['Blue Star', 'Amber'], stock: 2 });
    await addProduct(owner, { name: 'Ceiling Fan Deluxe', designs: [], stock: 0 });
    await addProduct(owner, { name: 'Pair Mill', trackSerials: true, stock: 2, designs: [] });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    await page.waitText('Add product line');

    const all = await page.matches('Line 1 product');
    assert.equal(all.length, 3, 'tapping the empty box lists every product');
    const hit = await page.matches('Line 1 product', 'cha');
    assert.equal(hit.length, 1);
    assert.match(hit[0].textContent, /Atta Chakki Classic 200₹[\d,.]+ · 4 in stock/);
    const fan = (await page.matches('Line 1 product', 'fan'))[0];
    assert.match(fan.textContent, /out of stock/);
    assert.equal(fan.getAttribute('aria-disabled'), 'true', 'nothing in stock and negative stock is off');

    // Keyboard: arrows move, Enter picks, Escape closes without picking.
    await page.matches('Line 1 product', 'mill');
    await key(page, 'Line 1 product', 'Escape');
    assert.equal(box(page, 'Line 1 product').value, '');
    assert.equal(box(page, 'Line 1 product').getAttribute('aria-expanded'), 'false');
    await page.matches('Line 1 product', '');
    await key(page, 'Line 1 product', 'ArrowDown'); // Atta, Ceiling (disabled), Pair: the second row
    await key(page, 'Line 1 product', 'ArrowDown');
    await key(page, 'Line 1 product', 'Enter');
    assert.equal(box(page, 'Line 1 product').value, 'Pair Mill');

    // Nothing matches: say so, and offer to add the product (the owner may).
    const none = await page.matches('Line 1 product', 'zzqx');
    assert.match(none[0].textContent, /No product matches "zzqx"\. Add product/);
    await key(page, 'Line 1 product', 'Escape');

    // A serial typed in full picks that very piece.
    await page.click('Add product line');
    await page.matches('Line 2 product', 'SN-Pai-0-1');
    await page.waitFor(() => [...page.doc.querySelectorAll('[role="option"]')].some((o) => o.textContent.includes('Serial SN-Pai-0-1')), 'the piece is found');
    [...page.doc.querySelectorAll('[role="option"]')].find((o) => o.textContent.includes('Serial SN-Pai-0-1')).dispatchEvent(new page.w.MouseEvent('click', { bubbles: true }));
    await page.sleep(50);
    // Pair Mill is already on line 1 at its own price (30 Dec 2026): the piece is ticked there, and line 2 stays free.
    assert.equal(box(page, 'Line 1 product').value, 'Pair Mill');
    await page.waitFor(() => [...page.doc.querySelectorAll('.serials label')].some((l) => l.textContent.includes('SN-Pai-0-1') && l.querySelector('input').checked), 'its box is ticked');
    assert.equal(box(page, 'Line 2 product').value, '');
    page.doc.querySelector('[aria-label="Remove line 2"]').click(); await page.sleep(30);
    await page.click('Save bill');
    await page.waitText('saved');
    assert.ok(page.text().includes('SN-Pai-0-1'));
  } finally { page?.close(); await srv.close(); }
});

test('screens: staff see no "Add product" when nothing matches; Add stock and Correct stock use the same search', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Atta Chakki Classic 200', designs: [], stock: 2 });
    await addProduct(owner, { name: 'Ceiling Fan Deluxe', designs: [], stock: 1 });
    page = await signIn(srv);
    await page.go('#stock?do=add');
    await page.waitText('Add stock received');
    await page.select('Line 1 product', 'fan');
    assert.equal(page.value('Line 1 product'), 'Ceiling Fan Deluxe');
    await page.fill('Line 1 quantity', '3');
    await page.click('Save stock');
    await page.waitText('Saved. Added');
    await page.go('#stock?do=fix');
    await page.waitText('Correct stock');
    const rows = await page.matches('Product', 'chak');
    assert.equal(rows.length, 1);
    assert.match(rows[0].textContent, /2 in stock/);

    // Staff: no way to add a product from the search.
    const { GOOD_PW } = await import('./helpers.js');
    await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW, role: 'staff' });
    page.close();
    page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'ravi'); await page.fill('Password', GOOD_PW); await page.click('Sign in');
    await page.waitText('Choose your own password');
    await page.fill('Temporary password', GOOD_PW); await page.fill('New password', NEW_PW); await page.fill('New password again', NEW_PW); await page.click('Save password');
    await page.waitText('Today');
    await page.go('#new?book=ng');
    const none = await page.matches('Line 1 product', 'zzqx');
    assert.equal(none[0].textContent, 'No product matches "zzqx".');
  } finally { page?.close(); await srv.close(); }
});
