// Stock from a file (plan step 2, 27 Dec 2026). All names, bill numbers and serials here are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOD_PW, addProduct, key, login, openShop, startServer } from './helpers.js';
import { alike, checkRows, decodeFile, readRows, rowsKey } from '../shared/importCsv.js';

const HEAD = 'Supplier,Supplier bill no,Bill date,Product,Design,Serial no,Qty,Unit,HSN,GST %,Cost per unit,Sale price';
// 3 products, 20 pieces, 10 serials; ₹(5 x 10,000 + 5 x 9,000 + 10 x 250) = ₹97,500.00 before GST.
const FILE = [HEAD,
  'Demo Wholesale Co,DW/26-27/101,09-09-2026,Spice Mill Classic,Rose,DM-0001,,Nos,8437,18,10000,',
  ',,,Spice Mill Classic,Rose,DM-0002,,Nos,8437,18,10000,',
  ',,,Spice Mill Classic,Lily,DM-0003,,Nos,8437,18,10000,',
  ',,,Spice Mill Classic,Lily,DM-0004,,Nos,8437,18,10000,',
  ',,,Spice Mill Classic,Lotus,DM-0005,,Nos,8437,18,10000,',
  ',,,Grain Mill Deluxe,Rose,GM-0001,,Nos,8437,18,9000,16000',
  ',,,Grain Mill Deluxe,Rose,GM-0002,,Nos,8437,18,9000,16000',
  ',,,Grain Mill Deluxe,Teal,GM-0003,,Nos,8437,18,9000,16000',
  ',,,Grain Mill Deluxe,Teal,GM-0004,,Nos,8437,18,9000,16000',
  ',,,Grain Mill Deluxe,Teal,GM-0005,,Nos,8437,18,9000,16000',
  ',,,"Roti Press, Small",,,10,PCS,7323,18,250,500',
].join('\r\n');

async function shopWith() {
  const srv = await startServer();
  const { owner } = await openShop(srv);
  const mill = await addProduct(owner, { name: 'Spice Mill Classic', trackSerials: true, designs: ['Rose', 'Lily'], stock: 0, price: '15000' });
  return { srv, owner, mill };
}
// Save goes with the proof of a finished check of exactly the same body, as the page sends it.
const saveImp = async (c, body) => { const ck = await c.post('/api/stock/imports/check', body); const sent = { ...body, proof: ck.body.proof }; return { ...(await c.post('/api/stock/imports', sent)), sent }; };
const read = async (text) => { const r = readRows(text); return { rows: r.rows, rowsKey: await rowsKey(r.rows) }; };
const newGrain = { text: 'Grain Mill Deluxe', name: 'Grain Mill Deluxe', hsn: '8437', unit: 'No.', gstRateBp: 1800, price: '16000', trackSerials: true };
const newRoti = { text: 'Roti Press, Small', name: 'Roti Press, Small', hsn: '7323', unit: 'Pcs', gstRateBp: 1800, price: '500', trackSerials: false };

test('the reader: quotes, commas, Hindi, a leading BOM, semicolons, tabs, lost zeros, formulas, "?" parts and dates', async () => {
  const t = '\uFEFFsep=;\r\nItem;Qty;Rate;Shelf\r\n"मिक्सर ""सुपर""";3;"1.250,00"\r\n';
  const r = readRows(t);
  assert.equal(r.rows[0].product, 'मिक्सर "सुपर"');
  assert.deepEqual(r.ignored, ['Shelf']);
  const tabs = readRows('Product\tQty\nA\t2\n\nB\t3\n');
  assert.deepEqual(tabs.rows.map((x) => [x.line, x.product]), [[2, 'A'], [4, 'B']]);
  assert.equal(readRows('Product,Item\nA,B\n').error, 'heading_twice');
  assert.equal(readRows('Qty\n1\n').error, 'missing_heading');
  assert.equal(decodeFile(new Uint8Array([0x50, 0x4b, 3, 4])).error, 'excel_file');
  assert.equal(decodeFile(new Uint8Array([0x25, 0x50, 0x44, 0x46])).error, 'picture');
  assert.equal(decodeFile(new Uint8Array([0xff, 0xfe, 0x41, 0, 0x0a, 0])).text, 'A\n');
  const c = checkRows(readRows([HEAD, 'S,1,31-02-2026,=SUM(A1),,,1,,,,,', 'S,1,,Mill ?lassic,,1.2E+11,,,,,,', 'S,1,,Mill,,0012,3,,,,,', 'S,1,,Mill,,012,,,,,,', 'S,1,,Mill,,0012,,,,,,'].join('\n')).rows, '2026-12-27');
  const codes = c.problems.map((p) => `${p.line}:${p.code}`);
  for (const want of ['2:bad_date', '2:looks_like_formula', '3:not_read', '3:excel_number', '4:serial_is_one_piece', '6:serial_twice']) assert.ok(codes.includes(want), `${want} in ${codes}`);
  assert.ok(c.warnings.some((w) => w.code === 'serial_lengths_differ'));
  // A file made from a photo with a cut-off edge: each unread part stops it; a product name is asked once for all its rows.
  const marked = checkRows(readRows([HEAD, 'Demo,X-1,01-09-2026,? Mill Classic,Rose,?-0001,,,,,,', 'Demo,X-1,01-09-2026,? Mill Classic,Rose,?-0002,,,,,,'].join('\n')).rows, '2026-12-27');
  assert.deepEqual(marked.problems.map((p) => `${p.line}:${p.field}:${p.code}`), ['2:product:not_read', '2:serial:not_read', '3:serial:not_read']);
  const sample = checkRows((await read(FILE)).rows, '2026-12-27');
  assert.deepEqual(sample.problems, []);
  assert.deepEqual([sample.totals.pieces, sample.totals.lines, sample.totals.products, sample.totals.costPaise], [20, 6, 3, 9750000]);
  assert.equal(sample.bill.billDate, '2026-09-09');
  assert.ok(alike('Golden Leaf', 'Golden Leaves') >= 0.75 && alike('Blue Beauty', 'Black Beauty') < 0.75);
});

