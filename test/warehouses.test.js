// Warehouses (plan step 3, 27 Dec 2026): the owner's private record of which room goods are in. All names are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOD_PW, NEW_PW, addCustomer, addProduct, key, login, openShop, startServer } from './helpers.js';
import { openDatabase } from '../src/db/index.js';
import { readRows, rowsKey } from '../shared/importCsv.js';

/** Every write sent to the shops' databases, so a test can say none of them touched the warehouse record. */
function recordingOpener() {
  const writes = [];
  const open = async (url, opts) => {
    const db = await openDatabase(url, opts);
    const w = Object.create(db);
    w.batch = (list) => { for (const [sql] of list) writes.push(sql); return db.batch(list); };
    w.run = (sql, ...a) => { writes.push(sql); return db.run(sql, ...a); };
    w.transaction = (fn) => db.transaction((tx) => { const t = Object.create(tx); t.batch = (list) => { for (const [sql] of list) writes.push(sql); return tx.batch(list); }; t.run = (sql, ...a) => { writes.push(sql); return tx.run(sql, ...a); }; return fn(t); });
    return w;
  };
  return { open, writes };
}
const placeWrites = (writes) => writes.filter((s) => /^\s*(INSERT|UPDATE|DELETE)/i.test(s) && /\bplace(s|_log|_stock|_id)\b/.test(s));

