// The serious places from the screen design review of 27 Dec 2026 (numbers 1 to 13), and fault 42.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GOOD_PW, NEW_PW, addProduct, key, login, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';
import { FAKE, startMeta } from './meta-standin.js';

const signIn = async (srv, user = 'owner1') => {
  const page = await openPage(srv.base);
  await page.waitText('Sign in');
  await page.fill('Username', user); await page.fill('Password', NEW_PW); await page.click('Sign in');
  await page.waitText(user === 'owner1' ? 'Today' : 'New bill');
  return page;
};
const typeIn = async (page, label, text) => { // type into a product box and leave it, without tapping a match
  const el = await page.waitFor(() => page.doc.querySelector(`[aria-label="${label}"]`), label);
  el.dispatchEvent(new page.w.FocusEvent('focusin', { bubbles: true }));
  Object.getOwnPropertyDescriptor(page.w.HTMLInputElement.prototype, 'value').set.call(el, text);
  el.dispatchEvent(new page.w.Event('input', { bubbles: true })); await page.sleep(20);
  el.dispatchEvent(new page.w.FocusEvent('focusout', { bubbles: true })); await page.sleep(250);
};
const bills = async (c) => (await c.get('/api/invoices?book=ng')).body.invoices;

test('review 1: words typed in a product box and not picked stay there, are marked, and stop the save; the product picked before never comes back', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 5 });
    await addProduct(owner, { name: 'Ceiling Fan', designs: [], stock: 5 });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Plain Item');
    await page.click('Add product line');
    await typeIn(page, 'Line 2 product', 'fan regulator');
    assert.equal(page.value('Line 2 product'), 'fan regulator', 'the words stay');
    await page.waitText('Pick a product from the list, or remove this line.');
    await page.click('Save bill');
    await page.waitText('Line 2: "fan regulator" is not picked. Pick a product from the list, or remove this line.');
    // A line that had a product: other words typed over it don't bring the old product back.
    await typeIn(page, 'Line 1 product', 'ceiling');
    assert.equal(page.value('Line 1 product'), 'ceiling');
    await page.click('Save bill');
    await page.waitText('Line 1: "ceiling" is not picked.');
    assert.equal((await bills(owner)).length, 0, 'nothing saved');
    // Settled: pick on line 1, remove line 2, and it saves.
    await page.select('Line 1 product', 'Ceiling Fan');
    page.doc.querySelector('[aria-label="Remove line 2"]').dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(20);
    await page.click('Save bill');
    await page.waitText('saved');
    const [b] = await bills(owner);
    assert.equal(b.total > 0 || b.totalPaise > 0, true);
  } finally { page?.close(); await srv.close(); }
});

test('review 2: tapping the quantity, rate or buyer name selects the whole value, so typing replaces it', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 5 });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Plain Item');
    for (const label of ['Line 1 quantity', 'Line 1 rate', 'Buyer name']) {
      const el = page.doc.querySelector(`[aria-label="${label}"]`);
      el.dispatchEvent(new page.w.FocusEvent('focusin', { bubbles: true })); await page.sleep(10);
      assert.equal(el.selectionStart, 0, label); assert.equal(el.selectionEnd, el.value.length, label);
      const up = new page.w.MouseEvent('mouseup', { bubbles: true, cancelable: true });
      el.dispatchEvent(up);
      assert.ok(up.defaultPrevented, `${label}: the mouse-up after the tap keeps the selection`);
    }
    void owner;
  } finally { page?.close(); await srv.close(); }
});

test('review 3: after Save stock the message says what was added and the new stock; pressing Add stock received again with the form open keeps it', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { name: 'Rice Bag', designs: [], stock: 13 });
    page = await signIn(srv);
    let scrolled = 0;
    page.w.HTMLElement.prototype.scrollIntoView = function () { scrolled += 1; };
    await page.go(`#stock?do=add&product=${p.id}`);
    await page.waitText('Add stock received');
    await page.fill('Line 1 quantity', '10');
    await page.click('Save stock');
    await page.waitText('Saved. Added 10 No. Rice Bag, now 23 in stock. The form is empty again for the next delivery.');
    await page.waitFor(() => scrolled > 0, 'the message is brought into view');
    await page.sleep(50);
    const before = scrolled;
    await page.click('Add stock received');
    await page.waitFor(() => scrolled > before, 'the open form is brought into view again');
    assert.equal((await owner.get(`/api/products/${p.id}`)).body.stockMilli, 23000);
  } finally { page?.close(); await srv.close(); }
});