test('check reads only; nothing near is taken; save adds it all in one go; the same file is refused, the same rows or bill asked', async () => {
  const { srv, owner, mill } = await shopWith();
  try {
    const f = await read(FILE);
    const ck = await owner.post('/api/stock/imports/check', f);
    assert.equal(ck.status, 200, JSON.stringify(ck.body));
    const [spice, grain, roti] = ck.body.products;
    assert.equal(spice.match.how, 'name');
    assert.deepEqual(spice.designs.map((d) => [d.text, Boolean(d.designId), d.isNew]), [['Rose', true, false], ['Lily', true, false], ['Lotus', false, true]]);
    assert.equal(grain.match, null); assert.equal(roti.match, null);
    assert.equal(ck.body.needs, 0, 'nothing near: both go under New products with the file\'s values');
    assert.ok(grain.isNew && roti.isNew);
    assert.equal(ck.body.totals.costPaise, 9750000);
    assert.equal((await owner.get(`/api/products/${mill.id}`)).body.stockMilli, 0, 'a check saves nothing');
    // Unsettled: refused, nothing saved.
    const body = { ...f, requestKey: key(), choices: [{ text: 'Grain Mill Deluxe', new: true }, { text: 'Roti Press, Small', new: true }], newProducts: [newGrain, newRoti] };
    const ok = await saveImp(owner, body);
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.deepEqual([ok.body.pieces, ok.body.lines, ok.body.newProducts, ok.body.newDesigns], [20, 6, 2, 1]);
    const again = await owner.post('/api/stock/imports', ok.sent);
    assert.equal(again.status, 201); assert.equal(again.body.replayed, true, 'the same press sent again gets the first answer');
    const list = (await owner.get('/api/products')).body.products;
    const by = (n) => list.find((p) => p.name === n);
    assert.equal(by('Spice Mill Classic').stockMilli, 5000);
    assert.equal(by('Grain Mill Deluxe').stockMilli, 5000);
    assert.equal(by('Roti Press, Small').stockMilli, 10000);
    assert.equal(by('Grain Mill Deluxe').trackSerials, true);
    // The same file again: refused, whatever is answered.
    const dup = await saveImp(owner, { ...body, requestKey: key(), choices: [], newProducts: [] });
    assert.equal(dup.status, 409); assert.equal(dup.body.error.code, 'duplicate_file');
    // The same rows with another bill number: asked; Yes with the shown delivery saves... but the serials are in stock now.
    const other = await read(FILE.replace('DW/26-27/101', 'DW/26-27/102'));
    const asked = await owner.post('/api/stock/imports/check', other);
    assert.equal(asked.body.repeats.rows.length, 1);
    assert.ok(asked.body.problems.some((p) => p.code === 'serial_known'));
    // A counted product, same bill number, other rows: asked as another part of the bill.
    const part = await read([HEAD, 'Demo Wholesale Co,DW/26-27/101,09-09-2026,"Roti Press, Small",,,5,Pcs,7323,18,250,'].join('\n'));
    const p2 = await saveImp(owner, { ...part, requestKey: key() });
    assert.equal(p2.status, 409); assert.equal(p2.body.error.code, 'duplicate_bill');
    const p3 = await saveImp(owner, { ...part, requestKey: key(), seen: p2.body.error.receipts.map((r) => r.id) });
    assert.equal(p3.status, 201, JSON.stringify(p3.body));
    assert.equal((await owner.get('/api/products')).body.products.find((p) => p.name === 'Roti Press, Small').stockMilli, 15000);
    // Typed in Add stock received with the same bill: asked from pages that know the question; older pages as before.
    const rp = (await owner.get('/api/products')).body.products.find((p) => p.name === 'Roti Press, Small');
    const typed = { supplier: 'demo wholesale co', billNo: 'DW/26-27/101', billDate: '2026-09-09', lines: [{ designId: rp.designs[0].id, qty: '1' }] };
    const t1 = await owner.post('/api/stock/receipts', { ...typed, seen: [], requestKey: key() });
    assert.equal(t1.status, 409); assert.equal(t1.body.error.code, 'duplicate_bill');
    assert.equal((await owner.post('/api/stock/receipts', { ...typed, requestKey: key() })).status, 201);
  } finally { await srv.close(); }
});

test('staff and signed-out people can\'t check or save, and a large body from them is refused unread', async () => {
  const { srv, owner } = await shopWith();
  try {
    assert.equal((await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW })).status, 201);
    const staff = await login(srv.base, 'ravi');
    const f = await read(FILE);
    assert.equal((await staff.post('/api/stock/imports/check', f)).status, 403);
    assert.equal((await staff.post('/api/stock/imports', { ...f, requestKey: key() })).status, 403);
    const big = { rows: Array.from({ length: 400 }, (_, i) => ({ line: i + 2, product: 'x'.repeat(190) })) };
    const r = await staff.post('/api/stock/imports/check', big);
    assert.equal(r.status, 403);
    const anon = await fetch(`${srv.base}/api/stock/imports`, { method: 'POST', headers: { 'content-type': 'application/json', origin: srv.base }, body: JSON.stringify(big) });
    assert.equal(anon.status, 401);
    assert.equal((await owner.post('/api/stock/imports/check', big)).status, 200, 'the owner may send up to 256 KB');
    assert.equal((await owner.post('/api/customers', { name: 'y'.repeat(70000) })).status, 413, 'everything else stays at 64 KB');
  } finally { await srv.close(); }
});

// ---- the screen ------------------------------------------------------------------------------------------------
import { openPage } from './ui-harness.js';
import { NEW_PW } from './helpers.js';

