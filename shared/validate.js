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
  if (n === null && String(name ?? '').trim().length > LIMITS.nameMax) return `Keep the name to ${LIMITS.nameMax} letters or fewer.`;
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

/** Upper case with spaces and dashes taken out, as people often type a GSTIN, PAN or IFSC in groups. */
export const compactId = (v) => String(v ?? '').toUpperCase().replace(/[\s-]+/g, '');

// What each part of an ID should be, for messages that point at the exact character that is wrong.
const LETTER = /[A-Z]/; const DIGIT = /\d/;
const kindOf = (c) => (DIGIT.test(c) ? 'a digit' : LETTER.test(c) ? 'a letter' : `"${c}"`);
function firstWrong(value, pattern) {
  for (let i = 0; i < pattern.length; i++) {
    const [test, want] = pattern[i];
    if (!test.test(value[i])) return `Character ${i + 1} should be ${want}, but it is ${kindOf(value[i])} ("${value[i]}").`;
  }
  return null;
}

const GSTIN_PATTERN = [
  [DIGIT, 'a digit (the state code)'], [DIGIT, 'a digit (the state code)'],
  ...Array(5).fill([LETTER, 'a letter (part of the PAN)']), ...Array(4).fill([DIGIT, 'a digit (part of the PAN)']),
  [LETTER, 'a letter (the end of the PAN)'], [/[1-9A-Z]/, 'a digit from 1 to 9 or a letter'], [/Z/, 'the letter Z'],
  [/[0-9A-Z]/, 'a letter or digit'],
];
const PAN_PATTERN = [...Array(5).fill([LETTER, 'a letter']), ...Array(4).fill([DIGIT, 'a digit']), [LETTER, 'a letter']];

/** Examples shown on forms. Each one passes its own check (a test makes sure). */
export const EXAMPLES = Object.freeze({
  gstin: `23ABCDE1234F1Z${gstinCheckChar('23ABCDE1234F1Z')}`,
  pan: 'ABCDE1234F',
  mobile: '98765 43210',
  landline: '0751 2345678',
  ifsc: 'SBIN0001234',
  hsn: '8437',
});

/** Hints shown under the harder fields before anything is typed. */
export const HINTS = Object.freeze({
  gstin: `15 characters, like ${EXAMPLES.gstin}. The state and PAN are filled in from it.`,
  pan: `10 characters: 5 letters, 4 digits, 1 letter, like ${EXAMPLES.pan}.`,
  phone: `Mobile like ${EXAMPLES.mobile}, or landline with STD code like ${EXAMPLES.landline}.`,
  ifsc: `11 characters, like ${EXAMPLES.ifsc}. It is on a cheque leaf.`,
  hsn: `4, 6 or 8 digits, like ${EXAMPLES.hsn}.`,
});

/** Null when the GSTIN is well formed, with a known state code and the right check character; else what to fix. */
export function checkGstin(gstin) {
  const g = compactId(gstin);
  if (!g) return `Enter the GSTIN, like ${EXAMPLES.gstin}.`;
  if (g.length !== 15) return `A GSTIN has 15 characters; this has ${g.length}. Example: ${EXAMPLES.gstin}.`;
  const wrong = firstWrong(g, GSTIN_PATTERN);
  if (wrong) return `${wrong} Example: ${EXAMPLES.gstin}.`;
  if (!STATE_CODES[g.slice(0, 2)]) return `It starts with ${g.slice(0, 2)}, which is not a state code. The first two digits are the state, like 23 for Madhya Pradesh.`;
  const right = gstinCheckChar(g.slice(0, 14));
  if (right !== g[14]) return `The last character should be ${right} for this GSTIN, not ${g[14]}. Check the other characters against the GST certificate: one of them may be mistyped.`;
  return null;
}

export const checkStateCode = (c) => (STATE_CODES[c] ? null : 'Pick the state from the list.');

export function checkHsn(h) {
  const v = String(h ?? '').trim();
  if (v === '') return null;
  if (!/^\d+$/.test(v)) return `An HSN code has digits only, like ${EXAMPLES.hsn}.`;
  if (![4, 6, 8].includes(v.length)) return `An HSN code has 4, 6 or 8 digits; this has ${v.length}. Example: ${EXAMPLES.hsn}.`;
  return null;
}

/**
 * An Indian phone number: a 10-digit mobile (starting 6 to 9), or a landline as STD code plus number (10 digits
 * without the leading 0), or a 1800 toll-free number. Spaces, dashes, brackets, a leading 0 and +91 are fine.
 */
export function checkPhone(p) {
  const raw = String(p ?? '').trim();
  if (raw === '') return null;
  if (!/^\+?[0-9 ()-]+$/.test(raw)) return `Use digits only (spaces and dashes are fine), like ${EXAMPLES.mobile}.`;
  let d = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) {
    if (!d.startsWith('91')) return 'Only Indian numbers are taken. Start with +91, or leave the country code out.';
    d = d.slice(2);
  } else if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (/^1800\d{7}$/.test(d) || /^1800\d{6}$/.test(d)) return null;
  if (d.startsWith('0')) d = d.slice(1);
  if (d.length === 10 && /^[1-9]/.test(d)) return null;
  if (d.length === 10) return `This number has 10 digits but starts with 0 twice. Example: ${EXAMPLES.landline}.`;
  return `An Indian phone number has 10 digits (a landline counts its STD code); this has ${d.length}. Mobile like ${EXAMPLES.mobile}, landline like ${EXAMPLES.landline}.`;
}

