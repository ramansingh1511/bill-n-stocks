// The shop's own letters in bill numbers (30 Dec 2026): AVS/26-27/0001, one series for every bill of the shop, with or
// without GST. A shop without letters keeps GST/... and NG/... as before. Made-up names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addCustomer, addProduct, key, openShop, startServer } from './helpers.js';

async function shop(o = {}) {
  const srv = await startServer(o);
  const { owner, shop: s } = await openShop(srv);
  const p = await addProduct(owner, { name: 'Gift Hamper', designs: ['Red'], stock: 500, price: '500', gstRateBp: 1800 });
  const cu = await addCustomer(owner);
  const sdb = await srv.pool.get(Number((await srv.db.get('SELECT id FROM shops')).id));
  return { srv, owner, s, p, cu, sdb };
}
const gst = (c, ctx, k = key()) => c.post('/api/invoices', { book: 'gst', clientKey: k, customerId: ctx.cu.id, lines: [{ designId: ctx.p.designs[0].id, qty: '1' }] });
const ng = (c, ctx, k = key()) => c.post('/api/invoices', { book: 'ng', clientKey: k, lines: [{ designId: ctx.p.designs[0].id, qty: '1' }] });
const letters = async (c, v) => { const me = (await c.get('/api/me')).body.shop; return c.put('/api/shop', { version: me.version, billLetters: v }); };
const num = (r) => r.body.invoice?.number;

test('no letters: GST/... and NG/... exactly as before', async () => {
  const ctx = await shop();
  try {
    assert.deepEqual([num(await gst(ctx.owner, ctx)), num(await ng(ctx.owner, ctx)), num(await gst(ctx.owner, ctx))], ['GST/26-27/0001', 'NG/26-27/0001', 'GST/26-27/0002']);
    assert.equal((await ctx.owner.get('/api/me')).body.shop.billLetters, '');
    assert.deepEqual((await ctx.owner.get('/api/shop/next-bill-number')).body, { letters: '', next: 'GST/26-27/0003', nextNg: 'NG/26-27/0002' });
  } finally { await ctx.srv.close(); }
});

test('AVS: one running count for every bill, starting at 0001; old bills keep theirs; lists, search, cancel and GST files', async () => {
  const ctx = await shop();
  const { owner } = ctx;
  try {
    const old = await gst(owner, ctx);
    assert.equal(num(old), 'GST/26-27/0001');
    assert.equal((await owner.get('/api/shop/next-bill-number?letters=avs')).body.next, 'AVS/26-27/0001', 'the preview before saving');
    assert.equal((await letters(owner, 'avs')).status, 200);
    assert.equal((await owner.get('/api/me')).body.shop.billLetters, 'AVS');
    const made = [];
    for (const f of [gst, ng, ng, gst, ng]) made.push(await f(owner, ctx));
    assert.deepEqual(made.map(num), ['AVS/26-27/0001', 'AVS/26-27/0002', 'AVS/26-27/0003', 'AVS/26-27/0004', 'AVS/26-27/0005']);
    assert.equal((await owner.get(`/api/invoices/${old.body.invoice.id}`)).body.number, 'GST/26-27/0001', 'a saved bill keeps its number');
    // The lists by book, newest first, with old and new numbers in one year.
    const list = (book, q = '') => owner.get(`/api/invoices?book=${book}&from=2026-12-01&to=2026-12-31${q ? `&q=${encodeURIComponent(q)}` : ''}`);
    assert.deepEqual((await list('gst')).body.invoices.map((i) => i.number), ['AVS/26-27/0004', 'AVS/26-27/0001', 'GST/26-27/0001']);
    assert.deepEqual((await list('ng')).body.invoices.map((i) => i.number), ['AVS/26-27/0005', 'AVS/26-27/0003', 'AVS/26-27/0002']);
    assert.deepEqual((await list('ng', 'AVS/26-27/0003')).body.invoices.map((i) => i.number), ['AVS/26-27/0003'], 'found by its number');
    // A cancelled bill keeps its number; the next bill takes the next one.
    assert.equal((await owner.post(`/api/invoices/${made[4].body.invoice.id}/cancel`, { reason: 'Test' })).status, 200);
    assert.equal(num(await gst(owner, ctx)), 'AVS/26-27/0006');
    // The same Save sent twice: one bill, one number.
    const k = key();
    const [a, b] = await Promise.all([ng(owner, ctx, k), ng(owner, ctx, k)]);
    assert.equal(num(a), num(b));
    assert.equal(num(await gst(owner, ctx)), 'AVS/26-27/0008');
    // The GST files carry the numbers; the tax and the books are as before (a bill with GSTIN is in B2B).
    const b2b = (await owner.get('/api/exports/b2b.csv?from=2026-12-01&to=2026-12-31')).text;
    assert.ok(b2b.includes('AVS/26-27/0001') && b2b.includes('GST/26-27/0001') && !b2b.includes('AVS/26-27/0002'), b2b);
    // The printed title still says what kind of bill it is.
    assert.equal((await owner.get(`/api/invoices/${made[1].body.invoice.id}`)).body.book, 'ng');
  } finally { await ctx.srv.close(); }
});