async function setup({ opener } = {}) {
  const srv = await startServer(opener ? { openShopDb: opener.open } : {});
  const { owner, shop, admin } = await openShop(srv);
  assert.equal((await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW })).status, 201);
  const staff = await login(srv.base, 'ravi');
  assert.equal((await staff.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW })).status, 200);
  const chakki = await addProduct(owner, { name: 'Atta Chakki Demo', designs: [''], stock: 10 });
  const mill = await addProduct(owner, { name: 'Flour Mill Demo', designs: [''], stock: 3, trackSerials: true });
  const code = shop.code;
  const on = (v = true) => admin.put(`/api/admin/shops/${code}/features/warehouses`, { on: v });
  return { srv, owner, staff, admin, shop, code, chakki, mill, on, d: chakki.designs[0].id, md: mill.designs[0].id };
}
const bill = (c, lines, extra = {}) => c.post('/api/invoices', { book: 'ng', clientKey: key(), lines, ...extra });
const where = async (owner) => { const r = await owner.get('/api/places'); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
/** One design's count in each open place, by name. */
async function counts(owner, designId) {
  const w = await where(owner);
  const d = w.designs.find((x) => x.designId === designId);
  return Object.fromEntries(w.places.filter((p) => p.state === 'open').map((p) => [p.name, d ? d.places.find((x) => x.placeId === p.id).stockMilli / 1000 : 0]));
}
const units = async (c, productId) => (await c.get(`/api/products/${productId}/units`)).body.units;

test('off: nothing changes for the shop; answers carry nothing new and nothing writes the record; only the admin can switch it', async () => {
  const rec = recordingOpener();
  const t = await setup({ opener: rec });
  try {
    const { owner, staff, d, md, mill } = t;
    const me = (await owner.get('/api/me')).body;
    assert.equal('warehouses' in me, false);
    assert.equal('warehouses' in me.flags, false);
    const prods = (await owner.get('/api/products')).body;
    assert.deepEqual(Object.keys(prods).sort(), ['products', 'units']);
    assert.deepEqual(Object.keys(prods.products[0].designs[0]).sort(), ['active', 'design', 'id', 'stockMilli']);
    const u = await units(owner, mill.id);
    assert.deepEqual(Object.keys(u[0]).sort(), ['design', 'id', 'serial', 'variantId']);
    const found = (await owner.get(`/api/units/find?serial=${encodeURIComponent(u[0].serial)}`)).body.unit;
    assert.equal('placeId' in found, false);
    for (const c of [owner, staff]) {
      assert.equal((await c.put('/api/shop/flags/warehouses', { on: true })).status, 403);
      assert.equal((await c.put(`/api/admin/shops/${t.code}/features/warehouses`, { on: true })).status, 403);
    }
    assert.equal((await owner.get('/api/places')).body.error.code, 'warehouses_off');
    const before = rec.writes.length;
    // A bill, a delivery, a correction, a cancel and a file: none writes the record.
    const b = await bill(owner, [{ designId: d, qty: '2' }, { designId: md, unitIds: [u[0].id] }]);
    assert.equal(b.status, 201);
    assert.equal(Object.hasOwn(b.body, 'into'), false);
    const r = await owner.post('/api/stock/receipts', { supplier: 'Demo Maker', billNo: 'X1', lines: [{ designId: d, qty: '2' }, { designId: md, serials: ['ZZ-1'] }] });
    assert.equal(r.status, 201);
    assert.equal('into' in r.body, false);
    assert.equal((await owner.post('/api/stock/adjustments', { designId: d, kind: 'correction', count: '9', reason: 'Counted', requestKey: key() })).status, 201);
    assert.equal((await owner.post(`/api/invoices/${b.body.invoice.id}/cancel`, { reason: 'Wrong buyer' })).status, 200);
    const rows = readRows('Product,Qty,Cost per unit\nAtta Chakki Demo,1,900\n').rows;
    const f = { rows, rowsKey: await rowsKey(rows), requestKey: key() };
    const ck = await owner.post('/api/stock/imports/check', f);
    const imp = await owner.post('/api/stock/imports', { ...f, proof: ck.body.proof });
    assert.equal(imp.status, 201, JSON.stringify(imp.body));
    assert.equal('into' in imp.body, false);
    assert.deepEqual(placeWrites(rec.writes.slice(before)), []);
    assert.deepEqual(placeWrites(rec.writes), [], 'not even when the shop was opened');
    const admin = (await t.admin.get('/api/admin/shops')).body.shops[0];
    assert.deepEqual(admin.features, { warehouses: false, credit: false });
  } finally { await t.srv.close(); }
});

test('switched on by the admin: Main shop holds everything; the owner names the admin in Activity; staff see names but no counts', async () => {
  const t = await setup();
  try {
    const { owner, staff, admin, d, md, mill } = t;
    const r = await t.on();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.features, { warehouses: true, credit: false });
    assert.equal((await owner.get('/api/me')).body.warehouses, true);
    const w = await where(owner);
    assert.deepEqual(w.places.map((p) => [p.name, p.isFirst, p.isUsual, p.state]), [['Main shop', true, true, 'open']]);
    assert.deepEqual(w.places[0].amounts, [{ unit: 'No.', qtyMilli: 13000 }]);
    const act = (await owner.get('/api/shop/activity')).body.entries.find((e) => e.action === 'warehouses_on');
    assert.equal(act.userName, 'Platform Admin');
    // Add a warehouse, then rules on names.
    const g = await owner.post('/api/places', { name: 'Godown', address: 'Back lane' });
    assert.equal(g.status, 201, JSON.stringify(g.body));
    assert.equal((await owner.post('/api/places', { name: ' godown ' })).body.error.code, 'name_taken');
    assert.equal((await owner.post('/api/places', { name: 'x'.repeat(25) })).status, 400);
    assert.equal((await owner.post('/api/places', { name: '' })).status, 400);
    const godown = g.body.place.id;
    // Staff: names only; per design only the rooms with none left. Never a count.
    const sp = (await staff.get('/api/products')).body;
    assert.deepEqual(sp.places.map((p) => p.name), ['Main shop', 'Godown']);
    const sd = sp.products.find((p) => p.name === 'Atta Chakki Demo').designs[0];
    assert.equal('places' in sd, false);
    assert.deepEqual(sd.short, [godown]);
    assert.ok(!JSON.stringify(sp).includes('"stockMilli":0,"placeId"'));
    const op = (await owner.get('/api/products')).body.products.find((p) => p.name === 'Atta Chakki Demo').designs[0];
    assert.deepEqual(op.places.map((x) => x.stockMilli), [10000, 0]);
    // Staff and the off switch: every warehouse address is refused.
    const inv = (await bill(owner, [{ designId: d, qty: '1' }])).body.invoice;
    for (const [m, p, b] of [['get', '/api/places'], ['post', '/api/places', { name: 'A' }], ['patch', `/api/places/${godown}`, { name: 'B' }], ['get', `/api/places/${godown}/log`],
      ['post', '/api/stock/moves', {}], ['get', `/api/invoices/${inv.id}/places`], ['post', `/api/invoices/${inv.id}/places`, {}]]) {
      assert.equal((await staff[m](p, b)).status, 403, `${m} ${p}`);
    }
    // Pieces say where they are, for staff too.
    const u = await units(staff, mill.id);
    assert.equal(u[0].placeName, 'Main shop');
    assert.equal((await staff.get(`/api/units/find?serial=${encodeURIComponent(u[0].serial)}`)).body.unit.placeName, 'Main shop');
    void md; void admin;
  } finally { await t.srv.close(); }
});

