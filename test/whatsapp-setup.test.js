// The serious places of the WhatsApp setup review (27 Dec 2026), numbers 1 to 8, against the stand-in for Meta.
// No real Meta account is used and nothing is sent anywhere. All numbers are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOD_PW, NEW_PW, addCustomer, addProduct, key, login, openShop, startServer } from './helpers.js';
import { openPage } from './ui-harness.js';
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
    await t.srv.whatsapp.drain();
    let p = (await t.owner.get('/api/shop/whatsapp/problems')).body;
    assert.equal(p.count, 1); assert.match(p.lastReason, /couldn't charge/); assert.match(p.shopProblem, /couldn't charge/); assert.ok(p.shopProblemAt);
    // Check point 3: the balance is topped up and the next bill goes: the shop-wide problem clears by itself.
    const good = await t.bill({ whatsapp: { send: true, phone: '9876543211' } });
    await t.srv.whatsapp.drain();
    p = (await t.owner.get('/api/shop/whatsapp/problems')).body;
    assert.equal(p.shopProblem, ''); assert.equal(p.count, 1, 'the bill that didn\'t go still counts');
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

// ---- The check of the fixes (27 Dec 2026): points 1 to 7, and a half-made bill after a change of person ----------

test('check 1: bills go only when Meta says Approved; a template that couldn\'t be checked or has another status says why; a short outage while changing keys keeps an approved template', async () => {
  const t = await setup();
  try {
    // The template can't be checked when connecting (Meta doesn't answer that call).
    t.meta.state.next.push({ on: 'message_templates', status: 503 });
    let v = (await t.owner.put('/api/shop/whatsapp', CONNECT)).body;
    assert.equal(v.canSend, false);
    assert.match(v.notice, /^The number is connected, but bills can't go yet\. The app couldn't confirm with Meta that the bill template "bill_document" is approved: WhatsApp's service had a problem/);
    assert.equal((await t.owner.get('/api/me')).body.whatsapp.ready, false);
    // A status the app doesn't know, like an appeal: not sendable, with the status named.
    t.meta.state.templates[0].status = 'IN_APPEAL';
    v = (await t.owner.post('/api/shop/whatsapp/template-check')).body;
    assert.equal(v.canSend, false); assert.match(v.blockers[0], /as "IN_APPEAL", not Approved/);
    t.meta.state.templates[0].status = 'APPROVED';
    assert.equal((await t.owner.post('/api/shop/whatsapp/template-check')).body.canSend, true);
    // Changing keys while Meta's template lookup is down: an approved template stays approved.
    t.meta.state.next.push({ on: 'message_templates', status: 503 });
    v = (await t.owner.put('/api/shop/whatsapp', { ...CONNECT, accessToken: '', appSecret: '', pin: '' })).body;
    assert.equal(v.templateStatus, 'APPROVED'); assert.equal(v.canSend, true);
    // A wrong account ID: the reason names the ID.
    const r = await t.owner.put('/api/shop/whatsapp', { ...CONNECT, wabaId: '200000000000009', accessToken: '', pin: '' });
    assert.equal(r.status, 200); assert.equal(r.body.canSend, false);
    assert.match(r.body.blockers[0], /no WhatsApp Business Account with this ID/);
  } finally { await t.close(); }
});

test('check 7: the app checks a waiting template again by itself, and a bill refused for a paused template stops the next ones until Meta lifts the pause', async () => {
  const t = await setup();
  try {
    t.meta.state.templates[0].status = 'PENDING';
    assert.equal((await t.owner.put('/api/shop/whatsapp', CONNECT)).body.canSend, false);
    t.meta.state.templates[0].status = 'APPROVED'; // Meta approves it
    await t.srv.whatsapp.sweep();
    assert.equal((await t.owner.get('/api/shop/whatsapp')).body.canSend, false, 'not before 5 minutes');
    t.srv.clock.advance(6 * 60_000);
    await t.srv.whatsapp.sweep();
    assert.equal((await t.owner.get('/api/shop/whatsapp')).body.canSend, true, 'approved without pressing Check again');
    // Meta pauses it: the bill fails, the app looks again, and the next bill is refused with the reason.
    t.meta.state.templates[0].status = 'PAUSED';
    const b = await t.bill({ whatsapp: { send: true, phone: '9876543210' } });
    await t.srv.whatsapp.drain();
    assert.match((await t.messages(b.body.invoice.id))[0].error, /paused the template/);
    const v = (await t.owner.get('/api/shop/whatsapp')).body;
    assert.equal(v.templateStatus, 'PAUSED'); assert.equal(v.canSend, false);
    const b2 = await t.bill();
    const r = await t.owner.post(`/api/invoices/${b2.body.invoice.id}/whatsapp`, { phone: '9876543210', requestKey: key() });
    assert.equal(r.status, 400); assert.match(r.body.error.message, /paused the bill template/);
  } finally { await t.close(); }
});

test('check 2: a bill ticked for WhatsApp while the setup waits for the owner is saved, kept as not sent, and counted; New bill tells staff why', async () => {
  const t = await setup();
  let page;
  try {
    t.meta.state.templates[0].status = 'PENDING';
    assert.equal((await t.owner.put('/api/shop/whatsapp', CONNECT)).status, 200);
    const b = await t.bill({ whatsapp: { send: true, phone: '9876543210' } });
    assert.equal(b.status, 201);
    assert.match(b.body.whatsapp.error, /Bills can't go on WhatsApp yet/);
    const [m] = await t.messages(b.body.invoice.id);
    assert.equal(m.status, 'failed'); assert.match(m.error, /Bills can't go on WhatsApp yet/);
    assert.equal((await t.owner.get('/api/shop/whatsapp/problems')).body.count, 1);
    page = await openPage(t.srv.base);
    await page.waitText('Sign in');
    await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
    await page.waitText('Today');
    await page.waitText('WhatsApp: 1 bill in the last 30 days didn\'t go.');
    await page.go('#new?book=ng');
    await page.waitText('Bills aren\'t sent on WhatsApp right now: it is waiting for the shop owner.');
    assert.ok(!page.text().includes('Send on WhatsApp'));
    await page.go(`#bill/${b.body.invoice.id}`);
    await page.waitText('Bills aren\'t sent on WhatsApp right now: it is waiting for the shop owner (see Settings > WhatsApp).');
  } finally { page?.close(); await t.close(); }
});

test('check 4 and 5: "See those bills" lists both lists from any date; cancelled bills and bills marked done drop out', async () => {
  const t = await setup();
  try {
    assert.equal((await t.owner.put('/api/shop/whatsapp', CONNECT)).status, 200);
    const c = await addCustomer(t.owner);
    const fail = () => t.meta.state.next.push({ on: 'messages', error: 131026, status: 400 }); // not on WhatsApp
    fail(); const ng = await t.bill({ whatsapp: { send: true, phone: '9876543210' } }); await t.srv.whatsapp.drain();
    fail(); const gst = await t.bill({ book: 'gst', customerId: c.id, whatsapp: { send: true, phone: '9876543211' } }); await t.srv.whatsapp.drain();
    fail(); const gone = await t.bill({ whatsapp: { send: true, phone: '9876543212' } }); await t.srv.whatsapp.drain();
    fail(); const done = await t.bill({ whatsapp: { send: true, phone: '9876543213' } }); await t.srv.whatsapp.drain();
    assert.equal(gst.status, 201, JSON.stringify(gst.body));
    const lr = await t.owner.get('/api/invoices?book=gst&wa=problem'); assert.equal(lr.status, 200, JSON.stringify(lr.body));
    let ids = lr.body.invoices.map((i) => i.id);
    assert.deepEqual(new Set(ids), new Set([ng, gst, gone, done].map((x) => x.body.invoice.id)), 'both lists');
    assert.equal((await t.owner.post(`/api/invoices/${gone.body.invoice.id}/cancel`, { reason: 'Wrong bill' })).status, 200);
    assert.equal((await t.owner.post(`/api/invoices/${done.body.invoice.id}/whatsapp/dismiss`, {})).status, 200);
    assert.equal((await t.messages(done.body.invoice.id))[0].dismissed, true);
    ids = (await t.owner.get('/api/invoices?book=ng&wa=problem')).body.invoices.map((i) => i.id);
    assert.deepEqual(new Set(ids), new Set([ng, gst].map((x) => x.body.invoice.id)));
    assert.equal((await t.owner.get('/api/shop/whatsapp/problems')).body.count, 2);
  } finally { await t.close(); }
});

test('check 6: a new number, account or app secret starts the report marks afresh, so "working" never comes from the old setup', async () => {
  const t = await setup();
  try {
    let v = (await t.owner.put('/api/shop/whatsapp', CONNECT)).body;
    await fetch(`${t.srv.base}/api/whatsapp/hook/${v.webhookUrl.split('/').pop()}?hub.mode=subscribe&hub.verify_token=${v.verifyToken}&hub.challenge=7`);
    assert.equal((await t.hook(v, statusReport({ wamid: 'wamid.X', status: 'sent', timestamp: 1 }))).status, 200);
    v = (await t.owner.get('/api/shop/whatsapp')).body;
    assert.ok(v.hookOkAt && v.hookVerifiedAt);
    v = (await t.owner.put('/api/shop/whatsapp', { ...CONNECT, accessToken: '', appSecret: '', pin: '' })).body;
    assert.ok(v.hookOkAt, 'the same setup keeps its marks');
    v = (await t.owner.put('/api/shop/whatsapp', { ...CONNECT, accessToken: '', appSecret: 'c'.repeat(32), pin: '' })).body;
    assert.equal(v.hookOkAt, null); assert.equal(v.hookVerifiedAt, null); assert.equal(v.hookBadAt, null);
  } finally { await t.close(); }
});

test('security: a half-made bill is cleared on Sign out and when another person signs in from another tab; a bill started by one person is not saved under another', async () => {
  const t = await setup();
  let page;
  try {
    assert.equal((await t.owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW })).status, 201);
    const ravi = await login(t.srv.base, 'ravi');
    assert.equal((await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW })).status, 200);
    const me = (await t.owner.get('/api/me')).body.user.id;
    const r = await ravi.post('/api/invoices', { book: 'ng', clientKey: key(), startedBy: me, lines: [] });
    assert.equal(r.status, 409); assert.equal(r.body.error.code, 'user_changed');

    page = await openPage(t.srv.base);
    const signIn = async (u) => { await page.waitText('Sign in'); await page.fill('Username', u); await page.fill('Password', NEW_PW); await page.click('Sign in'); };
    const drafts = () => Object.keys(page.w.sessionStorage).filter((k) => k.startsWith('new-bill-'));
    await signIn('owner1'); await page.waitText('Today');
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Plain Item');
    await page.fill('Buyer name', 'Asha Verma');
    await page.waitFor(() => drafts().length === 1, 'the bill is kept in the tab');
    await page.click('Sign out'); await page.answer('Sign out');
    await page.waitText('Sign in');
    assert.deepEqual(drafts(), [], 'gone after Sign out');

    await signIn('owner1'); await page.waitText('Today');
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Plain Item');
    await page.waitFor(() => drafts().length === 1, 'kept again');
    // Ravi signs in from another tab of the same browser: same cookie jar, then this tab looks again.
    const res = await globalThis.fetch(`${t.srv.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'ravi', password: NEW_PW }) });
    assert.equal(res.status, 200);
    page.doc.dispatchEvent(new page.w.Event('visibilitychange'));
    await page.waitFor(() => page.text().includes('Ravi'), 'the page is now Ravi\'s');
    assert.deepEqual(drafts(), [], 'the owner\'s half-made bill is gone');
    assert.ok(!page.text().includes('Asha Verma'));
  } finally { page?.close(); await t.close(); }
});

// ---- Second check of the fixes (27 Dec 2026): A, B, T1 to T4, and the gaps beside points 2 and 6 ---------------------

const ownerPage = async (srv) => {
  const page = await openPage(srv.base);
  await page.waitText('Sign in');
  await page.fill('Username', 'owner1'); await page.fill('Password', NEW_PW); await page.click('Sign in');
  await page.waitText('Today');
  return page;
};
const failingFetch = (page, re) => {
  const real = globalThis.fetch; let on = false;
  const f = async (url, opts) => { if (on && re.test(String(url))) throw new TypeError('fetch failed'); return real(url, opts); };
  globalThis.fetch = f; page.w.fetch = f;
  return { on: () => { on = true; }, off: () => { on = false; } };
};

test('second check A: a failed background refresh of Settings > WhatsApp keeps the typed keys and PIN; a failed first load still shows the error', async () => {
  const t = await setup();
  let page;
  try {
    page = await ownerPage(t.srv);
    const net = failingFetch(page, /api\/shop\/whatsapp$/);
    await page.go('#settings');
    await page.waitText('Before you start');
    await page.fill('Phone number ID', FAKE.phoneNumberId);
    await page.fill('6-digit PIN', '123456');
    net.on();
    page.doc.dispatchEvent(new page.w.Event('visibilitychange')); // back from Meta's site: the page reads again, and fails
    await page.waitText("Couldn't refresh this page just now");
    assert.equal(page.value('Phone number ID'), FAKE.phoneNumberId, 'what was typed stays');
    assert.equal(page.value('6-digit PIN'), '123456');
    assert.ok(page.text().includes('Before you start'), 'the form stays');
    // Unchanged: when nothing has loaded yet, the error is the whole box.
    await page.go('#dashboard'); await page.waitText('Today');
    await page.go('#settings');
    await page.waitFor(() => page.text().includes('WhatsApp') && page.doc.querySelector('.wa-settings') === null && page.text().includes('No connection'), 'the error box');
    net.off();
  } finally { page?.close(); await t.close(); }
});

test('second check B: Sign out says a half-made bill will be deleted, and to check Bills when its Save got no answer; without one, the question is as before; the sign-in-again box says whose work it is', async () => {
  const t = await setup();
  let page;
  try {
    page = await ownerPage(t.srv);
    await page.click('Sign out');
    await page.waitFor(() => page.dialogText().includes('You will need your username and password to sign in again on this device.'), 'the usual question');
    assert.ok(!page.dialogText().includes('half-made bill'));
    await page.answer('Cancel');
    await page.go('#new?book=ng');
    await page.select('Line 1 product', 'Plain Item');
    await page.sleep(50);
    await page.click('Sign out');
    await page.waitFor(() => page.dialogText().includes('Your half-made bill will be deleted.'), 'says the bill goes');
    assert.ok(!page.dialogText().includes('may already be saved'));
    await page.answer('Cancel');
    // The Save gets no answer (it went through): the question says to check Bills first.
    const real = globalThis.fetch; let done = false;
    const drop = async (url, opts) => { if (!done && String(url).includes('api/invoices') && opts?.method === 'POST') { done = true; await real(url, opts); throw new TypeError('fetch failed'); } return real(url, opts); };
    globalThis.fetch = drop; page.w.fetch = drop;
    await page.click('Save bill');
    await page.waitText('The bill may already be saved.');
    await page.click('Sign out');
    await page.waitFor(() => page.dialogText().includes('may already be saved: check Bills before typing it again'), 'check Bills first');
    await page.answer('Cancel');
    // Signed out by the server with the bill open: the box names whose work it is.
    await t.srv.db.run('DELETE FROM sessions');
    page.doc.dispatchEvent(new page.w.Event('visibilitychange'));
    await page.waitText('Sign in again to keep your work');
    await page.waitText('What owner1 name typed is still here');
    await page.waitText("If someone else signs in, it is deleted, with any half-made bill of owner1 name's.");
  } finally { page?.close(); await t.close(); }
});

test('second check T1: a search with no match among bills whose WhatsApp didn\'t go says so, not that every bill went through', async () => {
  const t = await setup();
  let page;
  try {
    assert.equal((await t.owner.put('/api/shop/whatsapp', CONNECT)).status, 200);
    page = await ownerPage(t.srv);
    await page.go('#bills?wa=problem');
    await page.waitText("No bill has a WhatsApp send that didn't go.");
    await page.fill('Search', 'zzz');
    await page.waitText('No bill whose WhatsApp send didn\'t go matches "zzz".');
    assert.ok(!page.text().includes('Every bill sent on WhatsApp went through'));
  } finally { page?.close(); await t.close(); }
});

test('second check T2: a late report about a bill sent before a problem began doesn\'t clear it; a bill sent after it does', async () => {
  const t = await setup();
  try {
    const v = (await t.owner.put('/api/shop/whatsapp', CONNECT)).body;
    await t.bill({ whatsapp: { send: true, phone: '9876543210' } }); await t.srv.whatsapp.drain();
    const oldWamid = t.meta.sends().at(-1).wamid;
    t.srv.clock.advance(60_000);
    t.meta.state.next.push({ on: 'messages', error: 131042, status: 400 }); // the balance runs out
    await t.bill({ whatsapp: { send: true, phone: '9876543211' } }); await t.srv.whatsapp.drain();
    assert.match((await t.owner.get('/api/shop/whatsapp')).body.lastError, /couldn't charge/);
    t.srv.clock.advance(60_000);
    assert.equal((await t.hook(v, statusReport({ wamid: oldWamid, status: 'delivered', timestamp: 5 }))).status, 200);
    assert.match((await t.owner.get('/api/shop/whatsapp')).body.lastError, /couldn't charge/, 'still there after the late report');
    await t.bill({ whatsapp: { send: true, phone: '9876543212' } }); await t.srv.whatsapp.drain();
    assert.equal((await t.owner.get('/api/shop/whatsapp')).body.lastError, '', 'a new bill that went clears it');
  } finally { await t.close(); }
});

test('second check T3: a template answer about an older setup or an older check never overwrites a newer one', async () => {
  const t = await setup();
  try {
    assert.equal((await t.owner.put('/api/shop/whatsapp', CONNECT)).status, 200);
    const { whatsappSettingsRepo } = await import('../src/repositories/whatsapp.js');
    const repo = whatsappSettingsRepo(t.srv.db);
    const sid = Number((await t.srv.db.get('SELECT shop_id FROM whatsapp_settings')).shop_id);
    const now = t.srv.clock.now();
    const asked = { name: 'bill_document', lang: 'en', wabaId: FAKE.wabaId, startedAt: now };
    await repo.setTemplateStatus(sid, 'PAUSED', now, '', { ...asked, name: 'old_template' });
    assert.equal((await repo.get(sid)).templateStatus, 'APPROVED', 'another template: dropped');
    await repo.setTemplateStatus(sid, 'PAUSED', now, '', { ...asked, wabaId: '200000000000009' });
    assert.equal((await repo.get(sid)).templateStatus, 'APPROVED', 'another account: dropped');
    await repo.setTemplateStatus(sid, 'PAUSED', now, '', { ...asked, startedAt: now - 60_000 });
    assert.equal((await repo.get(sid)).templateStatus, 'APPROVED', 'started before the keys were saved: dropped');
    await repo.setTemplateStatus(sid, 'PAUSED', now + 1, '', asked);
    assert.equal((await repo.get(sid)).templateStatus, 'PAUSED', 'an answer about the present setup is taken');
  } finally { await t.close(); }
});

test('second check T4: a Save by one person that went through without an answer is answered with that bill, even after someone else signed in; who started it is not part of the comparison', async () => {
  const t = await setup();
  try {
    assert.equal((await t.owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW })).status, 201);
    const ravi = await login(t.srv.base, 'ravi');
    assert.equal((await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW })).status, 200);
    const me = (await t.owner.get('/api/me')).body.user.id;
    const body = { book: 'ng', clientKey: key(), startedBy: me, lines: [{ designId: (await t.owner.get('/api/products')).body.products[0].designs[0].id, qty: '1' }] };
    const first = await t.owner.post('/api/invoices', body);
    assert.equal(first.status, 201);
    const again = await ravi.post('/api/invoices', body);
    assert.equal(again.status, 200, JSON.stringify(again.body)); assert.equal(again.body.invoice.id, first.body.invoice.id); assert.equal(again.body.replayed, true);
    const fresh = await ravi.post('/api/invoices', { ...body, clientKey: key() });
    assert.equal(fresh.status, 409); assert.equal(fresh.body.error.code, 'user_changed');
    // Unchanged otherwise: a bill saved before this change (no "started by") still matches its retry.
    const plain = { ...body, clientKey: key() }; delete plain.startedBy;
    assert.equal((await t.owner.post('/api/invoices', plain)).status, 201);
    assert.equal((await t.owner.post('/api/invoices', { ...plain, startedBy: me })).status, 200);
  } finally { await t.close(); }
});

test('gaps beside points 2 and 6: a ticked bill after WhatsApp was disconnected is kept as not sent; a report about another number doesn\'t show the reports working; staff can\'t mark a bill done', async () => {
  const t = await setup();
  try {
    const v = (await t.owner.put('/api/shop/whatsapp', CONNECT)).body;
    assert.equal((await t.hook(v, statusReport({ phoneNumberId: FAKE.otherPhoneNumberId, wamid: 'wamid.Z', status: 'sent', timestamp: 1 }))).status, 200);
    assert.equal((await t.owner.get('/api/shop/whatsapp')).body.hookOkAt, null, 'not this number');
    assert.equal((await t.hook(v, statusReport({ wamid: 'wamid.Z', status: 'sent', timestamp: 1 }))).status, 200);
    assert.ok((await t.owner.get('/api/shop/whatsapp')).body.hookOkAt, 'this number');

    assert.equal((await t.owner.post('/api/shop/users', { username: 'ravi', name: 'Ravi', password: GOOD_PW })).status, 201);
    const ravi = await login(t.srv.base, 'ravi');
    assert.equal((await ravi.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW })).status, 200);
    t.meta.state.next.push({ on: 'messages', error: 131026, status: 400 });
    const failed = await t.bill({ whatsapp: { send: true, phone: '9876543210' } }); await t.srv.whatsapp.drain();
    assert.equal((await ravi.post(`/api/invoices/${failed.body.invoice.id}/whatsapp/dismiss`, {})).status, 403);

    assert.equal((await t.owner.post('/api/shop/whatsapp/disconnect')).status, 200);
    const b = await t.bill({ whatsapp: { send: true, phone: '9876543211' } });
    assert.equal(b.status, 201); assert.match(b.body.whatsapp.error, /not connected/);
    const [m] = await t.messages(b.body.invoice.id);
    assert.equal(m.status, 'failed'); assert.match(m.error, /not connected/);
  } finally { await t.close(); }
});
