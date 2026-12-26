// A made-up shop on a real server with its own temporary databases: owner, staff, products and customers.
import { GOOD_PW, NEW_PW, addCustomer, addProduct, client, key, login, openShop, startServer, withCheck } from '../../test/helpers.js';
export { GOOD_PW, NEW_PW, addCustomer, addProduct, client, key, login, openShop, startServer, withCheck };

export const DAY = 24 * 3600 * 1000;
export const GST_MP = withCheck('23AAPFS1234B1Z'); // made-up, Madhya Pradesh
export const GST_MH = withCheck('27AAPFM5678C1Z'); // made-up, Maharashtra
export const NOON = Date.UTC(2026, 11, 25, 6, 30); // 25 Dec 2026, 12:00 in India

export async function addStaff(srv, owner, username = 'ravi', role = 'staff') {
  const r = await owner.post('/api/shop/users', { username, name: `${username} name`, password: GOOD_PW, role });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  const c = await login(srv.base, username);
  await c.post('/api/me/password', { currentPassword: GOOD_PW, newPassword: NEW_PW });
  c.id = r.body.id;
  return c;
}

/** A fresh server, a GST shop in Madhya Pradesh, one staff login. */
export async function world(opts = {}) {
  const srv = await startServer({ now: NOON, ...opts.server });
  const { owner, shop, admin } = await openShop(srv, opts.shop || {});
  const w = {
    srv, owner, shop, admin,
    staff: opts.staff === false ? null : await addStaff(srv, owner),
    product: (o) => addProduct(owner, { designs: [], ...o }),
    customer: (o) => addCustomer(owner, o),
    /** Saves a bill; lines: [product, qty, extra]. */
    bill: (lines, body = {}, who = owner) => who.post('/api/invoices', {
      book: 'ng', clientKey: key(), lines: lines.map(([p, q, x = {}]) => ({ designId: p.designs[x.design || 0].id, qty: String(q), ...x })), ...body }),
    stockOf: async (p) => (await owner.get(`/api/products/${p.id}`)).body.stockMilli / 1000,
    flag: (k, on) => owner.put(`/api/shop/flags/${k}`, { on }),
    close: () => srv.close(),
  };
  return w;
}
/** Opens one world for a whole file and hands it to each case; the first case that needs it starts it. */
export function shared(opts) {
  let p; return { get: () => (p ||= world(opts)), close: async () => { if (p) await (await p).close(); } };
}
export const rs = (paise) => (paise / 100).toFixed(2);
export const msg = (r) => r.body?.error ? [r.body.error.message, ...Object.values(r.body.error.fields || {})].join(' | ') : '';
/** "2000.00 + CGST 180.00 + SGST 180.00 = 2360.00 (round off 0.00)" */
export const sums = (i) => `taxable ${rs(i.taxablePaise)}, CGST ${rs(i.cgstPaise)}, SGST ${rs(i.sgstPaise)}, IGST ${rs(i.igstPaise)}, round off ${rs(i.roundOffPaise)}, total ${rs(i.totalPaise)}`;