test('letters are checked; changing them starts their own count, and going back carries on; never a number twice', async () => {
  const ctx = await shop();
  const { owner, sdb } = ctx;
  try {
    for (const bad of ['GST', 'ng', 'A/B', 'ABCDE', '1AB', 'A B', 'अ']) {
      const r = await letters(owner, bad);
      assert.equal(r.status, 400, bad);
      assert.ok(r.body.error.fields.billLetters, bad);
    }
    await letters(owner, 'AVS');
    assert.equal(num(await gst(owner, ctx)), 'AVS/26-27/0001');
    assert.equal(num(await ng(owner, ctx)), 'AVS/26-27/0002');
    await letters(owner, 'BK');
    assert.equal(num(await ng(owner, ctx)), 'BK/26-27/0001');
    await letters(owner, 'AVS');
    assert.equal(num(await gst(owner, ctx)), 'AVS/26-27/0003', 'carries on where AVS stopped');
    // Back to none: GST and NG carry on their own counts, which kept counting underneath.
    await letters(owner, '');
    const g = num(await gst(owner, ctx));
    assert.match(g, /^GST\/26-27\/\d{4}$/);
    const all = (await sdb.all('SELECT number FROM invoices')).map((r) => r.number);
    assert.equal(new Set(all).size, all.length, all.join(' '));
    // The database itself refuses a number twice within a shop.
    await sdb.run("UPDATE invoice_counters SET last = 0 WHERE book = 'S:AVS'"); // as if the count were lost
    await letters(owner, 'AVS');
    const before = (await sdb.get('SELECT COUNT(*) AS n FROM invoices')).n;
    assert.notEqual((await gst(owner, ctx)).status, 201, 'AVS/26-27/0001 again is refused');
    assert.equal((await sdb.get('SELECT COUNT(*) AS n FROM invoices')).n, before, 'nothing saved');
    await assert.rejects(sdb.run("INSERT INTO invoices (id, shop_id, book, fy, seq, number, date, kind, seller, buyer, place_of_supply, tax_mode, taxable_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise, total_paise, total_qty_milli, client_key, created_by, created_at) SELECT 'x1', shop_id, 'ng', fy, 999, number, date, kind, seller, buyer, place_of_supply, tax_mode, 0, 0, 0, 0, 0, 0, 0, 'k-x1', 1, 1 FROM invoices LIMIT 1"), /UNIQUE/);
  } finally { await ctx.srv.close(); }
});

test('two devices saving bills of both kinds at the same moment: every number once, one after another', async () => {
  const ctx = await shop();
  try {
    await letters(ctx.owner, 'AVS');
    const rs = await Promise.all(Array.from({ length: 16 }, (_, i) => (i % 2 ? gst : ng)(ctx.owner, ctx)));
    assert.ok(rs.every((r) => r.status === 201), rs.map((r) => r.status).join(','));
    assert.deepEqual(rs.map(num).sort(), Array.from({ length: 16 }, (_, i) => `AVS/26-27/${String(i + 1).padStart(4, '0')}`));
  } finally { await ctx.srv.close(); }
});

test('a new financial year starts at 0001; five digits and four letters still fit the 16 characters GST allows', async () => {
  const ctx = await shop({ now: Date.UTC(2027, 2, 31, 6, 30) }); // 31 March 2027
  try {
    await letters(ctx.owner, 'ABCD');
    await ctx.sdb.run("INSERT INTO invoice_counters (shop_id, book, fy, last) VALUES (?, 'S:ABCD', '26-27', 9999)", Number(ctx.s.id ?? (await ctx.srv.db.get('SELECT id FROM shops')).id));
    const n = num(await gst(ctx.owner, ctx));
    assert.equal(n, 'ABCD/26-27/10000');
    assert.ok(n.length <= 16 && /^[A-Za-z0-9/-]+$/.test(n));
    ctx.srv.clock.advance(864e5); // 1 April 2027
    assert.equal(num(await ng(ctx.owner, ctx)), 'ABCD/27-28/0001');
  } finally { await ctx.srv.close(); }
});