test('deliveries and bills keep the record; a bill never stops for a room; only the total stops it; never on the bill', async () => {
  const t = await setup();
  try {
    const { owner, d, md, mill } = t;
    await t.on();
    const godown = (await owner.post('/api/places', { name: 'ZZGODOWN' })).body.place.id;
    const r = await owner.post('/api/stock/receipts', { supplier: 'Demo Maker', billNo: 'R-9', placeId: godown, lines: [{ designId: d, qty: '4' }, { designId: md, serials: ['ZZ-7', 'ZZ-8'] }] });
    assert.equal(r.status, 201);
    assert.equal(r.body.into, 'ZZGODOWN');
    assert.deepEqual(await counts(owner, d), { 'Main shop': 10, ZZGODOWN: 4 });
    const u = await units(owner, mill.id);
    assert.deepEqual(u.filter((x) => x.placeName === 'ZZGODOWN').map((x) => x.serial).sort(), ['ZZ-7', 'ZZ-8']);
    // A bill from Godown for more than it shows: saved, Godown goes below zero.
    const plain = await bill(owner, [{ designId: d, qty: '1' }]);
    const b1 = await bill(owner, [{ designId: d, qty: '6' }], { placeId: godown });
    assert.equal(b1.status, 201);
    assert.deepEqual(await counts(owner, d), { 'Main shop': 9, ZZGODOWN: -2 });
    // Nonsense, another shop's, a closed one: the same answer as without warehouses; it is recorded under Main shop.
    for (const placeId of [42, '', 'x'.repeat(41), 'nope-not-a-place', null, { a: 1 }]) {
      const b = await bill(owner, [{ designId: d, qty: '1', placeId }], { placeId });
      assert.equal(b.status, 201, JSON.stringify([placeId, b.body]));
      assert.deepEqual(Object.keys(b.body).sort(), Object.keys(plain.body).sort());
    }
    assert.deepEqual(await counts(owner, d), { 'Main shop': 3, ZZGODOWN: -2 });
    // Only the total stops a bill: 1 left in all, 5 asked.
    const no = await bill(owner, [{ designId: d, qty: '5' }], { placeId: godown });
    assert.equal(no.status, 409);
    assert.equal(no.body.error.code, 'insufficient_stock');
    // Pieces leave from where they are.
    const piece = u.find((x) => x.serial === 'ZZ-7');
    const b2 = await bill(owner, [{ designId: md, unitIds: [piece.id] }]);
    assert.equal(b2.status, 201);
    // Never on the bill: its data, the list, the exports.
    const cu = await addCustomer(owner);
    const g = await owner.post('/api/invoices', { book: 'gst', clientKey: key(), customerId: cu.id, placeId: godown, lines: [{ designId: d, qty: '1', placeId: godown }] });
    assert.equal(g.status, 201);
    const texts = [JSON.stringify(g.body), JSON.stringify((await owner.get(`/api/invoices/${g.body.invoice.id}`)).body), JSON.stringify((await owner.get('/api/invoices?book=gst')).body),
      JSON.stringify((await owner.get('/api/invoices?book=ng')).body), JSON.stringify(b1.body)];
    for (const kind of ['b2b', 'b2cs', 'b2cl', 'hsn_b2b', 'hsn_b2c']) texts.push((await owner.get(`/api/exports/${kind}.csv?from=2026-12-01&to=2026-12-31`)).text);
    for (const x of texts) { assert.ok(!x.includes('ZZGODOWN'), x.slice(0, 200)); assert.ok(!x.includes(godown)); }
    // The saved bill's card for the owner.
    const card = (await owner.get(`/api/invoices/${b1.body.invoice.id}/places`)).body;
    assert.deepEqual(card.lines.map((l) => [l.place, l.qtyMilli]), [['ZZGODOWN', 6000]]);
  } finally { await t.srv.close(); }
});

test('the locked Save: the same key with another room answers with the saved bill and records once; odd lines get today\'s answers', async () => {
  const t = await setup();
  try {
    const { owner, d } = t;
    await t.on();
    const godown = (await owner.post('/api/places', { name: 'Godown' })).body.place.id;
    const k = key();
    const first = await owner.post('/api/invoices', { book: 'ng', clientKey: k, placeId: godown, lines: [{ designId: d, qty: '2' }] });
    assert.equal(first.status, 201);
    const again = await owner.post('/api/invoices', { book: 'ng', clientKey: k, lines: [{ designId: d, qty: '2', placeId: 'other-room' }] });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.invoice.id, first.body.invoice.id);
    assert.deepEqual(await counts(owner, d), { 'Main shop': 10, Godown: -2 });
    const changed = await owner.post('/api/invoices', { book: 'ng', clientKey: k, lines: [{ designId: d, qty: '3' }] });
    assert.equal(changed.body.error.code, 'repeat_changed');
    for (const line of [null, 5, 'text']) {
      const r = await bill(owner, [line], { placeId: godown });
      assert.equal(r.status, 400);
      assert.match(r.body.error.message, /Line 1: pick a product/);
    }
  } finally { await t.srv.close(); }
});

