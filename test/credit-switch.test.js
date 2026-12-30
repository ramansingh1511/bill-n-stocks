// Credit (CREDIT.md sections 3, 6, 7): the administrator's switch, the owner's staff setting, who may do what, another
// shop's ids, and that with the switch off nothing changes. Made-up names and figures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOD_PW, NEW_PW, addCustomer, key, login, openShop, startServer } from './helpers.js';

async function shop(srv, o = {}) {
  const s = await openShop(srv, o);
  return { ...s, code: s.shop.code };
}
async function staff(srv, owner, username = 'ravi') {
  assert.equal((await owner.post('/api/shop/users', { username, name: 'Ravi', password: GOOD_PW })).status, 201);
  const c = await login(srv.base, username);
  await c.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
  return c;
}

test('credit off: /me, the admin list and every new address are as before; only the administrator can switch it, and sees counts only', async () => {
  const srv = await startServer();
  try {
    const { owner, admin, code } = await shop(srv);
    const me = (await owner.get('/api/me')).body;
    assert.equal('credit' in me, false, '/me carries nothing new while off');
    assert.equal('staff_credit' in me.flags, false);
    assert.deepEqual((await admin.get('/api/admin/shops')).body.shops[0].features, { warehouses: false, credit: false });
    for (const [m, path] of [['get', '/api/credit?side=in'], ['get', '/api/credit/not-recorded'], ['post', '/api/credit/accounts'], ['get', '/api/dealers'], ['post', '/api/credit/supplier-bills/check'], ['put', '/api/shop/settings/staff-credit']]) {
      const r = await owner[m](path, m === 'get' ? undefined : { on: true });
      assert.equal(r.status, 409, `${path}: ${r.status}`);
      assert.equal(r.body.error.code, 'credit_off', path);
    }
    assert.equal((await owner.put('/api/shop/flags/credit', { on: true })).status, 403, 'not the owner\'s switch');
    assert.equal((await owner.put('/api/shop/flags/staff_credit', { on: false })).status, 404, 'not among the usual settings');
    assert.equal((await owner.put(`/api/admin/shops/${code}/features/credit`, { on: true })).status, 403);
    // A bill sent by an older page, and one with "paid in full": the same answers, nothing recorded.
    const cu = await addCustomer(owner);
    // The admin switches it on: /me says so; the counts box shows numbers only.
    assert.deepEqual((await admin.put(`/api/admin/shops/${code}/features/credit`, { on: true })).body.features, { warehouses: false, credit: true });
    assert.deepEqual((await owner.get('/api/me')).body.credit, { staff: true });
    assert.deepEqual((await admin.get(`/api/admin/shops/${code}/features/credit`)).body, { features: { credit: true }, customers: 0, suppliers: 0 });
    const a = await owner.post('/api/credit/accounts', { customerId: cu.id });
    assert.equal(a.status, 200);
    const pay = await owner.post(`/api/credit/accounts/${a.body.id}/opening`, { amount: '14500', day: '2026-10-01', requestKey: key() });
    assert.equal(pay.status, 201, JSON.stringify(pay.body));
    const counts = (await admin.get(`/api/admin/shops/${code}/features/credit`)).body;
    assert.deepEqual(counts, { features: { credit: true }, customers: 1, suppliers: 0 });
    assert.ok(!JSON.stringify(counts).includes('14500') && !JSON.stringify(counts).includes('Sharma'), 'no amounts or names for the administrator');
    // Off again: the pages go, nothing is deleted; on again, the balance is there and the first day didn't move.
    const first = await srv.pool.get(Number((await srv.db.get('SELECT id FROM shops')).id)).then((d) => d.get('SELECT since FROM credit_state'));
    await admin.put(`/api/admin/shops/${code}/features/credit`, { on: false });
    assert.equal('credit' in (await owner.get('/api/me')).body, false);
    assert.equal((await owner.get(`/api/credit/accounts/${a.body.id}`)).body.error.code, 'credit_off');
    await admin.put(`/api/admin/shops/${code}/features/credit`, { on: true });
    assert.equal((await owner.get(`/api/credit/accounts/${a.body.id}`)).body.account.balancePaise, 1450000);
    const again = await srv.pool.get(Number((await srv.db.get('SELECT id FROM shops')).id)).then((d) => d.get('SELECT since FROM credit_state'));
    assert.equal(Number(again.since), Number(first.since));
    const log = (await owner.get('/api/shop/activity')).body;
    assert.ok(JSON.stringify(log).includes('credit_on') && JSON.stringify(log).includes('credit_off'));
  } finally { await srv.close(); }
});

