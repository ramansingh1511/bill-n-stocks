// Request keys: a save sent twice is recognised and answered with the first result (see migration 003_request_keys).
export const isRequestKey = (k) => typeof k === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(k);

export function requestKeysRepo(db) {
  return {
    /** The first answer to this key, or null. A key used for another kind of save counts as a clash. */
    async find(shopId, key, kind) {
      const r = await db.get('SELECT kind, result FROM request_keys WHERE shop_id = ? AND key = ?', shopId, key);
      if (!r) return null;
      return { sameKind: r.kind === kind, result: JSON.parse(r.result) };
    },
    /** The statement that records the key, for the save's own batch. */
    statement: (shopId, key, kind, result, now) => ['INSERT INTO request_keys (shop_id, key, kind, result, created_at) VALUES (?, ?, ?, ?, ?)',
      shopId, key, kind, JSON.stringify(result ?? {}), now],
    isClash: (err) => /UNIQUE/i.test(String(err?.message)) && /request_keys/i.test(String(err?.message)),
  };
}