test('cancel puts goods back where they left; Wrong warehouse? moves the record, all or part, never more than sold, and is held back when unsafe', async () => {
  const t = await setup();
  try {
    const { owner, d, md, mill } = t;
    await t.on();
    const godown = (await owner.post('/api/places', { name: 'Godown' })).body.place.id;
    const main = (await where(owner)).places[0].id;
    await owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: godown, lines: [{ designId: d, qty: '6' }] });
    assert.deepEqual(await counts(owner, d), { 'Main shop': 4, Godown: 6 });
    // Sold from Main shop by mistake; really from Godown.
    const b = (await bill(owner, [{ designId: d, qty: '3' }])).body.invoice;
    let card = (await owner.get(`/api/invoices/${b.id}/places`)).body;
    assert.deepEqual(card.lines[0].fixTo.map((x) => x.name), ['Godown']);
    const fix = (lines) => owner.post(`/api/invoices/${b.id}/places`, { requestKey: key(), toPlaceId: godown, lines });
    assert.equal((await fix([{ designId: d, fromPlaceId: main, qty: '4' }])).body.error.code, 'too_many');
    assert.equal((await fix([{ designId: d, fromPlaceId: main, qty: '1' }])).status, 201);
    assert.deepEqual(await counts(owner, d), { 'Main shop': 2, Godown: 5 });
    // Two devices at once: never more than was sold.
    const [x, y] = await Promise.all([fix([{ designId: d, fromPlaceId: main, qty: '2' }]), fix([{ designId: d, fromPlaceId: main, qty: '2' }])]);
    assert.deepEqual([x.status, y.status].sort(), [201, 409]);
    assert.deepEqual(await counts(owner, d), { 'Main shop': 4, Godown: 3 });
    card = (await owner.get(`/api/invoices/${b.id}/places`)).body;
    assert.deepEqual(card.lines.map((l) => [l.place, l.qtyMilli]), [['Godown', 3000]]);
    // Cancel: goods go back to the place they really left.
    assert.equal((await owner.post(`/api/invoices/${b.id}/cancel`, { reason: 'Returned' })).status, 200);
    assert.deepEqual(await counts(owner, d), { 'Main shop': 4, Godown: 6 });
    card = (await owner.get(`/api/invoices/${b.id}/places`)).body;
    assert.equal(card.returned, true);
    assert.deepEqual(card.lines.map((l) => [l.place, l.qtyMilli]), [['Godown', 3000]]);
    assert.equal((await fix([{ designId: d, fromPlaceId: godown, qty: '1' }])).status, 409, 'not after a cancel');
    // Counted there since the bill: not offered, refused.
    const b2 = (await bill(owner, [{ designId: d, qty: '1' }], { placeId: godown })).body.invoice;
    assert.equal((await owner.post('/api/stock/adjustments', { designId: d, kind: 'correction', count: '5', placeId: main, reason: 'Counted', requestKey: key() })).status, 201);
    card = (await owner.get(`/api/invoices/${b2.id}/places`)).body;
    assert.deepEqual(card.lines[0].fixTo, []);
    assert.equal(card.lines[0].why, 'added_since');
    const r2 = await owner.post(`/api/invoices/${b2.id}/places`, { requestKey: key(), toPlaceId: main, lines: [{ designId: d, fromPlaceId: godown, qty: '1' }] });
    assert.equal(r2.status, 409);
    // A place added after the bill is not offered.
    const b3 = (await bill(owner, [{ designId: d, qty: '1' }], { placeId: godown })).body.invoice;
    const shed = (await owner.post('/api/places', { name: 'Shed' })).body.place.id;
    card = (await owner.get(`/api/invoices/${b3.id}/places`)).body;
    assert.deepEqual(card.lines[0].fixTo.map((f) => f.name), ['Main shop']);
    assert.equal((await owner.post(`/api/invoices/${b3.id}/places`, { requestKey: key(), toPlaceId: shed, lines: [{ designId: d, fromPlaceId: godown, qty: '1' }] })).status, 409);
    // Closed since the bill (and opened again): refused, with why.
    await owner.patch(`/api/places/${godown}`, { state: 'closed' });
    card = (await owner.get(`/api/invoices/${b3.id}/places`)).body;
    assert.equal(card.lines[0].why, 'closed_since');
    await owner.patch(`/api/places/${godown}`, { state: 'open' });
    card = (await owner.get(`/api/invoices/${b3.id}/places`)).body;
    assert.equal(card.lines[0].why, 'closed_since');
    // Pieces: can't be put right on a bill.
    const u = await units(owner, mill.id);
    const b4 = (await bill(owner, [{ designId: md, unitIds: [u[0].id] }])).body.invoice;
    card = (await owner.get(`/api/invoices/${b4.id}/places`)).body;
    assert.equal(card.lines[0].why, 'pieces');
    assert.deepEqual(card.lines[0].serials, [u[0].serial]);
  } finally { await t.srv.close(); }
});

