// Bills on WhatsApp, against a stand-in for Meta (meta-standin.js). No real message is sent anywhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GOOD_PW, NEW_PW, addCustomer, addProduct, key, login, openShop, startServer } from './helpers.js';
import { FAKE, sign, startMeta, statusReport } from './meta-standin.js';
import { whatsappNumber } from '../shared/validate.js';
import { whatsappMessagesRepo } from '../src/repositories/whatsapp.js';
import { backupAll } from '../scripts/backup-db.js';

const CONNECT = { phoneNumberId: FAKE.phoneNumberId, wabaId: FAKE.wabaId, accessToken: FAKE.token, appSecret: FAKE.appSecret, pin: '123456' };

/** A server wired to a fresh stand-in Meta, a shop with a product, and (unless connect: false) WhatsApp connected. */
async function setup({ connect = true, timeoutMs = 400, mainUrl, logs } = {}) {
  const meta = await startMeta();
  const srv = await startServer({ env: { WHATSAPP_API_BASE: meta.base, WHATSAPP_TIMEOUT_MS: String(timeoutMs) }, mainUrl,
    log: logs ? { error: (...a) => logs.push(a.join(' ')), info: (...a) => logs.push(a.join(' ')) } : undefined });
  const { owner, shop, admin } = await openShop(srv);
  const product = await addProduct(owner, { name: 'Atta Chakki Classic 200', designs: [], stock: 50 });
  let view = null;
  if (connect) {
    const r = await owner.put('/api/shop/whatsapp', CONNECT);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    view = r.body;
  }
  const bill = async (extra = {}, c = owner) => c.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: product.designs[0].id, qty: '1' }], ...extra });
  const messages = async (id, c = owner) => (await c.get(`/api/invoices/${id}/whatsapp`)).body.messages;
  const hook = (body, { secret = FAKE.appSecret, hookId = view?.webhookUrl.split('/').pop() } = {}) => {
    const raw = JSON.stringify(body);
    return fetch(`${srv.base}/api/whatsapp/hook/${hookId}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(raw, secret) }, body: raw });
  };
  const shopDb = async () => whatsappMessagesRepo(await srv.pool.get(shop.id ?? (await srv.db.get('SELECT id FROM shops WHERE code = ?', shop.code)).id));
  return { meta, srv, owner, shop, admin, product, view, bill, messages, hook, shopDb,
    close: async () => { await srv.whatsapp.drain(); await srv.close(); await meta.close(); } };
}
const shopIdOf = async (srv, shop) => Number((await srv.db.get('SELECT id FROM shops WHERE code = ?', shop.code)).id);

test('numbers: +91, 0, 0091, spaces and dashes give one mobile number; landlines, toll-free, foreign and short numbers are refused in plain words', () => {
  for (const n of ['9876543210', '09876543210', '+91 98765 43210', '+91-98765-43210', '91 98765 43210', '0091 98765 43210', '(98765) 43210', '98765.43210']) {
    assert.equal(whatsappNumber(n).to, '919876543210', n);
  }
  assert.equal(whatsappNumber('9876543210').shown, '+91 98765 43210');
  assert.match(whatsappNumber('').error, /Enter the customer's mobile number/);
  assert.match(whatsappNumber('0751 2345678').error, /landline/);
  assert.match(whatsappNumber('2345678901').error, /landline/);
  assert.match(whatsappNumber('1800 123 4567').error, /toll-free/);
  assert.match(whatsappNumber('+1 415 555 0100').error, /Only Indian mobile numbers/);
  assert.match(whatsappNumber('98765 4321').error, /10 digits; this has 9/);
  assert.match(whatsappNumber('98765 abcde').error, /digits only/);
});

test('connecting: plain messages for a wrong key, a bad id and an id the key cannot use; nothing secret ever comes back; staff cannot reach it', async () => {
  const t = await setup({ connect: false });
  try {
    const { owner, srv } = t;
    let r = await owner.put('/api/shop/whatsapp', { ...CONNECT, accessToken: 'EAAwrongkey00000000000000000000000' });
    assert.equal(r.status, 400);
    assert.match(r.body.error.message, /refused the shop's access key: it is wrong or has expired/);
    assert.ok(r.body.error.fields.accessToken);
    r = await owner.put('/api/shop/whatsapp', { ...CONNECT, phoneNumberId: '12ab' });
    assert.equal(r.status, 400);
    assert.match(r.body.error.fields.phoneNumberId, /only digits/);
    r = await owner.put('/api/shop/whatsapp', { ...CONNECT, phoneNumberId: FAKE.otherPhoneNumberId });
    assert.match(r.body.error.message, /no WhatsApp number with this phone number id that this access key can use/);
    r = await owner.put('/api/shop/whatsapp', { ...CONNECT, appSecret: 'not a secret!' });
    assert.ok(r.body.error.fields.appSecret);
    assert.equal((await owner.get('/api/shop/whatsapp')).body.connected, false);

    r = await owner.put('/api/shop/whatsapp', CONNECT);
    assert.equal(r.status, 200);
    assert.equal(r.body.displayNumber, FAKE.displayNumber);
    assert.equal(r.body.templateStatus, 'APPROVED');
    assert.match(r.body.webhookUrl, new RegExp(`^${srv.base}/api/whatsapp/hook/[A-Za-z0-9_-]{20,}$`));
    for (const body of [r.body, (await owner.get('/api/shop/whatsapp')).body, (await owner.get('/api/me')).body]) {
      const text = JSON.stringify(body);
      assert.ok(!text.includes(FAKE.token) && !text.includes(FAKE.appSecret), 'no key or secret in any answer');
    }
    const row = await srv.db.get('SELECT token_enc, app_secret_enc FROM whatsapp_settings');
    assert.ok(row.token_enc.startsWith('v1:') && !row.token_enc.includes(FAKE.token), 'stored encrypted');
    assert.ok(row.app_secret_enc.startsWith('v1:'));

    // Reconnecting with the key left empty keeps the saved one.
    r = await owner.put('/api/shop/whatsapp', { ...CONNECT, accessToken: '', appSecret: '' });
    assert.equal(r.status, 200);
    assert.equal(r.body.hasAppSecret, true);

    await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW, role: 'staff' });
    const ravi = await login(srv.base, 'ravi');
    await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
    for (const [m, p, b] of [['get', '/api/shop/whatsapp'], ['put', '/api/shop/whatsapp', CONNECT], ['patch', '/api/shop/whatsapp', { enabled: false }],
      ['post', '/api/shop/whatsapp/test', { phone: '9876543210' }], ['post', '/api/shop/whatsapp/disconnect', {}]]) {
      assert.equal((await ravi[m](p, b)).status, 403, `${m} ${p} is for the owner`);
    }
    assert.deepEqual((await ravi.get('/api/me')).body.whatsapp, { connected: true, ready: true, sendByDefault: false }, 'staff may send bills');
  } finally { await t.close(); }
});

test('a good send: the bill is saved first, then its PDF goes to the customer with the approved template; Meta\'s reports move it to Delivered and Read', async () => {
  const t = await setup();
  try {
    const { owner, meta, srv } = t;
    const cust = await addCustomer(owner, { book: 'ng', name: 'राम कुमार', gstin: '' });
    const r = await t.bill({ customerId: cust.id, whatsapp: { send: true, phone: '+91 98765-43210' } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.invoice.status, 'saved');
    assert.equal(r.body.whatsapp.message.label, 'Sending');
    await srv.whatsapp.drain();
    const [m] = await t.messages(r.body.invoice.id);
    assert.equal(m.status, 'accepted'); assert.equal(m.label, 'Given to WhatsApp, not confirmed yet'); assert.equal(m.to, '+91 98765 43210');
    const [sent] = meta.sends();
    assert.equal(sent.json.to, '919876543210');
    assert.equal(sent.token, FAKE.token);
    const params = sent.json.template.components.find((c) => c.type === 'body').parameters.map((p) => p.text);
    assert.deepEqual(params, ['राम कुमार', 'Gwalior Traders', r.body.invoice.number, '₹12,331.00']);
    const header = sent.json.template.components.find((c) => c.type === 'header').parameters[0];
    assert.equal(header.document.filename, `Bill-${r.body.invoice.number.replace(/\//g, '-')}.pdf`);
    const upload = meta.calls.find((c) => c.path.endsWith('/media'));
    assert.ok(upload.pdf.includes(Buffer.from('%PDF-')), 'a real PDF was uploaded');

    const ts = Math.floor(srv.clock.now() / 1000);
    assert.equal((await t.hook(statusReport({ wamid: sent.wamid, status: 'delivered', timestamp: ts + 2 }))).status, 200);
    assert.equal((await t.messages(r.body.invoice.id))[0].label, 'Delivered');
    await t.hook(statusReport({ wamid: sent.wamid, status: 'sent', timestamp: ts + 1 })); // late
    assert.equal((await t.messages(r.body.invoice.id))[0].label, 'Delivered', 'a late "sent" does not go back');
    await t.hook(statusReport({ wamid: sent.wamid, status: 'read', timestamp: ts + 3 }));
    await t.hook(statusReport({ wamid: sent.wamid, status: 'read', timestamp: ts + 3 })); // repeated
    await t.hook(statusReport({ wamid: sent.wamid, status: 'failed', timestamp: ts + 4, errors: [{ code: 131026, title: 'x' }] }));
    assert.equal((await t.messages(r.body.invoice.id))[0].label, 'Read', 'nothing after Read changes it');
  } finally { await t.close(); }
});

test('status reports: forged, for another number, for an unknown message, or to a wrong address change nothing; Meta\'s webhook check needs the shop\'s verify token', async () => {
  const t = await setup();
  try {
    const { srv } = t;
    const r = await t.bill({ whatsapp: { send: true, phone: '9876543210' } });
    await srv.whatsapp.drain();
    const wamid = t.meta.sends()[0].wamid;
    const ts = Math.floor(srv.clock.now() / 1000) + 5;
    assert.equal((await t.hook(statusReport({ wamid, status: 'read', timestamp: ts }), { secret: 'f'.repeat(32) })).status, 401, 'forged signature');
    const raw = JSON.stringify(statusReport({ wamid, status: 'read', timestamp: ts }));
    assert.equal((await fetch(`${srv.base}/api/whatsapp/hook/${t.view.webhookUrl.split('/').pop()}`, { method: 'POST', body: raw })).status, 401, 'no signature');
    assert.equal((await t.hook(statusReport({ wamid, status: 'read', timestamp: ts }), { hookId: 'no-such-hook' })).status, 404);
    await t.hook(statusReport({ wamid, status: 'read', timestamp: ts, phoneNumberId: FAKE.otherPhoneNumberId }));
    await t.hook(statusReport({ wamid: 'wamid.SOMEONE-ELSE', status: 'read', timestamp: ts }));
    assert.equal((await t.messages(r.body.invoice.id))[0].label, 'Given to WhatsApp, not confirmed yet');
    // Not undeliverable: the reason says so.
    await t.hook(statusReport({ wamid, status: 'failed', timestamp: ts, errors: [{ code: 131026, title: 'Message undeliverable' }] }));
    const [m] = await t.messages(r.body.invoice.id);
    assert.equal(m.label, 'Failed'); assert.match(m.error, /may not be on WhatsApp/);

    const hookId = t.view.webhookUrl.split('/').pop();
    const ok = await fetch(`${srv.base}/api/whatsapp/hook/${hookId}?hub.mode=subscribe&hub.verify_token=${t.view.verifyToken}&hub.challenge=12345`);
    assert.equal(ok.status, 200); assert.equal(await ok.text(), '12345');
    const bad = await fetch(`${srv.base}/api/whatsapp/hook/${hookId}?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345`);
    assert.equal(bad.status, 403);
  } finally { await t.close(); }
});

test('not connected, switched off or a bad number: the bill is still saved, and the reason is given beside it', async () => {
  const t = await setup({ connect: false });
  try {
    const { owner, srv } = t;
    let r = await t.bill({ whatsapp: { send: true, phone: '9876543210' } });
    assert.equal(r.status, 201); assert.equal(r.body.invoice.status, 'saved');
    assert.match(r.body.whatsapp.error, /not connected for this shop/);
    assert.equal((await owner.get('/api/me')).body.whatsapp.ready, false);

    await owner.put('/api/shop/whatsapp', CONNECT);
    r = await t.bill({ whatsapp: { send: true, phone: '0751 2345678' } });
    assert.equal(r.status, 201); assert.match(r.body.whatsapp.error, /landline/);
    r = await t.bill({ whatsapp: { send: true, phone: '' } });
    assert.match(r.body.whatsapp.error, /Enter the customer's mobile number/);
    assert.equal((await owner.patch('/api/shop/whatsapp', { enabled: false })).status, 200);
    r = await t.bill({ whatsapp: { send: true, phone: '9876543210' } });
    assert.equal(r.status, 201); assert.match(r.body.whatsapp.error, /switched off/);
    assert.equal(t.meta.sends().length, 0, 'nothing reached Meta');
    // A bill saved without choosing WhatsApp is never sent.
    await owner.patch('/api/shop/whatsapp', { enabled: true, sendByDefault: true });
    assert.deepEqual((await owner.get('/api/me')).body.whatsapp, { connected: true, ready: true, sendByDefault: true });
    await t.bill();
    await srv.whatsapp.drain();
    assert.equal(t.meta.sends().length, 0);
  } finally { await t.close(); }
});

test('Meta refuses: wrong or expired key, template missing, waiting, rejected, paused or disabled, payment, limits, account trouble: each fails with its own plain reason', async () => {
  const t = await setup();
  try {
    const { meta, srv } = t;
    const run = async () => {
      const r = await t.bill({ whatsapp: { send: true, phone: '9876543210' } });
      await srv.whatsapp.drain();
      return (await t.messages(r.body.invoice.id))[0];
    };
    const expect = async (prep, re, label = 'Failed') => { const undo = prep(); const m = await run(); await undo?.(); assert.equal(m.label, label, re.toString()); assert.match(m.error, re); return m; };
    // A template failure makes the app look at the template again, which stops the next bills (check point 7) until
    // Meta approves it again: Check again after putting it back.
    const recheck = async () => assert.equal((await t.owner.post('/api/shop/whatsapp/template-check')).body.canSend, true);
    const tpl = (status) => () => { const old = meta.state.templates[0].status; meta.state.templates[0].status = status; return async () => { meta.state.templates[0].status = old; await recheck(); }; };
    const once = (x) => () => { meta.state.next.push({ on: 'messages', ...x }); };

    await expect(() => { meta.state.tokens.delete(FAKE.token); return () => meta.state.tokens.set(FAKE.token, [FAKE.phoneNumberId]); }, /wrong or has expired/);
    assert.match((await t.owner.get('/api/shop/whatsapp')).body.lastError, /wrong or has expired/, 'the owner sees it in Settings');
    await expect(tpl('PENDING'), /no approved template "bill_document" \(en\)/);
    await expect(tpl('REJECTED'), /no approved template/);
    await expect(() => { const old = meta.state.templates; meta.state.templates = []; return async () => { meta.state.templates = old; await recheck(); }; }, /no approved template/);
    await expect(tpl('PAUSED'), /paused the template/);
    await expect(tpl('DISABLED'), /switched off the template "bill_document" \(en\) for good/);
    await expect(once({ error: 131042 }), /couldn't charge the shop's WhatsApp account.*prepaid balance/);
    await expect(once({ error: 130429, status: 429 }), /limiting how fast this shop can send/);
    await expect(once({ error: 131056 }), /Too many messages went to this customer/);
    await expect(once({ error: 131064 }), /reached a messaging limit/);
    await expect(once({ error: 368 }), /restricted the shop's WhatsApp account/);
    await expect(once({ error: 3 }), /isn't allowed to send from this number/);
    await expect(once({ error: 999999, title: 'Something new' }), /didn't send it \(code 999999: Something new\)/);
  } finally { await t.close(); }
});

test('Meta slow, down or cut off: a send that may have gone is "Not sure", never resent by itself; an upload that failed can simply be sent again', async () => {
  const t = await setup({ timeoutMs: 300 });
  try {
    const { meta, srv } = t;
    const run = async (x) => {
      meta.state.next.push(x);
      const r = await t.bill({ whatsapp: { send: true, phone: '9876543210' } });
      await srv.whatsapp.drain();
      return { id: r.body.invoice.id, m: (await t.messages(r.body.invoice.id))[0] };
    };
    let { m } = await run({ on: 'messages', hangMs: 800 });
    assert.equal(m.label, 'Not sure it went'); assert.match(m.error, /Ask the customer before pressing Send again/);
    ({ m } = await run({ on: 'messages', drop: true }));
    assert.equal(m.label, 'Not sure it went');
    ({ m } = await run({ on: 'media', hangMs: 800 }));
    assert.equal(m.label, 'Failed'); assert.match(m.error, /couldn't be reached in time/);
    let id;
    ({ m, id } = await run({ on: 'messages', status: 503 }));
    assert.equal(m.label, 'Failed'); assert.match(m.error, /service had a problem/);
    // Send again works once Meta is back, and needs no "again" after a failure.
    const again = await t.owner.post(`/api/invoices/${id}/whatsapp`, { phone: '9876543210', requestKey: key() });
    assert.equal(again.status, 202);
    await srv.whatsapp.drain();
    assert.equal((await t.messages(id))[0].label, 'Given to WhatsApp, not confirmed yet');
    await new Promise((r) => setTimeout(r, 600)); // let the hanging stand-in calls finish before closing
  } finally { await t.close(); }
});

test('once only: a double tap, a repeated request and two devices send the bill once; sending again is always on purpose', async () => {
  const t = await setup();
  try {
    const { owner, srv, meta, shop } = t;
    await owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW, role: 'staff' });
    const ravi = await login(srv.base, 'ravi');
    await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
    const r = await t.bill();
    const id = r.body.invoice.id;
    meta.state.next.push({ on: 'media', hangMs: 150 }); // slow enough for the taps to meet
    const k = key();
    const taps = await Promise.all([
      owner.post(`/api/invoices/${id}/whatsapp`, { phone: '9876543210', requestKey: k }),
      owner.post(`/api/invoices/${id}/whatsapp`, { phone: '9876543210', requestKey: k }), // the same tap sent twice by a bad network
      owner.post(`/api/invoices/${id}/whatsapp`, { phone: '9876543210', requestKey: key() }), // a double tap
      ravi.post(`/api/invoices/${id}/whatsapp`, { phone: '9876543210', requestKey: key() }), // another device
    ]);
    assert.equal(taps[0].status, 202); assert.equal(taps[1].status, 202);
    assert.equal(taps[0].body.message.id, taps[1].body.message.id, 'the repeated request returns the first');
    assert.deepEqual(taps.slice(2).map((x) => x.status), [409, 409]);
    assert.match(taps[2].body.error.message, /being sent right now/);
    await srv.whatsapp.drain();
    assert.equal(meta.sends().length, 1);

    // After it went: sending again needs "again", which the page asks for.
    let s = await ravi.post(`/api/invoices/${id}/whatsapp`, { phone: '9876543210', requestKey: key() });
    assert.equal(s.status, 409); assert.match(s.body.error.message, /already sent on WhatsApp to \+91 98765 43210/);
    s = await ravi.post(`/api/invoices/${id}/whatsapp`, { phone: '9876543210', requestKey: key(), again: true });
    assert.equal(s.status, 202);
    await srv.whatsapp.drain();
    assert.equal(meta.sends().length, 2);
    // A replayed bill save (same clientKey) does not send twice either.
    const ck = key();
    const body = { book: 'ng', clientKey: ck, lines: [{ designId: t.product.designs[0].id, qty: '1' }], whatsapp: { send: true, phone: '9876543210' } };
    const a = await owner.post('/api/invoices', body); await srv.whatsapp.drain();
    const b = await owner.post('/api/invoices', body); await srv.whatsapp.drain();
    assert.equal(a.body.invoice.id, b.body.invoice.id);
    assert.equal(a.body.whatsapp.message.id, b.body.whatsapp.message.id);
    assert.equal(meta.sends().length, 3);
    void shop;
  } finally { await t.close(); }
});

test('restart or sleep mid-send: waiting sends are picked up; a send cut off midway becomes "Not sure", never sent twice', async () => {
  const t = await setup();
  try {
    const { srv, meta, shop } = t;
    const shopId = await shopIdOf(srv, shop);
    const repo = whatsappMessagesRepo(await srv.pool.get(shopId));
    const b1 = (await t.bill()).body.invoice; const b2 = (await t.bill()).body.invoice;
    const now = srv.clock.now();
    // As if the server stopped: one send waiting, one taken by a worker that never finished.
    await repo.add({ id: 'waiting1', shopId, invoiceId: b1.id, requestKey: key(), to: '919876543210', createdBy: 1, createdByName: 'x', now });
    await repo.add({ id: 'cutoff1', shopId, invoiceId: b2.id, requestKey: key(), to: '919876543210', createdBy: 1, createdByName: 'x', now });
    assert.ok(await repo.claim(shopId, 'cutoff1', now));
    srv.clock.advance(60_000);
    await srv.whatsapp.sweep();
    assert.equal((await t.messages(b1.id))[0].label, 'Given to WhatsApp, not confirmed yet');
    assert.equal((await t.messages(b2.id))[0].label, 'Sending', 'a minute is not long enough to give up on it');
    srv.clock.advance(2 * 60_000);
    await srv.whatsapp.sweep();
    const [m2] = await t.messages(b2.id);
    assert.equal(m2.label, 'Not sure it went'); assert.match(m2.error, /can't tell whether the bill went/);
    await srv.whatsapp.sweep();
    assert.equal(meta.sends().length, 1, 'the cut-off one was not resent');
  } finally { await t.close(); }
});

test('cancelled bills are not sent; disconnecting mid-send stops it; an edited customer number does not change what was sent', async () => {
  const t = await setup();
  try {
    const { owner, srv, meta, shop } = t;
    const shopId = await shopIdOf(srv, shop);
    const repo = whatsappMessagesRepo(await srv.pool.get(shopId));
    // Cancelled before the send: refused. Cancelled while it waited: not sent.
    const b1 = (await t.bill()).body.invoice;
    await owner.post(`/api/invoices/${b1.id}/cancel`, { reason: 'Wrong item' });
    const r1 = await owner.post(`/api/invoices/${b1.id}/whatsapp`, { phone: '9876543210', requestKey: key() });
    assert.equal(r1.status, 400); assert.match(r1.body.error.message, /cancelled/);
    const b2 = (await t.bill()).body.invoice;
    await repo.add({ id: 'w2', shopId, invoiceId: b2.id, requestKey: key(), to: '919876543210', createdBy: 1, createdByName: 'x', now: srv.clock.now() });
    await owner.post(`/api/invoices/${b2.id}/cancel`, { reason: 'Customer left' });
    await srv.whatsapp.sweep();
    assert.match((await t.messages(b2.id))[0].error, /cancelled before it went/);

    // Disconnect while the PDF is going up: nothing reaches the customer.
    meta.state.next.push({ on: 'media', hangMs: 200 });
    const b3 = (await t.bill({ whatsapp: { send: true, phone: '9876543210' } })).body.invoice;
    await new Promise((r) => setTimeout(r, 50));
    await owner.post('/api/shop/whatsapp/disconnect', {});
    await srv.whatsapp.drain();
    assert.match((await t.messages(b3.id))[0].error, /disconnected or switched off/);
    assert.equal(meta.sends().length, 0);

    // Edited number: the record keeps the number it went to; sending again goes to the new one.
    await owner.put('/api/shop/whatsapp', CONNECT);
    const cust = await addCustomer(owner, { book: 'ng', name: 'Anil', gstin: '' });
    const b4 = (await t.bill({ customerId: cust.id, whatsapp: { send: true, phone: '9876543210' } })).body.invoice;
    await srv.whatsapp.drain();
    const full = (await owner.get(`/api/customers?book=ng&q=Anil`)).body.customers[0];
    await owner.patch(`/api/customers/${cust.id}`, { ...full, phone: '9123456780', version: full.version });
    const again = await owner.post(`/api/invoices/${b4.id}/whatsapp`, { phone: '9123456780', requestKey: key(), again: true });
    assert.equal(again.status, 202);
    await srv.whatsapp.drain();
    const list = await t.messages(b4.id);
    assert.deepEqual(list.map((m) => m.to), ['+91 91234 56780', '+91 98765 43210']);
    assert.deepEqual(meta.sends().map((c) => c.json.to), ['919876543210', '919123456780']);
  } finally { await t.close(); }
});

test('long names, Hindi text and a hundred lines: the PDF runs to several pages and the template fields stay within Meta\'s rules', async () => {
  const t = await setup();
  try {
    const { owner, srv, meta } = t;
    const hindi = await addProduct(owner, { name: 'आटा चक्की मिनी किराना — एक बहुत लंबा नाम जो चलता ही जाता है', designs: [], stock: 200 });
    const cust = await addCustomer(owner, { book: 'ng', name: `Shri ${'Rama '.repeat(10)}and    Sons`, gstin: '' });
    const lines = Array.from({ length: 100 }, (_, k) => ({ designId: (k % 2 ? hindi : t.product).designs[0].id, qty: '1' }));
    const r = await owner.post('/api/invoices', { book: 'ng', clientKey: key(), customerId: cust.id, lines, note: 'धन्यवाद!\nThank you.', whatsapp: { send: true, phone: '9876543210' } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    await srv.whatsapp.drain();
    assert.equal((await t.messages(r.body.invoice.id))[0].label, 'Given to WhatsApp, not confirmed yet');
    const pdf = meta.calls.find((c) => c.path.endsWith('/media')).pdf.toString('latin1');
    assert.ok((pdf.match(/\/Type \/Page\b/g) || []).length >= 4, 'several pages');
    assert.ok(pdf.includes('NotoSansDevanagari'), 'the Hindi font is in the PDF');
    const params = meta.sends()[0].json.template.components.find((c) => c.type === 'body').parameters.map((p) => p.text);
    assert.ok(params.every((p) => p.length <= 60 && !/[\n\t]| {2}/.test(p)), JSON.stringify(params));
  } finally { await t.close(); }
});

test('shops stay apart: another shop cannot see, send or report on this shop\'s bills, and uses only its own number and key', async () => {
  const t = await setup();
  try {
    const { srv, meta, admin } = t;
    const b = await openShop(srv, { name: 'Second Shop', owner: 'owner2', admin });
    const p2 = await addProduct(b.owner, { name: 'Fan', designs: [], stock: 5 });
    const a1 = (await t.bill({ whatsapp: { send: true, phone: '9876543210' } })).body.invoice;
    await srv.whatsapp.drain();
    assert.equal((await b.owner.get(`/api/invoices/${a1.id}/whatsapp`)).status, 404);
    assert.equal((await b.owner.post(`/api/invoices/${a1.id}/whatsapp`, { phone: '9876543210', requestKey: key() })).status, 400, 'not connected there');
    assert.equal((await b.owner.get('/api/shop/whatsapp')).body.connected, false);
    // The second shop connects its own number; its bills go from that number with its key only.
    const v2 = (await b.owner.put('/api/shop/whatsapp', { phoneNumberId: FAKE.otherPhoneNumberId, wabaId: FAKE.wabaId, accessToken: FAKE.token2, appSecret: 'b'.repeat(32), pin: '654321' })).body;
    assert.notEqual(v2.webhookUrl, t.view.webhookUrl);
    const b1 = (await b.owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: p2.designs[0].id, qty: '1' }], whatsapp: { send: true, phone: '9876543210' } })).body.invoice;
    await srv.whatsapp.drain();
    const [first, second] = meta.sends();
    assert.equal(first.token, FAKE.token); assert.match(first.path, new RegExp(FAKE.phoneNumberId));
    assert.equal(second.token, FAKE.token2); assert.match(second.path, new RegExp(FAKE.otherPhoneNumberId));
    // A report sent to shop two's address about shop one's message, signed with shop two's secret, changes nothing.
    const raw = JSON.stringify(statusReport({ wamid: first.wamid, status: 'read', timestamp: 2e9, phoneNumberId: FAKE.otherPhoneNumberId }));
    const res = await fetch(v2.webhookUrl, { method: 'POST', headers: { 'x-hub-signature-256': sign(raw, 'b'.repeat(32)) }, body: raw });
    assert.equal(res.status, 200);
    assert.equal((await t.messages(a1.id))[0].label, 'Given to WhatsApp, not confirmed yet');
    assert.equal((await b.owner.get(`/api/invoices/${b1.id}/whatsapp`)).body.messages[0].label, 'Given to WhatsApp, not confirmed yet');
  } finally { await t.close(); }
});

test('the owner can send a test message, switch sending off and disconnect; each is logged', async () => {
  const t = await setup();
  try {
    const { owner, meta } = t;
    let r = await owner.post('/api/shop/whatsapp/test', { phone: '98765 43210' });
    assert.equal(r.status, 200); assert.equal(r.body.to, '+91 98765 43210');
    const [sent] = meta.sends();
    assert.equal(sent.json.template.components.find((c) => c.type === 'body').parameters[2].text, 'TEST-0001');
    r = await owner.post('/api/shop/whatsapp/test', { phone: '12' });
    assert.equal(r.status, 400);
    meta.state.templates[0].status = 'PENDING';
    r = await owner.post('/api/shop/whatsapp/test', { phone: '9876543210' });
    assert.equal(r.status, 400); assert.match(r.body.error.message, /no approved template/);
    r = await owner.post('/api/shop/whatsapp/template-check', {});
    assert.equal(r.body.templateStatus, 'PENDING');
    r = await owner.post('/api/shop/whatsapp/disconnect', {});
    assert.equal(r.body.connected, false);
    const acts = (await owner.get('/api/shop/activity')).body.entries.map((e) => e.action);
    for (const a of ['whatsapp_connected', 'whatsapp_disconnected']) assert.ok(acts.includes(a), a);
  } finally { await t.close(); }
});

test('no key or secret in the logs or the backup; the backup still restores with the WhatsApp setup', async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'billing-wa-'));
  const logs = [];
  const t = await setup({ mainUrl: `file:${path.join(work, 'main.db')}`, logs });
  try {
    const { owner, srv, meta } = t;
    meta.state.tokens.delete(FAKE.token);
    await t.bill({ whatsapp: { send: true, phone: '9876543210' } });
    await srv.whatsapp.drain();
    await owner.put('/api/shop/whatsapp', { ...CONNECT, accessToken: 'EAAwrongkey00000000000000000000000' });
    const out = path.join(work, 'backup');
    await backupAll({ dir: out, config: { databaseUrl: `file:${path.join(work, 'main.db')}`, databaseAuthToken: '', shopTokenKey: srv.config.shopTokenKey }, log: () => {} });
    const files = [path.join(out, 'main.sql'), ...fs.readdirSync(path.join(out, 'shops')).map((f) => path.join(out, 'shops', f))];
    for (const text of [logs.join('\n'), ...files.map((f) => fs.readFileSync(f, 'utf8'))]) {
      assert.ok(!text.includes(FAKE.token) && !text.includes(FAKE.appSecret) && !text.includes('EAAwrongkey'), 'no secret');
    }
    assert.match(fs.readFileSync(path.join(out, 'main.sql'), 'utf8'), /INSERT INTO "?whatsapp_settings"?/);
  } finally { await t.close(); fs.rmSync(work, { recursive: true, force: true }); }
});