const ownerIn = async (srv) => {
  const page = await openPage(srv.base);
  await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
  await page.waitText('Today');
  return page;
};
const pasteRows = async (page, text) => {
  await page.go('#stock-file');
  await page.click('Paste rows');
  await page.fill('Rows, with the headings first', text);
  await page.click('Check rows');
  await page.waitText('Check before saving');
};

test('the screen: paste rows, settle two new products, Save stock; a Save with no answer is sent again exactly and saves once; sign-out forgets the file', async () => {
  const { srv, owner } = await shopWith();
  let page;
  try {
    page = await ownerIn(srv);
    await page.go('#stock'); await page.waitText('Add from a file');
    await pasteRows(page, FILE);
    // Nothing near in this shop: both go straight under New products, with nothing to ask.
    await page.waitText('New products (2)');
    await page.waitText('₹97,500.00');
    assert.equal(page.value('Sale price of Grain Mill Deluxe'), '16000');
    assert.equal(page.value('Unit of Roti Press, Small'), 'Pcs');
    await page.waitFor(() => page.text().includes('Adds 2 products, 1 design'), 'settled');
    await page.click('Save stock');
    await page.waitText('Saved. 20 pieces from Demo Wholesale Co, bill DW/26-27/101. 2 new products, 1 new design.');
    // A second delivery whose Save gets no answer (it reached the server): the same import goes again, saved once.
    await pasteRows(page, [HEAD, 'Demo Wholesale Co,DW/26-27/140,20-09-2026,Grain Mill Deluxe,Rose,GM-0010,,Nos,8437,18,9000,'].join('\n'));
    await page.waitFor(() => page.text().includes('Adds stock only'), 'ready');
    const real = globalThis.fetch; let dropped = false;
    const f = async (url, opts) => { if (!dropped && /stock\/imports$/.test(String(url))) { dropped = true; await real(url, opts); throw new TypeError('fetch failed'); } return real(url, opts); };
    globalThis.fetch = f; page.w.fetch = f;
    await page.click('Save stock');
    await page.waitText('No answer came');
    assert.ok(page.doc.querySelector('fieldset.plain').disabled, 'the stock on the page is locked while it waits');
    // Another page and back (or a reload): the import is still kept as sent, locked, and Save sends the same one.
    await page.go('#bills'); await page.waitText('Bills'); await page.go('#stock-file');
    await page.waitText('Save stock again');
    assert.ok(page.doc.querySelector('fieldset.plain').disabled);
    await page.click('Save stock again');
    await page.waitText('Saved. 1 piece from Demo Wholesale Co, bill DW/26-27/140.');
    const grain = (await owner.get('/api/products')).body.products.find((p) => p.name === 'Grain Mill Deluxe');
    assert.equal(grain.stockMilli, 6000, 'saved once');
    // A file being checked is forgotten at sign-out.
    await pasteRows(page, FILE.replace('DW/26-27/101', 'DW/26-27/150'));
    assert.ok(Object.keys(page.w.sessionStorage).some((k) => k.startsWith('stock-file-')));
    await page.click('Sign out');
    assert.match(page.dialogText(), /The stock file you were checking will be closed. Nothing of it was saved./);
    await page.answer('Sign out'); await page.sleep(300);
    assert.ok(!Object.keys(page.w.sessionStorage).some((k) => k.startsWith('stock-file-')));
  } finally { page?.close(); await srv.close(); }
});

test('nothing near is taken by itself; a pick is remembered for that supplier only; a near design is asked; a switched-off product asks', async () => {
  const { srv, owner } = await shopWith();
  try {
    const gold = await addProduct(owner, { name: 'Golden Leaf Mixer', designs: ['Golden Leaf', 'Blue Beauty'], stock: 0, price: '3000' });
    const f1 = await read([HEAD, 'Alpha Agencies,A-1,01-10-2026,Golden Leaves Mixer,Golden Leaves,,2,Nos,,,1500,', 'Alpha Agencies,A-1,01-10-2026,Golden Leaves Mixer,Black Beauty,,1,Nos,,,1500,'].join('\n'));
    const c1 = (await owner.post('/api/stock/imports/check', f1)).body;
    assert.equal(c1.products[0].match, null);
    assert.deepEqual(c1.products[0].near.map((n) => n.name), ['Golden Leaf Mixer']);
    const saveTry = await saveImp(owner, { ...f1, requestKey: key() });
    assert.equal(saveTry.status, 400, 'a near name is never taken');
    const c2 = (await owner.post('/api/stock/imports/check', { ...f1, choices: [{ text: 'Golden Leaves Mixer', productId: gold.id }] })).body;
    const [leaves, black] = c2.products[0].designs;
    assert.deepEqual(leaves.near.map((d) => d.design), ['Golden Leaf'], 'a near design is asked');
    assert.equal(black.isNew, true, '"Black Beauty" is not near "Blue Beauty": a new design, no question');
    const ok = await saveImp(owner, { ...f1, requestKey: key(), choices: [{ text: 'Golden Leaves Mixer', productId: gold.id, designs: [{ text: 'Golden Leaves', designId: gold.designs.find((d) => d.design === 'Golden Leaf').id }] }] });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const after = (await owner.get(`/api/products/${gold.id}`)).body;
    assert.equal(after.stockMilli, 3000);
    assert.deepEqual(after.designs.map((d) => [d.design, d.stockMilli]), [['Black Beauty', 1000], ['Blue Beauty', 0], ['Golden Leaf', 2000]]);
    // Next bill from the same supplier: remembered. From another supplier: asked again.
    const next = (await owner.post('/api/stock/imports/check', await read([HEAD, 'alpha  agencies,A-2,02-10-2026,Golden Leaves Mixer,Golden Leaves,,1,,,,,'].join('\n')))).body;
    assert.equal(next.products[0].match.how, 'remembered');
    assert.equal(next.products[0].designs[0].how, 'remembered');
    const other = (await owner.post('/api/stock/imports/check', await read([HEAD, 'Beta Traders,B-1,02-10-2026,Golden Leaves Mixer,,,1,,,,,'].join('\n')))).body;
    assert.equal(other.products[0].match, null);
    // A switched-off product asks; "Switch it on and add the stock" saves and switches it on.
    const cur = (await owner.get(`/api/products/${gold.id}`)).body;
    await owner.patch(`/api/products/${gold.id}`, { name: cur.name, price: '3000', gstRateBp: 1800, unit: 'No.', hsn: cur.hsn, version: cur.version, active: false });
    const f3 = await read([HEAD, 'Gamma,G-1,03-10-2026,Golden Leaf Mixer,Golden Leaf,,1,,,,,'].join('\n'));
    const c3 = (await owner.post('/api/stock/imports/check', f3)).body;
    assert.ok(c3.problems.some((p) => p.code === 'product_off'));
    assert.equal((await saveImp(owner, { ...f3, requestKey: key(), switchOn: [gold.id] })).status, 201);
    assert.equal((await owner.get(`/api/products/${gold.id}`)).body.active, true);
    // Product listing off: new products can't be added, and nothing is saved.
    await owner.put('/api/shop/flags/product_listing', { on: false });
    const f4 = await read([HEAD, 'Gamma,G-2,03-10-2026,Brand New Thing,,,1,Nos,8437,18,,100'].join('\n'));
    const off = await saveImp(owner, { ...f4, requestKey: key(), choices: [{ text: 'Brand New Thing', new: true }], newProducts: [{ text: 'Brand New Thing', name: 'Brand New Thing', hsn: '8437', unit: 'No.', gstRateBp: 1800, price: '100' }] });
    assert.equal(off.status, 403);
    assert.equal((await owner.get('/api/products')).body.products.some((p) => p.name === 'Brand New Thing'), false);
  } finally { await srv.close(); }
});

