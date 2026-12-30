// Credit (migration 011): the statements that write the credit record, and the steps that read, check and write in one
// transaction. Money to receive from customers and dealers, money to pay to suppliers: the shop's own record, never on a
// bill. Rules and figures: the build notes CREDIT.md (version 4), tried by the trial (test/credit-trial.test.js).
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
 * and a 403 or 409 would leave it locked. Only called for a bill that isn't saved yet. extraPaise, keptPaise: theirMoney,
 * read just before.
 */
export function readPayment(p, { on, mayCredit, totalPaise, hasCustomer, extraPaise = 0, keptPaise = 0, toPaise }) {
  if (p === undefined || p === null) return null;
  if (typeof p !== 'object' || !['full', 'credit'].includes(p.mode) || !HOW.includes(p.how ?? '')) no(400, 'payment', 'Pick Paid in full or Some on credit.');
  // Money typed now while money of theirs is already here (a sale cancelled and billed again): the same cash would count twice.
  const askTheirs = (paid) => { const theirs = Math.max(extraPaise, keptPaise); if (paid > 0 && theirs > 0 && p.newMoney !== true) no(400, 'has_extra', 'Money of this customer\'s is already with you. Say whether this is new money.', { extraPaise, keptPaise }); };
  if (p.mode === 'full') { if (!on) return null; askTheirs(totalPaise); return { paidPaise: totalPaise, how: p.how ?? '' }; }
  if (!on) no(400, 'credit_off', 'Credit is switched off for this shop, so this bill was not saved.'); // never saved as if it were paid
  const paid = String(p.paid ?? '').trim() === '' ? null : toPaise(p.paid);
  if (paid === null) no(400, 'payment', 'Type how much is paid now. Type 0 if nothing is paid.');
  if (paid > totalPaise) no(400, 'paid_too_much', 'That is more than this bill. Type what is paid for this bill; add the rest with Add payment on the customer.');
  if (paid < totalPaise && !hasCustomer) no(400, 'credit_needs_customer', 'Credit needs a saved customer. Pick or add the customer.');
  if (totalPaise - paid > Math.max(extraPaise, keptPaise) && !mayCredit) no(400, 'credit_owner_only', 'Only the shop owner can give credit in this shop.');
  askTheirs(paid);
  return { paidPaise: paid, how: paid ? p.how ?? '' : '' };
}

// ---- statements ------------------------------------------------------------------------------------------------
const byCustomer = '(SELECT id FROM accounts WHERE customer_id = ?)';
const bySupplier = '(SELECT a.id FROM accounts a JOIN suppliers s ON s.id = a.supplier_id WHERE s.shop_id = ? AND s.name_key = ?)';
const SAME = 'The same money as on the cancelled bill';
const LIVE = 'NOT EXISTS (SELECT 1 FROM account_entries u WHERE u.undo_of = e.id)';

/** The customer's row id must already be known to belong to this shop. */
export const customerAccount = ({ shopId, customerRowId, now }) => [
  `INSERT INTO accounts (public_id, shop_id, side, customer_id, created_at) SELECT ?, ?, 'in', id, ? FROM customers WHERE id = ? AND shop_id = ? ON CONFLICT DO NOTHING`, publicId(), shopId, now, customerRowId, shopId];
export const supplierAccount = ({ shopId, name, nameKey, now }) => [
  [`INSERT INTO suppliers (public_id, shop_id, name, name_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`, publicId(), shopId, name, nameKey, now, now],
  [`INSERT INTO accounts (public_id, shop_id, side, supplier_id, created_at) SELECT ?, ?, 'out', id, ? FROM suppliers WHERE shop_id = ? AND name_key = ? ON CONFLICT DO NOTHING`, publicId(), shopId, now, shopId, nameKey]];

