import { openDatabase } from './index.js';
import { AppError } from '../lib/errors.js';
import { placesRepo } from '../repositories/places.js';

const TURSO_URL = /^libsql:\/\/[a-z0-9](?:[a-z0-9-]{0,62})(?:\.[a-z0-9](?:[a-z0-9-]{0,62}))*\.turso\.io$/;
const LOCAL_URL = /^file:var\/shops\/[a-z0-9-]{1,40}\.db$/;

/**
 * Null when `url` may be used as a shop's database, otherwise why not. Only Turso addresses are accepted, so the admin
 * form can never point the server at another machine. Local files under var/shops/ are allowed only where
 * ALLOW_LOCAL_SHOP_DB=true (development, tests), and never in production.
 */
export function checkShopDbUrl(url, { allowLocal = false } = {}) {
  if (typeof url !== 'string' || url.length > 200) return 'Paste the database address from Turso, like libsql://shop-name-owner.turso.io';
  if (TURSO_URL.test(url)) return null;
  if (allowLocal && (LOCAL_URL.test(url) || /^file:\/.+\.db$/.test(url))) return null;
  return 'Paste the database address from Turso. It starts with libsql:// and ends with .turso.io';
}

/** Describes a failure without the token or the address, for the admin page and the logs. */
export function describeDbError(err) {
  const m = String(err?.message || err || '');
  if (m === OTHER_SHOP) return m;
  if (/401|unauthori[sz]ed|token|jwt/i.test(m)) return 'The database refused the token. It may be wrong, expired or for another database.';
  if (/blocked|quota|limit exceeded|usage/i.test(m)) return 'Turso has blocked this database, most likely because the free monthly limit was passed.';
  if (/not found|404|does not exist/i.test(m)) return 'No database was found at that address.';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|fetch failed|network|socket|timeout/i.test(m)) return 'The database could not be reached just now.';
  if (/SQLITE|migration/i.test(m)) return `Updating the database's tables failed: ${m.replace(/libsql:\/\/\S+/g, '[address]').slice(0, 160)}`;
  return 'The database could not be opened.';
}

export const isBusy = (err) => /SQLITE_BUSY|database is locked/i.test(String(err?.message));
export const shopBusy = () => new AppError(503, 'busy', 'The shop is saving something else this very moment. Please try again.', { retryAfterSeconds: 1 });

export const shopUnavailable = () => new AppError(503, 'shop_db_unavailable',
  "This shop's data can't be reached just now. Please try again in a minute; if it keeps happening, tell the administrator.", { retryAfterSeconds: 30 });

/**
 * Open connections to shops' own databases, at most `max` at once. A shop is opened (and its tables brought up to date)
 * the first time someone of that shop needs it. A shop whose database fails is retried after `retryMs`, and its failure
 * never touches other shops or the main site.
 */
/** A database that already belongs to another shop is never used, so one shop's bills can't mix with another's. */
const OTHER_SHOP = 'This database already holds another shop\'s data. Use a new, empty database.';

