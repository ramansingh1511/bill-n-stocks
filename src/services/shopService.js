import { STATE_CODES } from '../../shared/gst.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { publicId, shopCode } from '../lib/ids.js';
import { checkShopDbUrl } from '../db/shopPool.js';
import { ADMIN_FLAGS, FLAG_DEFAULTS, SWITCH_SETTINGS } from '../repositories/shops.js';
import * as CR from '../repositories/credit.js';
import { amountsText, placeCounts } from './placesService.js';
import {
  checkGstin, checkIfsc, compactId, checkName, checkPan, checkPassword, checkPhone, checkStateCode, checkUsername, cleanText, normalizeUsername,
} from '../../shared/validate.js';

// Details the platform admin sets when opening a shop. The owner can change the rest (address, phone, bank, terms).
const LEGAL_FIELDS = ['name', 'gstin', 'stateCode', 'pan'];
const OWNER_FIELDS = ['address', 'city', 'phone', 'email', 'bankName', 'bankAccount', 'bankIfsc', 'bankBranch', 'terms',
  'declaration', 'jurisdiction', 'nonGstMode', 'invoiceLayout'];

/** Checks and cleans shop details; throws 400 naming each bad field. */
function cleanShopFields(body, allowed) {
  const out = {}; const errors = {};
  const text = (k, max = 200, multiline = false) => {
    if (body[k] === undefined) return;
    const v = cleanText(body[k], { max, multiline });
    if (v === null) errors[k] = `Keep this under ${max} characters.`; else out[k] = v;
  };
  for (const k of allowed) {
    if (body[k] === undefined) continue;
    if (k === 'name') { const e = checkName(body.name); if (e) errors.name = e; else out.name = cleanText(body.name, { max: 80 }); continue; }
    if (k === 'gstin') {
      const g = compactId(body.gstin);
      if (!g) { out.gstin = null; continue; }
      const e = checkGstin(g); if (e) errors.gstin = e; else out.gstin = g;
      continue;
    }
    if (k === 'stateCode') { const e = checkStateCode(body.stateCode); if (e) errors.stateCode = e; else out.stateCode = body.stateCode; continue; }
    if (k === 'pan') { const v = compactId(body.pan); const e = checkPan(v); if (e) errors.pan = e; else out.pan = v; continue; }
    if (k === 'phone') { const v = String(body.phone ?? '').trim(); const e = checkPhone(v); if (e) errors.phone = e; else out.phone = v; continue; }
    if (k === 'bankIfsc') { const v = compactId(body.bankIfsc); const e = checkIfsc(v); if (e) errors.bankIfsc = e; else out.bankIfsc = v; continue; }
    if (k === 'nonGstMode') { if (!['bill_of_supply', 'tax_invoice'].includes(body.nonGstMode)) errors.nonGstMode = 'Pick how bills without GST are made.'; else out.nonGstMode = body.nonGstMode; continue; }
    if (k === 'invoiceLayout') { if (!['standard', 'compact'].includes(body.invoiceLayout)) errors.invoiceLayout = 'Pick a bill layout.'; else out.invoiceLayout = body.invoiceLayout; continue; }
    if (k === 'email') {
      const v = String(body.email ?? '').trim();
      if (v && (v.length > 120 || !/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[A-Za-z]{2,}$/.test(v))) errors.email = 'Enter an email address like shop@example.com, or leave it empty.';
      else out.email = v;
      continue;
    }
    if (['address', 'terms', 'declaration'].includes(k)) text(k, 500, true); else text(k);
  }
  if (out.gstin && out.stateCode && out.gstin.slice(0, 2) !== out.stateCode) errors.stateCode = `The GSTIN is registered in ${STATE_CODES[out.gstin.slice(0, 2)]} (code ${out.gstin.slice(0, 2)}). Pick that state, or check the GSTIN.`;
  if (Object.keys(errors).length) throw badRequest('Please fix the highlighted fields.', { fields: errors });
  return out;
}

