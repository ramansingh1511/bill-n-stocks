// Input rules shared by server and browser. The server is the authority; the browser uses the same rules only to
// give quick feedback.
import { STATE_CODES } from './gst.js';

export const LIMITS = Object.freeze({ nameMax: 80, usernameMin: 3, usernameMax: 40, passwordMin: 8, passwordMax: 128, textMax: 200, longTextMax: 1000 });

// A short block-list of the most common passwords (NIST SP 800-63B asks for one).
const COMMON = new Set(`password password1 password12 password123 passw0rd p@ssw0rd 12345678 123456789
1234567890 0123456789 11111111 00000000 12341234 87654321 qwertyui qwerty123 qwertyuiop 1q2w3e4r
1qaz2wsx zaq12wsx asdfghjk asdfasdf iloveyou sunshine princess football baseball welcome1 welcome123
letmein1 admin123 administrator abc12345 abcd1234 aaaaaaaa monkey123 dragon123 trustno1 superman
batman123 starwars master123 whatever freedom1 computer internet michael1 jennifer shadow12 billing123
shop12345 shop1234 invoice1 gst12345 india123 bharat123 changeme changeme1 secret123 qwerty12 iloveindia`.split(/\s+/));

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Trims, joins runs of spaces and checks length; null when not a usable string. */
export function cleanText(value, { max = LIMITS.textMax, multiline = false } = {}) {
  if (typeof value !== 'string') return null;
  let s = value.normalize('NFC').trim();
  s = multiline ? s.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ') : s.replace(/\s+/g, ' ');
  if (CONTROL.test(s) || [...s].length > max) return null;
  return s;
}

export const normalizeUsername = (u) => (typeof u === 'string' ? u.trim().toLowerCase() : '');

export function checkUsername(u) {
  const s = normalizeUsername(u);
  if (!s) return 'Enter a username.';
  if (s.length < LIMITS.usernameMin || s.length > LIMITS.usernameMax) return `Use ${LIMITS.usernameMin} to ${LIMITS.usernameMax} characters.`;
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(s)) return 'Use letters, digits, dots, dashes or underscores, starting with a letter or digit.';
  return null;
}

export function checkName(name) {
  const n = cleanText(name, { max: LIMITS.nameMax });
  if (n === null || !n) return 'Enter a name.';
  if (/[<>]/.test(n)) return 'The name has characters that are not allowed.';
  return null;
}

export function checkPassword(password, { username = '', name = '' } = {}) {
  if (typeof password !== 'string' || password.length === 0) return 'Enter a password.';
  const len = [...password].length;
  if (len < LIMITS.passwordMin) return `Use at least ${LIMITS.passwordMin} characters.`;
  if (len > LIMITS.passwordMax) return `Use at most ${LIMITS.passwordMax} characters.`;
  if (!password.trim()) return 'A password cannot be only spaces.';
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) return 'That password is too common. Pick something harder to guess.';
  if (/^(.)\1+$/.test(password)) return 'That password is too easy to guess.';
  if (username && lower === normalizeUsername(username)) return 'Your password cannot be your username.';
  if (name && lower.replace(/\s/g, '') === String(name).toLowerCase().replace(/\s/g, '')) return 'Your password cannot be your name.';
  return null;
}

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** The GSTIN's 15th character, worked out from the first 14 (the published mod-36 check). */
export function gstinCheckChar(first14) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GSTIN_CHARS.indexOf(first14[i]);
    const p = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

/** Null when the GSTIN is well formed, with a known state code and the right check character; else a message. */
export function checkGstin(gstin) {
  const g = String(gstin || '').trim().toUpperCase();
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return 'A GSTIN has 15 characters, like 23ABCDE1234F1Z5.';
  if (!STATE_CODES[g.slice(0, 2)]) return 'The first two digits of the GSTIN are not a state code.';
  if (gstinCheckChar(g.slice(0, 14)) !== g[14]) return 'This GSTIN has a typing mistake (its last character does not match).';
  return null;
}

export const checkStateCode = (c) => (STATE_CODES[c] ? null : 'Pick a state.');
export const checkHsn = (h) => (h === '' || /^\d{4}(\d{2})?(\d{2})?$/.test(h) ? null : 'An HSN code has 4, 6 or 8 digits.');
export const checkPhone = (p) => (p === '' || /^[+0-9 ()-]{6,20}$/.test(p) ? null : 'Enter a phone number of digits only.');
export const checkIfsc = (s) => (s === '' || /^[A-Z]{4}0[A-Z0-9]{6}$/.test(s) ? null : 'An IFSC has 11 characters, like SBIN0001234.');
export const checkPan = (s) => (s === '' || /^[A-Z]{5}\d{4}[A-Z]$/.test(s) ? null : 'A PAN has 10 characters, like ABCDE1234F.');

/** Fields that can go in an invoice's header, as on a printed tax invoice; each is optional text. */
export const INVOICE_META_FIELDS = Object.freeze([
  ['ewayBillNo', 'e-Way Bill No.'], ['deliveryNote', 'Delivery Note'], ['paymentTerms', 'Mode/Terms of Payment'],
  ['referenceNo', 'Reference No. & Date'], ['otherReferences', 'Other References'], ['buyerOrderNo', "Buyer's Order No."],
  ['buyerOrderDate', 'Dated'], ['dispatchDocNo', 'Dispatch Doc No.'], ['deliveryNoteDate', 'Delivery Note Date'],
  ['dispatchedThrough', 'Dispatched through'], ['destination', 'Destination'], ['vehicleNo', 'Vessel/Vehicle No.'],
  ['termsOfDelivery', 'Terms of Delivery'], ['irn', 'e-Invoice IRN'],
]);
