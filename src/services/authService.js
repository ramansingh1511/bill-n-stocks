import { AppError, badRequest, tooMany } from '../lib/errors.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { checkPassword, normalizeUsername } from '../../shared/validate.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

// Same message whether the username is unknown, the password is wrong or the account is switched off, so the login
// form can't be used to find out who has an account.
const BAD_LOGIN = 'Username or password is incorrect.';

export function createAuthService({ config, clock, users, sessions, limiter, hasher, log = console }) {
  // A real scrypt hash of a random string. Logins for unknown usernames are checked against it, so they take as long as
  // logins for real accounts.
  const dummyHashPromise = hasher.hash(randomToken(16));

  const str = (v, message) => { if (typeof v !== 'string') throw badRequest(message); return v; };

  async function startSession(userId, userAgent) {
    const token = randomToken(32);
    const now = clock.now();
    await sessions.create({ tokenHash: sha256(token), userId, now, expiresAt: now + config.sessionDays * 24 * HOUR,
      userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 200) : null });
    return token;
  }

  return {
    async login(body, { ip, userAgent }) {
      const username = normalizeUsername(str(body.username, 'Enter your username.'));
      const password = str(body.password, 'Enter your password.');
      if (!username) throw badRequest('Enter your username.');
      if (!password) throw badRequest('Enter your password.');
      await limiter.enforce(`login:ip:${ip}`, 50, 15 * MIN, 'Too many log-in attempts from your network. Please wait a few minutes.');
      const failKey = `login-fail:${username.slice(0, 64)}`;
      const blocked = await limiter.isBlocked(failKey, 10, 15 * MIN);
      if (blocked.blocked) throw tooMany(`Too many wrong passwords for this username, so it is paused for ${Math.max(1, Math.ceil(blocked.retryAfterMs / 60000))} more minute(s). Try again then. To get in sooner, ask your shop owner (or, for an owner, the administrator) to set a temporary password for you: that ends the pause at once.`, blocked.retryAfterMs);

      const user = username.length <= 64 ? await users.findByUsername(username) : null;
      const tooLong = password.length > 1024; // never feed huge strings to scrypt
      const ok = await hasher.verify(tooLong ? '' : password, user?.passwordHash ?? await dummyHashPromise);
      if (!user || !ok || tooLong || !user.active || !user.shopActive) {
        await limiter.hit(failKey, 10, 15 * MIN);
        throw new AppError(401, 'invalid_credentials', BAD_LOGIN);
      }
      await limiter.reset(failKey);
      if (hasher.needsRehash(user.passwordHash)) await users.setPassword(user.id, await hasher.hash(password), user.mustChangePassword, clock.now());
      return { user, token: await startSession(user.id, userAgent) };
    },

    async changePassword(user, sessionHash, body) {
      const current = str(body.currentPassword, 'Enter your current password.');
      const next = str(body.newPassword, 'Enter a new password.');
      if (!(await hasher.verify(current.length > 1024 ? '' : current, user.passwordHash))) {
        throw new AppError(400, 'wrong_password', 'Your current password is not right.', { fields: { currentPassword: 'Your current password is not right.' } });
      }
      const err = checkPassword(next, { username: user.username, name: user.name });
      if (err) throw badRequest(err, { fields: { newPassword: err } });
      if (current === next) throw badRequest('Pick a password different from your current one.', { fields: { newPassword: 'Pick a password different from your current one.' } });
      await users.setPassword(user.id, await hasher.hash(next), false, clock.now());
      await sessions.removeOthers(user.id, sessionHash); // other devices sign in again
      return { changed: true };
    },

    /** Looks up the user for a session cookie value. Null if missing, unknown, expired, switched off or its shop is closed. */
    async authenticate(token) {
      if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
      const hash = sha256(token);
      const s = await sessions.findWithUser(hash);
      const now = clock.now();
      if (!s) return null;
      if (s.expiresAt <= now || !s.user.active || !s.shopActive) { await sessions.remove(hash); return null; }
      const full = now + config.sessionDays * 24 * HOUR;
      if (full - s.expiresAt > 24 * HOUR) {
        await sessions.extend(hash, full, now);
        return { user: s.user, sessionHash: hash, renewed: true };
      }
      if (now - s.lastSeenAt > 5 * MIN) sessions.touch(hash, now).catch((err) => log.error(err));
      return { user: s.user, sessionHash: hash };
    },

    hashPassword: (pw) => hasher.hash(pw),
    logout: (sessionHash) => sessions.remove(sessionHash),
    logoutEverywhere: (userId) => sessions.removeAllForUser(userId),

    async purgeExpired() {
      const now = clock.now();
      await sessions.purgeExpired(now);
      await limiter.purgeOlderThan(now - 24 * HOUR); // the longest limit window is an hour
    },
  };
}

/** What the browser may know about the signed-in person. */
export const publicUser = (u) => ({ id: u.publicId, username: u.username, name: u.name, role: u.role, mustChangePassword: u.mustChangePassword });