export const publicShop = (s) => ({
  code: s.code, name: s.name, address: s.address, city: s.city, stateCode: s.stateCode, gstin: s.gstin, pan: s.pan, phone: s.phone,
  email: s.email, bankName: s.bankName, bankAccount: s.bankAccount, bankIfsc: s.bankIfsc, bankBranch: s.bankBranch, terms: s.terms,
  declaration: s.declaration, jurisdiction: s.jurisdiction, nonGstMode: s.nonGstMode, invoiceLayout: s.invoiceLayout, active: s.active,
  version: s.version,
});
/** For the platform admin: where the shop's database is and whether it works. The token is never sent back. */
const adminShop = (s) => ({ ...publicShop(s), database: { url: s.dbUrl, status: s.dbStatus, error: s.dbError, checkedAt: s.dbCheckedAt, hasToken: Boolean(s.dbTokenEnc) } });
const publicStaff = (u) => ({ id: u.publicId, username: u.username, name: u.name, role: u.role, active: u.active, mustChangePassword: u.mustChangePassword });

export function createShopService({ shops, users, sessions, audit, auth, clock, cache, pool, box, config, shopRepos, clearLoginPause }) {
  async function newUserFields(body, role) {
    const username = normalizeUsername(body.username);
    const errors = {};
    const uErr = checkUsername(username); if (uErr) errors.username = uErr;
    const nErr = checkName(body.name); if (nErr) errors.name = nErr;
    const pErr = checkPassword(body.password, { username, name: body.name }); if (pErr) errors.password = pErr;
    if (Object.keys(errors).length) throw badRequest('Please fix the highlighted fields.', { fields: errors });
    if (await users.findByUsername(username)) throw conflict('username_taken', 'That username is taken. Pick another.', { fields: { username: 'That username is taken.' } });
    return { username, name: cleanText(body.name, { max: 80 }), role, passwordHash: await auth.hashPassword(body.password) };
  }

  /** Checks a database address and token typed by the admin: a Turso address only, reachable, tables brought up to date. */
  async function checkDatabase(db, exceptShopId = 0) {
    const url = String(db?.url || '').trim();
    const token = String(db?.token || '').trim();
    const uErr = checkShopDbUrl(url, { allowLocal: config.allowLocalShopDb });
    if (uErr) throw badRequest(uErr, { fields: { dbUrl: uErr } });
    if (!token && !url.startsWith('file:')) throw badRequest('Paste the database token from Turso.', { fields: { dbToken: 'Paste the token.' } });
    if (token.length > 2000 || /\s/.test(token)) throw badRequest('That does not look like a Turso token.', { fields: { dbToken: 'Check the token.' } });
    if (await shops.urlTaken(url, exceptShopId)) throw conflict('db_taken', 'Another shop already uses this database. Each shop needs its own.', { fields: { dbUrl: 'Already used by another shop.' } });
    const problem = await pool.check(url, token, exceptShopId);
    if (problem) throw badRequest(problem, { fields: { dbToken: problem } });
    return { url, tokenEnc: token ? box.seal(token) : '' };
  }

  return {
    // ---- platform admin -----------------------------------------------------------------------------------------
    async listShops() {
      const [all, warehouses, credit] = await Promise.all([shops.listAll(), shops.featureOn('warehouses'), shops.featureOn('credit')]);
      return all.map((s) => ({ ...adminShop(s), userCount: s.userCount, features: { warehouses: warehouses.has(s.id), credit: credit.has(s.id) } }));
    },

    /** What is in each warehouse of a shop, for the box before switching warehouses off. */
    async warehousesWhere(code) {
      const shop = await shops.findByCode(String(code));
      if (!shop) throw notFound('That shop does not exist.');
      const features = await shops.features(shop.id);
      const { places } = await shopRepos(shop.id);
      const snap = await places.snapshot(shop.id);
      const open = placeCounts(snap);
      const units = new Map(snap.variants.map((v) => [v.rowId, v.unit]));
      return {
        features: { warehouses: features.warehouses },
        places: open.map((p) => {
          const m = new Map();
          for (const [vid, n] of p.counts) m.set(units.get(vid), (m.get(units.get(vid)) || 0) + n);
          const amounts = [...m].filter(([, q]) => q).map(([unit, qtyMilli]) => ({ unit, qtyMilli }));
          return { name: p.name, isFirst: p.isFirst, amounts, words: amountsText(amounts) };
        }),
      };
    },

    /**
     * The administrator's switch for warehouses. On: the shop's database first ("Main shop", places the switch had
     * closed open again, empty), then the switch. Off: everything counted back into the first place, then the switch;
     * the total never changes. Each runs once more after the switch is saved, in case another copy of the server opened
     * the database in between. A shop whose database is down changes nothing.
     */
    async setWarehouses(admin, code, on) {
      if (typeof on !== 'boolean') throw badRequest('Send on as true or false.');
      const shop = await shops.findByCode(String(code));
      if (!shop) throw notFound('That shop does not exist.');
      const { places } = await shopRepos(shop.id);
      let moved = [];
      const now = clock.now();
      const step = async () => (on ? places.switchOn(shop.id, clock.now()) : places.switchOff(shop.id, { userId: admin.id, userName: admin.name, now: clock.now() }));
      if (!on) moved = (await this.warehousesWhere(code)).places.filter((p) => !p.isFirst && p.amounts.length).map(({ name, amounts }) => ({ name, amounts }));
      await step();
      await shops.setFlag(shop.id, 'warehouses', on, admin.id, now);
      await audit.add({ shopId: shop.id, userId: admin.id, userName: admin.name, action: on ? 'warehouses_on' : 'warehouses_off', target: '', detail: {}, now });
      cache.forget(shop.id);
      await step().catch(() => {}); // the next opening of the database puts it right if this fails
      return { features: await shops.features(shop.id), moved };
    },

    /**
     * For the box before switching credit off: only how many customers and suppliers have a balance. The administrator
     * isn't the shop, so never amounts or names.
     */
    async creditCounts(code) {
      const shop = await shops.findByCode(String(code));
      if (!shop) throw notFound('That shop does not exist.');
      const { db } = await shopRepos(shop.id);
      const r = await db.get("SELECT COALESCE(SUM(side = 'in'), 0) AS customers, COALESCE(SUM(side = 'out'), 0) AS suppliers FROM accounts WHERE shop_id = ? AND balance_paise <> 0", shop.id);
      return { features: { credit: (await shops.features(shop.id)).credit }, customers: Number(r.customers), suppliers: Number(r.suppliers) };
    },

    /**
     * The administrator's switch for credit. On: the day from which bills should have their money recorded is kept in
     * the shop's database first (once: switching off and on again doesn't move it), then the switch, then that day once
     * more in case another copy of the server opened the database in between. Off: the pages go, nothing is deleted.
     */
    async setCredit(admin, code, on) {
      if (typeof on !== 'boolean') throw badRequest('Send on as true or false.');
      const shop = await shops.findByCode(String(code));
      if (!shop) throw notFound('That shop does not exist.');
      const { db } = await shopRepos(shop.id);
      const now = clock.now();
      const first = () => db.batch([CR.firstOn({ shopId: shop.id, now: clock.now() })]);
      if (on) await first();
      await shops.setFlag(shop.id, 'credit', on, admin.id, now);
      await audit.add({ shopId: shop.id, userId: admin.id, userName: admin.name, action: on ? 'credit_on' : 'credit_off', target: '', detail: {}, now });
      cache.forget(shop.id);
      if (on) await first().catch(() => {});
      return { features: await shops.features(shop.id) };
    },

    /** The owner's own setting while credit is on: whether staff may give credit and see To receive. */
    async setStaffCredit(user, on) {
      if (typeof on !== 'boolean') throw badRequest('Send on as true or false.');
      const { features } = await cache.get(user.shopId);
      if (!features?.credit) throw conflict('credit_off', 'Credit is switched off for this shop.');
      const now = clock.now();
      await shops.setFlag(user.shopId, 'staff_credit', on, user.id, now);
      await audit.add({ shopId: user.shopId, userId: user.id, userName: user.name, action: 'flag_changed', target: 'staff_credit', detail: { on }, now });
      cache.forget(user.shopId);
      return { staff: (await shops.switchSettings(user.shopId)).staff_credit };
    },

    /** Opens a shop with its legal details and its owner, who must pick a new password at first login. */
    async createShop(admin, body) {
      const fields = cleanShopFields(body.shop || {}, [...LEGAL_FIELDS, ...OWNER_FIELDS]);
      if (!fields.name) throw badRequest('Please fix the highlighted fields.', { fields: { name: 'Enter the shop name.' } });
      if (!fields.stateCode) {
        if (fields.gstin) fields.stateCode = fields.gstin.slice(0, 2);
        else throw badRequest('Please fix the highlighted fields.', { fields: { stateCode: 'Pick the state the shop is in.' } });
      }

      let owner;
      try { owner = await newUserFields(body.owner || {}, 'owner'); } catch (e) {
        // The owner's fields have their own names on the form, apart from the shop's name.
        const map = { name: 'ownerName', username: 'ownerUsername', password: 'ownerPassword' };
        if (e.extra?.fields) e.extra.fields = Object.fromEntries(Object.entries(e.extra.fields).map(([k, v]) => [map[k] || k, v]));
        throw e;
      }
      const database = await checkDatabase(body.database);
      const now = clock.now();
      let code;
      for (let i = 0; i < 5 && !code; i++) { const c = shopCode(); if (!(await shops.findByCode(c))) code = c; }
      fields.nonGstMode = 'tax_invoice'; // bills to buyers without a GSTIN carry GST (no effect while the shop has no GSTIN)
      const id = await shops.createWithOwner({ code, fields, dbUrl: database.url, dbTokenEnc: database.tokenEnc, owner: { ...owner, publicId: publicId() }, now });
      await audit.add({ shopId: id, userId: admin.id, userName: admin.name, action: 'shop_created', target: code, detail: { name: fields.name }, now });
      await pool.get(id).catch(() => {}); // sets the shop up in its database; a failure shows on the admin page
      return adminShop(await shops.findById(id));
    },

    async updateShopAsAdmin(admin, code, body) {
      const shop = await shops.findByCode(String(code));
      if (!shop) throw notFound('That shop does not exist.');
      const patch = cleanShopFields(body, [...LEGAL_FIELDS, ...OWNER_FIELDS]);
      if (body.active !== undefined) {
        if (typeof body.active !== 'boolean') throw badRequest('Active must be true or false.');
        patch.active = body.active;
      }
      return this.saveShop(admin, shop, body.version, patch);
    },

    async saveShop(user, shop, version, patch) {
      if (!Number.isInteger(version)) throw badRequest('Reload the page and try again (version missing).');
      const now = clock.now();
      if (!(await shops.update(shop.id, version, patch, now))) {
        throw conflict('changed', 'Someone else saved these details a moment ago. The newest values are shown; check them and save again.',
          { current: publicShop(await shops.findById(shop.id)) });
      }
      if (patch.active === false) await sessions.removeAllForShop(shop.id); // a closed shop is signed out at once
      await audit.add({ shopId: shop.id, userId: user.id, userName: user.name, action: 'shop_updated', target: shop.code, detail: { fields: Object.keys(patch) }, now });
      cache.forget(shop.id);
      return publicShop(await shops.findById(shop.id));
    },

    /** Replaces a shop's database address or token (a new token after the old one expired, for example). */
    async setDatabase(admin, code, body) {
      const shop = await shops.findByCode(String(code));
      if (!shop) throw notFound('That shop does not exist.');
      const database = await checkDatabase(body, shop.id);
      const now = clock.now();
      await shops.setDatabase(shop.id, database.url, database.tokenEnc, now);
      await audit.add({ shopId: shop.id, userId: admin.id, userName: admin.name, action: 'shop_database_changed', target: shop.code, now });
      pool.forget(shop.id);
      await pool.get(shop.id).catch(() => {});
      return adminShop(await shops.findById(shop.id));
    },

    /** Tries the shop's database again now (after Turso unblocked it, for example). */
    async retryDatabase(admin, code) {
      const shop = await shops.findByCode(String(code));
      if (!shop) throw notFound('That shop does not exist.');
      pool.forget(shop.id);
      await pool.get(shop.id).catch(() => {});
      return adminShop(await shops.findById(shop.id));
    },

    async adminResetOwner(admin, code, body) {
      const shop = await shops.findByCode(String(code));
      if (!shop) throw notFound('That shop does not exist.');
      const owner = (await users.listForShop(shop.id)).find((u) => u.role === 'owner' && (!body.userId || u.publicId === body.userId));
      if (!owner) throw notFound('That shop has no owner account.');
      return this.resetPassword(admin, shop.id, owner, body.password);
    },

    // ---- shop owner ---------------------------------------------------------------------------------------------
    async updateOwnShop(user, body) {
      const shop = await shops.findById(user.shopId);
      const patch = cleanShopFields(body, OWNER_FIELDS);
      return this.saveShop(user, shop, body.version, patch);
    },

    async setFlag(user, key, on) {
      if (Object.hasOwn(ADMIN_FLAGS, key)) throw forbidden('Only the administrator can change this.');
      if (Object.hasOwn(SWITCH_SETTINGS, key)) throw notFound('No such setting.'); // its own address, while its switch is on
      if (!Object.hasOwn(FLAG_DEFAULTS, key)) throw notFound('No such setting.');
      if (typeof on !== 'boolean') throw badRequest('Send on as true or false.');
      const now = clock.now();
      if (key === 'allow_negative_stock') {
        // The rule is checked inside the shop's database, so its copy of the setting changes first.
        const { setNegativeStock } = await shopRepos(user.shopId);
        await setNegativeStock(on);
      }
      await shops.setFlag(user.shopId, key, on, user.id, now);
      await audit.add({ shopId: user.shopId, userId: user.id, userName: user.name, action: 'flag_changed', target: key, detail: { on }, now });
      cache.forget(user.shopId);
      return shops.flags(user.shopId);
    },

    listStaff: async (user) => (await users.listForShop(user.shopId)).map(publicStaff),

    async addStaff(user, body) {
      const role = body.role === 'owner' ? 'owner' : 'staff';
      const f = await newUserFields(body, role);
      const now = clock.now();
      await users.create({ shopId: user.shopId, ...f, mustChangePassword: true, now });
      await audit.add({ shopId: user.shopId, userId: user.id, userName: user.name, action: 'user_added', target: f.username, detail: { role }, now });
      return publicStaff(await users.findByUsername(f.username));
    },

    async updateStaff(user, pid, body) {
      const target = await users.findInShop(user.shopId, String(pid));
      if (!target) throw notFound('That person is not in your shop.');
      if (target.id === user.id && (body.active === false || body.role === 'staff')) throw badRequest('You cannot switch off or demote your own account.');
      const patch = {};
      if (body.name !== undefined) { const e = checkName(body.name); if (e) throw badRequest(e, { fields: { name: e } }); patch.name = cleanText(body.name, { max: 80 }); }
      if (body.role !== undefined) { if (!['owner', 'staff'].includes(body.role)) throw badRequest('Role must be owner or staff.'); patch.role = body.role; }
      if (body.active !== undefined) { if (typeof body.active !== 'boolean') throw badRequest('Active must be true or false.'); patch.active = body.active; }
      const now = clock.now();
      await users.update(target.id, patch, now);
      if (patch.active === false || patch.role) await sessions.removeAllForUser(target.id); // new rights take effect at once
      await audit.add({ shopId: user.shopId, userId: user.id, userName: user.name, action: 'user_changed', target: target.username, detail: patch, now });
      return publicStaff(await users.findById(target.id));
    },

    async resetStaffPassword(user, pid, password) {
      const target = await users.findInShop(user.shopId, String(pid));
      if (!target) throw notFound('That person is not in your shop.');
      if (target.id === user.id) throw badRequest('Change your own password from Change password.');
      return this.resetPassword(user, user.shopId, target, password);
    },

    async resetPassword(by, shopId, target, password) {
      const err = checkPassword(password, { username: target.username, name: target.name });
      if (err) throw badRequest(err, { fields: { password: err } });
      const now = clock.now();
      await users.setPassword(target.id, await auth.hashPassword(password), true, now);
      await sessions.removeAllForUser(target.id);
      await clearLoginPause?.(target.username); // a new temporary password lets them in straight away
      await audit.add({ shopId, userId: by.id, userName: by.name, action: 'password_reset', target: target.username, now });
      return { reset: true };
    },

    async signOutStaff(user, pid) {
      const target = await users.findInShop(user.shopId, String(pid));
      if (!target) throw notFound('That person is not in your shop.');
      await sessions.removeAllForUser(target.id);
      return { signedOut: true };
    },

    audit: (user, before) => audit.list(user.shopId, { before: before ? Number(before) : null }),
  };
}

export { AppError, forbidden };
