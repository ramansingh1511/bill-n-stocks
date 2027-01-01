import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDateRange, checkPastDate, dayOf, quickRanges } from '../shared/dates.js';
import { NEW_PW, addProduct, key, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';

test('date ranges: To before From, future days, empty and impossible dates each get a plain message', () => {
  const today = '2026-12-26';
  assert.equal(checkDateRange('2026-12-01', '2026-12-26', today), null);
  assert.equal(checkDateRange('2026-12-26', '2026-12-26', today), null, 'one day');
  assert.deepEqual(checkDateRange('2026-12-02', '2026-12-01', today), { field: 'to', message: 'The To date is before the From date. Pick 02/12/2026 or a later day.' });
  assert.match(checkDateRange('2026-12-27', '2026-12-27', today).message, /From date is after today \(26\/12\/2026\)/);
  assert.match(checkDateRange('2026-12-01', '2027-01-05', today).message, /To date is after today/);
  assert.deepEqual(checkDateRange('', '2026-12-01', today), { field: 'from', message: 'Pick the From date.' });
  assert.equal(checkDateRange('2026-12-01', '', today).message, 'Pick the To date.');
  assert.match(checkDateRange('2026-02-30', '2026-03-01', today).message, /From date is not a real date/);
  assert.equal(checkPastDate('', today, 'order date'), null);
  assert.match(checkPastDate('2026-12-27', today, 'order date'), /order date is after today/);
  assert.match(checkPastDate('2026-13-01', today, 'order date'), /not a real date/);
  assert.match(checkPastDate('1926-01-01', today, 'order date'), /too far back/);
});

test('quick ranges: today, this month, last month (across a new year and a leap February), this financial year', () => {
  const names = (t) => Object.fromEntries(quickRanges(t).map(([n, f, to]) => [n, [f, to]]));
  assert.deepEqual(names('2026-12-26'), { Today: ['2026-12-26', '2026-12-26'], 'This month': ['2026-12-01', '2026-12-26'], 'Last month': ['2026-11-01', '2026-11-30'], 'This financial year': ['2026-04-01', '2026-12-26'] });
  assert.deepEqual(names('2027-01-05')['Last month'], ['2026-12-01', '2026-12-31']);
  assert.deepEqual(names('2027-01-05')['This financial year'], ['2026-04-01', '2027-01-05']);
  assert.deepEqual(names('2028-03-10')['Last month'], ['2028-02-01', '2028-02-29']);
  assert.deepEqual(names('2027-04-01')['This financial year'], ['2027-04-01', '2027-04-01']);
});

test('the server refuses a reversed or impossible range for bills and the GST files, and impossible or future dates on a bill or a stock receipt', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const p = await addProduct(owner, { designs: [], stock: 3 });
    let r = await owner.get('/api/invoices?book=gst&from=2026-12-02&to=2026-12-01');
    assert.equal(r.status, 400); assert.match(r.body.error.message, /To date is before the From date/);
    r = await owner.get('/api/invoices?book=gst&from=2026-02-30&to=2026-03-01');
    assert.equal(r.status, 400);
    r = await owner.get('/api/invoices?book=gst&from=&to=');
    assert.equal(r.status, 200, 'empty boxes fall back to this month');
    for (const kind of ['b2b', 'b2cs', 'b2cl', 'hsn_b2b', 'hsn_b2c']) {
      const viaClient = await owner.get(`/api/exports/${kind}.csv?from=2026-12-02&to=2026-12-01`);
      assert.equal(viaClient.status, 400, kind); assert.match(viaClient.body.error.message, /before the From date/);
    }
    const line = [{ designId: p.designs[0].id, qty: '1' }];
    r = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: line, meta: { buyerOrderDate: '2026-12-31' } });
    assert.equal(r.status, 400); assert.match(r.body.error.message, /buyer's order date is after today/);
    r = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: line, meta: { deliveryNoteDate: '2026-02-30' } });
    assert.equal(r.status, 400); assert.match(r.body.error.message, /delivery note date is not a real date/);
    r = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: line, meta: { buyerOrderDate: '2026-12-20' } });
    assert.equal(r.status, 201);
    r = await owner.post('/api/stock/receipts', { billDate: '2027-01-02', lines: [{ designId: p.designs[0].id, qty: '1' }] });
    assert.equal(r.status, 400); assert.match(r.body.error.message, /supplier's bill date is after today/);
  } finally { await srv.close(); }
});

test('screens: Bills keeps To on or after From, refuses future days at the box, offers quick dates, and no GST file downloads for a broken range', async () => {
  const srv = await startServer();
  let page;
  try {
    await openShop(srv);
    page = await openPage(srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
    await page.waitText('Today');
    await page.go('#bills');
    await page.waitText('Last month');
    const today = dayOf(srv.clock.now()); // the page's today is the test server's day
    const box = (id) => page.doc.getElementById(id);
    assert.equal(box('to').getAttribute('max'), today, 'no future days in the calendar');
    assert.equal(box('to').getAttribute('min'), box('from').value, 'the calendar greys out days before From');

    // From moved past To: To moves along.
    await page.fill('From', today);
    assert.equal(page.value('To'), today);
    // A date typed by hand before From: the reason at the box, no empty list, no downloads.
    const earlier = `${today.slice(0, 8)}01` === today ? '2026-01-01' : `${today.slice(0, 8)}01`;
    await page.fill('To', earlier);
    await page.waitText('The To date is before the From date.');
    assert.ok(!page.text().includes('No bills in these dates'));
    const csv = [...page.doc.querySelectorAll('.head .actions .btn')].filter((b) => /CSV/.test(b.textContent));
    assert.ok(csv.length && csv.every((b) => b.tagName === 'BUTTON' && b.disabled), 'no file for a broken range');
    // A future day typed by hand.
    await page.fill('To', '2099-01-01');
    await page.waitText('The To date is after today');
    // An empty box doesn't break the page.
    await page.fill('From', '');
    await page.waitText('Pick the From date.');
    // Quick dates fix it in one tap.
    await page.click('Last month');
    const [, f, t] = quickRanges(today).find(([n]) => n === 'Last month');
    assert.equal(page.value('From'), f); assert.equal(page.value('To'), t);
    await page.waitText('No bills in these dates');
    const links = [...page.doc.querySelectorAll('.head .actions a.btn')].filter((b) => /CSV/.test(b.textContent));
    assert.ok(links.length && links.every((a) => a.getAttribute('href').includes(`from=${f}&to=${t}`)), 'the files follow the dates');
  } finally { page?.close(); await srv.close(); }
});