export function checkIfsc(s) {
  const v = compactId(s);
  if (v === '') return null;
  if (v.length !== 11) return `An IFSC has 11 characters; this has ${v.length}. Example: ${EXAMPLES.ifsc}.`;
  if (!/^[A-Z]{4}$/.test(v.slice(0, 4))) return `An IFSC starts with 4 letters for the bank, like SBIN in ${EXAMPLES.ifsc}.`;
  if (v[4] !== '0') return `The 5th character of an IFSC is always 0 (zero), like ${EXAMPLES.ifsc}.`;
  if (!/^[A-Z0-9]{6}$/.test(v.slice(5))) return `The last 6 characters of an IFSC are letters or digits, like ${EXAMPLES.ifsc}.`;
  return null;
}

export function checkPan(s) {
  const v = compactId(s);
  if (v === '') return null;
  if (v.length !== 10) return `A PAN has 10 characters; this has ${v.length}. Example: ${EXAMPLES.pan}.`;
  const wrong = firstWrong(v, PAN_PATTERN);
  return wrong ? `${wrong} A PAN is 5 letters, 4 digits, 1 letter, like ${EXAMPLES.pan}.` : null;
}

/** What a GSTIN tells about its holder: the state code and the PAN inside it (null when it isn't well formed). */
export function fromGstin(gstin) {
  const g = compactId(gstin);
  if (g.length !== 15 || firstWrong(g, GSTIN_PATTERN) || !STATE_CODES[g.slice(0, 2)]) return null;
  return { stateCode: g.slice(0, 2), pan: g.slice(2, 12) };
}

/** Fields that can go in an invoice's header, as on a printed tax invoice; each is optional text. */
export const INVOICE_META_FIELDS = Object.freeze([
  ['ewayBillNo', 'e-Way Bill No.'], ['deliveryNote', 'Delivery Note'], ['paymentTerms', 'Mode/Terms of Payment'],
  ['referenceNo', 'Reference No. & Date'], ['otherReferences', 'Other References'], ['buyerOrderNo', "Buyer's Order No."],
  ['buyerOrderDate', 'Dated'], ['dispatchDocNo', 'Dispatch Doc No.'], ['deliveryNoteDate', 'Delivery Note Date'],
  ['dispatchedThrough', 'Dispatched through'], ['destination', 'Destination'], ['vehicleNo', 'Vessel/Vehicle No.'],
  ['termsOfDelivery', 'Terms of Delivery'], ['irn', 'e-Invoice IRN'],
]);

/**
 * The customer's WhatsApp number as Meta wants it (91 and 10 digits), or why it can't be used. Takes +91, 0091, 91 or
 * 0 in front, and spaces, dashes, dots and brackets. Only Indian mobile numbers: WhatsApp can't reach a landline.
 */
export function whatsappNumber(p) {
  const raw = String(p ?? '').trim();
  if (!raw) return { error: "Enter the customer's mobile number for WhatsApp." };
  if (!/^\+?[0-9 ().-]+$/.test(raw)) return { error: `Use digits only, like ${EXAMPLES.mobile}.` };
  let d = raw.replace(/\D/g, '');
  // Written as an STD code and a local number, like 0751 2345678 or 011-23456789: a landline, even when the digits
  // happen to look like a mobile number.
  const groups = raw.split(/[\s().-]+/).filter(Boolean);
  if (groups.length === 2 && /^0\d{2,4}$/.test(groups[0]) && /^\d{6,8}$/.test(groups[1]) && d.length === 11) {
    return { error: `This looks like a landline number. WhatsApp needs the customer's mobile number: 10 digits starting with 6, 7, 8 or 9, like ${EXAMPLES.mobile}.` };
  }
  if (raw.startsWith('+') || d.startsWith('00')) {
    d = d.replace(/^00/, '');
    if (!d.startsWith('91')) return { error: 'Only Indian mobile numbers (+91) can get bills on WhatsApp here.' };
    d = d.slice(2);
  } else if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (/^1800/.test(d)) return { error: "That is a toll-free number. WhatsApp needs the customer's mobile number." };
  if (d.length === 10 && /^[6-9]/.test(d)) return { to: `91${d}`, shown: `+91 ${d.slice(0, 5)} ${d.slice(5)}` };
  if (d.length === 10 || (d.length === 11 && d.startsWith('0'))) {
    return { error: `This looks like a landline number. WhatsApp needs the customer's mobile number: 10 digits starting with 6, 7, 8 or 9, like ${EXAMPLES.mobile}.` };
  }
  return { error: `A mobile number has 10 digits; this has ${d.length}. Like ${EXAMPLES.mobile}.` };
}
