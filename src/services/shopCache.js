/**
 * Each shop's details and flags, kept in memory for a short while: every bill needs them, and they change rarely.
 * A change made through this server is seen at once; one made through another copy of the server within `ttlMs`.
 * Rules that must hold exactly (negative stock) are also checked inside the database, so a stale copy can't break them.
 */
export function createShopCache({ shops, clock, ttlMs = 30_000, max = 500 }) {
  const map = new Map();
  return {
    async get(shopId) {
      const hit = map.get(shopId);
      if (hit && clock.now() - hit.at < ttlMs) return hit.value;
      const [shop, flags, features, settings] = await Promise.all([shops.findById(shopId), shops.flags(shopId), shops.features(shopId), shops.switchSettings(shopId)]);
      if (map.size >= max) map.clear();
      const value = { shop, flags, features, staffCredit: settings.staff_credit };
      map.set(shopId, { at: clock.now(), value });
      return value;
    },
    forget: (shopId) => map.delete(shopId),
  };
}
