import crypto from 'node:crypto';
// Request keys: a save sent twice is recognised and answered with the first result (see migration 003_request_keys).
export const isRequestKey = (k) => typeof k === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(k);

export function requestKeysRepo(db) {
  return {
    /** The first answer to this key, or null. A key used for another kind of save counts as a clash. */
    async find(shopId, key, kind) {
      const r = await db.get('SELECT kind, result, body_hash FROM request_keys WHERE shop_id = ? AND key = ?', shopId, key);
      if (!r) return null;
      return { sameKind: r.kind === kind, result: JSON.parse(r.result), bodyHash: r.body_hash };
    },
    /** The statement that records the key, for the save's own batch. */
    statement: (shopId, key, kind, result, now, hash = '') => ['INSERT INTO request_keys (shop_id, key, kind, result, created_at, body_hash) VALUES (?, ?, ?, ?, ?, ?)',
      shopId, key, kind, JSON.stringify(result ?? {}), now, hash],
    isClash: (err) => /UNIQUE/i.test(String(err?.message)) && /request_keys/i.test(String(err?.message)),
  };
}

/** A fingerprint of what a save carried, keys and order of fields aside. */
const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v ?? null));
export function bodyHash(body, skip = ['requestKey', 'clientKey']) {
  const rest = Object.fromEntries(Object.entries(body || {}).filter(([k]) => !skip.includes(k)));
  return crypto.createHash('sha256').update(stable(rest)).digest('hex');
}
