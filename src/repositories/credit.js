// Credit (migration 013): the statements that write the credit record, and the steps that read, check and write in one
// transaction. Money to receive from customers and dealers, money to pay to suppliers: the shop's own record, never on a
// bill. Rules and figures: the build notes CREDIT.md (version 6), tried by the trial (test/credit-trial.test.js).
// o.clock is the app's clock and is read INSIDE the transaction: a time taken before waiting for the lock is too old.
import { AppError } from '../lib/errors.js';
import { publicId } from '../lib/ids.js';
import { billNoKey, letOffFor, liveOf, moneyFor, refOf, settle } from '../../shared/credit.js';

export { billNoKey, settle };
const no = (status, code, message, extra = {}) => { throw new AppError(status, code, message, extra); };

// ---- checks -----------------------------------------------------------------------------------------------------
const HOW = ['', 'cash', 'upi', 'bank'];
/** toPaise is parseRupees; checkDay is (day) => message or null, from checkPastDate with today. */
export const amountOf = (v, { zero = false } = {}) => { if (!Number.isSafeInteger(v) || v < (zero ? 0 : 1)) no(400, 'amount', zero ? 'Enter how much is paid, from 0.' : 'Enter an amount above 0, like 5000.'); return v; };
const dayIn = (o, day) => { const why = !day ? 'Pick the date.' : o.checkDay(day); if (why) no(400, 'day', why); return day; };
const howOf = (h) => (HOW.includes(h ?? '') ? h ?? '' : no(400, 'how', 'Pick cash, UPI or bank.'));
const paidOf = (paid, total) => { amountOf(paid, { zero: true }); if (paid > total) no(400, 'paid_too_much', 'That is more than this bill. Add the rest with Add payment.'); return paid; };

/**
 * New bill's `payment`: { mode: 'full' | 'credit', paid, how, newMoney }. Null: nothing sent (an older page, a bill kept from
 * before), the bill saves and its money is "not recorded". EVERY refusal is a 400: the page unlocks the bill only on a 400,
 * and a 403 or 409 would leave it locked. Only called for a bill that isn't saved yet. extraPaise, keptPaise, staffPaise, recent, open:
 * theirMoney, read just before.
 */
export function readPayment(p, { on, mayCredit, totalPaise, hasCustomer, extraPaise = 0, keptPaise = 0, staffPaise = 0, recent = [], open = [], toPaise }) {
  if (p === undefined || p === null) return null;
  if (typeof p !== 'object' || !['full', 'credit'].includes(p.mode) || !HOW.includes(p.how ?? '')) no(400, 'payment', 'Pick Paid in full or Some on credit.');
  // Money typed now while money of theirs is already here (a sale cancelled and billed again): the same cash would count twice.
  // Or it was typed under Add payment a moment ago: asked only when the amount is the very same.
  const askTheirs = (paid) => { const theirs = Math.max(extraPaise, keptPaise); const justPaid = recent.includes(paid) ? paid : 0; if (paid > 0 && (theirs > 0 || justPaid) && p.newMoney !== true) no(400, 'has_extra', 'Money of this customer\'s is already with you. Say whether this is new money.', { extraPaise, keptPaise, justPaidPaise: justPaid }); };
  // A bill of theirs was cancelled where nobody was asked about its money. "Ask the owner later" (cancelLater) lets the bill go through; the question stays on the Credit page.
  const askCancelled = () => { if (open.length && p.cancelLater !== true) no(400, 'cancel_unanswered', 'A paid bill of this customer was cancelled. Was the money given back, or is it still with you?', { bills: open }); };
  if (p.mode === 'full') { if (!on) return null; askCancelled(); askTheirs(totalPaise); return { paidPaise: totalPaise, how: p.how ?? '' }; }
  if (!on) no(400, 'credit_off', 'Credit is switched off for this shop, so this bill was not saved.'); // never saved as if it were paid
  const paid = String(p.paid ?? '').trim() === '' ? null : toPaise(p.paid);
  if (paid === null) no(400, 'payment', 'Type how much is paid now. Type 0 if nothing is paid.');
  if (paid > totalPaise) no(400, 'paid_too_much', 'That is more than this bill. Type what is paid for this bill; add the rest with Add payment on the customer.');
  if (paid < totalPaise && !hasCustomer) no(400, 'credit_needs_customer', 'Credit needs a saved customer. Pick or add the customer.');
  askCancelled(); const credit = totalPaise - paid;
  // (Agency's second reading, B.) Staff who may not give credit never count money that is still in doubt after a cancelled
  // bill nobody was asked about: "Ask the owner later" must not turn into credit the owner never allowed.
  const doubt = mayCredit ? 0 : open.reduce((n, o) => n + o.paidPaise, 0);
  if (credit > Math.max(extraPaise - doubt, staffPaise - doubt, recent.includes(credit) ? credit : 0) && !mayCredit) no(400, 'credit_owner_only', 'Only the shop owner can give credit in this shop.');
  askTheirs(paid);
  return { paidPaise: paid, how: paid ? p.how ?? '' : '' };
}

// ---- statements ------------------------------------------------------------------------------------------------
const byCustomer = '(SELECT id FROM accounts WHERE customer_id = ?)';
const bySupplier = '(SELECT a.id FROM accounts a JOIN suppliers s ON s.id = a.supplier_id WHERE s.shop_id = ? AND s.name_key = ?)';
const SAME = 'The same money as on the cancelled bill';
const LIVE = 'NOT EXISTS (SELECT 1 FROM account_entries u WHERE u.undo_of = e.id)';

/**
 * Two devices at the very same moment (agency fix 6): the highest line of an account, read BEFORE the figures that its
 * questions were worked out from. `sinceGuard` goes first in the save's batch and writes a line of 0 only if the account
 * got a line since; the database refuses a 0 (entry_amount), so nothing of that save stays, and it is read and asked again.
 * who: { customerRowId } or { nameKey } (a supplier). No account yet: 0.
 */
const whoSql = (who) => (who.customerRowId != null ? [byCustomer, who.customerRowId] : [bySupplier, who.shopId, who.nameKey]);
export async function lastEntryId(db, who) {
  const [sql, ...args] = whoSql(who);
  return Number((await db.get(`SELECT COALESCE(MAX(e.id), 0) AS n FROM account_entries e WHERE e.account_id = ${sql}`, ...args))?.n ?? 0);
}
export function sinceGuard({ shopId, now, day, seen, ...who }) {
  const [sql, ...args] = whoSql({ shopId, ...who });
  return [`INSERT INTO account_entries (public_id, shop_id, account_id, at, day, kind, amount_paise)
    SELECT 'since', ?, a.id, ?, ?, 'payment', 0 FROM accounts a
    WHERE a.id = ${sql} AND (SELECT COALESCE(MAX(e.id), 0) FROM account_entries e WHERE e.account_id = a.id) <> ?`, shopId, now, day, ...args, seen];
}
/** The refusal of sinceGuard's line. */
export const isSinceClash = (e) => /entry_amount/.test(String(e?.message ?? '')) && /CHECK/i.test(String(e?.message ?? ''));

/** The customer's row id must already be known to belong to this shop. */
export const customerAccount = ({ shopId, customerRowId, now }) => [
  `INSERT INTO accounts (public_id, shop_id, side, customer_id, created_at) SELECT ?, ?, 'in', id, ? FROM customers WHERE id = ? AND shop_id = ? ON CONFLICT DO NOTHING`, publicId(), shopId, now, customerRowId, shopId];
export const supplierAccount = ({ shopId, name, nameKey, now }) => [
  [`INSERT INTO suppliers (public_id, shop_id, name, name_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`, publicId(), shopId, name, nameKey, now, now],
  [`INSERT INTO accounts (public_id, shop_id, side, supplier_id, created_at) SELECT ?, ?, 'out', id, ? FROM suppliers WHERE shop_id = ? AND name_key = ? ON CONFLICT DO NOTHING`, publicId(), shopId, now, shopId, nameKey]];

