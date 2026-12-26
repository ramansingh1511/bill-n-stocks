import { badRequest, conflict, notFound } from '../lib/errors.js';
import { bodyHash, isRequestKey } from '../repositories/requestKeys.js';
import { STATE_CODES } from '../../shared/gst.js';
import { checkGstin, compactId, checkName, checkPhone, cleanText } from '../../shared/validate.js';

const publicCustomer = (c) => ({ id: c.id, book: c.book, name: c.name, gstin: c.gstin, stateCode: c.stateCode, address: c.address, city: c.city, phone: c.phone, version: c.version });

/** Customer details from a form; GST customers need a valid GSTIN, whose first two digits give the state. */
function cleanCustomer(body, book) {
  const errors = {};
  const nErr = checkName(body.name); if (nErr) errors.name = nErr;
  let gstin = null;
  let stateCode = String(body.stateCode || '');
  if (book === 'gst') {
    gstin = compactId(body.gstin);
    const gErr = checkGstin(gstin); if (gErr) errors.gstin = gErr;
    if (!gErr) stateCode = gstin.slice(0, 2);
  }
  if (!STATE_CODES[stateCode]) errors.stateCode = 'Pick the state from the list.';
  const address = cleanText(body.address ?? '', { max: 300, multiline: true });
  const city = cleanText(body.city ?? '', { max: 60 });
  const phone = String(body.phone ?? '').trim();
  const pErr = checkPhone(phone); if (pErr) errors.phone = pErr;
  if (address === null) errors.address = 'Keep the address under 300 characters.';
  if (city === null) errors.city = 'Keep the city under 60 characters.';
  if (Object.keys(errors).length) throw badRequest('Please fix the highlighted fields.', { fields: errors });
  return { book, name: cleanText(body.name, { max: 80 }), gstin, stateCode, address, city, phone };
}

export function createCustomerService({ shopRepos, clock }) {
  const bookOf = (b) => { if (!['gst', 'ng'].includes(b)) throw badRequest('Pick the GST or non-GST book.'); return b; };
  return {
    async list(user, q) {
      const { customers } = await shopRepos(user.shopId);
      const book = bookOf(q.book || 'gst');
      const search = typeof q.q === 'string' ? q.q.trim().slice(0, 60) : '';
      let after = null; // "name|rowId" of the last customer on the previous page
      if (typeof q.after === 'string' && q.after) {
        const i = q.after.lastIndexOf('|');
        const id = Number(q.after.slice(i + 1));
        if (i < 0 || !Number.isInteger(id)) throw badRequest('Reload the page and try again (list position not understood).');
        after = { name: q.after.slice(0, i).slice(0, 100), id };
      }
      const [rows, counts] = await Promise.all([customers.list(user.shopId, book, { q: search, after, limit: 51 }), after ? null : customers.count(user.shopId)]);
      const page = rows.slice(0, 50);
      const last = page[page.length - 1];
      return { customers: page.map(publicCustomer), counts, next: rows.length > 50 ? `${last.name.toLowerCase()}|${last.rowId}` : null };
    },
    async create(user, body) {
      const { customers, requestKeys } = await shopRepos(user.shopId);
      const key = isRequestKey(body.requestKey) ? body.requestKey : null;
      const firstTime = async () => {
        const hit = key && await requestKeys.find(user.shopId, key, 'customer');
        if (!hit) return null;
        if (hit.bodyHash && hit.bodyHash !== bodyHash(body)) {
          throw conflict('repeat_changed', `This customer was already saved a moment ago, before your change: ${hit.result.name || ''}. Your change was not saved. Check the customer, then press Save again to add another.`);
        }
        const c = await customers.get(user.shopId, hit.result.id);
        return c ? { ...publicCustomer(c), replayed: true } : null;
      };
      const repeat = await firstTime();
      if (repeat) return repeat;
      const c = cleanCustomer(body, bookOf(body.book));
      if (c.gstin && await customers.gstinTaken(user.shopId, c.book, c.gstin)) {
        throw conflict('gstin_taken', 'A customer with this GSTIN is already in the book.', { fields: { gstin: 'Already in the book.' } });
      }
      const now = clock.now();
      let pid;
      try {
        pid = await customers.create(user.shopId, c, now, key ? [(id) => requestKeys.statement(user.shopId, key, 'customer', { id, name: c.name }, now, bodyHash(body))] : []);
      } catch (e) {
        if (requestKeys.isClash(e)) { const first = await firstTime(); if (first) return first; }
        throw e;
      }
      return publicCustomer(await customers.get(user.shopId, pid));
    },
    async update(user, pid, body) {
      const { customers } = await shopRepos(user.shopId);
      const cur = await customers.get(user.shopId, String(pid));
      if (!cur) throw notFound('That customer does not exist.');
      if (!Number.isInteger(body.version)) throw badRequest('Reload the page and try again (version missing).');
      const c = cleanCustomer(body, cur.book);
      if (c.gstin && await customers.gstinTaken(user.shopId, cur.book, c.gstin, cur.rowId)) throw conflict('gstin_taken', 'Another customer has this GSTIN.');
      if (!(await customers.update(user.shopId, cur.rowId, body.version, c, clock.now()))) {
        throw conflict('changed', 'Someone else changed this customer a moment ago. The newest details are shown; check them and save again.',
          { current: publicCustomer(await customers.get(user.shopId, String(pid))) });
      }
      return publicCustomer(await customers.get(user.shopId, String(pid)));
    },
  };
}