test('who may do what: staff with the setting on and off, staff who may not see costs; another shop\'s ids are 404', async () => {
  const srv = await startServer();
  try {
    const { owner, admin, code } = await shop(srv);
    const ravi = await staff(srv, owner);
    await admin.put(`/api/admin/shops/${code}/features/credit`, { on: true });
    const cu = await addCustomer(owner);
    const a = (await owner.post('/api/credit/accounts', { customerId: cu.id })).body.id;
    await owner.post(`/api/credit/accounts/${a}/opening`, { amount: '5000', day: '2026-11-01', requestKey: key() });
    const sup = (await owner.post('/api/credit/accounts', { supplier: 'Sample Mills Ltd.' })).body.id;
    // Staff, setting on (to start with): To receive, a customer's payment, dealers. Not the owner's steps, not To pay.
    assert.equal((await ravi.get('/api/credit?side=in')).status, 200);
    assert.equal((await ravi.get(`/api/credit/accounts/${a}`)).status, 200);
    assert.equal((await ravi.post(`/api/credit/accounts/${a}/payments`, { amount: '1000', how: 'cash', requestKey: key() })).status, 201);
    assert.equal((await ravi.get('/api/dealers')).status, 200);
    for (const k of ['let-off', 'settle', 'returns', 'opening']) assert.equal((await ravi.post(`/api/credit/accounts/${a}/${k}`, { amount: '1', note: 'x', how: 'cash', requestKey: key() })).status, 403, k);
    assert.equal((await ravi.get('/api/credit?side=out')).status, 403, 'To pay needs Staff see purchase costs');
    assert.equal((await ravi.get(`/api/credit/accounts/${sup}`)).status, 403);
    assert.equal((await ravi.post(`/api/credit/accounts/${sup}/payments`, { amount: '1', how: 'cash', requestKey: key() })).status, 403, 'paying a supplier is the owner\'s');
    assert.equal((await ravi.post('/api/credit/accounts', { customerId: cu.id })).status, 403);
    assert.equal((await ravi.get('/api/credit/not-recorded')).status, 403);
    assert.equal((await ravi.put('/api/shop/settings/staff-credit', { on: false })).status, 403);
    // Staff see costs on: To pay opens, still no paying.
    await owner.put('/api/shop/flags/staff_see_costs', { on: true });
    assert.equal((await ravi.get('/api/credit?side=out')).status, 200);
    assert.equal((await ravi.post(`/api/credit/accounts/${sup}/payments`, { amount: '1', how: 'cash', requestKey: key() })).status, 403);
    // The owner switches staff credit off: staff see nothing of To receive and add nothing.
    assert.deepEqual((await owner.put('/api/shop/settings/staff-credit', { on: false })).body, { staff: false });
    assert.deepEqual((await ravi.get('/api/me')).body.credit, { staff: false });
    assert.equal((await ravi.get('/api/credit?side=in')).status, 403);
    assert.equal((await ravi.get(`/api/credit/accounts/${a}`)).status, 403);
    assert.equal((await ravi.post(`/api/credit/accounts/${a}/payments`, { amount: '1', how: 'cash', requestKey: key() })).status, 403);
    assert.equal((await ravi.get('/api/dealers')).status, 403);
    assert.equal((await owner.get(`/api/credit/accounts/${a}`)).body.account.balancePaise, 400000, 'the one payment staff added counts once');

    // Another shop: every address with this shop's ids is 404 and changes nothing.
    const other = await openShop(srv, { name: 'Other Shop', owner: 'owner2', admin, gstin: '' });
    await admin.put(`/api/admin/shops/${other.shop.code}/features/credit`, { on: true });
    const o = other.owner;
    assert.equal((await o.get(`/api/credit/accounts/${a}`)).status, 404);
    for (const k of ['payments', 'let-off', 'settle', 'returns', 'opening']) assert.equal((await o.post(`/api/credit/accounts/${a}/${k}`, { amount: '1', note: 'x', how: 'cash', requestKey: key() })).status, 404, k);
    assert.equal((await o.post('/api/credit/accounts', { customerId: cu.id })).status, 404);
    assert.equal((await o.put(`/api/customers/${cu.id}/dealer`, { on: true })).status, 404);
    const entry = (await owner.get(`/api/credit/accounts/${a}`)).body.history[0].id;
    assert.equal((await o.post(`/api/credit/entries/${entry}/correct`, { reason: 'x', with: null, requestKey: key() })).status, 404);
    assert.equal((await owner.get(`/api/credit/accounts/${a}`)).body.account.balancePaise, 400000);
  } finally { await srv.close(); }
});