test('screens: the owner types the letters in Settings, sees the next number, saves; the next bill has it', async () => {
  const { openPage } = await import('./ui-harness.js');
  const { NEW_PW } = await import('./helpers.js');
  const ctx = await shop();
  let page;
  try {
    page = await openPage(ctx.srv.base);
    await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today');
    await page.go('#settings');
    await page.waitText('Letters in bill numbers (optional)');
    await page.waitText('as now.');
    await page.fill('Letters in bill numbers (optional)', 'avs');
    await page.waitText('The next bill will be AVS/26-27/0001');
    await page.click('Save details');
    await page.waitText('Saved. New bills will show these details.');
    assert.equal((await ctx.owner.get('/api/me')).body.shop.billLetters, 'AVS');
    assert.equal(num(await ng(ctx.owner, ctx)), 'AVS/26-27/0001');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('Start from: the next number of the series moves forward only, is asked about on the page, and is in Activity', async () => {
  const ctx = await shop();
  const { owner } = ctx;
  try {
    const set = (next) => owner.put('/api/shop/bill-number-start', { letters: 'AVS', next: String(next) });
    assert.equal((await set(2)).status, 400, 'no letters saved yet');
    await letters(owner, 'AVS');
    assert.deepEqual((await set(2)).body, { letters: 'AVS', next: 'AVS/26-27/0002', nextCount: 2, fy: '26-27' });
    assert.equal((await owner.get('/api/shop/next-bill-number')).body.next, 'AVS/26-27/0002');
    assert.equal(num(await ng(owner, ctx)), 'AVS/26-27/0002', 'the user\'s next bill');
    assert.equal(num(await gst(owner, ctx)), 'AVS/26-27/0003');
    // Never at or below a number already used, cancelled bills included.
    const bills = (await owner.get('/api/invoices?book=gst&from=2026-12-01&to=2026-12-31')).body.invoices;
    await owner.post(`/api/invoices/${bills[0].id}/cancel`, { reason: 'Test' });
    for (const bad of [1, 2, 3]) {
      const r = await set(bad);
      assert.equal(r.status, 409, String(bad));
      assert.equal(r.body.error.code, 'number_used');
      assert.equal(r.body.error.nextCount, 4);
      assert.match(r.body.error.message, /only move forward, and the next bill is already AVS\/26-27\/0004/);
    }
    for (const bad of [0, -1, 'x', 10000, 100000, '1.5']) assert.equal((await set(bad)).status, 400, String(bad));
    assert.equal((await set(4)).status, 200, 'the normal next one is fine');
    assert.equal((await set(10)).status, 200);
    assert.equal(num(await ng(owner, ctx)), 'AVS/26-27/0010');
    // Letters changed meanwhile on another device: asked to look again.
    assert.equal((await owner.put('/api/shop/bill-number-start', { letters: 'BK', next: '20' })).status, 409);
    // A bill saved at the same moment as the change: never one number twice.
    const [b1, s1, b2] = await Promise.all([ng(owner, ctx), set(12), gst(owner, ctx)]);
    const nums = [num(b1), num(b2)];
    assert.equal(new Set(nums).size, 2, nums.join(' '));
    assert.ok([200, 409].includes(s1.status));
    const all = (await ctx.sdb.all('SELECT number FROM invoices')).map((r) => r.number);
    assert.equal(new Set(all).size, all.length);
    const act = JSON.stringify((await owner.get('/api/shop/activity')).body);
    assert.ok(act.includes('bill_number_start') && act.includes('AVS/26-27/0002') && act.includes('AVS/26-27/0010'));
  } finally { await ctx.srv.close(); }
});

test('screens: Start from asks first, naming the numbers skipped', async () => {
  const { openPage } = await import('./ui-harness.js');
  const { NEW_PW } = await import('./helpers.js');
  const ctx = await shop();
  let page;
  try {
    await letters(ctx.owner, 'AVS');
    page = await openPage(ctx.srv.base);
    await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today');
    await page.go('#settings');
    await page.waitText('Next bill number');
    await page.fill('Next bill number (now AVS/26-27/0001)', '2');
    await page.click('Set next number');
    await page.waitFor(() => page.dialogText()?.includes('AVS/26-27/0001 will not be used'), 'the question');
    await page.answer('Start from AVS/26-27/0002');
    await page.waitText('The next bill will be AVS/26-27/0002.');
    assert.equal(num(await ng(ctx.owner, ctx)), 'AVS/26-27/0002');
  } finally { page?.close(); await ctx.srv.close(); }
});

test('screens: New bill shows the shop\'s own letters in the Bill number box; Settings says why GST/… skips numbers', async () => {
  const { openPage } = await import('./ui-harness.js');
  const { NEW_PW } = await import('./helpers.js');
  const ctx = await shop();
  let page;
  try {
    page = await openPage(ctx.srv.base);
    await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today');
    await page.go('#new?book=ng');
    await page.waitFor(() => page.value('Bill number'), 'the box');
    assert.match(page.value('Bill number'), /^(GST|NG)\/…$/, 'no letters: as before');
    await letters(ctx.owner, 'AVS');
    page.close();
    page = await openPage(ctx.srv.base);
    await page.waitText('Sign in'); await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in'); await page.waitText('Today');
    await page.go('#new?book=ng');
    await page.waitFor(() => page.value('Bill number') === 'AVS/…', 'AVS/… in the box');
    await page.go('#settings');
    await page.waitText('Next bill number');
    await page.fill('Next bill number (now AVS/26-27/0001)', '5');
    await page.click('Set next number');
    await page.answer('Start from AVS/26-27/0005');
    await page.waitText('The next bill will be AVS/26-27/0005.');
    await page.fill('Next bill number (now AVS/26-27/0005)', '3');
    await page.click('Set next number');
    await page.waitText('Bill numbers only move forward, and the next bill is already AVS/26-27/0005. Pick 5 or more.');
    await page.fill('Letters in bill numbers (optional)', '');
    await page.waitText('which also moved on while AVS was used');
  } finally { page?.close(); await ctx.srv.close(); }
});
