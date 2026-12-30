// SQL for shops, their feature flags and the activity log.

export const FLAG_DEFAULTS = Object.freeze({
  product_listing: true, // owners can add and edit products
  non_gst_billing: true, // the Non-GST book is offered on New bill
  allow_negative_stock: false, // a sale may save when stock shows zero
  line_discounts: true, // a discount column on bill lines
  staff_can_cancel: false, // staff may cancel bills (owners always can)
  low_stock_alerts: true, // running-low products on the dashboard
  staff_see_costs: false, // staff see purchase costs in stock history (owners always do)
  final_price_billing: false, // New bill offers "Final price" (GST inside the price typed) or "GST extra"
});

/**
 * Switches only the platform administrator sets, kept in the same shop_flags table. Not in FLAG_DEFAULTS on purpose:
 * owners can set everything there, and /me sends it all.
 */
export const ADMIN_FLAGS = Object.freeze({
  warehouses: false, // the owner keeps a private record of which room or godown goods are in (never on a bill)
  credit: false, // money to receive from customers and to pay to suppliers (the shop's own record, never on a bill)
});

/**
 * Owner settings that exist only while an administrator's switch is on. Kept in shop_flags, but out of FLAG_DEFAULTS
 * so that /me is the same as before for every shop without the switch. Each with its value when never set.
 */
export const SWITCH_SETTINGS = Object.freeze({
  staff_credit: true, // staff may give credit and see To receive (credit)
});

const SHOP_FIELDS = ['name', 'address', 'city', 'state_code', 'gstin', 'pan', 'phone', 'email', 'bank_name', 'bank_account',
  'bank_ifsc', 'bank_branch', 'terms', 'declaration', 'jurisdiction', 'non_gst_mode', 'invoice_layout', 'bill_letters'];

const toShop = (r) => r && ({
  id: Number(r.id), code: r.code, name: r.name, address: r.address, city: r.city, stateCode: r.state_code, gstin: r.gstin,
  pan: r.pan, phone: r.phone, email: r.email, bankName: r.bank_name, bankAccount: r.bank_account, bankIfsc: r.bank_ifsc,
  bankBranch: r.bank_branch, terms: r.terms, declaration: r.declaration, jurisdiction: r.jurisdiction,
  nonGstMode: r.non_gst_mode, invoiceLayout: r.invoice_layout, billLetters: r.bill_letters || '', active: Number(r.active) === 1, version: Number(r.version),
  createdAt: Number(r.created_at), dbUrl: r.db_url, dbTokenEnc: r.db_token_enc, dbStatus: r.db_status, dbError: r.db_error,
  dbCheckedAt: r.db_checked_at == null ? null : Number(r.db_checked_at),
});
const camel = (s) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