test('pieces: one taken off by a correction comes back as the same piece; a sold or in-stock one is refused; a failure late in the save leaves everything as it was', async () => {
  const { srv, owner, mill } = await shopWith();
  try {
    await owner.post('/api/stock/receipts', { lines: [{ designId: mill.designs[0].id, serials: ['DM-0101', 'DM-0102'] }] });
    const units = (await owner.get(`/api/products/${mill.id}/units`)).body.units;
    const u1 = units.find((u) => u.serial === 'DM-0101');
    assert.equal((await owner.post('/api/stock/adjustments', { designId: mill.designs[0].id, kind: 'correction', unitIds: [u1.id], reason: 'Sent back for repair' })).status, 201);
    const f = await read([HEAD, 'Delta,D-1,04-10-2026,Spice Mill Classic,Rose,DM-0101,,,,,,', 'Delta,D-1,04-10-2026,Spice Mill Classic,Rose,DM-0102,,,,,,'].join('\n'));
    const c = (await owner.post('/api/stock/imports/check', f)).body;
    assert.deepEqual(c.problems.map((p) => [p.code, p.line]), [['serial_known', 3]]);
    const back = await read([HEAD, 'Delta,D-1,04-10-2026,Spice Mill Classic,Lily,DM-0101,,,,,,'].join('\n'));
    assert.equal((await saveImp(owner, { ...back, requestKey: key() })).status, 201);
    const now = (await owner.get(`/api/products/${mill.id}/units`)).body.units;
    assert.equal(now.find((u) => u.serial === 'DM-0101').id, u1.id, 'the same piece, now in Lily');
    assert.equal(now.find((u) => u.serial === 'DM-0101').design, 'Lily');
    // A new product, a new design and a piece that another device adds between the check and the save: nothing is saved.
    const late = await read([HEAD, 'Delta,D-2,05-10-2026,Brand New Cooler,,,2,Nos,8418,18,5000,7000', 'Delta,D-2,05-10-2026,Spice Mill Classic,Tulip,DM-0200,,,,,,'].join('\n'));
    const body = { ...late, requestKey: key(), choices: [{ text: 'Brand New Cooler', new: true }], newProducts: [{ text: 'Brand New Cooler', name: 'Brand New Cooler', hsn: '8418', unit: 'No.', gstRateBp: 1800, price: '7000' }] };
    assert.equal((await owner.post('/api/stock/imports/check', body)).body.problems.length, 0);
    const before = (await owner.get(`/api/products/${mill.id}`)).body;
    assert.equal((await owner.post('/api/stock/receipts', { lines: [{ designId: mill.designs[1].id, serials: ['DM-0200'] }] })).status, 201);
    const r = await saveImp(owner, body);
    assert.equal(r.status, 400, 'found by the save\'s own check'); assert.ok(r.body.error.problems.some((p) => p.code === 'serial_known'));
    const products = (await owner.get('/api/products?all=1')).body.products;
    assert.equal(products.some((p) => p.name === 'Brand New Cooler'), false, 'no product half-made');
    assert.equal(products.find((p) => p.name === 'Spice Mill Classic').designs.some((d) => d.design === 'Tulip'), false);
    assert.equal(products.find((p) => p.name === 'Spice Mill Classic').stockMilli, before.stockMilli + 1000);
  } finally { await srv.close(); }
});