test('review 4: a bill without GSTIN is not saved for "Cash customer" over a name typed in the customer search or an unsaved new customer', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 5 });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Plain Item');
    await page.fill('Customer (optional)', 'Ramesh Kumar');
    await page.click('Save bill');
    await page.waitText('"Ramesh Kumar" in the customer search is not picked. Pick the customer from the list, or clear the search box.');
    await page.fill('Customer (optional)', '');
    await page.click('Add new customer');
    await page.fill('Name', 'Ramesh Kumar');
    await page.click('Save bill');
    await page.waitText('The new customer is not saved yet. Press Save customer, or Cancel to make the bill without them.');
    assert.equal((await bills(owner)).length, 0);
    await page.click('Save customer');
    await page.waitText('Ramesh Kumar');
    await page.click('Save bill');
    await page.waitText('saved');
    const [b] = await bills(owner);
    assert.match(JSON.stringify(b), /Ramesh Kumar/);
  } finally { page?.close(); await srv.close(); }
});

test('review 5: the rate says per what and whether GST is on top; a new product needs its GST rate picked', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 5 });
    let r = await owner.post('/api/products', { name: 'No Rate', price: '100', hsn: '8437', unit: 'No.' });
    assert.equal(r.status, 400); assert.equal(r.body.error.fields.gstRateBp, 'Pick a GST rate.');
    r = await owner.post('/api/products', { name: 'Zero Rate', price: '100', hsn: '8437', unit: 'No.', gstRateBp: 0 });
    assert.equal(r.status, 201, '0% is still a rate when picked');
    page = await signIn(srv);
    await page.go('#new');
    await page.select('Line 1 product', 'Plain Item');
    await page.waitText('per No., 18% GST extra');
    await page.go('#products?do=add');
    await page.waitText('Pick the GST rate and type the price to see what the customer pays.');
    await page.fill('Product name', 'Mixer'); await page.fill('HSN code', '8509'); await page.fill('Sale price (₹)', '500');
    await page.click('Save product');
    await page.waitText('Pick a GST rate.');
    await page.select('GST rate', '18%');
    await page.waitText('Customer pays ₹590.00 for each No.: ₹500.00 + 18% GST ₹90.00.');
    await page.check('With GST included: the customer pays this price');
    await page.waitText('Customer pays ₹500.00 for each No.: ₹423.72 + 18% GST ₹76.28.');
  } finally { page?.close(); await srv.close(); }
});

test('review 6: Correct stock takes the count; a stock that moved while counting is refused; the same count is nothing to correct', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { name: 'Plain Item', designs: [], stock: 10 });
    const d = p.designs[0].id;
    let r = await owner.post('/api/stock/adjustments', { requestKey: key(), designId: d, kind: 'correction', count: '12', expectedMilli: 10000, reason: 'Count' });
    assert.equal(r.status, 201); assert.equal(r.body.deltaMilli, 2000); assert.equal(r.body.stockMilli, 12000);
    r = await owner.post('/api/stock/adjustments', { requestKey: key(), designId: d, kind: 'correction', count: '9', expectedMilli: 10000, reason: 'Count' });
    assert.equal(r.status, 409); assert.equal(r.body.error.code, 'stock_moved');
    assert.match(r.body.error.message, /changed from 10 to 12 while you counted/);
    r = await owner.post('/api/stock/adjustments', { requestKey: key(), designId: d, kind: 'correction', count: '12', expectedMilli: 12000, reason: 'Count' });
    assert.equal(r.status, 400); assert.match(r.body.error.message, /already has 12 in stock/);
    r = await owner.post('/api/stock/adjustments', { requestKey: key(), designId: d, kind: 'correction', count: '0', expectedMilli: 12000, reason: 'All gone' });
    assert.equal(r.status, 201); assert.equal(r.body.stockMilli, 0);
    r = await owner.post('/api/stock/adjustments', { requestKey: key(), designId: d, kind: 'correction', count: 'twelve', reason: 'x' });
    assert.equal(r.status, 400);
  } finally { await srv.close(); }
});