test('moves: counted and pieces in one go; a piece moved or sold a moment ago is refused by name; repeats answer once', async () => {
  const t = await setup();
  try {
    const { owner, d, md, mill } = t;
    await t.on();
    const godown = (await owner.post('/api/places', { name: 'Godown' })).body.place.id;
    const main = (await where(owner)).places[0].id;
    const u = await units(owner, mill.id);
    const body = { requestKey: key(), fromPlaceId: main, toPlaceId: godown, lines: [{ designId: d, qty: '3' }, { designId: md, unitIds: [u[0].id, u[1].id] }] };
    const m = await owner.post('/api/stock/moves', body);
    assert.equal(m.status, 201, JSON.stringify(m.body));
    assert.equal((await owner.post('/api/stock/moves', body)).body.replayed, true);
    assert.deepEqual(await counts(owner, d), { 'Main shop': 7, Godown: 3 });
    assert.deepEqual(await counts(owner, md), { 'Main shop': 1, Godown: 2 });
    const twice = await owner.post('/api/stock/moves', { ...body, requestKey: key() });
    assert.equal(twice.body.error.code, 'unit_moved');
    assert.match(twice.body.error.message, /was moved a moment ago/);
    await bill(owner, [{ designId: md, unitIds: [u[2].id] }]);
    const sold = await owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: godown, lines: [{ designId: md, unitIds: [u[2].id] }] });
    assert.match(sold.body.error.message, /was sold a moment ago/);
    // More than shows: it moves and the room goes below zero.
    assert.equal((await owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: godown, toPlaceId: main, lines: [{ designId: d, qty: '5' }] })).status, 201);
    assert.deepEqual(await counts(owner, d), { 'Main shop': 12, Godown: -2 });
    assert.equal((await where(owner)).places.find((p) => p.name === 'Godown').below, 1);
    const log = (await owner.get(`/api/places/${godown}/log`)).body.entries;
    assert.ok(log.some((e) => e.kind === 'moved' && e.otherPlace === 'Main shop'));
    assert.equal((await owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: godown, lines: Array.from({ length: 101 }, () => ({ designId: d, qty: '1' })) })).status, 400);
  } finally { await t.srv.close(); }
});

test('Correct stock counts one warehouse; it asks which; a closed one is refused; a minus elsewhere gets words that say what to do', async () => {
  const t = await setup();
  try {
    const { owner, d } = t;
    await t.on();
    const godown = (await owner.post('/api/places', { name: 'Godown' })).body.place.id;
    const main = (await where(owner)).places[0].id;
    const adj = (b) => owner.post('/api/stock/adjustments', { designId: d, kind: 'correction', reason: 'Counted', requestKey: key(), ...b });
    assert.equal((await adj({ count: '3' })).body.error.code, 'place_missing');
    await owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: godown, lines: [{ designId: d, qty: '8' }] });
    let r = await adj({ count: '7', placeId: godown, expectedMilli: 8000 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([r.body.place, r.body.placeBeforeMilli, r.body.placeAfterMilli, r.body.stockMilli], ['Godown', 8000, 7000, 9000]);
    assert.equal((await adj({ count: '7', placeId: godown, expectedMilli: 8000 })).body.error.code, 'stock_moved');
    // Main shop 2 → sold 7 from Main: Main -5, Godown 7, total 2. Counting 1 in Godown would make the total -4.
    await bill(owner, [{ designId: d, qty: '7' }]);
    r = await adj({ count: '1', placeId: godown });
    assert.equal(r.body.error.code, 'insufficient_stock');
    assert.equal(r.body.error.message, 'Main shop shows 5 below zero. If they left from Godown, use Move stock. If not, count Main shop first.');
    await owner.patch(`/api/places/${godown}`, { state: 'closed' });
    assert.equal((await adj({ count: '1', placeId: godown })).body.error.code, 'place_closed');
    // Closing put Godown's 7 under Main shop: the total never changed.
    assert.deepEqual(await counts(owner, d), { 'Main shop': 2 });
  } finally { await t.srv.close(); }
});

