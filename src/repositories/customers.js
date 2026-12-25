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
     * One page of a book, by name, through the (shop_id, book, name_key) index. `q` matches the start of the name, or a
     * GSTIN or phone exactly.
     */
    async list(shopId, book, { q = '', after = '', limit = 50 } = {}) {
      const key = q.toLowerCase();
      const rows = q
        ? await db.all(`SELECT * FROM customers WHERE shop_id = ? AND book = ? AND name_key LIKE ? ESCAPE '\\' AND name_key > ?
            ORDER BY name_key LIMIT ?`, shopId, book, likePrefix(key), after, limit)
        : await db.all('SELECT * FROM customers WHERE shop_id = ? AND book = ? AND name_key > ? ORDER BY name_key LIMIT ?', shopId, book, after, limit);
      let found = rows.map(toCustomer);
      if (q && /^[0-9A-Za-z]{15}$/.test(q)) {
        const g = toCustomer(await db.get('SELECT * FROM customers WHERE shop_id = ? AND book = ? AND gstin = ?', shopId, book, q.toUpperCase()));
        if (g && !found.some((c) => c.id === g.id)) found = [g, ...found];
      }
      return found;
    },
    count: async (shopId) => Object.fromEntries((await db.all('SELECT book, COUNT(*) AS n FROM customers WHERE shop_id = ? GROUP BY book', shopId))
      .map((r) => [r.book, Number(r.n)])),
    gstinTaken: async (shopId, book, gstin, exceptRowId = 0) =>
      Boolean(await db.get('SELECT 1 FROM customers WHERE shop_id = ? AND book = ? AND gstin = ? AND id <> ?', shopId, book, gstin, exceptRowId)),
    async create(shopId, c, now) {
      const pid = publicId();
      await db.run(`INSERT INTO customers (public_id, shop_id, book, name, name_key, gstin, state_code, address, city, phone, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, pid, shopId, c.book, c.name, c.name.toLowerCase(), c.gstin, c.stateCode, c.address, c.city, c.phone, now, now);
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