test('two devices answer "another part" of the same bill at the same moment: one saves, the other is asked again with it listed', async () => {
  const { srv, owner } = await shopWith();
  try {
    const p = await addProduct(owner, { name: 'Steel Tiffin', designs: [], stock: 0, price: '400' });
    const first = await read([HEAD, 'Echo,E-9,05-10-2026,Steel Tiffin,,,3,,,,100,'].join('\n'));
    assert.equal((await saveImp(owner, { ...first, requestKey: key() })).status, 201);
    const a = await read([HEAD, 'Echo,E-9,05-10-2026,Steel Tiffin,,,4,,,,100,'].join('\n'));
    const b = await read([HEAD, 'Echo,E-9,05-10-2026,Steel Tiffin,,,5,,,,100,'].join('\n'));
    const seen = (await owner.post('/api/stock/imports/check', a)).body.repeats.bill.map((r) => r.id);
    assert.equal(seen.length, 1);
    const [ra, rb] = await Promise.all([saveImp(owner, { ...a, requestKey: key(), seen }), saveImp(owner, { ...b, requestKey: key(), seen })]);
    const codes = [ra.status, rb.status].sort();
    assert.deepEqual(codes, [201, 409], JSON.stringify([ra.body, rb.body]));
    const asked = ra.status === 409 ? ra : rb;
    assert.equal(asked.body.error.code, 'duplicate_bill');
    assert.equal(asked.body.error.receipts.length, 2);
    const stock = (await owner.get(`/api/products/${p.id}`)).body.stockMilli;
    assert.ok(stock === 7000 || stock === 8000, `${stock}`);
  } finally { await srv.close(); }
});

test('a serial number that two products have: New bill lists one row for each, never picks one silently', async () => {
  const { srv, owner, mill } = await shopWith();
  let page;
  try {
    const other = await addProduct(owner, { name: 'Flour Mill Classic', trackSerials: true, designs: [], stock: 0, price: '14000' });
    await owner.post('/api/stock/receipts', { lines: [{ designId: mill.designs[0].id, serials: ['ZZ-0003'] }] });
    await owner.post('/api/stock/receipts', { lines: [{ designId: other.designs[0].id, serials: ['ZZ-0003'] }] });
    const r = (await owner.get('/api/units/find?serial=zz-0003')).body;
    assert.equal(r.unit, null);
    assert.deepEqual(r.units.map((u) => u.productName), ['Flour Mill Classic', 'Spice Mill Classic']);
    page = await ownerIn(srv);
    await page.go('#new?book=ng');
    await page.matches('Line 1 product', 'ZZ-0003');
    await page.waitFor(() => [...page.doc.querySelectorAll('[role="option"]')].filter((o) => o.textContent.includes('Serial ZZ-0003')).length === 2, 'two rows');
  } finally { page?.close(); await srv.close(); }
});

// ---- the check of 5899b08 (27 Dec 2026): causes, not cases ------------------------------------------------------
import fs from 'node:fs';

test('reader: a different number is never the same product; a row with and without a serial never join; a value that reads two ways is asked', async () => {
  const motors = checkRows(readRows([HEAD, ',,,Motor 1.5 HP,,,2,,,,,', ',,,Motor 15 HP,,,3,,,,,', ',,,DYNAMIC,,,1,,,,,', ',,,DYNAMIC Talky,,,1,,,,,', ',,,DYNAMIC Talky Vacuum,,,1,,,,,'].join('\n')).rows, '2026-12-27');
  assert.equal(motors.lines.length, 5);
  assert.equal(motors.totals.products, 5);
  const mixed = checkRows(readRows([HEAD, ',,,Mill,Rose,MX-1,,,,,100,', ',,,Mill,Rose,,1,,,,100,'].join('\n')).rows, '2026-12-27');
  assert.equal(mixed.lines.length, 2, 'the row without a serial is its own line, and is asked about');
  assert.equal(mixed.totals.pieces, 2);
  // A comma file with 1,08,898.30 not in quotes: the row has more values than headings, and stops.
  const moved = checkRows(readRows([HEAD, ',,,Mill,,,1,,,,1,08,898.30,'].join('\n')).rows, '2026-12-27');
  assert.deepEqual(moved.problems.map((p) => p.code), ['extra_cells']);
  // Semicolons: 1,5 and 250,50 could be read two ways; 1,08,898.30 and 1,250.50 can't.
  const semi = checkRows(readRows(['Product;Qty;Cost', 'A;1,5;10', 'B;2;250,50', 'C;1;1,08,898.30', 'D;1;1,250.50'].join('\n')).rows, '2026-12-27');
  assert.deepEqual(semi.problems.map((p) => `${p.line}:${p.field}:${p.code}`), ['2:qty:two_ways', '3:cost:two_ways']);
  // Two bills: typing over the bill's details doesn't remove the stop; leaving the other row out does. A left-out
  // first row still gives the bill's details.
  const two = readRows([HEAD, 'Alpha,A-1,01-10-2026,X,,,1,,,,,', 'Beta,B-7,02-10-2026,Y,,,1,,,,,'].join('\n')).rows;
  assert.ok(checkRows(two, '2026-12-27').problems.some((p) => p.code === 'two_bills'));
  assert.ok(!checkRows(two.map((r) => (r.line === 3 ? { ...r, out: true } : r)), '2026-12-27').problems.some((p) => p.code === 'two_bills'));
  const firstOut = checkRows(two.map((r) => (r.line === 2 ? { ...r, out: true } : { ...r, supplier: '', billNo: '', billDate: '' })), '2026-12-27');
  assert.equal(firstOut.bill.billNo, 'A-1');
});