test('serial numbers switched with Main shop −3 and Godown 3: rooms empty after; an old version is refused and changes nothing; design off waits for the rooms', async () => {
  const t = await setup();
  try {
    const { owner, d, chakki } = t;
    await t.on();
    const godown = (await owner.post('/api/places', { name: 'Godown' })).body.place.id;
    const main = (await where(owner)).places[0].id;
    await owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: godown, lines: [{ designId: d, qty: '3' }] });
    await bill(owner, [{ designId: d, qty: '10' }]); // all 10 from Main shop, which showed 7
    assert.deepEqual(await counts(owner, d), { 'Main shop': -3, Godown: 3 });
    const p = (await owner.get(`/api/products/${chakki.id}`)).body;
    const base = { name: p.name, hsn: p.hsn, unit: p.unit, gstRateBp: p.gstRateBp, price: '10450.00', trackSerials: true };
    const old = await owner.patch(`/api/products/${chakki.id}`, { ...base, version: p.version - 1 });
    assert.equal(old.body.error.code, 'changed');
    assert.deepEqual(await counts(owner, d), { 'Main shop': -3, Godown: 3 }, 'unchanged after the refusal');
    const off = await owner.patch(`/api/products/${chakki.id}`, { ...base, trackSerials: false, version: p.version, designsActive: { [d]: false } });
    assert.equal(off.status, 400);
    assert.equal(off.body.error.message, 'Godown still shows 3 of it. Correct that count first.');
    const ok = await owner.patch(`/api/products/${chakki.id}`, { ...base, version: p.version });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const w = await where(owner);
    assert.equal(w.designs.some((x) => x.designId === d), false, 'every room shows 0');
  } finally { await t.srv.close(); }
});

test('switch off counts everything back into Main shop; on, off, on keeps the totals; the database opening puts a mismatch right', async () => {
  const t = await setup();
  try {
    const { owner, d, md, mill, srv, admin, code } = t;
    await t.on();
    const godown = (await owner.post('/api/places', { name: 'Godown' })).body.place.id;
    const main = (await where(owner)).places[0].id;
    const u = await units(owner, mill.id);
    await owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: godown, lines: [{ designId: d, qty: '8' }, { designId: md, unitIds: [u[0].id] }] });
    await owner.patch(`/api/places/${godown}`, { isUsual: true });
    const totals = async () => (await owner.get('/api/products')).body.products.map((p) => [p.name, p.stockMilli]);
    const before = await totals();
    const shown = (await admin.get(`/api/admin/shops/${code}/features/warehouses`)).body;
    assert.deepEqual(shown.places.map((p) => [p.name, p.words]), [['Main shop', '2 No. and 2 No.'.replace('2 No. and 2 No.', '4 No.')], ['Godown', '9 No.']]);
    const offr = await t.on(false);
    assert.deepEqual(offr.body.moved, [{ name: 'Godown', amounts: [{ unit: 'No.', qtyMilli: 9000 }] }]);
    assert.equal('warehouses' in (await owner.get('/api/me')).body, false);
    assert.deepEqual(await totals(), before);
    assert.equal((await owner.get('/api/places')).body.error.code, 'warehouses_off');
    await t.on(true);
    const w = await where(owner);
    assert.deepEqual(w.places.filter((p) => p.state === 'open').map((p) => [p.name, p.isUsual, p.amounts]), [['Main shop', true, [{ unit: 'No.', qtyMilli: 13000 }]], ['Godown', false, []]]);
    assert.deepEqual(await totals(), before);
    // The switch saved but the shop's database not told: the next opening puts it right, both ways.
    await srv.db.run("UPDATE shop_flags SET is_on = 0 WHERE key = 'warehouses'");
    srv.pool.forget(t.shop.id ?? 1);
    for (const id of [1, 2, 3]) srv.pool.forget(id);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal((await owner.get('/api/products')).status, 200);
    await srv.db.run("UPDATE shop_flags SET is_on = 1 WHERE key = 'warehouses'");
    for (const id of [1, 2, 3]) srv.pool.forget(id);
    const shopRow = await srv.db.get('SELECT db_url FROM shops');
    const raw = await openDatabase(shopRow.db_url, { kind: 'shop' });
    assert.equal(Number((await raw.get("SELECT COUNT(*) AS n FROM places WHERE state = 'open'")).n), 0, 'the opening switched it off');
    raw.close();
    assert.equal((await owner.get('/api/products')).status, 200);
    // the cache still says off for up to half a minute; the opening above already made the places again
    const raw2 = await openDatabase(shopRow.db_url, { kind: 'shop' });
    assert.equal(Number((await raw2.get("SELECT COUNT(*) AS n FROM places WHERE state = 'open' AND is_first = 1")).n), 1);
    raw2.close();
  } finally { await t.srv.close(); }
});

test('a failing warehouses check when a shop database opens never stops the shop', async () => {
  const opener = {
    open: async (url, opts) => {
      const db = await openDatabase(url, opts);
      const w = Object.create(db);
      w.get = (sql, ...a) => (/FROM places/.test(sql) ? Promise.reject(new Error('boom')) : db.get(sql, ...a));
      return w;
    },
  };
  const t = await setup({ opener });
  try {
    await t.on();
    for (const id of [1, 2, 3]) t.srv.pool.forget(id);
    assert.equal((await t.owner.get('/api/products')).status, 200);
    assert.equal((await bill(t.owner, [{ designId: t.d, qty: '1' }])).status, 201);
  } finally { await t.srv.close(); }
});