test('review 7: with WhatsApp on, changing the customer changes the number, a customer without one leaves it empty, and Add new customer takes a phone', async () => {
  const meta = await startMeta();
  const srv = await startServer({ env: { WHATSAPP_API_BASE: meta.base, WHATSAPP_TIMEOUT_MS: '2000' } });
  let page;
  try {
    const { owner } = await openShop(srv);
    assert.equal((await owner.put('/api/shop/whatsapp', { phoneNumberId: FAKE.phoneNumberId, wabaId: FAKE.wabaId, accessToken: FAKE.token, appSecret: FAKE.appSecret, pin: '123456' })).status, 200);
    await owner.patch('/api/shop/whatsapp', { sendByDefault: true });
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 5 });
    await owner.post('/api/customers', { book: 'ng', name: 'Asha Verma', stateCode: '23', phone: '9876500001' });
    await owner.post('/api/customers', { book: 'ng', name: 'Bina Rao', stateCode: '23' });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    await page.waitText('Send on WhatsApp');
    const pickCustomer = async (name) => {
      await page.fill('Customer (optional)', name.split(' ')[0]);
      const b = await page.waitFor(() => [...page.doc.querySelectorAll('.pick-list button')].find((x) => x.textContent.startsWith(name)), name);
      b.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(30);
    };
    await pickCustomer('Asha Verma');
    await page.waitFor(() => page.value("Customer's WhatsApp number") === '9876500001', 'Asha\'s number');
    await page.click('Change');
    // No customer: not ticked (WhatsApp review 7), and no number is kept.
    await page.waitFor(() => page.value("Customer's WhatsApp number") === undefined, 'no customer, not ticked');
    await pickCustomer('Bina Rao');
    await page.sleep(50);
    assert.equal(page.value("Customer's WhatsApp number"), undefined, 'a customer without a mobile: not ticked');
    await page.check('Send on WhatsApp');
    assert.equal(page.value("Customer's WhatsApp number"), '', 'not Asha\'s number');
    await page.click('Change');
    await page.click('Add new customer');
    await page.fill('Name', 'Chandu Lal');
    await page.fill('Phone', '9876500003');
    await page.click('Save customer');
    await page.waitFor(() => page.value("Customer's WhatsApp number") === '9876500003', 'the new customer\'s number');
  } finally { page?.close(); await srv.close(); await meta.close(); }
});

test('review 8 and 9: a missing design is named; staff are told who can cancel a bill or correct stock', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Atta Chakki', designs: ['Blue Star', 'Amber'], stock: 3 });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Atta Chakki');
    await page.click('Save bill');
    // One line per product (30 Dec 2026): a quantity for each design, named when none is typed.
    await page.waitText('Line 1: type how many of each design of Atta Chakki.');
    assert.equal(page.doc.querySelector('[aria-label="Line 1 Amber quantity"]').getAttribute('aria-invalid'), 'true');
    await page.fill('Line 1 Amber quantity', '1');
    assert.equal(page.doc.querySelector('[aria-label="Line 1 Amber quantity"]').getAttribute('aria-invalid'), null, 'no longer marked once typed');
    await page.click('Save bill');
    await page.waitText('saved');
    const billHash = page.w.location.hash.split('?')[0];
    page.close(); page = null;

    assert.equal((await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW })).status, 201);
    const ravi = await login(srv.base, 'ravi');
    assert.equal((await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW })).status, 200);
    page = await signIn(srv, 'ravi');
    await page.go(billHash);
    await page.waitText('Wrong bill? Ask the shop owner to change or cancel it');
    assert.ok(!page.text().includes('Cancel bill'));
    await page.go('#stock');
    await page.waitText('Ask the shop owner to correct the stock');
  } finally { page?.close(); await srv.close(); }
});

test('review 10: an out-of-stock product says why it can\'t be picked', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Empty Shelf', designs: [], stock: 0 });
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 1 });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    const rows = await page.matches('Line 1 product', 'empty');
    const row = rows.find((r) => r.textContent.includes('Empty Shelf'));
    row.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(30);
    await page.waitText('Empty Shelf is out of stock, so it can\'t go on a bill. Add the stock you received first; this bill stays here while you do.');
  } finally { page?.close(); await srv.close(); }
});

test('review 11 and 13: the product list opens over the page and the highlighted row stays in view; the tablet top bar keeps its height', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    for (let k = 1; k <= 6; k += 1) await addProduct(owner, { name: `Item ${k}`, designs: [], stock: 2 });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    const box = await page.waitFor(() => page.doc.querySelector('[aria-label="Line 1 product"]'), 'box');
    box.getBoundingClientRect = () => ({ left: 40, top: 200, bottom: 240, right: 400, width: 360, height: 40 });
    const seen = [];
    page.w.HTMLElement.prototype.scrollIntoView = function () { seen.push(this.id || this.className); };
    await page.matches('Line 1 product', 'item');
    const list = page.doc.querySelector('.picker-list');
    assert.equal(list.style.position, 'fixed', 'laid over the page, not cut off by the box around the lines');
    assert.equal(list.style.top, '244px');
    box.dispatchEvent(new page.w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); await page.sleep(20);
    box.dispatchEvent(new page.w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); await page.sleep(20);
    assert.ok(seen.some((x) => /-2$/.test(x)), 'the third row is scrolled into view');
    const css = readFileSync(new URL('../client/src/styles.css', import.meta.url), 'utf8');
    const tablet = css.slice(css.indexOf('@media (max-width: 860px)'));
    assert.match(tablet.slice(0, 600), /\.shell \{ align-content: flex-start; \}/);
  } finally { page?.close(); await srv.close(); }
});