test('server: the same file saved from two devices at the same moment goes in once; typed deliveries of one bill too', async () => {
  const { srv, owner } = await shopWith();
  try {
    const p = await addProduct(owner, { name: 'Steel Tiffin', designs: [], stock: 0, price: '400' });
    const f = await read([HEAD, 'Echo,E-1,05-10-2026,Steel Tiffin,,,3,,,,100,'].join('\n'));
    const ck = (await owner.post('/api/stock/imports/check', f)).body;
    const [a, b] = await Promise.all([owner.post('/api/stock/imports', { ...f, proof: ck.proof, requestKey: key() }), owner.post('/api/stock/imports', { ...f, proof: ck.proof, requestKey: key() })]);
    assert.deepEqual([a.status, b.status].sort(), [201, 409], JSON.stringify([a.body, b.body]));
    assert.equal((await owner.get(`/api/products/${p.id}`)).body.stockMilli, 3000, 'once');
    const typed = { supplier: 'Foxtrot', billNo: 'F-9', billDate: '2026-10-06', seen: [], lines: [{ designId: p.designs[0].id, qty: '2' }] };
    const [c, d] = await Promise.all([owner.post('/api/stock/receipts', { ...typed, requestKey: key() }), owner.post('/api/stock/receipts', { ...typed, requestKey: key() })]);
    assert.deepEqual([c.status, d.status].sort(), [201, 409]);
    assert.equal((await owner.get(`/api/products/${p.id}`)).body.stockMilli, 5000);
    // The rule is the database's: two saves that read the same part number can't both go in, however slow the network.
    const { importsRepo } = await import('../src/repositories/imports.js');
    const sid = Number((await srv.db.get('SELECT id FROM shops')).id);
    const repo = importsRepo(await srv.pool.get(sid));
    const parts = await repo.nextParts(sid, { rowsKey: 'r'.repeat(64), billKey: 'x|y|26-27' });
    const one = (id) => repo.run([repo.receipt({ receiptId: id, shopId: sid, supplier: 'X', billNo: 'Y', billDate: '2026-10-01', note: '', userId: 1, now: 1, rowsKey: 'r'.repeat(64), rowsPart: parts.rows, billKey: 'x|y|26-27', billPart: parts.bill })]);
    await one('slow-a-000000000000000000000001');
    await assert.rejects(one('slow-b-000000000000000000000002'), /UNIQUE/);
  } finally { await srv.close(); }
});

test('server: Save goes only with the proof of a finished check of exactly that: a changed row or a match the screen never showed is refused', async () => {
  const { srv, owner } = await shopWith();
  try {
    const f = await read([HEAD, 'Golf,G-1,05-10-2026,Spice Mill Classic,Rose,DM-0901,,,,,,'].join('\n'));
    const ck = (await owner.post('/api/stock/imports/check', f)).body;
    const changed = { ...f, rows: f.rows.map((r) => ({ ...r, serial: 'DM-0902' })), proof: ck.proof, requestKey: key() };
    const r = await owner.post('/api/stock/imports', changed);
    assert.equal(r.status, 409); assert.equal(r.body.error.code, 'check_changed');
    assert.equal((await owner.post('/api/stock/imports', { ...f, requestKey: key() })).body.error.code, 'check_changed', 'no proof, no save');
    assert.equal((await owner.post('/api/stock/imports', { ...f, proof: ck.proof, requestKey: key() })).status, 201);
  } finally { await srv.close(); }
});

test('prices are optional: new products from a file without prices have "no price yet" (not 0); New bill asks for the price; a price of 0 is real and billable', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const noPrice = await read(['Supplier,Product,Design,Serial no,Qty,Unit,HSN,GST %',
      'Hotel Supply,Flour Mill DYNAMIC-210,Radiant,F 118 2XY-0252,,No.,843780,18',
      'Hotel Supply,Flour Mill DYNAMIC-210,Radiant,F 118 2XY-0258,,No.,843780,18',
      'Hotel Supply,Flour Mill DYNAMIC Talky-210,Radiant,F 274 2XY-0252,,No.,843780,18',
      'Hotel Supply,Flour Mill DYNAMIC Talky Vacuum-210,Jewels,F 300 2XY-0001,,No.,843780,18',
      'Hotel Supply,Gift Hamper (ABC),,,20,No.,843780,18'].join('\n'));
    const ck = (await owner.post('/api/stock/imports/check', noPrice)).body;
    assert.equal(ck.products.length, 4, 'one word apart is never merged');
    assert.ok(ck.products.every((p) => p.isNew), 'an empty shop: all new, nothing to ask');
    assert.equal(ck.products[0].designs.length, 1, 'the same design twice under one product is one design');
    const texts = ck.products.map((p) => p.text);
    const np = (text, extra = {}) => ({ text, name: text, hsn: '843780', unit: 'No.', gstRateBp: 1800, trackSerials: !/Hamper/.test(text), ...extra });
    const body = { ...noPrice, choices: texts.map((text) => ({ text, new: true })), newProducts: texts.map((t) => np(t, /Hamper/.test(t) ? { price: '0' } : {})), requestKey: key() };
    const ok = await saveImp(owner, body);
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const list = (await owner.get('/api/products')).body.products;
    const mill = list.find((p) => p.name === 'Flour Mill DYNAMIC-210');
    const hamper = list.find((p) => /Hamper/.test(p.name));
    assert.equal(mill.pricePaise, null, 'no price yet');
    assert.equal(hamper.pricePaise, 0, '0 is a real price');
    // The serial is kept whole, with its spaces; its last digits find it, and two products that share them are both listed.
    const found = (await owner.get('/api/units/find?serial=0252')).body;
    assert.deepEqual(found.units.map((u) => u.serial).sort(), ['F 118 2XY-0252', 'F 274 2XY-0252']);
    assert.equal(found.unit, null);
    // New bill: no price yet is asked, never 0; typed, it saves. The hamper bills at ₹0.
    const unit = (await owner.get('/api/units/find?serial=F 118 2XY-0252')).body.unit;
    const asked = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: unit.designId, unitIds: [unit.unitId] }] });
    assert.equal(asked.status, 400); assert.equal(asked.body.error.code, 'price_missing');
    const typed = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: unit.designId, unitIds: [unit.unitId], rate: '15000' }] });
    assert.equal(typed.status, 201, JSON.stringify(typed.body));
    const gift = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: hamper.designs[0].id, qty: '1' }] });
    assert.equal(gift.status, 201, JSON.stringify(gift.body));
    assert.equal(gift.body.invoice.totalPaise, 0);
    // An existing product keeps its price; the owner can add one any time.
    const cur = (await owner.get(`/api/products/${mill.id}`)).body;
    assert.equal((await owner.patch(`/api/products/${mill.id}`, { name: cur.name, price: '16500', gstRateBp: 1800, unit: 'No.', hsn: cur.hsn, trackSerials: true, version: cur.version })).status, 200);
    assert.equal((await owner.get(`/api/products/${mill.id}`)).body.pricePaise, 1650000);
  } finally { await srv.close(); }
});