export function shopsRepo(db) {
  return {
    findById: async (id) => toShop(await db.get('SELECT * FROM shops WHERE id = ?', id)),
    findByCode: async (code) => toShop(await db.get('SELECT * FROM shops WHERE code = ?', code)),
    listAll: async () => (await db.all(`SELECT s.*, (SELECT COUNT(*) FROM users u WHERE u.shop_id = s.id) AS user_count
                                          FROM shops s ORDER BY s.name`)).map((r) => ({ ...toShop(r), userCount: Number(r.user_count) })),
    /** Creates the shop, its flags and its owner in one atomic batch. Returns the shop id. */
    async createWithOwner({ code, fields, dbUrl, dbTokenEnc, owner, now }) {
      const cols = SHOP_FIELDS.filter((f) => fields[camel(f)] !== undefined);
      const res = await db.batch([
        [`INSERT INTO shops (code, ${cols.join(', ')}, db_url, db_token_enc, created_at, updated_at) VALUES (?, ${cols.map(() => '?').join(', ')}, ?, ?, ?, ?)`,
          code, ...cols.map((c) => fields[camel(c)]), dbUrl, dbTokenEnc, now, now],
        ...Object.entries(FLAG_DEFAULTS).map(([k, v]) => [
          'INSERT INTO shop_flags (shop_id, key, is_on, updated_at) VALUES ((SELECT id FROM shops WHERE code = ?), ?, ?, ?)', code, k, v ? 1 : 0, now]),
        [`INSERT INTO users (public_id, shop_id, username, name, role, password_hash, must_change_password, created_at, updated_at)
          VALUES (?, (SELECT id FROM shops WHERE code = ?), ?, ?, 'owner', ?, 1, ?, ?)`,
          owner.publicId, code, owner.username, owner.name, owner.passwordHash, now, now],
        ['SELECT id FROM shops WHERE code = ?', code],
      ]);
      return Number(res[res.length - 1].rows[0].id);
    },
    urlTaken: async (url, exceptId = 0) => Boolean(await db.get('SELECT 1 FROM shops WHERE db_url = ? AND id <> ?', url, exceptId)),
    setDatabase: (id, url, tokenEnc, now) => db.run(`UPDATE shops SET db_url = ?, db_token_enc = ?, db_status = 'new', db_error = '',
      updated_at = ? WHERE id = ?`, url, tokenEnc, now, id),
    setDbStatus: (id, status, error, now) => db.run('UPDATE shops SET db_status = ?, db_error = ?, db_checked_at = ? WHERE id = ?',
      status, String(error || '').slice(0, 300), now, id),
    allForBackup: async () => (await db.all('SELECT id, code, db_url, db_token_enc FROM shops ORDER BY id')).map((r) => ({
      id: Number(r.id), code: r.code, dbUrl: r.db_url, dbTokenEnc: r.db_token_enc })),
    /** Saves changed details if the shop is still at `version`. Returns false when someone else saved first. */
    async update(id, version, patch, now) {
      const cols = SHOP_FIELDS.filter((f) => patch[camel(f)] !== undefined);
      if (patch.active !== undefined) cols.push('active');
      const vals = cols.map((c) => (c === 'active' ? (patch.active ? 1 : 0) : patch[camel(c)]));
      const r = await db.run(`UPDATE shops SET ${cols.map((c) => `${c} = ?`).join(', ')}${cols.length ? ',' : ''} version = version + 1, updated_at = ?
                               WHERE id = ? AND version = ?`, ...vals, now, id, version);
      return r.rowsAffected === 1;
    },
    async flags(shopId) {
      const out = { ...FLAG_DEFAULTS };
      for (const r of await db.all('SELECT key, is_on FROM shop_flags WHERE shop_id = ?', shopId)) {
        if (Object.hasOwn(out, r.key)) out[r.key] = Number(r.is_on) === 1;
      }
      return out;
    },
    async features(shopId) {
      const out = { ...ADMIN_FLAGS };
      for (const r of await db.all(`SELECT key, is_on FROM shop_flags WHERE shop_id = ? AND key IN (${Object.keys(ADMIN_FLAGS).map(() => '?').join(',')})`, shopId, ...Object.keys(ADMIN_FLAGS))) {
        out[r.key] = Number(r.is_on) === 1;
      }
      return out;
    },
    async switchSettings(shopId) {
      const out = { ...SWITCH_SETTINGS };
      for (const r of await db.all(`SELECT key, is_on FROM shop_flags WHERE shop_id = ? AND key IN (${Object.keys(SWITCH_SETTINGS).map(() => '?').join(',')})`, shopId, ...Object.keys(SWITCH_SETTINGS))) {
        out[r.key] = Number(r.is_on) === 1;
      }
      return out;
    },
    /** The ids of the shops with this administrator's switch on. */
    featureOn: async (key) => new Set((await db.all('SELECT shop_id FROM shop_flags WHERE key = ? AND is_on = 1', key)).map((r) => Number(r.shop_id))),
    setFlag: (shopId, key, on, userId, now) => db.run(`INSERT INTO shop_flags (shop_id, key, is_on, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (shop_id, key) DO UPDATE SET is_on = excluded.is_on, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    shopId, key, on ? 1 : 0, now, userId),
  };
}

export function auditRepo(db) {
  return {
    /** The statement, for adding to another batch. */
    statement: ({ shopId, userId, userName = '', action, target = '', detail = {}, now }) =>
      ['INSERT INTO audit_log (shop_id, at, user_id, user_name, action, target, detail) VALUES (?, ?, ?, ?, ?, ?, ?)', shopId, now, userId, userName, action, target, JSON.stringify(detail)],
    add(entry) { const [sql, ...args] = this.statement(entry); return db.run(sql, ...args); },
    /** Newest first; `beforeAt` (milliseconds) gives the page of older entries. */
    async list(shopId, { beforeAt = null, limit = 50 } = {}) {
      const rows = await db.all(`SELECT id, at, action, target, detail, user_name FROM audit_log
        WHERE shop_id IS ? AND (? IS NULL OR at < ?) ORDER BY at DESC, id DESC LIMIT ?`,
      shopId, beforeAt, beforeAt, limit);
      return rows.map((r) => ({ id: Number(r.id), at: Number(r.at), action: r.action, target: r.target, detail: JSON.parse(r.detail), userName: r.user_name }));
    },
  };
}
