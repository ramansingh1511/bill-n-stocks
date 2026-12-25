// Dates in India time. Bills are dated by the shop's calendar day, not the server's.
export const SHOP_TZ = 'Asia/Kolkata';

const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: SHOP_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
/** "2026-12-25" for a moment in epoch milliseconds. */
export const dayOf = (ms) => fmt.format(new Date(ms));

/** The Indian financial year a date falls in, as "26-27" (April to March). */
export function financialYear(isoDate) {
  const [y, m] = isoDate.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${String(start % 100).padStart(2, '0')}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export const isIsoDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** "25-Dec-26", as printed on bills. */
export function printDate(iso) {
  const [y, m, d] = iso.split('-');
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1];
  return `${Number(d)}-${mon}-${y.slice(2)}`;
}