test('stock from a file goes into one chosen warehouse, said in the answer', async () => {
  const t = await setup();
  try {
    const { owner, d } = t;
    await t.on();
    const godown = (await owner.post('/api/places', { name: 'Godown' })).body.place.id;
    const rows = readRows('Product,Qty,Cost per unit\nAtta Chakki Demo,5,900\n').rows;
    const f = { rows, rowsKey: await rowsKey(rows), requestKey: key(), placeId: godown };
    const ck = await owner.post('/api/stock/imports/check', f);
    const imp = await owner.post('/api/stock/imports', { ...f, proof: ck.body.proof });
    assert.equal(imp.status, 201, JSON.stringify(imp.body));
    assert.equal(imp.body.into, 'Godown');
    assert.equal((await owner.post('/api/stock/imports', { ...f, proof: ck.body.proof })).body.into, 'Godown');
    assert.deepEqual(await counts(owner, d), { 'Main shop': 10, Godown: 5 });
  } finally { await t.srv.close(); }
});

test('many random actions: each warehouse holds what a separate count says, and all of them add up to the total', async () => {
  const t = await setup();
  try {
    const { owner, d, md, mill, chakki } = t;
    await t.on();
    const ids = [(await where(owner)).places[0].id];
    for (const n of ['Godown', 'Shed']) ids.push((await owner.post('/api/places', { name: n })).body.place.id);
    let s = 7; const rnd = (n) => { s = (s * 1103515245 + 12345) % 2147483648; return s % n; };
    const model = new Map(ids.map((i) => [i, 0])); model.set(ids[0], 10000);
    const bills = [];
    for (let i = 0; i < 120; i += 1) {
      const r = rnd(10); const pl = ids[rnd(3)];
      if (r < 3) { const q = 1 + rnd(4); if ((await owner.post('/api/stock/receipts', { supplier: 'Demo', billNo: `R${i}`, placeId: pl, lines: [{ designId: d, qty: String(q) }] })).status === 201) model.set(pl, model.get(pl) + q * 1000); }
      else if (r < 6) { const q = 1 + rnd(3); const b = await bill(owner, [{ designId: d, qty: String(q) }], { placeId: pl }); if (b.status === 201) { model.set(pl, model.get(pl) - q * 1000); bills.push({ id: b.body.invoice.id, pl, q }); } }
      else if (r < 7 && bills.length) { const b = bills.splice(rnd(bills.length), 1)[0]; if ((await owner.post(`/api/invoices/${b.id}/cancel`, { reason: 'x' })).status === 200) model.set(b.pl, model.get(b.pl) + b.q * 1000); }
      else if (r < 9) { const to = ids[rnd(3)]; if (to !== pl) { const q = 1 + rnd(3); if ((await owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: pl, toPlaceId: to, lines: [{ designId: d, qty: String(q) }] })).status === 201) { model.set(pl, model.get(pl) - q * 1000); model.set(to, model.get(to) + q * 1000); } } }
      else { const c = model.get(pl); const want = Math.max(0, c / 1000 + rnd(3) - 1); const a = await owner.post('/api/stock/adjustments', { designId: d, kind: 'correction', count: String(want), placeId: pl, reason: 'Counted', requestKey: key() }); if (a.status === 201) model.set(pl, want * 1000); }
    }
    const w = await where(owner);
    const des = w.designs.find((x) => x.designId === d);
    for (const p of des.places) assert.equal(p.stockMilli, model.get(p.placeId), `place ${p.placeId}`);
    assert.equal(des.places.reduce((a, p) => a + p.stockMilli, 0), (await owner.get(`/api/products/${chakki.id}`)).body.stockMilli);
    // Each other warehouse = the sum of its own record.
    for (const id of ids.slice(1)) {
      let sum = 0; let before = null;
      for (;;) { const page = (await owner.get(`/api/places/${id}/log?limit=200${before ? `&before=${before}` : ''}`)).body; sum += page.entries.filter((e) => e.productName === 'Atta Chakki Demo').reduce((a, e) => a + e.qtyMilli, 0); if (!page.next) break; before = page.next; }
      assert.equal(sum, model.get(id));
    }
    void md; void mill;
  } finally { await t.srv.close(); }
});