const SAMPLE = '/mnt/project-files/bill-n-stocks-plan/samples/TEST-ONLY-complete-made-up-names.csv';
test('the made-up sample bill from the plan goes through the whole page, in an empty shop and in one with similar names (run only where the file is, never kept in the repository)', { skip: !fs.existsSync(SAMPLE) }, async () => {
  const text = fs.readFileSync(SAMPLE, 'utf8');
  for (const similar of [false, true]) {
    const srv = await startServer();
    let page;
    try {
      const { owner } = await openShop(srv);
      const r = readRows(text);
      if (similar) for (const n of [...new Set(r.rows.map((x) => x.product))]) await addProduct(owner, { name: `${n} X`, designs: [], stock: 0, price: '100' });
      page = await ownerIn(srv);
      await pasteRows(page, text);
      const names = [...new Set(r.rows.map((x) => x.product))];
      for (let k = 0; k < names.length; k += 1) {
        await page.waitFor(() => [...page.doc.querySelectorAll('button')].some((b) => b.textContent.trim() === 'New product' && !b.disabled) || page.text().includes(`New products (${names.length})`), 'a question');
        if (page.text().includes(`New products (${names.length})`)) break;
        await page.click('New product'); await page.sleep(300);
      }
      await page.waitText(`New products (${names.length})`);
      await page.waitFor(() => page.text().includes('Adds 3 products'), 'settled');
      await page.click('Save stock');
      await page.waitText('Saved. 20 pieces');
      const list = (await owner.get('/api/products')).body.products;
      assert.equal(list.filter((p) => !p.name.endsWith(' X')).reduce((n, p) => n + p.stockMilli, 0), 20000);
    } finally { page?.close(); await srv.close(); }
  }
});

test('the screen: typed serial numbers stay in their own row\'s box; a price is used when the box is left, and the card doesn\'t move while typing; no price boxes for a file without prices', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    page = await ownerIn(srv);
    await pasteRows(page, ['Product,Serial no,Qty,Unit,HSN,GST %', 'Tea Maker,TM-?1,,No.,8516,18', 'Tea Maker,TM-?2,,No.,8516,18', 'Kettle,,4,No.,8516,18'].join('\n'));
    await page.waitText('New products (2)');
    assert.ok(!page.text().includes('Sale price'), 'no price boxes without price columns');
    assert.ok(page.text().includes('Add sale prices now (optional)'));
    await page.fill('Row 2 serial', 'TM-001');
    await page.fill('Row 3 serial', 'TM-002');
    await page.blur('Row 3 serial'); // tapping a button leaves the box
    const use = [...page.doc.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Use this');
    use[0].dispatchEvent(new page.w.MouseEvent('click', { bubbles: true }));
    await page.waitFor(() => !page.text().includes('TM-?1'), 'row 2 settled');
    assert.equal(page.value('Row 3 serial'), 'TM-002', 'the other box keeps what was typed');
    await page.click('Use this');
    await page.waitFor(() => page.text().includes('Adds 2 products'), 'settled');
    // Prices, now: typing doesn't move the card; leaving the box uses it.
    await page.click('Add sale prices now (optional)');
    const box = await page.waitFor(() => page.doc.querySelector('[aria-label="Sale price of Kettle"]'), 'price box');
    const set = Object.getOwnPropertyDescriptor(page.w.HTMLInputElement.prototype, 'value').set;
    set.call(box, '14'); box.dispatchEvent(new page.w.Event('input', { bubbles: true }));
    await page.sleep(500);
    assert.equal(page.doc.querySelector('[aria-label="Sale price of Kettle"]'), box, 'the same box, in its place');
    set.call(box, '1450'); box.dispatchEvent(new page.w.Event('input', { bubbles: true }));
    box.dispatchEvent(new page.w.FocusEvent('focusout', { bubbles: true }));
    await page.waitText('Customer pays');
    await page.waitFor(() => page.text().includes('Adds 2 products') && !page.text().includes('Checking…'), 'checked');
    await page.click('Save stock');
    await page.waitText('Saved. 6 pieces');
    const list = (await owner.get('/api/products')).body.products;
    assert.equal(list.find((p) => p.name === 'Kettle').pricePaise, 145000);
    assert.equal(list.find((p) => p.name === 'Tea Maker').pricePaise, null);
    // New bill: the Tea Maker asks for its price on the line.
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Tea Maker');
    await page.waitText('Tea Maker has no price yet. Type the price for this bill.');
  } finally { page?.close(); await srv.close(); }
});

// ---- the second check of the file upload (27 Dec 2026) -------------------------------------------------------------

test('reader: a cost and sale price that may be one number split by its comma are asked; rows of a second bill stay stopped when its first row is left out; all rows out saves nothing', () => {
  const split = readRows([HEAD, ',,,Mill,,,1,,,,10,338.98'].join('\n')).rows;
  assert.deepEqual(checkRows(split, '2026-12-27').problems.map((p) => p.code), ['split_number']);
  assert.deepEqual(checkRows(split.map((r) => ({ ...r, splitOk: true })), '2026-12-27').problems, [], 'the owner said the two are right');
  assert.deepEqual(checkRows(readRows([HEAD, ',,,Mill,,,1,,,,250,500'].join('\n')).rows, '2026-12-27').problems, [], 'an ordinary cost and price');
  const two = readRows([HEAD, 'Alpha,A-1,01-10-2026,X,,,1,,,,,', 'Alpha,,,X2,,,1,,,,,', 'Beta,B-7,02-10-2026,Y,,,1,,,,,', ',,,Y2,,,1,,,,,'].join('\n')).rows;
  assert.deepEqual(checkRows(two.map((r) => (r.line === 4 ? { ...r, out: true } : r)), '2026-12-27').problems.map((p) => `${p.line}:${p.code}`), ['5:two_bills']);
  assert.deepEqual(checkRows(two.map((r) => (r.line >= 4 ? { ...r, out: true } : r)), '2026-12-27').problems, []);
  assert.deepEqual(checkRows(two.map((r) => ({ ...r, out: true })), '2026-12-27').problems.map((p) => p.code), ['empty']);
});

