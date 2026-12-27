// Fault 39: the last piece billed, the connection drops before the answer, Save bill pressed again with nothing changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEW_PW, addProduct, key, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';

const signIn = async (srv) => {
  const page = await openPage(srv.base);
  await page.waitText('Sign in');
  await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
  await page.waitText('Today');
  return page;
};
/** The next Save bill reaches the server (or not, with reach: false), but its answer is lost, as on a dropped connection. */
function dropNextSave(page, { reach = true } = {}) {
  const real = globalThis.fetch;
  let done = false;
  const drop = async (url, opts) => {
    if (!done && String(url).includes('api/invoices') && opts?.method === 'POST') {
      done = true;
      if (reach) await real(url, opts);
      throw new TypeError('fetch failed');
    }
    return real(url, opts);
  };
  globalThis.fetch = drop; page.w.fetch = drop;
}
const stockOf = async (c, id) => (await c.get(`/api/products/${id}`)).body.stockMilli / 1000;

test('fault 39: the last piece, saved but unanswered: pressing Save bill again opens the saved bill (counted product)', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { name: 'Last One', designs: [], stock: 1 });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Last One');
    dropNextSave(page);
    await page.click('Save bill');
    await page.waitText('The bill may already be saved.');
    assert.equal(await stockOf(owner, p.id), 0, 'the first press was saved');
    await page.click('Save bill again');
    await page.waitText('saved');
    assert.ok(!page.text().includes('in stock. Lower the quantity'));
    assert.equal((await owner.get('/api/invoices?book=ng')).body.invoices.length, 1, 'one bill');
  } finally { page?.close(); await srv.close(); }
});

test('fault 39: the last serial piece, saved but unanswered: pressing Save bill again opens the saved bill, not "before your change"', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Solo Mill', trackSerials: true, designs: [], stock: 1 });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Solo Mill');
    await page.check('SN-Sol-0-0');
    dropNextSave(page);
    await page.click('Save bill');
    await page.waitText('The bill may already be saved.');
    await page.click('Save bill again');
    await page.waitText('saved');
    assert.ok(!page.text().includes('before your change'));
    assert.ok(page.text().includes('SN-Sol-0-0'));
    assert.equal((await owner.get('/api/invoices?book=ng')).body.invoices.length, 1);
  } finally { page?.close(); await srv.close(); }
});

test('fault 39: a real shortage is still refused: the first press never arrived and another device sold the last piece', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { name: 'Last One', designs: [], stock: 1 });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Last One');
    dropNextSave(page, { reach: false });
    await page.click('Save bill');
    await page.waitText('The bill may already be saved.');
    // Another counter sells it meanwhile.
    const pf = globalThis.fetch; globalThis.fetch = globalThis.__realFetch;
    try { assert.equal((await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: p.designs[0].id, qty: '1' }] })).status, 201); } finally { globalThis.fetch = pf; }
    await page.click('Save bill again');
    await page.waitText('Not enough stock: Last One');
    assert.equal(await stockOf(owner, p.id), 0);
    assert.equal((await owner.get('/api/invoices?book=ng')).body.invoices.length, 1, 'only the other counter\'s bill');
  } finally { page?.close(); await srv.close(); }
});