test('backup and restore: a shop with warehouses comes back with the same counts', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { createClient } = await import('@libsql/client');
  const { backupAll } = await import('../scripts/backup-db.js');
  const { splitStatements } = await import('../scripts/restore-db.js');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-backup-'));
  const mainFile = path.join(work, 'main.db');
  const srv = await startServer({ mainUrl: `file:${mainFile}` });
  try {
    const { owner, shop, admin } = await openShop(srv);
    const p = await addProduct(owner, { name: 'Atta Chakki Demo', designs: [''], stock: 10 });
    const d = p.designs[0].id;
    await admin.put(`/api/admin/shops/${shop.code}/features/warehouses`, { on: true });
    const godown = (await owner.post('/api/places', { name: 'Godown' })).body.place.id;
    const main = (await owner.get('/api/places')).body.places[0].id;
    await owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: godown, lines: [{ designId: d, qty: '6' }] });
    await bill(owner, [{ designId: d, qty: '8' }], { placeId: godown });
    const before = await counts(owner, d);
    const out = path.join(work, 'backup');
    await backupAll({ dir: out, config: { databaseUrl: `file:${mainFile}`, databaseAuthToken: '', shopTokenKey: srv.config.shopTokenKey }, log: () => {} });
    const restored = createClient({ url: `file:${path.join(work, 'restored.db')}` });
    const st = splitStatements(fs.readFileSync(path.join(out, 'shops', `${shop.code}.sql`), 'utf8')).filter((x) => !/^(BEGIN|COMMIT|PRAGMA)\b/i.test(x));
    for (let i = 0; i < st.length; i += 200) await restored.batch(st.slice(i, i + 200), 'write');
    const rows = (await restored.execute('SELECT p.name, s.stock_milli FROM place_stock s JOIN places p ON p.id = s.place_id')).rows;
    const total = Number((await restored.execute('SELECT stock_milli FROM variants')).rows[0].stock_milli);
    const godownRestored = Number(rows.find((r) => r.name === 'Godown').stock_milli) / 1000;
    assert.deepEqual({ 'Main shop': total / 1000 - godownRestored, Godown: godownRestored }, before);
    restored.close();
  } finally { await srv.close(); fs.rmSync(work, { recursive: true, force: true }); }
});

test('check point 5: serial numbers switched on and off again leave every room empty, its history adding up, and an older bill not offered a fix', async () => {
  const t = await setup();
  try {
    const { owner, d, chakki } = t;
    await t.on();
    const godown = (await owner.post('/api/places', { name: 'Godown' })).body.place.id;
    const main = (await where(owner)).places[0].id;
    await owner.post('/api/stock/moves', { requestKey: key(), fromPlaceId: main, toPlaceId: godown, lines: [{ designId: d, qty: '4' }] });
    const old = (await bill(owner, [{ designId: d, qty: '1' }], { placeId: godown })).body.invoice;
    await bill(owner, [{ designId: d, qty: '9' }]); // total 0: Main −3, Godown 3
    assert.deepEqual(await counts(owner, d), { 'Main shop': -3, Godown: 3 });
    const flip = async (on) => {
      const p = (await owner.get(`/api/products/${chakki.id}`)).body;
      const r = await owner.patch(`/api/products/${chakki.id}`, { name: p.name, hsn: p.hsn, unit: p.unit, gstRateBp: p.gstRateBp, price: '10450.00', trackSerials: on, version: p.version });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    };
    await flip(true);
    await flip(false);
    assert.equal((await where(owner)).designs.some((x) => x.designId === d), false, 'every room shows 0');
    let sum = 0;
    for (const e of (await owner.get(`/api/places/${godown}/log?limit=200`)).body.entries) if (e.productName === 'Atta Chakki Demo') sum += e.qtyMilli;
    assert.equal(sum, 0, 'Godown\'s history adds up to what it shows');
    const card = (await owner.get(`/api/invoices/${old.id}/places`)).body;
    assert.deepEqual(card.lines[0].fixTo, [], 'the older bill is not offered "Wrong warehouse?"');
  } finally { await t.srv.close(); }
});

test('a second server copy that comes late to a migration skips it instead of failing', async () => {
  const { migrate } = await import('../src/db/index.js');
  const db = await openDatabase(':memory:', { kind: 'shop' });
  try {
    // A copy that read the list of finished migrations before another copy finished the last one.
    const late = Object.create(db);
    let first = true;
    late.all = async (sql, ...a) => {
      const rows = await db.all(sql, ...a);
      if (first && /FROM schema_migrations/.test(sql)) { first = false; return rows.filter((r) => r.name !== '009_warehouses.sql'); }
      return rows;
    };
    await migrate(late, 'shop');
    assert.equal(Number((await db.get("SELECT COUNT(*) AS n FROM schema_migrations WHERE name = '009_warehouses.sql'")).n), 1);
  } finally { db.close(); }
});
