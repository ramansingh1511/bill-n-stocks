import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);
const KEY_LEN = 32;

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const hmac = (key, s) => crypto.createHmac('sha256', key).update(s).digest('hex');
export const sixDigitCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');

export function safeEqualHex(a, b) {
  const A = Buffer.from(String(a), 'hex');
  const B = Buffer.from(String(b), 'hex');
  return A.length === B.length && A.length > 0 && crypto.timingSafeEqual(A, B);
}

// Passwords are NFKC-normalised (NIST SP 800-63B) so the same password typed on
// different keyboards gives the same hash.
const prep = (pw) => pw.normalize('NFKC');
const maxmem = (N, r) => 256 * N * r;

/**
 * scrypt password hashing with a random 16-byte salt per password. Each hash needs about 128*N*r bytes
 * (128 MB at the OWASP setting), so `limit` caps how many run at once; the rest wait in a short queue.
 */
export function createPasswordHasher({ N, r, p }, limit = null) {
  const gate = limit ?? { run: (fn) => fn() };
  async function hash(password) {
    const salt = crypto.randomBytes(16);
    const key = await gate.run(() => scryptAsync(prep(password), salt, KEY_LEN, { N, r, p, maxmem: maxmem(N, r) }));
    return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${key.toString('base64')}`;
  }

  async function verify(password, stored) {
    const parts = typeof stored === 'string' ? stored.split('$') : [];
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const [n, rr, pp] = parts.slice(1, 4).map(Number);
    if (![n, rr, pp].every(Number.isInteger)) return false;
    const expected = Buffer.from(parts[5], 'base64');
    const key = await gate.run(() => scryptAsync(prep(password), Buffer.from(parts[4], 'base64'), expected.length,
      { N: n, r: rr, p: pp, maxmem: maxmem(n, rr) }));
    return key.length === expected.length && crypto.timingSafeEqual(key, expected);
  }

  function needsRehash(stored) {
    const parts = stored.split('$');
    return parts[0] !== 'scrypt' || Number(parts[1]) !== N || Number(parts[2]) !== r || Number(parts[3]) !== p;
  }

  return { hash, verify, needsRehash };
}