test('review 12: while products load or fail to load the box says so, with Try again; the serial list says when it failed', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Plain Item', designs: [], stock: 2 });
    await addProduct(owner, { name: 'Solo Mill', trackSerials: true, designs: [], stock: 1 });
    page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
    await page.waitText('Today');
    const real = globalThis.fetch;
    let failProducts = true; let failUnits = true;
    const flaky = async (url, opts) => {
      if (failProducts && /api\/products(\?|$)/.test(String(url))) throw new TypeError('fetch failed');
      if (failUnits && /\/units$/.test(String(url))) throw new TypeError('fetch failed');
      return real(url, opts);
    };
    globalThis.fetch = flaky; page.w.fetch = flaky;
    await page.go('#new?book=ng');
    const rows = await page.matches('Line 1 product', '');
    assert.ok(rows.some((r) => r.textContent.includes('Could not load the products.')), rows.map((r) => r.textContent).join('|'));
    assert.ok(!page.text().includes('No products yet'));
    failProducts = false;
    await page.click('Try again');
    await page.select('Line 1 product', 'Solo Mill');
    await page.waitText('Could not load the serial numbers.');
    assert.ok(!page.text().includes('None in stock.'));
    failUnits = false;
    await page.click('Try again');
    await page.waitText('SN-Sol-0-0');
  } finally { page?.close(); await srv.close(); }
});

test('fault 42: while a saved bill\'s answer is missing, the line doesn\'t say to add stock, even after the stock list is read again', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    await addProduct(owner, { name: 'Last One', designs: [], stock: 1 });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Last One');
    const real = globalThis.fetch; let done = false;
    const drop = async (url, opts) => {
      if (!done && String(url).includes('api/invoices') && opts?.method === 'POST') { done = true; await real(url, opts); throw new TypeError('fetch failed'); }
      return real(url, opts);
    };
    globalThis.fetch = drop; page.w.fetch = drop;
    await page.click('Save bill');
    await page.waitText('The bill may already be saved.');
    assert.ok(!page.text().includes('Only 0 in stock'), page.text().slice(0, 400));
    // Coming back to the tab (when the stock list is also read again): the server is asked first, and the saved bill opens.
    page.doc.dispatchEvent(new page.w.Event('visibilitychange'));
    await page.waitText('Stock updated');
    assert.ok(!page.text().includes('Only 0 in stock'));
  } finally { page?.close(); await srv.close(); }
});

test('phone list fix (LAY-48, LAY-49): near the bottom of the screen the list opens upwards, fully on the screen; lower boxes and laptops keep opening downwards', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    for (let k = 1; k <= 8; k += 1) await addProduct(owner, { name: `Item ${k}`, designs: [], stock: 2 });
    page = await signIn(srv);
    await page.go('#new?book=ng');
    const box = await page.waitFor(() => page.doc.querySelector('[aria-label="Line 1 product"]'), 'box');
    Object.defineProperty(page.w, 'innerHeight', { value: 740, configurable: true });
    Object.defineProperty(page.w, 'innerWidth', { value: 360, configurable: true });
    // A phone, 360 by 740: the box lies at 607 to 650, as the browser test found it.
    box.getBoundingClientRect = () => ({ left: 36, top: 607, bottom: 650, right: 324, width: 288, height: 43 });
    await page.matches('Line 1 product', 'item');
    let list = page.doc.querySelector('.picker-list');
    assert.equal(list.style.position, 'fixed');
    assert.equal(list.style.top, 'auto', 'the style sheet\'s top: 100% is not left in force');
    assert.equal(list.style.bottom, `${740 - 607 + 4}px`, 'its bottom edge is just above the box');
    assert.ok(parseFloat(list.style.maxHeight) >= 96 && parseFloat(list.style.maxHeight) <= 607, 'it fits above the box');
    assert.ok(list.querySelectorAll('[role="option"]').length >= 3);
    // The page scrolls the box up (as the phone does on tap): the list follows it and opens downwards.
    box.getBoundingClientRect = () => ({ left: 36, top: 60, bottom: 103, right: 324, width: 288, height: 43 });
    page.w.dispatchEvent(new page.w.Event('scroll')); await page.sleep(30);
    list = page.doc.querySelector('.picker-list');
    assert.equal(list.style.top, '107px'); assert.equal(list.style.bottom, 'auto');
    // A low laptop window, 1366 by 560, with the box near its bottom: upwards too.
    Object.defineProperty(page.w, 'innerHeight', { value: 560, configurable: true });
    Object.defineProperty(page.w, 'innerWidth', { value: 1366, configurable: true });
    box.getBoundingClientRect = () => ({ left: 271, top: 307, bottom: 351, right: 618, width: 347, height: 44 });
    page.w.dispatchEvent(new page.w.Event('resize')); await page.sleep(30);
    list = page.doc.querySelector('.picker-list');
    assert.equal(list.style.top, 'auto'); assert.equal(list.style.bottom, `${560 - 307 + 4}px`);
  } finally { page?.close(); await srv.close(); }
});