/** One line of history. account and supplierBill: a row id, or [sql, ...args]. */
export function entry({ shopId, account, now, day, kind, amountPaise, invoiceId = null, supplierBill = null, forOpening = false, part = 1, withBill = false, undoOf = null, how = '', note = '', userId, userName = '' }) {
  const sel = (x) => (Array.isArray(x) ? x : ['?', x]); const [aSql, ...aArgs] = sel(account); const [bSql, ...bArgs] = sel(supplierBill);
  return [`INSERT INTO account_entries (public_id, shop_id, account_id, at, day, kind, amount_paise, invoice_id, supplier_bill_id, for_opening, part, with_bill, undo_of, how, note, user_id, user_name)
    VALUES (?, ?, ${aSql}, ?, ?, ?, ?, ?, ${bSql}, ?, ?, ?, ?, ?, ?, ?, ?)`,
  publicId(), shopId, ...aArgs, now, day, kind, amountPaise, invoiceId, ...bArgs, forOpening ? 1 : 0, part, withBill ? 1 : 0, undoOf, how, note, userId, userName];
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
export async function cancelMoney(db, { shopId, invoiceId }) {
  const m = await db.get("SELECT account_id FROM bill_money WHERE invoice_id = ? AND shop_id = ? AND state = 'account'", invoiceId, shopId); if (!m) return null;
  const all = await entriesOf(db, Number(m.account_id)); const s = settle(all); const it = s.items.find((x) => x.kind === 'bill' && x.ref === `i${invoiceId}`); const mine = liveOf(all).filter((x) => x.invoiceId === invoiceId);
  return { accountRowId: Number(m.account_id), paidPaise: it?.paidPaise ?? 0, owedElsewherePaise: s.owedPaise - (it?.owedPaise ?? 0), givenBackPaise: mine.filter((x) => x.kind === 'returned').reduce((n, x) => n + x.amountPaise, 0),
    last: all[all.length - 1]?.id ?? 0, lines: 1 + mine.filter((x) => x.kind === 'reduced').length,
    // Bills made after this one with money typed on them: the right bill may have been made first, with the same cash.
    later: it ? liveOf(all).filter((x) => x.kind === 'payment' && x.withBill && x.id > it.id && x.invoiceId && x.invoiceId !== invoiceId && s.items.some((y) => y.ref === refOf(x))) : [] };
}
/** givenBack: paise, the cash the person said they handed back. It may be all that was paid on this bill even when they owe on others: those dues then stay. */
export function checkGivenBack(money, givenBackPaise) {
  amountOf(givenBackPaise); const max = money?.paidPaise ?? 0;
  if (givenBackPaise > max) no(409, 'give_back_changed', 'That is more than was paid on this bill.', { paidPaise: max });
}
/**
 * Added to the END of a cancel's batch when cash was given back. If the account changed after cancelMoney read it, the amount
 * becomes 0, the database refuses it (entry_amount) and the whole cancel is refused: answer 409 give_back_changed.
 */
export const cancelGiveBack = ({ shopId, invoiceId, money, givenBackPaise, now, day, how = 'cash', userId, userName }) => [
  `INSERT INTO account_entries (public_id, shop_id, account_id, at, day, kind, amount_paise, invoice_id, how, note, user_id, user_name)
    VALUES (?, ?, ?, ?, ?, 'returned', CASE WHEN (SELECT COUNT(*) FROM account_entries WHERE account_id = ? AND id > ?) = ? THEN ? ELSE 0 END, ?, ?, 'Bill cancelled', ?, ?)`,
  publicId(), shopId, money.accountRowId, now, day, money.accountRowId, money.last, money.lines, givenBackPaise, invoiceId, how, userId, userName];
/**
 * The other answer at a cancel: the cash of this bill is the cash typed on a later one (one of money.later). That line is
 * taken off there, and what was typed above this bill's money is put back. This bill's money then pays it by itself.
 */
export function sameMoney({ money, laterInvoiceId, now, day, userId, userName }) {
  const e = money.later.find((x) => x.invoiceId === laterInvoiceId); if (!e) no(409, 'give_back_changed', 'That bill has changed. Look again.', { paidPaise: money.paidPaise });
  const rest = -e.amountPaise - money.paidPaise; const p = { shopId: e.shopId, now, userId, userName, reason: SAME };
  return [undoLine(e, p), ...(rest > 0 ? [entry({ shopId: e.shopId, account: e.accountId, now, day, kind: 'payment', amountPaise: -rest, invoiceId: e.invoiceId, withBill: true, how: e.how, note: SAME, userId, userName })] : [])];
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
/** The rest a supplier bill's money is checked against, read with knownBill: money paid in advance, the old balance's day, and the same total typed a moment ago without a number. */
export async function supplierState(db, { shopId, nameKey, billNo, totalPaise, now, knownRowId = null }) {
  const a = await db.get(`SELECT id FROM accounts WHERE id = ${bySupplier}`, shopId, nameKey); if (!a) return { theirsPaise: 0, openingDay: null, sameAt: null };
  const all = await entriesOf(db, Number(a.id)); const live = liveOf(all); const same = billNoKey(billNo) ? null : live.filter((x) => x.kind === 'supplier_bill' && x.amountPaise === totalPaise && x.at > now - REPEAT_MS).pop();
  // Money paid for a bill whose total was taken off in the last 7 days (a wrong number): it went to their other bills.
  const off = new Set(all.filter((x) => x.kind === 'undo' && x.at > now - 7 * 864e5 && all.find((y) => y.id === x.undoOf).kind === 'supplier_bill').map((x) => x.supplierBillId)); for (const x of live) if (x.kind === 'supplier_bill') off.delete(x.supplierBillId); off.delete(knownRowId);
  const loose = live.filter((x) => ['payment', 'settled'].includes(x.kind) && off.has(x.supplierBillId)).reduce((n, x) => n - x.amountPaise, 0);
  return { theirsPaise: Math.max(loose, besides(all, settle(all).extraPaise, `s${knownRowId}`)), openingDay: live.find((x) => x.kind === 'opening')?.day ?? null, sameAt: same?.at ?? null };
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
  if (state.sameAt && !okRepeat) no(409, 'looks_repeated', 'A bill of the same amount was added for this supplier a moment ago. Add it again?', { at: state.sameAt });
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
  forOpening: Number(r.for_opening) === 1, part: Number(r.part), withBill: Number(r.with_bill) === 1, undoOf: r.undo_of == null ? null : Number(r.undo_of), how: r.how, note: r.note, userId: r.user_id, userName: r.user_name });
export const entriesOf = async (db, accountRowId) => (await db.all('SELECT * FROM account_entries WHERE account_id = ? ORDER BY id', accountRowId)).map(toEntry);
const accountOf = async (db, shopId, pid) => { const a = await db.get('SELECT * FROM accounts WHERE public_id = ? AND shop_id = ?', String(pid), shopId); if (!a) no(404, 'not_found', 'That account does not exist.'); return { rowId: Number(a.id), side: a.side, balancePaise: Number(a.balance_paise) }; };
/** What was paid or settled, minus what was given back: no more than this can ever be given back. */
export const cashIn = (all) => Math.max(0, liveOf(all).reduce((n, x) => n + (['payment', 'settled', 'returned'].includes(x.kind) ? -x.amountPaise : 0), 0));
/**
 * Money of a customer's that a new bill could count twice. extraPaise: with the shop now. keptPaise: what was paid (by any
 * payment) on bills cancelled in the last 7 days and neither given back since nor moved to another bill by the cancel,
 * even where it has gone to their other bills. The next bill dated on or after the cancel ends the question.
 */
export function theirMoneyOf(all, now) {
  let keptPaise = 0; let invoiceId = null; let first = null;
  for (const c of all.filter((x) => x.kind === 'bill_cancelled' && x.at > now - 7 * 864e5 && !all.some((y) => y.kind === 'bill' && y.id > x.id && y.day >= x.day))) {
    // The account just before that cancel, without what was undone since (but with the let-offs the cancel itself took back).
    const undone = new Set(all.filter((x) => x.undoOf != null && !(x.invoiceId === c.invoiceId && x.at === c.at)).map((x) => x.undoOf));
    const paid = settle(all.filter((x) => x.id < c.id && x.kind !== 'undo' && !undone.has(x.id))).items.find((x) => x.ref === `i${c.invoiceId}`)?.paidPaise ?? 0;
    const next = all.find((x) => x.kind === 'bill_cancelled' && x.id > c.id)?.id ?? Infinity;
    const moved = all.filter((x) => x.id > c.id && x.id < next && x.note === SAME).reduce((n, x) => n + x.amountPaise, 0); // sameMoney of that cancel
    if (paid - moved > 0) { keptPaise += paid - moved; invoiceId = c.invoiceId; first ??= c.id; }
  }
  if (first) keptPaise = Math.max(0, Math.min(keptPaise - liveOf(all).filter((x) => x.kind === 'returned' && x.id > first).reduce((n, x) => n + x.amountPaise, 0), cashIn(all)));
  return { extraPaise: settle(all).extraPaise, keptPaise, invoiceId };
}
/** Of the money left over, what may be from elsewhere than from payments already meant for this bill. */
const besides = (all, extraPaise, ref) => Math.min(extraPaise, liveOf(all).filter((x) => ['payment', 'settled'].includes(x.kind) && refOf(x) !== ref).reduce((n, x) => n - x.amountPaise, 0));
export const theirMoney = async (db, customerRowId, now) => { const a = await db.get('SELECT id FROM accounts WHERE customer_id = ?', customerRowId); return a ? theirMoneyOf(await entriesOf(db, Number(a.id)), now) : { extraPaise: 0, keptPaise: 0, invoiceId: null }; };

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
/** Settled without cash: goods sent back to a supplier, or set off against the other account. Worth money, so for a supplier it may go beyond what is owed (asked). */
export const settleOther = (db, o) => step(db, o, 'credit_settled', async (tx, p) => {
  amountOf(p.amountPaise); dayIn(p, p.day); reasonOf(p.note); const a = await accountOf(tx, p.shopId, p.accountId); const over = p.amountPaise - Math.max(0, a.balancePaise);
  if (a.side === 'in' && over > 0) no(409, 'too_much', 'That is more than is owed.', { owedPaise: Math.max(0, a.balancePaise) }); const pin = await pinned(tx, a, p.itemId); await askRepeat(tx, p, a.rowId, 'settled'); askExtra(p, over);
  return { statements: [entry({ ...base(p, a), how: '', kind: 'settled', amountPaise: -p.amountPaise, ...pin })], result: { balancePaise: a.balancePaise - p.amountPaise } };
});
/** Let off: never more than is owed, and always on the bills themselves, oldest first (one line for each), so that it lapses with them. */
export const letOff = (db, o) => step(db, o, 'credit_let_off', async (tx, p) => {
  amountOf(p.amountPaise); dayIn(p, p.day); reasonOf(p.note); const a = await accountOf(tx, p.shopId, p.accountId);
  const s = settle(await entriesOf(tx, a.rowId)); const items = s.items.filter((x) => x.ref && x.owedPaise > 0 && (!p.itemId || x.id === p.itemId)); const can = items.reduce((n, x) => n + x.owedPaise, 0);
  if (p.amountPaise > can) no(409, 'too_much', 'That is more than is owed.', { owedPaise: can }); await askRepeat(tx, p, a.rowId, 'reduced');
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
  if (items.some((x) => x.kind === 'opening')) no(409, 'has_opening', 'An old balance is already on this account. Correct that one instead.'); askBills(p, items, p.day);
  const already = Math.max(moneyFor(all, 'o'), extraPaise); if (already !== (p.seenPaidPaise ?? 0)) no(409, 'already_paid', 'Money that is already recorded will pay part of this. Type the old balance as it was before that money.', { paidPaise: already });
  return { statements: [entry({ ...base(p, a), how: '', kind: 'opening', amountPaise: p.amountPaise })], result: { balancePaise: a.balancePaise + p.amountPaise } };
});

const undoLine = (e, p) => entry({ shopId: p.shopId, account: e.accountId, now: p.now, day: e.day, kind: 'undo', amountPaise: -e.amountPaise, invoiceId: e.invoiceId, supplierBill: e.supplierBillId, forOpening: e.forOpening, part: e.part, withBill: e.withBill, undoOf: e.id, note: p.reason || '', userId: p.userId, userName: p.userName });
/** Taking a bill's amount or an old balance off also takes off the money typed together with it and what was let off on it. Money added for it later: asked (o.moneyToo, true or false). */
const takeOff = (all, e, p) => { const ref = refOf(e); const mine = liveOf(all).filter((x) => refOf(x) === ref && ['payment', 'settled'].includes(x.kind) && !(x.kind === 'payment' && x.withBill)); const later = mine.reduce((n, x) => n - x.amountPaise, 0);
  if (later && typeof p.moneyToo !== 'boolean') no(409, 'later_money', 'Money was added for this later. Take it off too, or leave it on this account?', { paidPaise: later });
  return [e, ...(p.moneyToo ? mine : []), ...liveOf(all).filter((x) => refOf(x) === ref && (x.kind === 'reduced' || (x.kind === 'payment' && x.withBill)))].map((x) => undoLine(x, p)); };

/** Puts a wrong entry right: an exact opposite and the right one (if any), in one write, within the limits of the first typing. */
export const correct = (db, o) => step(db, o, 'credit_correct', async (tx, p) => {
  const r = await tx.get('SELECT * FROM account_entries WHERE public_id = ? AND shop_id = ?', String(p.entryId), p.shopId); if (!r) no(404, 'not_found', 'That entry does not exist.');
  const e = toEntry(r); if (!['payment', 'settled', 'reduced', 'returned', 'opening', 'supplier_bill'].includes(e.kind)) no(400, 'not_correctable', 'A bill is put right by cancelling it.');
  const all = await entriesOf(tx, e.accountId); if (all.some((x) => x.undoOf === e.id)) no(409, 'changed', 'Someone else corrected this a moment ago.'); reasonOf(p.reason);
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
  const inv = await tx.get('SELECT i.id, i.status, i.total_paise, i.date, i.customer_id, m.state FROM invoices i LEFT JOIN bill_money m ON m.invoice_id = i.id WHERE i.id = ? AND i.shop_id = ?', String(p.invoiceId), p.shopId);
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
  const mine = theirMoneyOf(all, p.now); const theirs = Math.max(besides(all, mine.extraPaise, `i${inv.id}`), mine.keptPaise);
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
