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

const shown = (iso) => iso.split('-').reverse().join('/');

/**
 * Checks a From and To date range of past days (bills, exports). Returns null when it is fine, or
 * { field: 'from' | 'to', message } in plain words. `today` is the shop's today, as "2026-12-26".
 */
export function checkDateRange(from, to, today) {
  if (!from) return { field: 'from', message: 'Pick the From date.' };
  if (!isIsoDate(from)) return { field: 'from', message: 'The From date is not a real date. Pick it from the calendar.' };
  if (!to) return { field: 'to', message: 'Pick the To date.' };
  if (!isIsoDate(to)) return { field: 'to', message: 'The To date is not a real date. Pick it from the calendar.' };
  if (from > today) return { field: 'from', message: `The From date is after today (${shown(today)}). There are no bills from the future.` };
  if (to > today) return { field: 'to', message: `The To date is after today (${shown(today)}). Pick today or an earlier day.` };
  if (to < from) return { field: 'to', message: `The To date is before the From date. Pick ${shown(from)} or a later day.` };
  return null;
}

/** Checks one optional past date, like the date on a supplier's bill. Returns a message or null. */
export function checkPastDate(value, today, label) {
  if (!value) return null;
  if (!isIsoDate(value)) return `The ${label} is not a real date. Pick it from the calendar.`;
  if (value > today) return `The ${label} is after today (${shown(today)}). Pick today or an earlier day.`;
  if (value < '2000-01-01') return `The ${label} is too far back. Check the year.`;
  return null;
}

/** Quick date ranges for Bills: today, this month, last month, this financial year (April to March). */
export function quickRanges(today) {
  const [y, m] = today.split('-').map(Number);
  const pad = (n) => String(n).padStart(2, '0');
  const lastDay = (yy, mm) => new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  const [ly, lm] = m === 1 ? [y - 1, 12] : [y, m - 1];
  const fyStart = m >= 4 ? y : y - 1;
  return [
    ['Today', today, today],
    ['This month', `${y}-${pad(m)}-01`, today],
    ['Last month', `${ly}-${pad(lm)}-01`, `${ly}-${pad(lm)}-${pad(lastDay(ly, lm))}`],
    ['This financial year', `${fyStart}-04-01`, today],
  ];
}

/** Edit bill: a saved bill can be changed up to this many days after its date (the user's choice, 2 Jan 2027). */
export const EDIT_DAYS = 30;
/** The last day a bill of this date can be changed: its date plus EDIT_DAYS, India dates as YYYY-MM-DD. */
export function lastEditDay(isoDate) {
  const d = new Date(`${isoDate}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + EDIT_DAYS); return d.toISOString().slice(0, 10);
}
/** True when a bill of this date can still be changed today: from its date to the 30th day after it, both counted. */
export const canEditOn = (isoDate, today) => today >= isoDate && today <= lastEditDay(isoDate);