test('no price yet: a page that would turn it into ₹0 is refused unless it says 0 is meant; the list of products without a price; a corrected sale price is the one saved', async () => {
  const srv = await startServer();
  try {
    const { owner } = await openShop(srv);
    const f = await read(['Product;Qty;Unit;HSN;GST %;Sale price', 'Tea Tray;2;No.;7323;18;250,50', 'Gift Box;3;No.;7323;18;'].join('\n'));
    const ck = (await owner.post('/api/stock/imports/check', f)).body;
    assert.deepEqual(ck.problems.map((p) => `${p.line}:${p.field}:${p.code}`), ['2:salePrice:two_ways']);
    const fixed = { ...f, rows: f.rows.map((r) => (r.line === 2 ? { ...r, salePrice: '250.50' } : r)) };
    const ok = await saveImp(owner, { ...fixed, requestKey: key() });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const list = (await owner.get('/api/products')).body.products;
    assert.equal(list.find((p) => p.name === 'Tea Tray').pricePaise, 25050, 'the corrected price, never ₹25,050');
    const box = list.find((p) => p.name === 'Gift Box');
    assert.equal(box.pricePaise, null);
    assert.deepEqual((await owner.get('/api/products/without-price')).body.products.map((p) => p.name), ['Gift Box']);
    // An older page sends 0.00 for "no price" when only the HSN is changed: refused, nothing changes.
    const old = await owner.patch(`/api/products/${box.id}`, { name: box.name, price: '0.00', gstRateBp: 1800, unit: 'No.', hsn: '7324', version: box.version });
    assert.equal(old.status, 409); assert.equal(old.body.error.code, 'price_unclear');
    assert.equal((await owner.get(`/api/products/${box.id}`)).body.pricePaise, null);
    const meant = await owner.patch(`/api/products/${box.id}`, { name: box.name, price: '0', priceMeant: true, gstRateBp: 1800, unit: 'No.', hsn: '7324', version: box.version });
    assert.equal(meant.status, 200);
    assert.equal(meant.body.pricePaise, 0);
    assert.deepEqual((await owner.get('/api/products/without-price')).body.products, []);
  } finally { await srv.close(); }
});

// ---- the last check before a real shop (27 Dec 2026) --------------------------------------------------------------

test('scanning missing serial numbers one after the other: each scan (ending in Enter) fills its own row, never joins the one before', async () => {
  const srv = await startServer();
  let page;
  try {
    await openShop(srv);
    page = await ownerIn(srv);
    await pasteRows(page, ['Product,Serial no,Qty,Unit,HSN,GST %', 'Tea Maker,TM-?1,,No.,8516,18', 'Tea Maker,TM-?2,,No.,8516,18'].join('\n'));
    await page.waitText('Needs you (2)');
    const scan = async (el, text) => {
      const set = Object.getOwnPropertyDescriptor(page.w.HTMLInputElement.prototype, 'value').set;
      set.call(el, text); el.dispatchEvent(new page.w.Event('input', { bubbles: true }));
      el.dispatchEvent(new page.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await page.sleep(20);
    };
    const first = await page.waitFor(() => page.doc.querySelector('[aria-label="Row 2 serial"]'), 'row 2 box');
    first.focus();
    await scan(first, 'TM-0001');
    // The next question gets the cursor; the second scan goes there.
    const second = await page.waitFor(() => (page.doc.activeElement?.getAttribute('aria-label') === 'Row 3 serial' ? page.doc.activeElement : null), 'the cursor on row 3');
    await scan(second, 'TM-0002');
    await page.waitFor(() => page.text().includes('Adds 1 product'), 'both settled');
    await page.click('See and change (2 rows)');
    assert.equal(page.value('Row 2 serial'), 'TM-0001');
    assert.equal(page.value('Row 3 serial'), 'TM-0002');
  } finally { page?.close(); await srv.close(); }
});

test('a cost split at its comma: typing the cost empties the sale price read from the rest of the number; a file price below the cost is asked until the owner types it', async () => {
  const srv = await startServer();
  let page;
  try {
    const { owner } = await openShop(srv);
    // The server: a price from the file below the cost is asked; typed on the card, it stands.
    const f = await read([HEAD, ',,,Ice Box,,,1,No.,8418,18,10000,338.98'].join('\n'));
    const ck = (await owner.post('/api/stock/imports/check', f)).body;
    assert.ok(ck.problems.some((p) => p.code === 'new_product' && /below its cost/.test(p.message)));
    const typed = (await owner.post('/api/stock/imports/check', { ...f, newProducts: [{ text: 'Ice Box', price: '338.98' }] })).body;
    assert.deepEqual(typed.problems, []);
    // The page: "Type the cost" for 10 and 338.98 takes the sale price away too.
    page = await ownerIn(srv);
    await pasteRows(page, [HEAD, ',,,Ice Chest,,,1,No.,8418,18,10,338.98'].join('\n'));
    await page.waitText('may be one number');
    await page.fill('Row 2 cost', '10338.98');
    await page.click('Use this');
    await page.waitFor(() => page.text().includes('Adds 1 product'), 'settled');
    assert.equal(page.value('Sale price of Ice Chest'), '', 'no ₹338.98 left behind');
    await page.click('Save stock');
    await page.waitText('Saved. 1 piece');
    assert.equal((await owner.get('/api/products')).body.products.find((p) => p.name === 'Ice Chest').pricePaise, null);
  } finally { page?.close(); await srv.close(); }
});
