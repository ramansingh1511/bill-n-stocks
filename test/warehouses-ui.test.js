// Warehouses on the screens (plan step 3). Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOD_PW, NEW_PW, addProduct, key, login, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';

async function shop() {
  const srv = await startServer();
  const { owner, shop: s, admin } = await openShop(srv);
  const chakki = await addProduct(owner, { name: 'Atta Chakki Demo', designs: [''], stock: 10, gstRateBp: 0, price: '1000' });
  const mill = await addProduct(owner, { name: 'Flour Mill Demo', designs: [''], stock: 2, trackSerials: true, gstRateBp: 0, price: '2000' });
  return { srv, owner, admin, code: s.code, chakki, mill, d: chakki.designs[0].id };
}
const signIn = async (page, user = 'owner1') => { await page.waitText('Sign in'); await page.fill('Username', user); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText(user === 'admin' ? 'Add shop' : 'Today'); };

test('off: New bill and the menu are as before; the admin switches it on in the portal and the owner sees Warehouses', async () => {
  const { srv, code } = await shop();
  let page;
  try {
    page = await openPage(srv.base);
    await signIn(page);
    assert.ok(![...page.doc.querySelectorAll('nav a')].some((a) => a.textContent === 'Warehouses'));
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Atta Chakki');
    await page.waitFor(() => page.value('Line 1 rate') === '1000.00', 'the price');
    assert.ok(!page.text().includes('Goods from'));
    await page.go('#warehouses');
    await page.waitText('Today'); // an unknown address opens the Dashboard, as before
    page.close();

    page = await openPage(srv.base);
    await signIn(page, 'admin');
    await page.go(`#shops/${code}`);
    await page.waitText('Extra features');
    await page.waitText('Warehouses · Off');
    await page.click('Switch on warehouses…');
    assert.match(page.dialogText(), /All its stock is recorded in one first warehouse, Main shop. Its bills stay the same./);
    await page.answer('Switch on');
    await page.waitText('Warehouses are on for');
    await page.waitText('Warehouses · On');
    page.close();

    page = await openPage(srv.base);
    await signIn(page);
    await page.waitFor(() => [...page.doc.querySelectorAll('nav a')].some((a) => a.textContent === 'Warehouses'), 'Warehouses in the menu');
    const names = [...page.doc.querySelectorAll('nav a')].map((a) => a.textContent);
    assert.equal(names[names.indexOf('Stock') + 1], 'Warehouses', 'right after Stock');
    await page.go('#warehouses');
    await page.waitText('All your stock is in Main shop.');
    await page.click('Add warehouse');
    await page.fill('Name', 'Godown');
    const add = [...page.doc.querySelectorAll('aside button')].find((b) => b.textContent === 'Add warehouse');
    add.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(50);
    await page.waitText('Added Godown.');
    await page.waitText('Move stock');
  } finally { page?.close(); await srv.close(); }
});

test('New bill: Goods from starts on the usual one; too few offers one room; the tap says so with Undo focused; the saved bill shows the card, never the bill; Wrong warehouse? puts it right', async () => {
  const { srv, owner, code, admin, d } = await shop();
  let page;
  try {
    await admin.put(`/api/admin/shops/${code}/features/warehouses`, { on: true });
    const godown = (await owner.post('/api/places', { name: 'Godown' })).body.place.id;
    const main = (await owner.get('/api/places')).body.places[0].id;
    await owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: godown, lines: [{ designId: d, qty: '8' }] });
    page = await openPage(srv.base);
    await signIn(page);
    await page.go('#new?book=ng');
    await page.waitText('Goods from');
    await page.waitText('For your own record. Not on the bill.');
    assert.ok([...page.doc.querySelectorAll('.place-pick button')].some((b) => b.textContent === '✓ Main shop' && b.getAttribute('aria-pressed') === 'true'));
    await page.select('Line 1 product', 'Atta Chakki');
    await page.fill('Line 1 quantity', '5');
    await page.waitText('Main shop shows 2.');
    await page.click('Take from Godown');
    await page.waitText('✓ From Godown.');
    assert.equal(page.doc.activeElement?.getAttribute('aria-label'), 'Line 1, undo Godown');
    await page.click('Save bill');
    await page.waitText('saved');
    await page.waitText('Goods came from');
    await page.waitText('All from Godown');
    const bill = page.doc.querySelector('.bill-scroll').textContent;
    assert.ok(!bill.includes('Godown') && !bill.includes('Main shop'), 'never on the bill');
    assert.ok(page.doc.querySelector('.place-card').classList.contains('no-print'));
    await page.click('Wrong warehouse?');
    await page.waitText('Where did they really leave from?');
    await page.click('Put it right');
    await page.waitText('Now recorded as from Main shop.');
    const counts = (await owner.get('/api/places')).body.designs.find((x) => x.designId === d).places.map((x) => x.stockMilli);
    assert.deepEqual(counts, [-3000, 8000]);
  } finally { page?.close(); await srv.close(); }
});

test('staff: no numbers, a "may not have enough" line, and the Warehouses address says it is the owner\'s', async () => {
  const { srv, owner, code, admin, d } = await shop();
  let page;
  try {
    await admin.put(`/api/admin/shops/${code}/features/warehouses`, { on: true });
    const godown = (await owner.post('/api/places', { name: 'Godown' })).body.place.id;
    const main = (await owner.get('/api/places')).body.places[0].id;
    await owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: godown, lines: [{ designId: d, qty: '10' }] });
    assert.equal((await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW })).status, 201);
    const ravi = await login(srv.base, 'ravi');
    assert.equal((await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW })).status, 200);
    page = await openPage(srv.base);
    await signIn(page, 'ravi');
    assert.ok(![...page.doc.querySelectorAll('nav a')].some((a) => a.textContent === 'Warehouses'));
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Atta Chakki');
    await page.waitText('Main shop may not have enough.');
    assert.ok(!page.text().includes('shows'), 'no counts for staff');
    await page.go('#warehouses');
    await page.waitText('Only the shop owner can see warehouses.');
  } finally { page?.close(); await srv.close(); }
});

