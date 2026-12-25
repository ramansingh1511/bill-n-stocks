import { tooMany } from '../lib/errors.js';

/** Fixed-window limiter backed by the database, so it holds across app servers and restarts. */
export function createRateLimiter(repo, clock) {
  async function hit(key, limit, windowMs) {
    const now = clock.now();
    const row = await repo.get(key);
    if (!row || now - row.window_start >= windowMs) {
      await repo.start(key, now);
      return { ok: true };
    }
    if (row.count >= limit) return { ok: false, retryAfterMs: row.window_start + windowMs - now };
    await repo.increment(key);
    return { ok: true };
  }

  async function isBlocked(key, limit, windowMs) {
    const row = await repo.get(key);
    const now = clock.now();
    if (!row || now - row.window_start >= windowMs) return { blocked: false };
    return row.count >= limit ? { blocked: true, retryAfterMs: row.window_start + windowMs - now } : { blocked: false };
  }

  return {
    hit,
    isBlocked,
    reset: (key) => repo.remove(key),
    /** Deletes windows that started before `before` (epoch ms); their keys hold IP and email addresses. */
    purgeOlderThan: (before) => repo.purgeOlderThan(before),
    /** Throws a 429 when the limit is reached. */
    async enforce(key, limit, windowMs, message = 'Too many attempts.') {
      const r = await hit(key, limit, windowMs);
      if (!r.ok) throw tooMany(message, r.retryAfterMs);
    },
  };
}
