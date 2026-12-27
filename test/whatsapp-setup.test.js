// The serious places of the WhatsApp setup review (27 Dec 2026), numbers 1 to 8, against the stand-in for Meta.
// No real Meta account is used and nothing is sent anywhere. All numbers are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addProduct, key, openShop, startServer } from './helpers.js';
import { FAKE, sign, startMeta, statusReport } from './meta-standin.js';

const CONNECT = { phoneNumberId: FAKE.phoneNumberId, wabaId: FAKE.wabaId, accessToken: FAKE.token, appSecret: FAKE.appSecret, pin: '123456' };

async function setup() {
  const meta = await startMeta();
  const srv = await startServer({ env: { WHATSAPP_API_BASE: meta.base, WHATSAPP_TIMEOUT_MS: '500' } });
  const { owner } = await openShop(srv);
  const product = await addProduct(owner, { name: 'Plain Item', designs: [], stock: 50 });
  const bill = (extra = {}) => owner.post('/api/invoices', { book: 'ng', clientKey: key(), lines: [{ designId: product.designs[0].id, qty: '1' }], ...extra });
  const messages = async (id) => (await owner.get(`/api/invoices/${id}/whatsapp`)).body.messages;
  const hook = async (view, body, secret = FAKE.appSecret) => {
    const raw = JSON.stringify(body);
    return fetch(`${srv.base}/api/whatsapp/hook/${view.webhookUrl.split('/').pop()}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(raw, secret) }, body: raw });
  };
  const registers = () => meta.calls.filter((c) => c.path.endsWith('/register')).length;
  return { meta, srv, owner, bill, messages, hook, registers, close: async () => { await srv.whatsapp.drain(); await srv.close(); await meta.close(); } };
}

test('WhatsApp 1: connecting registers the number with the owner\'s 6-digit PIN; changing keys doesn\'t register again unless asked; a wrong PIN changes nothing', async () => {
  const t = await setup();
  try {
    let r = await t.owner.put('/api/shop/whatsapp', { ...CONNECT, pin: '' });
    assert.equal(r.status, 400); assert.match(r.body.error.fields.pin, /6-digit PIN/);
    r = await t.owner.put('/api/shop/whatsapp', { ...CONNECT, pin: '12ab56' });
    assert.equal(r.status, 400); assert.equal(r.body.error.fields.pin, 'The PIN is 6 digits.');
    assert.equal(t.registers(), 0, 'nothing reaches Meta before the boxes are right');
    t.meta.state.pins.set(FAKE.phoneNumberId, '999999'); // the number already has a two-step PIN
    r = await t.owner.put('/api/shop/whatsapp', CONNECT);
    assert.equal(r.status, 400); assert.match(r.body.error.message, /could not be registered.*doesn't match this number's two-step verification PIN/);
    assert.equal((await t.owner.get('/api/shop/whatsapp')).body.connected, false, 'nothing saved');
    r = await t.owner.put('/api/shop/whatsapp', { ...CONNECT, pin: '999999' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.registeredAt); assert.equal(r.body.canSend, true);
    const reg = t.meta.calls.filter((c) => c.path === `/${FAKE.phoneNumberId}/register`).at(-1);
    assert.deepEqual(reg.json, { messaging_product: 'whatsapp', pin: '999999' });
    assert.equal(reg.token, FAKE.token);
    assert.ok(!JSON.stringify(r.body).includes('999999'), 'the PIN is never stored or shown');
    // Change keys on the same number: no PIN, no new registration (Meta allows 10 in 3 days).
    r = await t.owner.put('/api/shop/whatsapp', { ...CONNECT, accessToken: '', appSecret: '', pin: '' });
    assert.equal(r.status, 200); assert.equal(t.registers(), 2);
    r = await t.owner.put('/api/shop/whatsapp', { ...CONNECT, accessToken: '', pin: '', registerAgain: true });
    assert.equal(r.status, 400, 'register again needs the PIN');
    r = await t.owner.put('/api/shop/whatsapp', { ...CONNECT, accessToken: '', pin: '999999', registerAgain: true });
    assert.equal(r.status, 200); assert.equal(t.registers(), 3);
    // Meta's limit of 10 registrations in 72 hours is explained.
    const { explainMetaError } = await import('../src/services/whatsapp/meta.js');
    assert.match(explainMetaError(133016).reason, /10 registrations of a number in 3 days/);
    // A bill goes once registered.
    const b = await t.bill({ whatsapp: { send: true, phone: '9876543210' } });
    assert.equal(b.status, 201);
    await t.srv.whatsapp.drain();
    assert.equal((await t.messages(b.body.invoice.id))[0].status, 'accepted');
  } finally { await t.close(); }
});

test('WhatsApp 1: a connection the app never registered can\'t send, says why, and Meta saying "not registered" marks it so', async () => {
  const t = await setup();
  try {
    assert.equal((await t.owner.put('/api/shop/whatsapp', CONNECT)).status, 200);
    const sid = Number((await t.srv.db.get('SELECT shop_id FROM whatsapp_settings')).shop_id);
    await t.srv.db.run('UPDATE whatsapp_settings SET registered_at = NULL WHERE shop_id = ?', sid); // as connections made before this change
    const v = (await t.owner.get('/api/shop/whatsapp')).body;
    assert.equal(v.canSend, false); assert.match(v.blockers[0], /not registered for sending yet/);
    assert.equal((await t.owner.get('/api/me')).body.whatsapp.ready, false, 'New bill offers no WhatsApp');
    const b = await t.bill();
    const r = await t.owner.post(`/api/invoices/${b.body.invoice.id}/whatsapp`, { phone: '9876543210', requestKey: key() });
    assert.equal(r.status, 400); assert.match(r.body.error.message, /not registered for sending yet/);
    // Registered again; then Meta itself forgets the number: the send fails and Settings asks for the PIN again.
    assert.equal((await t.owner.put('/api/shop/whatsapp', { ...CONNECT, accessToken: '' })).status, 200);
    t.meta.state.registered.clear();
    const b2 = await t.bill({ whatsapp: { send: true, phone: '9876543210' } });
    await t.srv.whatsapp.drain();
    assert.match((await t.messages(b2.body.invoice.id))[0].error, /isn't registered/);
    assert.equal((await t.owner.get('/api/shop/whatsapp')).body.registeredAt, null);
  } finally { await t.close(); }
});

test('WhatsApp 3: a bill Meta only accepted is "Given to WhatsApp, not confirmed yet" until a report says Sent', async () => {
  const t = await setup();
  try {
    const v = (await t.owner.put('/api/shop/whatsapp', CONNECT)).body;
    const b = await t.bill({ whatsapp: { send: true, phone: '9876543210' } });
    await t.srv.whatsapp.drain();
    let [m] = await t.messages(b.body.invoice.id);
    assert.equal(m.label, 'Given to WhatsApp, not confirmed yet');
    const wamid = t.meta.sends()[0].wamid;
    assert.equal((await t.hook(v, statusReport({ wamid, status: 'sent', timestamp: 1 }))).status, 200);
    [m] = await t.messages(b.body.invoice.id);
    assert.equal(m.label, 'Sent');
  } finally { await t.close(); }
});

test('WhatsApp 4: connecting asks Meta for the account\'s reports; Settings tells whether the address was confirmed, reports came, or were refused for a wrong secret', async () => {
  const t = await setup();
  try {
    t.meta.state.failSubscribe = true;
    let v = (await t.owner.put('/api/shop/whatsapp', CONNECT)).body;
    assert.equal(v.subscribedAt, null); assert.match(v.subscribeError, /couldn't ask Meta for delivery reports/);
    t.meta.state.failSubscribe = false;
    v = (await t.owner.put('/api/shop/whatsapp', { ...CONNECT, accessToken: '', appSecret: '' })).body;
    assert.ok(v.subscribedAt); assert.equal(v.subscribeError, '');
    assert.ok(t.meta.calls.some((c) => c.method === 'POST' && c.path === `/${FAKE.wabaId}/subscribed_apps` && c.token === FAKE.token));
    assert.equal(v.hookVerifiedAt, null); assert.equal(v.hookOkAt, null);
    const hookId = v.webhookUrl.split('/').pop();
    await fetch(`${t.srv.base}/api/whatsapp/hook/${hookId}?hub.mode=subscribe&hub.verify_token=${v.verifyToken}&hub.challenge=7`);
    assert.ok((await t.owner.get('/api/shop/whatsapp')).body.hookVerifiedAt, 'Meta confirmed the address');
    // A report signed with another secret: refused, and Settings says so.
    assert.equal((await t.hook(v, statusReport({ wamid: 'wamid.X', status: 'sent', timestamp: 1 }), 'b'.repeat(32))).status, 401);
    v = (await t.owner.get('/api/shop/whatsapp')).body;
    assert.ok(v.hookBadAt); assert.equal(v.hookOkAt, null);
    assert.equal((await t.hook(v, statusReport({ wamid: 'wamid.X', status: 'sent', timestamp: 1 }))).status, 200);
    v = (await t.owner.get('/api/shop/whatsapp')).body;
    assert.ok(v.hookOkAt >= v.hookBadAt, 'a good report since');
    // A wabaId is needed now, for the template and the reports.
    const r = await t.owner.put('/api/shop/whatsapp', { ...CONNECT, wabaId: '' });
    assert.equal(r.status, 400); assert.match(r.body.error.fields.wabaId, /needed for the template and the delivery reports/);
  } finally { await t.close(); }
});

test('WhatsApp 5: bills that didn\'t go are counted for the owner\'s dashboard and listed by the Bills filter; a problem Meta reports later reaches Settings', async () => {
  const t = await setup();
  try {
    const v = (await t.owner.put('/api/shop/whatsapp', CONNECT)).body;
    assert.deepEqual((await t.owner.get('/api/shop/whatsapp/problems')).body.count, 0);
    t.meta.state.next.push({ on: 'messages', error: 131042, status: 400 }); // payment
    const bad = await t.bill({ whatsapp: { send: true, phone: '9876543210' } });
    const good = await t.bill({ whatsapp: { send: true, phone: '9876543211' } });
    await t.srv.whatsapp.drain();
    let p = (await t.owner.get('/api/shop/whatsapp/problems')).body;
    assert.equal(p.count, 1); assert.match(p.lastReason, /couldn't charge/); assert.match(p.shopProblem, /couldn't charge/);
    const listed = (await t.owner.get('/api/invoices?book=ng&wa=problem')).body.invoices.map((i) => i.id);
    assert.deepEqual(listed, [bad.body.invoice.id]);
    // Sent again and accepted: no longer listed.
    assert.equal((await t.owner.post(`/api/invoices/${bad.body.invoice.id}/whatsapp`, { phone: '9876543210', requestKey: key() })).status, 202);
    await t.srv.whatsapp.drain();
    assert.deepEqual((await t.owner.get('/api/invoices?book=ng&wa=problem')).body.invoices, []);
    // Meta reports a failure later, for a reason that stops every bill: Settings and the dashboard hear of it.
    const wamid = t.meta.sends().at(-1).wamid;
    await t.srv.db.run("UPDATE whatsapp_settings SET last_error = ''");
    assert.equal((await t.hook(v, statusReport({ wamid, status: 'failed', timestamp: 9, errors: [{ code: 190, title: 'expired' }] }))).status, 200);
    assert.match((await t.owner.get('/api/shop/whatsapp')).body.lastError, /access key/);
    p = (await t.owner.get('/api/shop/whatsapp/problems')).body;
    assert.equal(p.count, 1); assert.match(p.shopProblem, /access key/);
    void good;
  } finally { await t.close(); }
});

test('WhatsApp 6: a template that isn\'t approved: the connect message says bills can\'t go yet, New bill offers no WhatsApp, and a send is refused with the reason, until Check again finds it approved', async () => {
  const t = await setup();
  try {
    t.meta.state.templates[0].status = 'PENDING';
    const v = (await t.owner.put('/api/shop/whatsapp', CONNECT)).body;
    assert.match(v.notice, /^The number is connected, but bills can't go yet\. Meta hasn't approved the bill template "bill_document" yet/);
    assert.equal(v.canSend, false);
    assert.equal((await t.owner.get('/api/me')).body.whatsapp.ready, false);
    const b = await t.bill();
    const r = await t.owner.post(`/api/invoices/${b.body.invoice.id}/whatsapp`, { phone: '9876543210', requestKey: key() });
    assert.equal(r.status, 400); assert.match(r.body.error.message, /Bills can't go on WhatsApp yet. Meta hasn't approved/);
    t.meta.state.templates[0].status = 'APPROVED';
    assert.equal((await t.owner.post('/api/shop/whatsapp/template-check')).body.canSend, true);
    assert.equal((await t.owner.get('/api/me')).body.whatsapp.ready, true);
  } finally { await t.close(); }
});

test('WhatsApp 8: new keys keep sending switched off when the owner switched it off, and say so', async () => {
  const t = await setup();
  try {
    assert.equal((await t.owner.put('/api/shop/whatsapp', CONNECT)).status, 200);
    assert.equal((await t.owner.patch('/api/shop/whatsapp', { enabled: false })).status, 200);
    const v = (await t.owner.put('/api/shop/whatsapp', { ...CONNECT, accessToken: FAKE.token, pin: '' })).body;
    assert.equal(v.enabled, false);
    assert.equal(v.notice, 'Keys saved. Sending on WhatsApp is still off: switch it on when you are ready.');
    assert.equal((await t.owner.get('/api/me')).body.whatsapp.ready, false);
  } finally { await t.close(); }
});