test('Correct stock asks which warehouse was counted and says the result in that warehouse', async () => {
  const { srv, owner, code, admin, d, chakki } = await shop();
  let page;
  try {
    await admin.put(`/api/admin/shops/${code}/features/warehouses`, { on: true });
    const godown = (await owner.post('/api/places', { name: 'Godown' })).body.place.id;
    const main = (await owner.get('/api/places')).body.places[0].id;
    await owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: godown, lines: [{ designId: d, qty: '8' }] });
    page = await openPage(srv.base);
    await signIn(page);
    await page.go(`#stock?do=fix&product=${chakki.id}`);
    await page.waitText('Which warehouse did you count?');
    await page.waitText('Main shop 2 · Godown 8');
    await page.click('Godown');
    await page.waitText('In Godown now: 8 (10 in all warehouses)');
    await page.fill('How many are in Godown now?', '7');
    await page.fill('Reason', 'Counted');
    await page.click('Save correction');
    await page.waitText('Saved: Atta Chakki Demo in Godown went from 8 to 7.');
  } finally { page?.close(); await srv.close(); }
});

test('check points 1 to 4 and A: Move stock opens afresh each time and the history shows the move at once; long names wrap; a fix whose answer was lost is sent again with the same key; "In stock now" stays above Type without warehouses', async () => {
  const { srv, owner, code, admin, d, chakki } = await shop();
  let page;
  try {
    // A: without warehouses, Correct stock reads as before.
    page = await openPage(srv.base);
    await signIn(page);
    await page.go(`#stock?do=fix&product=${chakki.id}`);
    await page.waitText('In stock now');
    const now = page.doc.querySelector('.stock-now'); const type = [...page.doc.querySelectorAll('legend')].find((l) => l.textContent === 'Type');
    assert.ok(now.compareDocumentPosition(type) & page.w.Node.DOCUMENT_POSITION_FOLLOWING, '"In stock now" above Type');
    page.close();

    await admin.put(`/api/admin/shops/${code}/features/warehouses`, { on: true });
    await owner.post('/api/places', { name: 'Godown' });
    page = await openPage(srv.base);
    await signIn(page);
    await page.go('#warehouses');
    await page.waitText('Move stock');
    // 1 and 2: two moves in a row.
    for (const n of ['2', '3']) {
      await page.click('Move stock');
      const pick = async (box, name) => { const b = await page.waitFor(() => [...page.doc.querySelectorAll(`#${box} button`)].find((x) => x.textContent.replace('✓ ', '') === name), `${name} in ${box}`); b.dispatchEvent(new page.w.MouseEvent('click', { bubbles: true })); await page.sleep(30); };
      await pick('mv-from', 'Main shop');
      await pick('mv-to', 'Godown');
      await page.waitFor(() => page.doc.querySelector(`[aria-label="How many Atta Chakki Demo to move"]`), 'the quantity box');
      assert.equal(page.value('How many Atta Chakki Demo to move'), '', 'the form opens afresh');
      await page.fill('How many Atta Chakki Demo to move', n);
      await page.click(`Move ${n} Atta Chakki Demo from Main shop to Godown`);
      await page.waitText(`Moved ${n} Atta Chakki Demo from Main shop to Godown.`);
      await page.waitFor(() => [...page.doc.querySelectorAll('li')].filter((li) => li.textContent.includes('Moved to Godown')).length === (n === '2' ? 1 : 2), 'the move in the history at once');
    }
    // 3: long names wrap inside the warehouse cards.
    const css = (await import('node:fs')).readFileSync(new URL('../client/src/styles.css', import.meta.url), 'utf8');
    assert.match(css, /\.wh-card \.link-btn, \.wh-card \.num[^{]*\{[^}]*white-space: normal;[^}]*overflow-wrap: anywhere/);
    // 4: "Wrong warehouse?" whose first answer is lost: sent again with the same key, recorded once.
    const b = (await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: d, qty: '3' }] })).body.invoice;
    await page.go(`#bill/${b.id}`);
    await page.waitText('Wrong warehouse?');
    const real = page.w.fetch; const keys = [];
    let lose = true;
    const lossy = async (url, opts) => {
      if (String(url).includes('/places') && opts?.method === 'POST') {
        keys.push(JSON.parse(opts.body).requestKey);
        const res = await real(url, opts);
        if (lose) { lose = false; throw new TypeError('network'); } // saved, but the answer never came
        return res;
      }
      return real(url, opts);
    };
    page.w.fetch = lossy; globalThis.fetch = lossy;
    await page.click('Wrong warehouse?');
    await page.waitText('Where did they really leave from?');
    await page.fill('How many Atta Chakki Demo left from Godown', '1');
    await page.click('Put it right');
    await page.waitText('No connection');
    await page.click('Put it right');
    await page.waitText('Now recorded as from Godown.');
    assert.equal(keys.length, 2); assert.equal(keys[0], keys[1], 'the same key both times');
    const counts = (await owner.get('/api/places')).body.designs.find((x) => x.designId === d).places.map((x) => x.stockMilli);
    assert.deepEqual(counts, [3000, 4000], 'recorded once: Main 10−5−3+1 = 3, Godown 5−1 = 4');
  } finally { page?.close(); await srv.close(); }
});