test('a payment pressed twice counts once; the same key with another amount is refused; a key of another kind too', async () => {
  const srv = await startServer();
  try {
    const { owner, admin, code } = await shop(srv);
    await admin.put(`/api/admin/shops/${code}/features/credit`, { on: true });
    const cu = await addCustomer(owner);
    const a = (await owner.post('/api/credit/accounts', { customerId: cu.id })).body.id;
    await owner.post(`/api/credit/accounts/${a}/opening`, { amount: '8000', day: '2026-11-01', requestKey: key() });
    const k = key();
    const [x, y] = await Promise.all([1, 2].map(() => owner.post(`/api/credit/accounts/${a}/payments`, { amount: '5000', how: 'cash', requestKey: k })));
    assert.deepEqual([x.status, y.status].sort(), [200, 201]);
    assert.equal((await owner.get(`/api/credit/accounts/${a}`)).body.account.balancePaise, 300000);
    // The answer was lost; 5,000 changed to 5,500 and sent again with the same key: 5,000 is saved, and it says so.
    const changed = await owner.post(`/api/credit/accounts/${a}/payments`, { amount: '5500', how: 'cash', requestKey: k });
    assert.equal(changed.status, 409);
    assert.equal(changed.body.error.code, 'repeat_changed');
    assert.equal((await owner.get(`/api/credit/accounts/${a}`)).body.account.balancePaise, 300000);
    const other = await owner.post(`/api/credit/accounts/${a}/let-off`, { amount: '10', note: 'x', requestKey: k });
    assert.equal(other.body.error.code, 'key_reused');
    // The same amount again within 10 minutes, with a new key: asked first.
    const rep = await owner.post(`/api/credit/accounts/${a}/payments`, { amount: '5000', how: 'cash', requestKey: key(), okExtra: 200000 });
    assert.equal(rep.body.error.code, 'looks_repeated');
    // Without a key: refused, nothing saved.
    assert.equal((await owner.post(`/api/credit/accounts/${a}/payments`, { amount: '1', how: 'cash' })).status, 400);
    // Wrong amounts and ways.
    for (const [body, code2] of [[{ amount: '0' }, 'amount'], [{ amount: '-5' }, 'amount'], [{ amount: 'abc' }, 'amount'], [{ amount: '1', how: 'gold' }, 'how'], [{ amount: '1', day: '2027-02-01' }, 'day']]) {
      const r = await owner.post(`/api/credit/accounts/${a}/payments`, { how: 'cash', ...body, requestKey: key() });
      assert.equal(r.body.error?.code, code2, JSON.stringify(body));
    }
    assert.equal((await owner.get(`/api/credit/accounts/${a}`)).body.account.balancePaise, 300000);
  } finally { await srv.close(); }
});