export function createShopPool({ shops, box, clock, log = console, max = 100, retryMs = 30_000, open = openDatabase }) {
  const live = new Map(); // shopId → { db, lastUsed }
  const opening = new Map(); // shopId → Promise
  const failed = new Map(); // shopId → time of the failure

  function evictIdle() {
    if (live.size < max) return;
    const oldest = [...live].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
    if (oldest) { live.delete(oldest[0]); setTimeout(() => oldest[1].db.close(), 5000).unref?.(); } // let running queries finish
  }

  /**
   * Warehouses: the administrator's switch (main database) and the shop's places (its own database) agree. A shop moved
   * to another database, a restored backup or a switch whose second save failed puts itself right here. With the switch
   * off and no places this is one small read. A failure is logged and the shop opens all the same: this check must
   * never be why a bill can't be saved.
   */
  async function fixWarehouses(shopId, db, code) {
    try {
      const places = placesRepo(db);
      for (let i = 0; i < 3; i += 1) {
        const on = (await shops.features(shopId)).warehouses;
        const st = await places.state(shopId);
        if (on && !st.firstOpen) await places.switchOn(shopId, clock.now());
        else if (!on && st.anyOpen) await places.switchOff(shopId, { userName: 'System', now: clock.now() });
        else return;
        if ((await shops.features(shopId)).warehouses === on) return; // changed meanwhile: put it right again
      }
    } catch (err) {
      log.error(`Shop ${code}: the warehouses check failed (${String(err?.message || err).slice(0, 120)}); the shop opens as usual.`);
    }
  }

  async function connect(shopId) {
    const shop = await shops.findById(shopId);
    if (!shop) throw shopUnavailable();
    const now = clock.now();
    try {
      const db = await open(shop.dbUrl, { authToken: box.open(shop.dbTokenEnc), kind: 'shop' });
      // The rule on negative stock is checked inside the shop's database, so it keeps a copy of that switch.
      if (await db.get('SELECT shop_id FROM shop_settings WHERE shop_id != ? LIMIT 1', shopId)) { db.close(); throw new Error(OTHER_SHOP); }
      const [flags, row] = await Promise.all([shops.flags(shopId), db.get('SELECT allow_negative_stock FROM shop_settings WHERE shop_id = ?', shopId)]);
      const want = flags.allow_negative_stock ? 1 : 0;
      if (!row) await db.run('INSERT INTO shop_settings (shop_id, allow_negative_stock) VALUES (?, ?) ON CONFLICT (shop_id) DO NOTHING', shopId, want);
      else if (Number(row.allow_negative_stock) !== want) await db.run('UPDATE shop_settings SET allow_negative_stock = ? WHERE shop_id = ?', want, shopId);
      if (shop.dbStatus !== 'ready' || shop.dbError) await shops.setDbStatus(shopId, 'ready', '', now);
      await fixWarehouses(shopId, db, shop.code);
      return db;
    } catch (err) {
      if (isBusy(err)) throw shopBusy(); // another write is in the way: a moment later it works, so nothing is marked broken
      const why = describeDbError(err);
      log.error(`Shop ${shop.code}: ${why}`);
      await shops.setDbStatus(shopId, 'error', why, now).catch(() => {});
      throw shopUnavailable();
    }
  }

  return {
    /** The shop's database, opening it if needed. Throws 503 when it can't be reached. */
    async get(shopId) {
      const hit = live.get(shopId);
      if (hit) { hit.lastUsed = clock.now(); return hit.db; }
      const f = failed.get(shopId);
      if (f && clock.now() - f < retryMs) throw shopUnavailable();
      if (!opening.has(shopId)) {
        opening.set(shopId, connect(shopId).then((db) => {
          evictIdle();
          live.set(shopId, { db, lastUsed: clock.now() });
          failed.delete(shopId);
          return db;
        }).catch((err) => { if (err.code !== 'busy') failed.set(shopId, clock.now()); throw err; }).finally(() => opening.delete(shopId)));
      }
      return opening.get(shopId);
    },
    /** Called when a query on an open shop database fails for a reason outside the query: the next call reconnects. */
    drop(shopId, err) {
      const hit = live.get(shopId);
      if (!hit) return;
      live.delete(shopId);
      failed.set(shopId, clock.now());
      setTimeout(() => hit.db.close(), 5000).unref?.();
      shops.setDbStatus(shopId, 'error', describeDbError(err), clock.now()).catch(() => {});
    },
    /** Forgets a shop (its database settings changed), so the next call opens it afresh. */
    forget(shopId) {
      const hit = live.get(shopId);
      live.delete(shopId); failed.delete(shopId);
      if (hit) setTimeout(() => hit.db.close(), 5000).unref?.();
    },
    /** Opens a database just to check the address and token work, then brings its tables up to date. */
    /** Can this address and token be used for shop `shopId` (0 for a new shop)? Returns a problem, or null. */
    async check(url, token, shopId = 0) {
      let db;
      try {
        db = await open(url, { authToken: token, kind: 'shop' });
        if (await db.get('SELECT shop_id FROM shop_settings WHERE shop_id != ? LIMIT 1', shopId)) return OTHER_SHOP;
        return null;
      } catch (err) {
        return describeDbError(err);
      } finally { db?.close(); }
    },
    get size() { return live.size; },
    closeAll() { for (const { db } of live.values()) db.close(); live.clear(); },
  };
}
