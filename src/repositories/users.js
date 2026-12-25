import { publicId } from '../lib/ids.js';

// All SQL for users, sessions and rate limits. Each repository takes the database and returns async methods.

const toUser = (r) => r && ({
  id: Number(r.id), publicId: r.public_id, shopId: r.shop_id == null ? null : Number(r.shop_id), username: r.username,
  name: r.name, role: r.role, passwordHash: r.password_hash, mustChangePassword: Number(r.must_change_password) === 1,
  active: Number(r.active) === 1, createdAt: Number(r.created_at),
  shopActive: r.shop_active === undefined || r.shop_active === null ? true : Number(r.shop_active) === 1,
});

export function usersRepo(db) {
  return {
    findByUsername: async (username) => toUser(await db.get(`SELECT u.*, s.active AS shop_active FROM users u
      LEFT JOIN shops s ON s.id = u.shop_id WHERE u.username = ?`, username)),
    findById: async (id) => toUser(await db.get('SELECT * FROM users WHERE id = ?', id)),
    /** A user of one shop by public id; null if it belongs to another shop. */
    findInShop: async (shopId, pid) => toUser(await db.get('SELECT * FROM users WHERE public_id = ? AND shop_id = ?', pid, shopId)),
    findByPublicId: async (pid) => toUser(await db.get('SELECT * FROM users WHERE public_id = ?', pid)),
    listForShop: async (shopId) => (await db.all('SELECT * FROM users WHERE shop_id = ? ORDER BY role, name', shopId)).map(toUser),
    countAll: async () => Number((await db.get('SELECT COUNT(*) AS n FROM users')).n),
    async create({ shopId = null, username, name, role, passwordHash, mustChangePassword = false, now }) {
      const r = await db.get(`INSERT INTO users (public_id, shop_id, username, name, role, password_hash, must_change_password, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`, publicId(), shopId, username, name, role, passwordHash, mustChangePassword ? 1 : 0, now, now);
      return Number(r.id);
    },
    setPassword: (id, hash, mustChange, now) =>
      db.run('UPDATE users SET password_hash = ?, must_change_password = ?, updated_at = ? WHERE id = ?', hash, mustChange ? 1 : 0, now, id),
    update: (id, { name = null, role = null, active = null }, now) => db.run(
      'UPDATE users SET name = COALESCE(?, name), role = COALESCE(?, role), active = COALESCE(?, active), updated_at = ? WHERE id = ?',
      name, role, active === null ? null : (active ? 1 : 0), now, id),
  };
}

export function sessionsRepo(db) {
  return {
    create: (s) => db.run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
      s.tokenHash, s.userId, s.now, s.expiresAt, s.now, s.userAgent ?? null),
    /** The session, its user and the user's shop in one query, since every signed-in request needs all three. */
    async findWithUser(hash) {
      const r = await db.get(`SELECT s.expires_at AS s_expires_at, s.last_seen_at AS s_last_seen_at, u.*, sh.active AS shop_active
                                FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN shops sh ON sh.id = u.shop_id
                               WHERE s.token_hash = ?`, hash);
      return r && { expiresAt: Number(r.s_expires_at), lastSeenAt: Number(r.s_last_seen_at), user: toUser(r),
        shopActive: r.shop_active == null ? true : Number(r.shop_active) === 1 };
    },
    touch: (hash, now) => db.run('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', now, hash),
    extend: (hash, expiresAt, now) => db.run('UPDATE sessions SET expires_at = ?, last_seen_at = ? WHERE token_hash = ?', expiresAt, now, hash),
    remove: (hash) => db.run('DELETE FROM sessions WHERE token_hash = ?', hash),
    removeAllForUser: (userId) => db.run('DELETE FROM sessions WHERE user_id = ?', userId),
    removeOthers: (userId, keepHash) => db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', userId, keepHash),
    removeAllForShop: (shopId) => db.run('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE shop_id = ?)', shopId),
    countForUser: async (userId) => Number((await db.get('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', userId)).n),
    purgeExpired: (now) => db.run('DELETE FROM sessions WHERE expires_at <= ?', now),
  };
}

export function rateLimitRepo(db) {
  return {
    async get(key) {
      const r = await db.get('SELECT window_start, count FROM rate_limits WHERE key = ?', key);
      return r && { window_start: Number(r.window_start), count: Number(r.count) };
    },
    start: (key, now) => db.run(`INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
      ON CONFLICT (key) DO UPDATE SET window_start = excluded.window_start, count = 1`, key, now),
    increment: (key) => db.run('UPDATE rate_limits SET count = count + 1 WHERE key = ?', key),
    remove: (key) => db.run('DELETE FROM rate_limits WHERE key = ?', key),
    purgeOlderThan: (t) => db.run('DELETE FROM rate_limits WHERE window_start < ?', t),
  };
}