/** One line of history. account, supplierBill and amountPaise: a value, or [sql, ...args]. */
export function entry({ shopId, account, now, day, kind, amountPaise, invoiceId = null, supplierBill = null, forOpening = false, part = 1, withBill = false, undoOf = null, pair = '', how = '', note = '', userId, userName = '' }) {
  const sel = (x) => (Array.isArray(x) ? x : ['?', x]); const [aSql, ...aArgs] = sel(account); const [bSql, ...bArgs] = sel(supplierBill); const [mSql, ...mArgs] = sel(amountPaise);
  return [`INSERT INTO account_entries (public_id, shop_id, account_id, at, day, kind, amount_paise, invoice_id, supplier_bill_id, for_opening, part, with_bill, undo_of, pair, how, note, user_id, user_name)
    VALUES (?, ?, ${aSql}, ?, ?, ?, ${mSql}, ?, ${bSql}, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  publicId(), shopId, ...aArgs, now, day, kind, ...mArgs, invoiceId, ...bArgs, forOpening ? 1 : 0, part, withBill ? 1 : 0, undoOf, pair, how, note, userId, userName];
}

/** Added to the END of the bill's own batch. customerRowId null: a typed name, which is always paid in full. */
export function sale({ shopId, invoiceId, customerRowId, totalPaise, paidPaise, how, day, userId, userName, now, later = 0, part = 1, paidDay = day }) {
  if (!customerRowId || !totalPaise) return [[`INSERT INTO bill_money (invoice_id, shop_id, state, how, later) VALUES (?, ?, 'counter', ?, ?)`, invoiceId, shopId, how, later]];
  const o = { shopId, account: [byCustomer, customerRowId], now, invoiceId, part, userId, userName };
  return [customerAccount({ shopId, customerRowId, now }),
    [`INSERT INTO bill_money (invoice_id, shop_id, state, account_id, how, later) VALUES (?, ?, 'account', ${byCustomer}, ?, ?)
      ON CONFLICT (invoice_id) DO UPDATE SET state = 'account', account_id = excluded.account_id, how = excluded.how, later = 1 WHERE state = 'counter'`, invoiceId, shopId, customerRowId, how, later],
    entry({ ...o, day, kind: 'bill', amountPaise: totalPaise }),
    ...(paidPaise ? [entry({ ...o, day: paidDay, kind: 'payment', amountPaise: -paidPaise, withBill: true, how })] : [])];
}
/**
 * What the Cancel box needs, and the cancel itself reads again just before its batch: null (no account), or what is paid on
 * this bill, from any payment, and what they owe on other bills. For a cancelled bill: what was given back at the cancel or later for it.
 */
/** An old bill whose money isn't recorded may be inside an old balance: the Cancel box says "If this bill is in the old balance, correct that too." Null, or { day, owedPaise }. */
export async function inOpening(db, { shopId, invoiceId }) {
  const a = await db.get('SELECT a.id, i.date FROM invoices i JOIN accounts a ON a.customer_id = i.customer_id LEFT JOIN bill_money m ON m.invoice_id = i.id WHERE i.id = ? AND i.shop_id = ? AND m.invoice_id IS NULL', invoiceId, shopId); if (!a) return null;
  const op = settle(await entriesOf(db, Number(a.id))).items.find((x) => x.kind === 'opening' && x.day >= a.date); return op ? { day: op.day, owedPaise: op.owedPaise } : null;
}
/** Bills made after this one with money typed on them: the right bill may have been made first, with the same cash. */
const laterPaid = (all, invoiceId) => { const live = liveOf(all); const b = all.filter((x) => x.kind === 'bill' && x.invoiceId === invoiceId).pop(); return live.filter((x) => x.kind === 'payment' && x.withBill && x.id > b.id && x.invoiceId && x.invoiceId !== invoiceId && live.some((y) => y.kind === 'bill' && y.invoiceId === x.invoiceId)); };
export async function cancelMoney(db, { shopId, invoiceId }) {
  const m = await db.get("SELECT account_id FROM bill_money WHERE invoice_id = ? AND shop_id = ? AND state = 'account'", invoiceId, shopId); if (!m) return null;
  const all = await entriesOf(db, Number(m.account_id)); const s = settle(all); const it = s.items.find((x) => x.kind === 'bill' && x.ref === `i${invoiceId}`); const mine = liveOf(all).filter((x) => x.invoiceId === invoiceId);
  return { accountRowId: Number(m.account_id), paidPaise: it?.paidPaise ?? 0, owedElsewherePaise: s.owedPaise - (it?.owedPaise ?? 0), givenBackPaise: mine.filter((x) => x.kind === 'returned').reduce((n, x) => n + x.amountPaise, 0),
    last: all[all.length - 1]?.id ?? 0, lines: 1 + mine.filter((x) => x.kind === 'reduced').length,
    later: it ? laterPaid(all, invoiceId) : [] };
}
/** givenBack: paise, the cash the person said they handed back. It may be all that was paid on this bill even when they owe on others: those dues then stay. */
export function checkGivenBack(money, givenBackPaise) {
  amountOf(givenBackPaise); const max = money?.paidPaise ?? 0;
  if (givenBackPaise > max) no(409, 'give_back_changed', 'That is more than was paid on this bill.', { paidPaise: max });
}
/** The last statement of every cancel by a page that asked: 'keep', 'back', 'other', 'same', or 'none' when nothing was paid. Without it the bill stays 'open' and is asked about later. */
export const cancelAnswer = ({ shopId, invoiceId, answer }) => ['UPDATE bill_money SET cancel_answer = ? WHERE invoice_id = ? AND shop_id = ?', answer, invoiceId, shopId];
const OTHER = 'It pays another customer\'s bill';
const unchanged = '(SELECT COUNT(*) FROM account_entries WHERE account_id = ? AND id > ?) = ?'; // only the cancel's own lines were added since cancelMoney read the account
/**
 * Added to the END of a cancel's batch when cash was given back. other: no cash moved, it pays another customer's bill (a
 * bill made on the wrong customer, or moved to the list with GSTIN): the same line, with that as its note. If the account changed after cancelMoney read it, the amount
 * becomes 0, the database refuses it (entry_amount) and the whole cancel is refused: answer 409 give_back_changed.
 */
export const cancelGiveBack = ({ shopId, invoiceId, money, givenBackPaise, now, day, how = 'cash', other = false, userId, userName }) => [
  `INSERT INTO account_entries (public_id, shop_id, account_id, at, day, kind, amount_paise, invoice_id, how, note, user_id, user_name)
    VALUES (?, ?, ?, ?, ?, 'returned', CASE WHEN ${unchanged} THEN ? ELSE 0 END, ?, ?, ?, ?, ?)`,
  publicId(), shopId, money.accountRowId, now, day, money.accountRowId, money.last, money.lines, givenBackPaise, invoiceId, other ? '' : how, other ? OTHER : 'Bill cancelled', userId, userName];
/**
 * The other answer at a cancel: the cash of this bill is the cash typed on a later one (one of money.later). That line is
 * taken off there, and what was typed above this bill's money is put back. This bill's money then pays it by itself.
 */
export function sameMoney({ invoiceId, money, laterInvoiceId, now, day, userId, userName }) {
  const e = money.later.find((x) => x.invoiceId === laterInvoiceId); if (!e) no(409, 'give_back_changed', 'That bill has changed. Look again.', { paidPaise: money.paidPaise });
  const rest = -e.amountPaise - money.paidPaise; const p = { shopId: e.shopId, now, userId, userName, reason: SAME };
  return [undoLine(e, p, [`CASE WHEN ${unchanged} THEN ? ELSE 0 END`, money.accountRowId, money.last, money.lines, -e.amountPaise], invoiceId), ...(rest > 0 ? [entry({ shopId: e.shopId, account: e.accountId, now, day, kind: 'payment', amountPaise: -rest, invoiceId: e.invoiceId, withBill: true, how: e.how, note: SAME, pair: invoiceId, userId, userName })] : [])];
}
export const isGiveBackClash = (e) => /entry_amount|undo_mismatch|account_entries\.undo_of/.test(String(e?.message));

/**
 * What the shop knows of this supplier bill, read before a delivery is saved: null, or { rowId, id, part (the highest used),
 * totalPaise (null: none, or taken off again), paidPaise (live money already on it) }.
 */
export async function knownBill(db, { shopId, nameKey, billNo, fy }) {
  const noKey = billNoKey(billNo); if (!nameKey || !noKey) return null;
  const r = await db.get(`SELECT b.id, b.public_id, COALESCE((SELECT MAX(part) FROM account_entries WHERE supplier_bill_id = b.id AND kind = 'supplier_bill'), 0) AS part,
      (SELECT e.amount_paise FROM account_entries e WHERE e.supplier_bill_id = b.id AND e.kind = 'supplier_bill' AND ${LIVE}) AS total,
      (SELECT COALESCE(-SUM(e.amount_paise), 0) FROM account_entries e WHERE e.supplier_bill_id = b.id AND e.kind IN ('payment', 'settled') AND ${LIVE}) AS paid
    FROM supplier_bills b WHERE b.account_id = ${bySupplier} AND b.bill_no_key = ? AND b.fy = ?`, shopId, nameKey, noKey, fy);
  return r ? { rowId: Number(r.id), id: r.public_id, part: Number(r.part), totalPaise: r.total == null ? null : Number(r.total), paidPaise: Number(r.paid) } : null;
}
/** Deliveries of this very bill that aren't linked yet (its total was typed with a later part). billKey is the app's own, by its index; the number is compared again here. */
export async function unlinked(db, { shopId, billKey, billNo }) {
  if (!billKey) return [];
  return (await db.all('SELECT public_id, bill_no FROM stock_receipts WHERE shop_id = ? AND bill_key = ? AND supplier_bill_id IS NULL', shopId, billKey)).filter((r) => billNoKey(r.bill_no) === billNoKey(billNo)).map((r) => r.public_id);
}
/** For supplier-bills/check: the same number, known in another financial year (a bill of 28 March typed with an April date). Null, or { billNo, day, totalPaise }. */
export async function otherYear(db, { shopId, nameKey, billNo, fy }) {
  const noKey = billNoKey(billNo); if (!nameKey || !noKey) return null;
  const r = await db.get(`SELECT b.bill_no, b.bill_date, (SELECT e.amount_paise FROM account_entries e WHERE e.supplier_bill_id = b.id AND e.kind = 'supplier_bill' AND ${LIVE}) AS total FROM supplier_bills b WHERE b.account_id = ${bySupplier} AND b.bill_no_key = ? AND b.fy <> ? ORDER BY b.bill_date DESC LIMIT 1`, shopId, nameKey, noKey, fy);
  return r ? { billNo: r.bill_no, day: r.bill_date, totalPaise: r.total == null ? null : Number(r.total) } : null;
}
/** The rest a supplier bill's money is checked against, read with knownBill: money paid in advance, the old balance's day, and the same total typed a moment ago without a number. */
export async function supplierState(db, { shopId, nameKey, billNo, billDate, fy, totalPaise, paidPaise = 0, now, today, knownRowId = null }) {
  const a = await db.get(`SELECT id FROM accounts WHERE id = ${bySupplier}`, shopId, nameKey); if (!a) return { theirsPaise: 0, openingDay: null, same: null };
  const all = await entriesOf(db, Number(a.id)); const live = liveOf(all); const noKey = billNoKey(billNo); const day = billDate || today;
  // The same bill typed another way: the same total, and the same date, or the same number in another financial year, or (no number) a moment ago.
  const known = new Map((await db.all('SELECT id, bill_no, bill_no_key, fy, bill_date FROM supplier_bills WHERE account_id = ?', a.id)).map((r) => [Number(r.id), r]));
  const same = live.filter((x) => x.kind === 'supplier_bill' && x.amountPaise === totalPaise && x.supplierBillId !== knownRowId).filter((x) => { const b = known.get(x.supplierBillId); return b.bill_date === day || (noKey && b.bill_no_key === noKey && b.fy !== fy) || (!noKey && x.at > now - REPEAT_MS); }).pop();
  // Paid under Add payment since their last bill, and the very same amount is typed as paid now: maybe the money for this bill.
  const lastBill = live.filter((x) => x.kind === 'supplier_bill').pop()?.id ?? 0; const since = general(all).filter((x) => x.id > lastBill).map((x) => -x.amountPaise); const justPaid = matches(since, paidPaise);
  // Money paid for a bill whose total was taken off in the last 7 days (a wrong number): it went to their other bills.
  const off = new Set(all.filter((x) => x.kind === 'undo' && x.at > now - 7 * 864e5 && all.find((y) => y.id === x.undoOf).kind === 'supplier_bill').map((x) => x.supplierBillId)); for (const x of live) if (x.kind === 'supplier_bill') off.delete(x.supplierBillId); off.delete(knownRowId);
  const loose = live.filter((x) => ['payment', 'settled'].includes(x.kind) && off.has(x.supplierBillId)).reduce((n, x) => n - x.amountPaise, 0);
  return { theirsPaise: Math.max(loose, justPaid, besides(all, settle(all).extraPaise, `s${knownRowId}`)), openingDay: live.find((x) => x.kind === 'opening')?.day ?? null, same: same ? { at: same.at, billNo: known.get(same.supplierBillId).bill_no, day: known.get(same.supplierBillId).bill_date } : null };
}
/** The checks for a supplier bill's money, before anything is saved. seenPaid (paise): the money already on this bill that the person was shown. today: when no bill date is typed. */
export function checkDelivery({ supplier, nameKey, billNo, billDate, totalPaise, paidPaise, how, known, state, today, seenPaid = 0, newMoney, okOpening, okRepeat, checkDay }) {
  if (!supplier || !nameKey) no(400, 'supplier', 'Type the supplier\'s name.');
  if (billNo && !billDate) no(400, 'day', 'Pick the date on the supplier\'s bill.');
  if (billDate) dayIn({ checkDay }, billDate);
  amountOf(totalPaise); paidOf(paidPaise, totalPaise); howOf(how);
  if (known?.totalPaise != null) no(409, 'bill_total_known', 'This bill\'s total is already recorded. Save the stock without it.');
  if (known && known.paidPaise !== seenPaid) no(409, 'already_paid', 'Some money is already recorded for this bill. Type only what was paid besides.', { paidPaise: known.paidPaise });
  if (paidPaise > 0 && state.theirsPaise > 0 && newMoney !== true) no(409, 'has_extra', 'This supplier already has money of yours. Say whether this is new money.', { extraPaise: state.theirsPaise });
  if (state.openingDay && state.openingDay >= (billDate || today) && !okOpening) no(409, 'has_opening', 'The old balance of this supplier is dated on or after this bill. If the bill is already in it, don\'t add it again.');
  if (state.same && !okRepeat) no(409, 'looks_repeated', 'A bill of the same amount from this supplier is already here. Is it the same bill?', state.same);
}
/** Added to the END of the delivery's own batch, only when a total was typed (or alone, for "Add a bill"). receipts: this delivery and the unlinked ones. */
export function delivery({ shopId, receipts = [], supplier, nameKey, billNo = '', billDate, fy, totalPaise, paidPaise, how, today, userId, userName, now, known = null }) {
  const account = [bySupplier, shopId, nameKey]; const id = known?.id || publicId(); const day = billDate || today;
  const o = { shopId, account, now, supplierBill: ['(SELECT id FROM supplier_bills WHERE public_id = ?)', id], part: (known?.part || 0) + 1, userId, userName };
  return [...supplierAccount({ shopId, name: supplier, nameKey, now }),
    ...(known ? [] : [[`INSERT INTO supplier_bills (public_id, shop_id, account_id, bill_no, bill_no_key, bill_date, fy, created_at) VALUES (?, ?, ${bySupplier}, ?, ?, ?, ?, ?)`, id, shopId, shopId, nameKey, billNo, billNoKey(billNo), day, fy, now]]),
    entry({ ...o, day, kind: 'supplier_bill', amountPaise: totalPaise }),
    ...(paidPaise ? [entry({ ...o, day: today, kind: 'payment', amountPaise: -paidPaise, withBill: true, how })] : []),
    ...receipts.map((r) => linkReceipt({ shopId, receiptPublicId: r, supplierBillId: id }))];
}
/** Another part of a bill whose total is known, no money typed: the delivery is only linked to it. */
export const linkReceipt = ({ shopId, receiptPublicId, supplierBillId }) => [
  'UPDATE stock_receipts SET supplier_bill_id = (SELECT id FROM supplier_bills WHERE public_id = ? AND shop_id = ?) WHERE public_id = ? AND shop_id = ?', supplierBillId, shopId, receiptPublicId, shopId];
/** The database refused a total because another device recorded it a moment ago. Checked BEFORE any other UNIQUE message. */
export const isTotalClash = (e) => /supplier_bill_known/.test(String(e?.message)) || (/UNIQUE/i.test(String(e?.message)) && /supplier_bills|account_entries/.test(String(e?.message)));

// ---- reads -----------------------------------------------------------------------------------------------------
const toEntry = (r) => ({ id: Number(r.id), shopId: Number(r.shop_id), publicId: r.public_id, accountId: Number(r.account_id), at: Number(r.at), day: r.day, kind: r.kind, amountPaise: Number(r.amount_paise), invoiceId: r.invoice_id, supplierBillId: r.supplier_bill_id == null ? null : Number(r.supplier_bill_id),
  forOpening: Number(r.for_opening) === 1, part: Number(r.part), withBill: Number(r.with_bill) === 1, undoOf: r.undo_of == null ? null : Number(r.undo_of), pair: r.pair, how: r.how, note: r.note, userId: r.user_id, userName: r.user_name });
export const entriesOf = async (db, accountRowId) => (await db.all('SELECT * FROM account_entries WHERE account_id = ? ORDER BY id', accountRowId)).map(toEntry);
const accountOf = async (db, shopId, pid) => { const a = await db.get('SELECT * FROM accounts WHERE public_id = ? AND shop_id = ?', String(pid), shopId); if (!a) no(404, 'not_found', 'That account does not exist.'); return { rowId: Number(a.id), side: a.side, balancePaise: Number(a.balance_paise) }; };
/** What was paid or settled, minus what was given back: no more than this can ever be given back. */
export const cashIn = (all) => Math.max(0, liveOf(all).reduce((n, x) => n + (['payment', 'settled', 'returned'].includes(x.kind) ? -x.amountPaise : 0), 0));
/** Payments that name no bill and weren't typed together with one: they went to the oldest dues, whatever they were really for. */
const general = (all, kinds = ['payment']) => liveOf(all).filter((x) => kinds.includes(x.kind) && !refOf(x));
/**
 * (Agency's second reading, A.) Money paid to or by an account without a bill named, since `since`: [{ day, amountPaise }],
 * newest first. Shown beside Paid now as a line to read, never a question: "₹20,000 was paid on 1 Dec. If it was for this
 * bill, don't count it again."
 */
export const paidAhead = (all, since) => general(all).filter((x) => x.at >= since).map((x) => ({ day: x.day, amountPaise: -x.amountPaise })).reverse();
export async function supplierPaidAhead(db, { shopId, nameKey, now }) {
  const a = await db.get(`SELECT id FROM accounts WHERE id = ${bySupplier}`, shopId, nameKey);
  return a ? paidAhead(await entriesOf(db, Number(a.id)), now - 30 * 864e5) : [];
}
/** The amount, if it is one of these or all of them together. */
const matches = (amounts, paid) => (paid > 0 && (amounts.includes(paid) || amounts.reduce((n, x) => n + x, 0) === paid) ? paid : 0);
/**
 * The account as it stood just before an entry, without what turned out to be typed wrong (undone since). A let-off that a
 * cancel took back wasn't wrong: it counted until then, whichever bill it was on.
 */
function before(all, id) {
  const cancelledAt = new Map(all.filter((x) => x.kind === 'bill_cancelled').map((x) => [x.invoiceId, x.at]));
  const gone = new Set(all.filter((x) => x.undoOf != null && (x.id < id || !(x.invoiceId && cancelledAt.get(x.invoiceId) === x.at && !x.note))).map((x) => x.undoOf));
  return settle(all.filter((x) => x.id < id && x.kind !== 'undo' && !gone.has(x.id)));
}
/** What was paid on a bill just before it was cancelled, by any payment. */
const paidAtCancel = (all, c) => before(all, c.id).items.find((x) => x.ref === `i${c.invoiceId}`)?.paidPaise ?? 0;
/**
 * What is still kept of the money of each cancelled bill, in the order things happened: [{ id, invoiceId, at, day, paise }].
 * Money given back lowers it only as far as it can belong to it: never a bill cancelled later; a give-back at a cancel only
 * that very bill; any other give-back first uses up the money that was left over from elsewhere, then the oldest cancelled
 * bill. When in doubt money counts as kept, so that a question is asked. `last`: bills whose own question is still open, lowered last.
 * sure: the other way round, for what staff may give without the owner: every give-back counts, and money that went from
 * one cancelled bill to the next counts once.
 */
export function keptBy(all, { sure = false, last = [] } = {}) {
  const live = new Set(liveOf(all).map((x) => x.id)); const byId = new Map(all.map((x, i) => [x.id, i])); const kept = [];
  // A corrected give-back stands where the first one stood (the line before it undoes that one).
  const born = (x) => { const u = all[byId.get(x.id) - 1]; const e = u?.kind === 'undo' && u.at === x.at && all[byId.get(u.undoOf)]; return e && e.kind === 'returned' ? born(e) : x.id; };
  const lower = (list, paise) => { let left = paise; for (const k of list) { const take = Math.min(left, k.paise); k.paise -= take; left -= take; } }; const total = () => kept.reduce((n, k) => n + k.paise, 0);
  const steps = all.filter((x) => x.kind === 'bill_cancelled' || (x.kind === 'returned' && live.has(x.id)) || x.note === SAME).map((x) => ({ x, pos: x.kind === 'returned' ? born(x) : x.id })).sort((a, b) => a.pos - b.pos);
  for (const { x, pos } of steps) {
    if (x.kind === 'bill_cancelled') {
      const paid = paidAtCancel(all, x); if (sure) lower([...kept].reverse(), Math.max(0, paid - moneyFor(all.filter((y) => y.id < x.id), `i${x.invoiceId}`)));
      kept.push({ id: x.id, invoiceId: x.invoiceId, at: x.at, day: x.day, paise: paid });
    } else if (x.note === SAME) { const k = kept.find((y) => y.invoiceId === x.pair); if (k) k.paise -= x.amountPaise; /* the line taken off, then the rest put back: together never more than was paid */ } else {
      const own = kept.find((k) => k.invoiceId === x.invoiceId); if (own) { lower([own], x.amountPaise); continue; }
      const order = sure ? [...kept].reverse() : [...kept.filter((k) => !last.includes(k.invoiceId)), ...kept.filter((k) => last.includes(k.invoiceId))];
      lower(order, x.amountPaise - (sure ? 0 : Math.min(x.amountPaise, Math.max(0, before(all, pos).extraPaise - total()))));
    }
  }
  return kept;
}
/**
 * Money of a customer's that a new bill could count twice. extraPaise: with the shop now. keptPaise: what is kept (keptBy)
 * of bills cancelled in the last 7 days, even where it has gone to their other bills. The next bill dated on or after the
 * cancel ends the question. staffPaise: how much of it is sure, for staff who may not give credit. recent: amounts typed
 * under Add payment in the last 24 hours, since their last bill.
 */
export function theirMoneyOf(all, now) {
  const ask = new Set(all.filter((x) => x.kind === 'bill_cancelled' && x.at > now - 7 * 864e5 && !all.some((y) => y.kind === 'bill' && y.id > x.id && y.day >= x.day)).map((x) => x.id));
  const of = (opts) => (ask.size ? keptBy(all, opts).filter((k) => ask.has(k.id) && k.paise > 0) : []); const sum = (list) => Math.min(list.reduce((n, k) => n + k.paise, 0), cashIn(all)); const mine = of({});
  const lastBill = liveOf(all).filter((x) => x.kind === 'bill').pop()?.id ?? 0; const amounts = general(all).filter((x) => x.id > lastBill && x.at > now - 864e5).map((x) => -x.amountPaise);
  return { extraPaise: settle(all).extraPaise, keptPaise: sum(mine), staffPaise: sum(of({ sure: true })), invoiceId: mine[mine.length - 1]?.invoiceId ?? null, recent: amounts.length > 1 ? [...amounts, amounts.reduce((n, x) => n + x, 0)] : amounts };
}
/** Cancelled bills with money nobody was asked about (cancel_answer 'open'), for one account or the whole shop: [{ invoiceId, number, day, accountRowId, paidPaise }]. Few by nature. */
export async function openCancels(db, { shopId, accountRowId = null }) {
  const rows = await db.all(`SELECT m.invoice_id, m.account_id, i.number, i.date FROM bill_money m JOIN invoices i ON i.id = m.invoice_id WHERE m.cancel_answer = 'open' AND m.shop_id = ?${accountRowId ? ' AND m.account_id = ?' : ''}`, shopId, ...(accountRowId ? [accountRowId] : []));
  const out = [];
  for (const id of new Set(rows.map((r) => Number(r.account_id)))) {
    const all = await entriesOf(db, id); const ids = rows.map((r) => r.invoice_id); let left = cashIn(all);
    for (const k of keptBy(all, { last: ids })) { const r = rows.find((y) => y.invoice_id === k.invoiceId); if (!r) continue; const open = Math.min(k.paise, left); left -= open; if (open > 0) out.push({ invoiceId: k.invoiceId, number: r.number, day: r.date, accountRowId: id, paidPaise: open }); }
  }
  return out;
}
/** Of the money left over, what may be from elsewhere than from payments already meant for this bill. */
const besides = (all, extraPaise, ref) => Math.min(extraPaise, liveOf(all).filter((x) => ['payment', 'settled'].includes(x.kind) && refOf(x) !== ref).reduce((n, x) => n - x.amountPaise, 0));
export const theirMoney = async (db, customerRowId, now) => { const a = await db.get('SELECT id, shop_id FROM accounts WHERE customer_id = ?', customerRowId); return a ? { ...theirMoneyOf(await entriesOf(db, Number(a.id)), now), open: await openCancels(db, { shopId: Number(a.shop_id), accountRowId: Number(a.id) }) } : { extraPaise: 0, keptPaise: 0, staffPaise: 0, invoiceId: null, recent: [], open: [] }; };

/** The list. show: 'open' (balance not 0) or 'settled'. A search looks in both. Never polled. */
export async function list(db, { shopId, side, show = 'open', q = '', limit = 200 }) {
  const by = new Map(); // the accounts whose history changed since the last look: one read, not one each
  for (const r of await db.all('SELECT e.* FROM accounts a JOIN account_entries e ON e.account_id = a.id WHERE a.shop_id = ? AND a.side = ? AND a.balance_paise <> 0 AND a.stale = 1 ORDER BY e.id', shopId, side)) { const e = toEntry(r); by.set(e.accountId, [...(by.get(e.accountId) || []), e]); }
  if (by.size) await db.batch([...by].map(([id, es]) => { const s = settle(es); // written only if nothing was added meanwhile
    return ['UPDATE accounts SET oldest_day = ?, open_items = ?, stale = 0 WHERE id = ? AND ? = (SELECT MAX(id) FROM account_entries WHERE account_id = ?)', s.oldestDay, s.openItems, id, es[es.length - 1].id, id]; }));
  const like = `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return (await db.all(`SELECT a.public_id, a.balance_paise, a.oldest_day, a.open_items, COALESCE(c.name, s.name) AS name, COALESCE(c.phone, s.phone) AS phone, c.city, c.book, d.customer_id AS dealer
    FROM accounts a LEFT JOIN customers c ON c.id = a.customer_id LEFT JOIN dealers d ON d.customer_id = a.customer_id LEFT JOIN suppliers s ON s.id = a.supplier_id
    WHERE a.shop_id = ? AND a.side = ? AND ${q ? "(COALESCE(c.name_key, s.name) LIKE ? ESCAPE '\\' OR REPLACE(COALESCE(c.phone, s.phone), ' ', '') LIKE ? ESCAPE '\\')" : show === 'settled' ? 'a.balance_paise = 0' : 'a.balance_paise <> 0'}
    ORDER BY a.balance_paise = 0, a.balance_paise < 0, a.oldest_day IS NULL, a.oldest_day, a.id LIMIT ?`, shopId, side, ...(q ? [like, like.replace(/ /g, '')] : []), limit))
    .map((r) => ({ id: r.public_id, name: r.name, phone: r.phone, city: r.city, book: r.book, dealer: r.dealer != null, owedPaise: Math.max(0, Number(r.balance_paise)), extraPaise: Math.max(0, -Number(r.balance_paise)), oldestDay: Number(r.balance_paise) > 0 ? r.oldest_day : null, openItems: Number(r.balance_paise) > 0 ? Number(r.open_items) : 0 }));
}
/** The figures on top of a list, over every account and not only those shown. */
export const totals = async (db, { shopId, side }) => { const r = await db.get('SELECT COALESCE(SUM(MAX(balance_paise, 0)), 0) AS owed, COALESCE(SUM(MAX(-balance_paise, 0)), 0) AS extra, COUNT(*) AS n FROM accounts WHERE shop_id = ? AND side = ? AND balance_paise <> 0', shopId, side); return { owedPaise: Number(r.owed), extraPaise: Number(r.extra), accounts: Number(r.n) }; };
/** Bills saved since credit was first switched on, without their money recorded. Nothing drops off this list by itself. after: { at, id } of the last one shown. */
export const notRecorded = (db, { shopId, after = { at: 0, id: '' }, limit = 51 }) => db.all(`SELECT i.id, i.number, i.date, i.total_paise, i.created_at FROM credit_state c JOIN invoices i ON i.shop_id = c.shop_id AND i.created_at >= c.since
  WHERE c.shop_id = ? AND i.status = 'saved' AND (i.created_at > ? OR (i.created_at = ? AND i.id > ?)) AND NOT EXISTS (SELECT 1 FROM bill_money m WHERE m.invoice_id = i.id) ORDER BY i.created_at, i.id LIMIT ?`, shopId, after.at, after.at, after.id, limit);
export const firstOn = ({ shopId, now }) => ['INSERT INTO credit_state (shop_id, since) VALUES (?, ?) ON CONFLICT DO NOTHING', shopId, now];

// ---- steps: each looks for its key, reads, checks and writes in ONE write transaction -------------------------------
/** o.key, o.hash: the request key (checked with isRequestKey before) and the fingerprint of the ADDRESS (the account, entry or bill it is for) and the body without its key and its answers to questions (ok…, seen…, newMoney). The key is looked for first, so the same press sent again gets the first answer and never a refusal. */
async function step(db, o, kind, fn) {
  return db.transaction(async (tx) => {
    const hit = await tx.get('SELECT kind, result, body_hash FROM request_keys WHERE shop_id = ? AND key = ?', o.shopId, o.key);
    if (hit) { if (hit.kind !== kind) no(400, 'key_reused', 'Reload the page and try again.'); if (hit.body_hash !== o.hash) no(409, 'repeat_changed', 'This was already saved a moment ago, before your change. Your change was not saved.'); return { ...JSON.parse(hit.result), replayed: true }; }
    const p = { ...o, now: o.clock() }; const { statements, result } = await fn(tx, p);
    await tx.batch([...statements, ...(o.also || []), ['INSERT INTO request_keys (shop_id, key, kind, result, created_at, body_hash) VALUES (?, ?, ?, ?, ?, ?)', o.shopId, o.key, kind, JSON.stringify(result), p.now, o.hash]]);
    return result;
  });
}
const REPEAT_MS = 10 * 60 * 1000;
/** Another person, or a second press on another device, typed the same a moment ago. No upper limit on the time: two servers' clocks differ. */
async function askRepeat(tx, o, accountRowId, kind) {
  if (o.okRepeat) return;
  // A let-off over several bills is several lines with one time: compared as one.
  const e = await tx.get(`SELECT e.at, e.user_name FROM account_entries e WHERE e.account_id = ? AND e.kind = ? AND e.at > ? AND ${LIVE} GROUP BY e.at${kind === 'reduced' ? '' : ', e.id'} HAVING abs(SUM(e.amount_paise)) = ? ORDER BY e.at DESC LIMIT 1`, accountRowId, kind, o.now - REPEAT_MS, o.amountPaise);
  if (e) no(409, 'looks_repeated', `${e.user_name || 'Someone'} added the same amount a moment ago. Add it again?`, { at: Number(e.at) });
}
/** The answer to "keep the rest?" counts only for the figure it was asked about. */
const askExtra = (o, extraPaise) => { if (extraPaise > 0 && o.okExtraPaise !== extraPaise) no(409, 'more_than_owed', 'That is more than is owed. Keep the rest for the next bill?', { extraPaise }); };
const pinOf = (it) => (it.ref === 'o' ? { forOpening: true } : it.ref[0] === 'i' ? { invoiceId: it.ref.slice(1) } : { supplierBill: Number(it.ref.slice(1)) });
const pinned = async (tx, a, itemId) => { if (!itemId) return {}; const it = settle(await entriesOf(tx, a.rowId)).items.find((x) => x.id === itemId && x.ref); if (!it) no(409, 'bill_gone', 'That bill is cancelled or not on this account any more.'); return pinOf(it); };
const base = (o, a) => ({ shopId: o.shopId, account: a.rowId, now: o.now, day: o.day, how: o.how || '', note: o.note || '', userId: o.userId, userName: o.userName });
const reasonOf = (r) => { if (!String(r ?? '').trim()) no(400, 'reason', 'Write the reason.'); };

export const addPayment = (db, o) => step(db, o, 'credit_payment', async (tx, p) => {
  amountOf(p.amountPaise); dayIn(p, p.day); howOf(p.how); const a = await accountOf(tx, p.shopId, p.accountId); const pin = await pinned(tx, a, p.itemId);
  await askRepeat(tx, p, a.rowId, 'payment'); askExtra(p, p.amountPaise - Math.max(0, a.balancePaise));
  return { statements: [entry({ ...base(p, a), kind: 'payment', amountPaise: -p.amountPaise, ...pin })], result: { balancePaise: a.balancePaise - p.amountPaise } };
});
/** Cash handed over is recorded as it was, never more than they ever paid. Beyond what is left over it makes their bills owed again: asked. */
function checkBack(o, amountPaise, max, extra, wasPaise = 0) {
  if (amountPaise > max) no(409, 'nothing_to_return', 'That is more than they have paid.', { maxPaise: max });
  const owe = amountPaise - extra; if (owe > 0 && amountPaise > wasPaise && o.okOwePaise !== owe) no(409, 'pays_bills', 'Part of that money has paid their bills. Given back, those are owed again.', { extraPaise: extra, owePaise: owe });
}
export const giveBack = (db, o) => step(db, o, 'credit_return', async (tx, p) => {
  amountOf(p.amountPaise); dayIn(p, p.day); howOf(p.how); const a = await accountOf(tx, p.shopId, p.accountId); const all = await entriesOf(tx, a.rowId);
  checkBack(p, p.amountPaise, cashIn(all), Math.max(0, -a.balancePaise)); await askRepeat(tx, p, a.rowId, 'returned');
  return { statements: [entry({ ...base(p, a), kind: 'returned', amountPaise: p.amountPaise })], result: { balancePaise: a.balancePaise + p.amountPaise } };
});
/** Settled without cash: goods sent back to a supplier. Worth money, so for a supplier it may go beyond what is owed (asked). */
export const settleOther = (db, o) => step(db, o, 'credit_settled', async (tx, p) => {
  amountOf(p.amountPaise); dayIn(p, p.day); reasonOf(p.note); const a = await accountOf(tx, p.shopId, p.accountId); const over = p.amountPaise - Math.max(0, a.balancePaise);
  if (a.side === 'in' && over > 0) no(409, 'too_much', 'That is more than is owed.', { owedPaise: Math.max(0, a.balancePaise) }); const pin = await pinned(tx, a, p.itemId); await askRepeat(tx, p, a.rowId, 'settled'); askExtra(p, over);
  return { statements: [entry({ ...base(p, a), how: '', kind: 'settled', amountPaise: -p.amountPaise, ...pin })], result: { balancePaise: a.balancePaise - p.amountPaise } };
});
/** A customer who also supplies: one amount off both accounts, in one write, never more than the smaller balance. */
export const setOff = (db, o) => step(db, o, 'credit_set_off', async (tx, p) => {
  amountOf(p.amountPaise); dayIn(p, p.day); const c = await accountOf(tx, p.shopId, p.customerAccountId); const s = await accountOf(tx, p.shopId, p.supplierAccountId); if (c.side !== 'in' || s.side !== 'out') no(404, 'not_found', 'That account does not exist.');
  const max = Math.max(0, Math.min(c.balancePaise, s.balancePaise)); if (p.amountPaise > max) no(409, 'too_much', 'That is more than the smaller of the two amounts.', { owedPaise: max }); await askRepeat(tx, p, c.rowId, 'settled');
  const pair = publicId(); const line = (a) => entry({ ...base({ ...p, how: '', note: p.note || 'Set off' }, a), kind: 'settled', amountPaise: -p.amountPaise, pair });
  return { statements: [line(c), line(s)], result: { customerBalancePaise: c.balancePaise - p.amountPaise, supplierBalancePaise: s.balancePaise - p.amountPaise } };
});
/** Let off: never more than is owed, and always on the bills themselves, oldest first (one line for each), so that it lapses with them. */
export const letOff = (db, o) => step(db, o, 'credit_let_off', async (tx, p) => {
  amountOf(p.amountPaise); dayIn(p, p.day); reasonOf(p.note); const a = await accountOf(tx, p.shopId, p.accountId);
  const s = settle(await entriesOf(tx, a.rowId)); const items = s.items.filter((x) => x.ref && x.owedPaise > 0 && (!p.itemId || x.id === p.itemId)); const can = items.reduce((n, x) => n + x.owedPaise, 0);
  if (p.amountPaise > can) no(409, 'too_much', s.items.some((x) => !x.ref && x.owedPaise > 0) ? 'That is more than is owed on bills. Money given back that is owed again can\'t be let off: correct that line.' : 'That is more than is owed.', { owedPaise: can }); await askRepeat(tx, p, a.rowId, 'reduced');
  let left = p.amountPaise; const st = [];
  for (const it of items) { const take = Math.min(left, it.owedPaise); if (take) st.push(entry({ ...base(p, a), how: '', kind: 'reduced', amountPaise: -take, ...pinOf(it) })); left -= take; }
  return { statements: st, result: { balancePaise: a.balancePaise - p.amountPaise } };
});
/** Bills already on the account that may be inside an old balance dated on or after them: asked, in whichever order they were typed. */
function askBills(p, items, day) {
  const in_ = items.filter((x) => ['bill', 'supplier_bill'].includes(x.kind) && x.day <= day && x.owedPaise > 0); const sum = in_.reduce((n, x) => n + x.owedPaise, 0);
  if (sum && p.okBillsPaise !== sum) no(409, 'bills_before', 'Bills up to this day are already on this account. Leave them out of the old balance.', { count: in_.length, owedPaise: sum });
}
export const addOpening = (db, o) => step(db, o, 'credit_opening', async (tx, p) => {
  amountOf(p.amountPaise); dayIn(p, p.day); const a = await accountOf(tx, p.shopId, p.accountId); const all = await entriesOf(tx, a.rowId); const { items, extraPaise } = settle(all);
  { const op = items.find((x) => x.kind === 'opening'); if (op) no(409, 'has_opening', 'An old balance is already on this account. Correct that one instead.', { openingPaise: op.totalPaise, openingDay: op.day }); } askBills(p, items, p.day);
  const already = Math.max(moneyFor(all, 'o') + general(all, ['payment', 'settled']).reduce((n, x) => n - x.amountPaise, 0), extraPaise); if (already !== (p.seenPaidPaise ?? 0)) no(409, 'already_paid', 'Money that is already recorded will pay part of this. Type the old balance as it was before that money.', { paidPaise: already });
  return { statements: [entry({ ...base(p, a), how: '', kind: 'opening', amountPaise: p.amountPaise })], result: { balancePaise: a.balancePaise + p.amountPaise } };
});

const undoLine = (e, p, amount = -e.amountPaise, pair = '') => entry({ pair, shopId: p.shopId, account: e.accountId, now: p.now, day: e.day, kind: 'undo', amountPaise: amount, invoiceId: e.invoiceId, supplierBill: e.supplierBillId, forOpening: e.forOpening, part: e.part, withBill: e.withBill, undoOf: e.id, note: p.reason || '', userId: p.userId, userName: p.userName });
/** Taking a bill's amount or an old balance off also takes off the money typed together with it and what was let off on it. Money added for it later: asked (o.moneyToo, true or false). */
const takeOff = (all, e, p) => { const ref = refOf(e); const mine = liveOf(all).filter((x) => refOf(x) === ref && ['payment', 'settled'].includes(x.kind) && !(x.kind === 'payment' && x.withBill)); const later = mine.reduce((n, x) => n - x.amountPaise, 0);
  if (later && typeof p.moneyToo !== 'boolean') no(409, 'later_money', 'Money was added for this later. Take it off too, or leave it on this account?', { paidPaise: later });
  return [e, ...(p.moneyToo ? mine : []), ...liveOf(all).filter((x) => refOf(x) === ref && (x.kind === 'reduced' || (x.kind === 'payment' && x.withBill)))].map((x) => undoLine(x, p)); };

/**
 * A bill, supplier bill or old balance set BELOW the money paid for it (room: its new amount, less what is let off on it):
 * the payments over that amount are moved off it, each undone and typed again, the part that fits still for it and the
 * rest for nothing in particular, on its own day and way of paying. That money is then the customer's or supplier's like
 * any other: given back, or gone to their other bills, it is never counted on this one again if it is raised later
 * (agency's third check of Edit, point 2). Set offs (settled) are left as they are.
 */
export function unpinOver(all, ref, room, p) {
  const pays = liveOf(all).filter((x) => x.kind === 'payment' && refOf(x) === ref).sort((a, b) => a.id - b.id);
  let left = Math.max(0, room) - liveOf(all).filter((x) => x.kind === 'settled' && refOf(x) === ref).reduce((n, x) => n - x.amountPaise, 0);
  const out = [];
  for (const x of pays) {
    const amt = -x.amountPaise; const stay = Math.max(0, Math.min(amt, left)); left -= stay;
    if (stay === amt) continue;
    const o = { shopId: p.shopId, account: x.accountId, now: p.now, day: x.day, kind: 'payment', how: x.how, note: p.reason || x.note, userId: p.userId, userName: p.userName };
    out.push(undoLine(x, p));
    if (stay) out.push(entry({ ...o, amountPaise: -stay, invoiceId: x.invoiceId, supplierBill: x.supplierBillId, forOpening: x.forOpening, withBill: x.withBill }));
    out.push(entry({ ...o, amountPaise: -(amt - stay) }));
  }
  return out;
}

/** Puts a wrong entry right: an exact opposite and the right one (if any), in one write, within the limits of the first typing. */
export const correct = (db, o) => step(db, o, 'credit_correct', async (tx, p) => {
  const r = await tx.get('SELECT * FROM account_entries WHERE public_id = ? AND shop_id = ?', String(p.entryId), p.shopId); if (!r) no(404, 'not_found', 'That entry does not exist.');
  const e = toEntry(r); if (!['payment', 'settled', 'reduced', 'returned', 'opening', 'supplier_bill'].includes(e.kind)) no(400, 'not_correctable', 'A bill is put right by cancelling it.');
  const all = await entriesOf(tx, e.accountId); if (all.some((x) => x.undoOf === e.id)) no(409, 'changed', 'Someone else corrected this a moment ago.'); reasonOf(p.reason);
  if (e.kind === 'settled' && e.pair) { // both lines of a set off go together
    if (p.with) no(400, 'set_off_pair', 'Take this set off away and make it again.');
    const two = (await tx.all('SELECT * FROM account_entries WHERE pair = ? AND shop_id = ?', e.pair, p.shopId)).map(toEntry); return { statements: two.map((x) => undoLine(x, p)), result: { corrected: true } };
  }
  const w = p.with || null; const day = (e.kind !== 'supplier_bill' && w?.day) || e.day; /* a supplier bill keeps its date */ let sum = all.reduce((n, x) => n + x.amountPaise, 0); let st;
  if (!w) st = ['opening', 'supplier_bill'].includes(e.kind) ? takeOff(all, e, p) : [undoLine(e, p)];
  else {
    amountOf(w.amountPaise); dayIn(p, day); howOf(w.how); const { side } = await tx.get('SELECT side FROM accounts WHERE id = ?', e.accountId);
    const after = settle(all.filter((x) => x.id !== e.id)); const ref = refOf(e); // the account as if this line had never been typed
    if (e.kind === 'returned') checkBack(p, w.amountPaise, cashIn(all.filter((x) => x.id !== e.id)), after.extraPaise, e.amountPaise); // lowering it asks nothing
    if (e.kind === 'reduced') { const it = after.items.find((x) => x.ref === ref); if (w.amountPaise > (it?.owedPaise ?? 0)) no(409, 'too_much', 'That is more than is owed.', { owedPaise: it?.owedPaise ?? 0 }); }
    if (['payment', 'settled'].includes(e.kind)) { const over = w.amountPaise - after.owedPaise; if (e.kind === 'settled' && side === 'in' && over > 0) no(409, 'too_much', 'That is more than is owed.', { owedPaise: after.owedPaise }); askExtra(p, over); }
    if (['opening', 'supplier_bill'].includes(e.kind)) {
      if (w.amountPaise < letOffFor(all, ref)) no(409, 'let_off_first', 'More than that was let off on it. Take the let-off away first.'); if (e.kind === 'opening') askBills(p, settle(all).items, day); // as the account stands now
      const typed = moneyFor(all, ref); if (w.amountPaise < typed && p.okPaidPaise !== typed) no(409, 'paid_above_bill', 'More than that is recorded as paid for it. Is the payment right?', { paidPaise: typed });
      const less = -(sum - e.amountPaise + w.amountPaise); if (less > Math.max(0, -sum)) askExtra(p, less);
    }
    const part = e.kind === 'supplier_bill' ? 1 + Math.max(...all.filter((x) => x.kind === 'supplier_bill' && x.supplierBillId === e.supplierBillId).map((x) => x.part)) : e.part;
    st = [undoLine(e, p), entry({ shopId: p.shopId, account: e.accountId, now: p.now, day, kind: e.kind, amountPaise: Math.sign(e.amountPaise) * w.amountPaise, invoiceId: e.invoiceId, supplierBill: e.supplierBillId, forOpening: e.forOpening, part, withBill: e.withBill, how: w.how ?? e.how, note: w.note ?? e.note, userId: p.userId, userName: p.userName })];
  }
  return { statements: st, result: { corrected: true } };
});
/** The owner records an old bill's money ("not recorded"), or that a bill paid at the counter was really on credit. customerId: only for a bill with a typed name. */
export const recordBill = (db, o) => step(db, o, 'credit_record_bill', async (tx, p) => {
  const inv = await tx.get('SELECT i.id, i.status, i.total_paise, i.date, i.created_at, i.customer_id, m.state FROM invoices i LEFT JOIN bill_money m ON m.invoice_id = i.id WHERE i.id = ? AND i.shop_id = ?', String(p.invoiceId), p.shopId);
  if (!inv) no(404, 'not_found', 'That bill does not exist.'); if (inv.status !== 'saved') no(409, 'cancelled', 'This bill is cancelled.'); if (inv.state === 'account') no(409, 'changed', 'This bill\'s money is already recorded.');
  const total = Number(inv.total_paise); paidOf(p.paidPaise, total); howOf(p.how); if (p.paidDay) dayIn(p, p.paidDay);
  let customerRowId = inv.customer_id == null ? null : Number(inv.customer_id);
  if (!customerRowId && p.customerId) { customerRowId = Number((await tx.get('SELECT id FROM customers WHERE public_id = ? AND shop_id = ?', String(p.customerId), p.shopId))?.id ?? 0); if (!customerRowId) no(404, 'not_found', 'That customer does not exist.'); }
  if (!customerRowId && p.paidPaise < total) no(400, 'credit_needs_customer', 'Pick the customer who owes this.');
  if ((!customerRowId || !total) && inv.state === 'counter') return { statements: [], result: { recorded: true } }; // paid in full at the counter, as it says already
  const a = customerRowId && await tx.get('SELECT id FROM accounts WHERE customer_id = ?', customerRowId); const all = a ? await entriesOf(tx, Number(a.id)) : [];
  const already = moneyFor(all, `i${inv.id}`); // money added for this bill before it was taken off the account
  if (already !== (p.seenPaidPaise ?? 0)) no(409, 'already_paid', 'Some money is already recorded for this bill. Type only what was paid besides.', { paidPaise: already });
  if (p.paidPaise + already > total) askExtra(p, p.paidPaise + already - total);
  // Also what came in under Add payment since the bill was made: that was the only place to type it, and it went to older dues.
  const since = general(all).filter((x) => x.at >= Number(inv.created_at)).reduce((n, x) => n - x.amountPaise, 0); const mine = theirMoneyOf(all, p.now); const theirs = Math.max(besides(all, mine.extraPaise, `i${inv.id}`), mine.keptPaise, since);
  if (p.paidPaise > 0 && theirs > 0 && p.newMoney !== true) no(409, 'has_extra', 'Money of this customer\'s is already with you. Say whether this was other money.', { extraPaise: theirs });
  const op = settle(all).items.find((x) => x.kind === 'opening' && x.day >= inv.date); if (op && !p.okOpening) no(409, 'has_opening', 'This customer has an old balance entered on or after this bill\'s day. If this bill is already in it, don\'t add it again.', { owedPaise: op.owedPaise });
  const part = 1 + Number((await tx.get(`SELECT COALESCE(MAX(part), 0) AS n FROM account_entries WHERE invoice_id = ? AND kind = 'bill'`, inv.id)).n);
  return { statements: sale({ shopId: p.shopId, invoiceId: inv.id, customerRowId, totalPaise: total, paidPaise: p.paidPaise, how: p.how || '', day: inv.date, paidDay: p.paidDay || inv.date, userId: p.userId, userName: p.userName, now: p.now, later: 1, part }), result: { recorded: true } };
});
/** Takes a bill recorded AFTERWARDS off the account again (wrong customer, or it was already in the old balance). It is then "not recorded". */
export const unrecordBill = (db, o) => step(db, o, 'credit_unrecord_bill', async (tx, p) => {
  const m = await tx.get('SELECT m.*, i.status FROM invoices i LEFT JOIN bill_money m ON m.invoice_id = i.id WHERE i.id = ? AND i.shop_id = ?', String(p.invoiceId), p.shopId); if (!m) no(404, 'not_found', 'That bill does not exist.');
  if (m.state !== 'account' || !Number(m.later)) no(400, 'not_correctable', 'Only a bill recorded afterwards can be taken off. Cancel the bill instead.'); if (m.status !== 'saved') no(409, 'cancelled', 'This bill is cancelled.'); reasonOf(p.reason);
  const all = await entriesOf(tx, Number(m.account_id)); const e = liveOf(all).find((x) => x.kind === 'bill' && x.invoiceId === m.invoice_id);
  return { statements: [...takeOff(all, e, p), ['DELETE FROM bill_money WHERE invoice_id = ?', m.invoice_id]], result: { takenOff: true } };
});

/** The late answer about a cancelled bill nobody was asked about: 'keep'; 'back' or 'other' with amountPaise; 'same' with sameAs (a later bill). The owner, and anyone who may cancel bills. */
export const answerCancel = (db, o) => step(db, o, 'credit_cancel_answer', async (tx, p) => {
  const m = await tx.get('SELECT m.account_id, m.cancel_answer FROM bill_money m WHERE m.invoice_id = ? AND m.shop_id = ?', String(p.invoiceId), p.shopId); if (!m) no(404, 'not_found', 'That bill does not exist.');
  if (m.cancel_answer !== 'open') no(409, 'changed', 'Someone answered this a moment ago.'); if (!['keep', 'back', 'other', 'same'].includes(p.answer)) no(400, 'answer', 'Pick an answer.');
  const accountRowId = Number(m.account_id); const all = await entriesOf(tx, accountRowId); const paidPaise = (await openCancels(tx, { shopId: p.shopId, accountRowId })).find((x) => x.invoiceId === p.invoiceId)?.paidPaise ?? 0;
  const money = { accountRowId, paidPaise, last: all[all.length - 1].id, lines: 0, later: laterPaid(all, p.invoiceId) }; const st = { shopId: p.shopId, invoiceId: p.invoiceId, money, now: p.now, day: p.day, userId: p.userId, userName: p.userName }; let statements = [];
  if (p.answer === 'back' || p.answer === 'other') { dayIn(p, p.day); checkGivenBack(money, p.amountPaise); statements = [cancelGiveBack({ ...st, givenBackPaise: p.amountPaise, how: howOf(p.how) || 'cash', other: p.answer === 'other' })]; }
  if (p.answer === 'same') statements = sameMoney({ ...st, laterInvoiceId: p.sameAs });
  return { statements: [...statements, cancelAnswer({ ...st, answer: p.answer })], result: { answered: p.answer } };
});
/** "Also in ...": other accounts of the shop that may be the same person, by name or mobile. Only pointed to, never joined. keyOf: the app's own. Read when one account is opened. */
export async function alsoOn(db, { shopId, accountRowId, keyOf }) {
  const tel = (v) => { const d = String(v ?? '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };
  const rows = await db.all(`SELECT a.id, a.public_id, a.side, a.balance_paise, COALESCE(c.name, s.name) AS name, COALESCE(c.phone, s.phone) AS phone, c.book FROM accounts a
    LEFT JOIN customers c ON c.id = a.customer_id LEFT JOIN suppliers s ON s.id = a.supplier_id WHERE a.shop_id = ?`, shopId);
  const me = rows.find((r) => Number(r.id) === accountRowId); if (!me) return [];
  return rows.filter((r) => r !== me && (keyOf(r.name) === keyOf(me.name) || (tel(me.phone) && tel(r.phone) === tel(me.phone))))
    .map((r) => ({ id: r.public_id, side: r.side, book: r.book, name: r.name, balancePaise: Number(r.balance_paise) }));
}

/**
 * What was saved when a bill was cancelled (agency's second check, point 5): the answer, and the money of each kind.
 * keptPaise: what is still kept for them of that bill's money; backPaise: handed back for it; otherPaise: it paid
 * another customer's bill. Null when the bill wasn't on an account.
 */
export async function cancelOutcome(db, { shopId, invoiceId }) {
  const m = await db.get('SELECT account_id, cancel_answer FROM bill_money WHERE invoice_id = ? AND shop_id = ? AND state = \'account\'', String(invoiceId), shopId);
  if (!m) return null;
  const all = await entriesOf(db, Number(m.account_id)); const live = liveOf(all).filter((x) => x.kind === 'returned' && x.invoiceId === String(invoiceId));
  const otherPaise = live.filter((x) => x.note === OTHER).reduce((n, x) => n + x.amountPaise, 0);
  const backPaise = live.filter((x) => x.note !== OTHER).reduce((n, x) => n + x.amountPaise, 0);
  const keptPaise = Math.max(0, keptBy(all).find((k) => k.invoiceId === String(invoiceId))?.paise ?? 0);
  return { answer: m.cancel_answer || '', keptPaise, backPaise, otherPaise };
}

// ---- an edited bill (migration 014) ------------------------------------------------------------------------------
/**
 * What an edit needs of a bill's money: null (not recorded), { state: 'counter' } (paid in full, no account), or the
 * account's live line for the bill, what was let off on it, the money meant for it, and the account's highest line.
 */
export async function editMoney(db, { shopId, invoiceId }) {
  const m = await db.get('SELECT m.state, m.account_id, a.customer_id FROM bill_money m LEFT JOIN accounts a ON a.id = m.account_id WHERE m.invoice_id = ? AND m.shop_id = ?', invoiceId, shopId);
  if (!m) return null;
  if (m.state !== 'account') return { state: 'counter' };
  const accountRowId = Number(m.account_id); const all = await entriesOf(db, accountRowId); const live = liveOf(all); const ref = `i${invoiceId}`;
  const bill = live.find((x) => x.kind === 'bill' && x.invoiceId === invoiceId);
  if (!bill) return null;
  const part = Number((await db.get(`SELECT COALESCE(MAX(part), 0) AS n FROM account_entries WHERE invoice_id = ? AND kind = 'bill'`, invoiceId)).n);
  return { state: 'account', accountRowId, customerRowId: Number(m.customer_id), bill, letOffs: live.filter((x) => x.kind === 'reduced' && refOf(x) === ref),
    letOffPaise: letOffFor(all, ref), meantPaise: moneyFor(all, ref), last: all[all.length - 1]?.id ?? 0, part, all, extraPaise: settle(all).extraPaise };
}
/**
 * Added to an edit's batch AFTER the bill's own new figures: the bill's old amount comes off its account and the new one
 * goes on (the same account, or the new customer's), and what was let off on it lapses. Money paid for it stays, pinned
 * to the bill; what is over its new total is their money, as after any other change.
 */
export function editBill({ shopId, invoiceId, money, customerRowId, totalPaise, day, reason, userId, userName, now }) {
  const p = { shopId, now, userId, userName, reason: `Bill changed: ${reason}` };
  return [undoLine(money.bill, p), ...money.letOffs.map((x) => undoLine(x, p)),
    customerAccount({ shopId, customerRowId, now }),
    ...(customerRowId !== money.customerRowId ? [[`UPDATE bill_money SET account_id = ${byCustomer} WHERE invoice_id = ? AND shop_id = ?`, customerRowId, invoiceId, shopId]] : []),
    entry({ shopId, account: [byCustomer, customerRowId], now, day, kind: 'bill', amountPaise: totalPaise, invoiceId, part: money.part + 1, note: p.reason, userId, userName }),
    // Lowered below the money paid for it (let-offs lapse with the change): the money over it is theirs, off this bill.
    ...(customerRowId === money.customerRowId ? unpinOver(money.all, `i${invoiceId}`, totalPaise, p) : [])];
}
