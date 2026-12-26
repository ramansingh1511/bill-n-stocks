import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEW_PW, addProduct, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';

const signIn = async (srv) => {
  const page = await openPage(srv.base);
  await page.waitText('Sign in');
  await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW);
  await page.click('Sign in');
  await page.waitText('Today');
  return page;
};
const has = (page, name) => [...page.doc.querySelectorAll('button, a')].some((b) => b.textContent.trim() === name);

test('a shop without GSTIN is never led to a GST bill: no "with GSTIN" choice, and its buttons open the bill form', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv, { gstin: '' });
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 4 });
    page = await signIn(srv);
    assert.ok(!has(page, 'New bill: with GSTIN'), 'dashboard offers no GST bill');
    assert.ok(!page.text().includes('Sales, customers with GSTIN'));
    await page.click('New bill: without GSTIN');
    await page.waitText('No GST: the shop has no GSTIN');
    assert.ok(!page.text().includes('Customer with GSTIN'), 'no switch to a GST bill');

    // An old link to a GST bill still opens the form for a bill without GSTIN.
    await page.go('#new?book=gst');
    await page.waitText('No GST: the shop has no GSTIN');
    assert.ok(page.text().includes('Customer (optional)'));
    await page.select('Line 1 product', 'Plain Item');
    await page.click('Save bill');
    await page.waitText('saved');
    assert.ok(page.text().includes('NG/'));

    await page.go('#bills');
    await page.waitText('Bills');
    await page.waitText('NG/');
    assert.ok(!page.text().includes('Customers with GSTIN'), 'bills list has only the one book');
    await page.go('#customers');
    await page.waitText('every bill is to a customer without GSTIN');
    assert.ok(!page.text().includes('With GSTIN ·'));
  } finally { page?.close(); await srv.close(); }
});

test('a shop without GSTIN and with bills without GSTIN switched off is told what to do', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv, { gstin: '' });
    assert.equal((await owner.put('/api/shop/flags/non_gst_billing', { on: false })).status, 200);
    srv.clock.advance(31_000);
    page = await signIn(srv);
    await page.go('#new');
    await page.waitText('No bill can be made in this shop yet.');
    await page.waitText('Switch on "Bills to customers without GSTIN" in Settings');
    await page.click('Open Settings');
    await page.waitText('Bills to customers without GSTIN');
  } finally { page?.close(); await srv.close(); }
});

test('the address decides the page: a link to the same page with other choices, and the side menu, open what they name; an unsaved bill asks first', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 4 });
    page = await signIn(srv);
    await page.click('New bill: with GSTIN');
    await page.waitFor(() => page.doc.querySelector('#cust')?.placeholder === 'Search name or GSTIN', 'GST bill picked');
    await page.go('#new?book=ng');
    await page.waitFor(() => page.text().includes('Customer (optional)'), 'the bill without GSTIN opens');

    // With an unsaved line, the side menu's New bill asks first; staying keeps the line.
    await page.select('Line 1 product', 'Plain Item');
    page.w.location.hash = '#new'; // the side menu's New bill
    await page.waitFor(() => page.dialogText().includes('This bill is not saved yet'), 'asks before leaving');
    await page.answer('Stay on this page');
    assert.ok(page.value('Line 1 product'), 'the line is kept');
    page.w.location.hash = '#new';
    await page.waitFor(() => page.dialogText().includes('This bill is not saved yet'), 'asks again');
    await page.answer('Leave and discard');
    await page.waitFor(() => page.value('Line 1 product') === '', 'a fresh bill');

    // Stock: a link to add stock for one product opens that panel even when Stock is already open.
    const p = await addProduct(owner, { name: 'Fan', designs: [], stock: 0 });
    await page.go('#stock');
    await page.waitText('one stock for every bill');
    await page.go(`#stock?do=add&product=${p.id}`);
    await page.waitText('Add stock received');
  } finally { page?.close(); await srv.close(); }
});
