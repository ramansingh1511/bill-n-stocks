import { publicId } from '../lib/ids.js';

// SQL for customers. Each shop keeps two separate books of customers: 'gst' (with a GSTIN) and 'ng' (without).

const toCustomer = (r) => r && ({
  id: r.public_id, rowId: Number(r.id), book: r.book, name: r.name, gstin: r.gstin, stateCode: r.state_code, address: r.address,
  city: r.city, phone: r.phone, version: Number(r.version),
  billCount: r.bill_count == null ? undefined : Number(r.bill_count),
});

// A name search: % and _ typed by a person are taken literally.
const likePrefix = (s) => `${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function customersRepo(db) {
  return {
    get: async (shopId, pid) => toCustomer(await db.get('SELECT * FROM customers WHERE public_id = ? AND shop_id = ?', pid, shopId)),
    /**
     * One page of a book, by name then id, so customers who share a name are never skipped between pages. `q` matches
     * the start of any word of the name ("chouhan" finds Ramesh Chouhan), part of the phone number (4 digits or more),
     * or a GSTIN exactly. `after` is the cursor the previous page returned.
     */
    async list(shopId, book, { q = '', after = null, limit = 50 } = {}) {
      const where = ['shop_id = ?', 'book = ?']; const args = [shopId, book];
      const words = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
      if (words.length) {
        const nameMatch = words.map(() => "(name_key LIKE ? ESCAPE '\\' OR name_key LIKE ? ESCAPE '\\')").join(' AND ');
        const nameArgs = words.flatMap((w) => [likePrefix(w), `% ${likePrefix(w)}`]);
        const digits = q.replace(/\D/g, '');
        const byPhone = digits.length >= 4 && !/[a-z]/i.test(q) ? " OR REPLACE(REPLACE(phone, ' ', ''), '-', '') LIKE ?" : '';
        where.push(`((${nameMatch})${byPhone})`); args.push(...nameArgs, ...(byPhone ? [`%${digits}%`] : []));
      }
      if (after) { where.push('(name_key > ? OR (name_key = ? AND id > ?))'); args.push(after.name, after.name, after.id); }
      const rows = await db.all(`SELECT * FROM customers WHERE ${where.join(' AND ')} ORDER BY name_key, id LIMIT ?`, ...args, limit);
      let found = rows.map(toCustomer);
      if (!after && q && /^[0-9A-Za-z]{15}$/.test(q)) {
        const g = toCustomer(await db.get('SELECT * FROM customers WHERE shop_id = ? AND book = ? AND gstin = ?', shopId, book, q.toUpperCase()));
        if (g && !found.some((c) => c.id === g.id)) found = [g, ...found];
      }
      return found;
    },
    count: async (shopId) => Object.fromEntries((await db.all('SELECT book, COUNT(*) AS n FROM customers WHERE shop_id = ? GROUP BY book', shopId))
      .map((r) => [r.book, Number(r.n)])),
    gstinTaken: async (shopId, book, gstin, exceptRowId = 0) =>
      Boolean(await db.get('SELECT 1 FROM customers WHERE shop_id = ? AND book = ? AND gstin = ? AND id <> ?', shopId, book, gstin, exceptRowId)),
    /** Adds a customer; with `also` (more statements, like its request key) in the same atomic batch. */
    async create(shopId, c, now, also = []) {
      const pid = publicId();
      await db.batch([[`INSERT INTO customers (public_id, shop_id, book, name, name_key, gstin, state_code, address, city, phone, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, pid, shopId, c.book, c.name, c.name.toLowerCase(), c.gstin, c.stateCode, c.address, c.city, c.phone, now, now],
      ...also.map((f) => f(pid))]);
      return pid;
    },
    /** Saves if still at `version`; false when someone else saved first. */
    async update(shopId, rowId, version, c, now) {
      const r = await db.run(`UPDATE customers SET name = ?, name_key = ?, gstin = ?, state_code = ?, address = ?, city = ?, phone = ?,
        version = version + 1, updated_at = ? WHERE id = ? AND shop_id = ? AND version = ?`,
      c.name, c.name.toLowerCase(), c.gstin, c.stateCode, c.address, c.city, c.phone, now, rowId, shopId, version);
      return r.rowsAffected === 1;
    },
  };
}
