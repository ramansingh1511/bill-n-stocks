// Credit (CREDIT.md, version 4): money to receive from customers and dealers, money to pay to suppliers. The shop's own
// record: nothing of it is ever on a bill, its PDF, its WhatsApp copy, the GST files or GET /invoices/:id.
// Every address answers 409 credit_off while the administrator's switch is off. Amounts come in as text (rupees) and go
// out in paise. Every POST that writes carries a requestKey: the same press sent again gets its first answer.
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { parseRupees } from '../../shared/gst.js';
import { cleanText } from '../../shared/validate.js';
import { checkPastDate, dayOf, financialYear } from '../../shared/dates.js';
import { keyOf } from '../../shared/importCsv.js';
import { bodyHash, isRequestKey } from '../repositories/requestKeys.js';
import * as CR from '../repositories/credit.js';
import { liveOf, refOf, settle } from '../../shared/credit.js';

const creditOff = () => conflict('credit_off', 'Credit is switched off for this shop.');
const ANSWERS = /^(ok|seen)[A-Z]|^(newMoney|moneyToo|requestKey)$/; // answers to questions: not part of what was asked
const toPaiseOr400 = (v, { zero = false } = {}) => {
  // Text only, as typed: a bare number would be read as paise by one address and as rupees by another (agency fix 12).
  if (typeof v !== 'string') throw new AppError(400, 'amount', zero ? 'Enter how much is paid, from 0.' : 'Enter an amount above 0, like 5000.');
  const p = parseRupees(String(v ?? '').trim());
  if (p === null || p < (zero ? 0 : 1)) throw new AppError(400, 'amount', zero ? 'Enter how much is paid, from 0.' : 'Enter an amount above 0, like 5000.');
  return p;
};
const paise = (v) => (v === undefined || v === null || v === '' ? undefined : Number.isSafeInteger(v) ? v : NaN);
const noteOf = (v) => { const n = cleanText(String(v ?? ''), { max: 200 }); if (n === null) throw badRequest('Keep the note to 200 letters or fewer.', { fields: { note: 'Keep it to 200 letters or fewer.' } }); return n; };

/** Who may do what (section 6). staffCredit: the owner's setting; staff_see_costs: suppliers' side. */
export function mayOf(user, { flags, staffCredit }) {
  const owner = user.role === 'owner';
  return { owner, in: owner || Boolean(staffCredit), out: owner || Boolean(flags?.staff_see_costs), cancel: owner || Boolean(flags?.staff_can_cancel) };
}

export function createCreditService({ shopRepos, cache, clock }) {
  async function open(user, need) {
    const c = await cache.get(user.shopId);
    if (!c.features?.credit) throw creditOff();
    const may = mayOf(user, c);
    if (need && !may[need]) throw forbidden(need === 'in' ? 'Only the shop owner can see credit in this shop.' : need === 'out' ? 'Only the shop owner can see what is owed to suppliers.' : 'Only the shop owner can do this.');
    const repos = await shopRepos(user.shopId);
    return { ...c, may, ...repos };
  }
  const today = () => dayOf(clock.now());
  /** The options every step takes: who, the key, the fingerprint of the address and the body without its answers. */
  function stepOpts(user, body, address, more = {}) {
    if (!isRequestKey(body.requestKey)) throw badRequest('Reload the page and try again (request key missing).');
    const asked = Object.fromEntries(Object.entries(body).filter(([k]) => !ANSWERS.test(k)));
    return {
      shopId: user.shopId, userId: user.id, userName: user.name, key: body.requestKey, hash: bodyHash({ address, ...asked }, []),
      clock: () => clock.now(), checkDay: (d) => checkPastDate(d, today(), 'date'), day: body.day || today(),
      okExtraPaise: paise(body.okExtra), okBillsPaise: paise(body.okBills), okPaidPaise: paise(body.okPaid), okOwePaise: paise(body.okOwe),
      seenPaidPaise: paise(body.seenPaid), okRepeat: body.okRepeat === true, okOpening: body.okOpening === true, newMoney: body.newMoney === true,
      ...(typeof body.moneyToo === 'boolean' ? { moneyToo: body.moneyToo } : {}),
      ...more,
    };
  }
  /** One activity line in the shop's own log, written in the same write as the step. */
  const act = (r, user, action, target) => [r.audit.statement({ shopId: user.shopId, userId: user.id, userName: user.name, action, target: String(target || '').slice(0, 100), detail: {}, now: clock.now() })];

  async function accountRow(db, shopId, id) {
    const a = await db.get(`SELECT a.*, COALESCE(c.name, s.name) AS name, COALESCE(c.phone, s.phone) AS phone, c.city, c.public_id AS customer_id, c.book
      FROM accounts a LEFT JOIN customers c ON c.id = a.customer_id LEFT JOIN suppliers s ON s.id = a.supplier_id WHERE a.public_id = ? AND a.shop_id = ?`, String(id), shopId);
    if (!a) throw notFound('That account does not exist.');
    return a;
  }
  const sideNeed = (a) => (a.side === 'in' ? 'in' : 'out');
  /** Staff who may not see costs are never sent a supplier amount. */
  const hideFor = (may, side, e) => {
    if (side === 'out' && !may.out && e instanceof AppError && e.extra) e.extra = Object.fromEntries(Object.entries(e.extra).filter(([k]) => !/Paise$/.test(k)));
    return e;
  };

  /** What each bill of one account owes, with its number and day, for the account page and the payment box. */
  async function openItems(db, shopId, all) {
    const s = settle(all);
    const invIds = s.items.filter((x) => x.ref?.[0] === 'i').map((x) => x.ref.slice(1));
    const sbIds = s.items.filter((x) => x.ref?.[0] === 's').map((x) => Number(x.ref.slice(1)));
    const inv = new Map(invIds.length ? (await db.all(`SELECT id, number FROM invoices WHERE shop_id = ? AND id IN (${invIds.map(() => '?').join(',')})`, shopId, ...invIds)).map((r) => [r.id, r.number]) : []);
    const sb = new Map(sbIds.length ? (await db.all(`SELECT id, bill_no FROM supplier_bills WHERE id IN (${sbIds.map(() => '?').join(',')})`, ...sbIds)).map((r) => [Number(r.id), r.bill_no]) : []);
    const name = (x) => (x.ref === 'o' ? 'Old balance' : x.ref?.[0] === 'i' ? inv.get(x.ref.slice(1)) || 'Bill' : x.ref?.[0] === 's' ? (sb.get(Number(x.ref.slice(1))) ? `Bill ${sb.get(Number(x.ref.slice(1)))}` : 'Supplier bill') : 'Money given back');
    return { s, items: s.items.map((x) => ({ itemId: x.id, kind: x.kind, number: name(x), invoiceId: x.ref?.[0] === 'i' ? x.ref.slice(1) : null, day: x.day, totalPaise: x.totalPaise, paidPaise: x.paidPaise, letOffPaise: x.letOffPaise, owedPaise: x.owedPaise })) };
  }

  return {
    mayOf,

    // ---- lists ----------------------------------------------------------------------------------------------------
    async list(user, q) {
      const side = q.side === 'out' ? 'out' : 'in';
      const r = await open(user, side);
      const show = q.show === 'settled' ? 'settled' : 'open';
      const search = typeof q.q === 'string' ? q.q.trim().slice(0, 60) : '';
      const [totals, list] = await Promise.all([CR.totals(r.db, { shopId: user.shopId, side }), CR.list(r.db, { shopId: user.shopId, side, show, q: search })]);
      const notRecorded = r.may.owner ? (await CR.notRecorded(r.db, { shopId: user.shopId, limit: 1000 })).length : 0;
      // Cancelled bills with money nobody was asked about: "₹3,000 was paid on NG-31, cancelled. Given back, or still with you?"
      const cancelled = side === 'in' && (r.may.owner || r.may.cancel) ? await openCancelsOut(r.db, user.shopId) : [];
      return { side, show, totals: { ...totals, notRecorded }, accounts: list, cancelled };
    },
    async notRecorded(user, q) {
      const r = await open(user, 'owner');
      const [at, id] = String(q.after || '').split('_');
      const rows = await CR.notRecorded(r.db, { shopId: user.shopId, after: at ? { at: Number(at), id: id || '' } : undefined });
      const page = rows.slice(0, 50);
      const last = page[page.length - 1];
      return { notRecorded: page.map((x) => ({ invoiceId: x.id, number: x.number, day: x.date, totalPaise: Number(x.total_paise) })), next: rows.length > 50 && last ? `${last.created_at}_${last.id}` : null };
    },
    async startAgain(user) {
      const r = await open(user, 'owner');
      await r.db.batch([['UPDATE credit_state SET since = ? WHERE shop_id = ?', clock.now(), user.shopId], ...act(r, user, 'credit_not_recorded_cleared', '')]);
      return { ok: true };
    },

    /** For New bill's Payment card: what the picked customer owes, their money with the shop, and payments of the last 3 days. */
    async forCustomer(user, customerId) {
      const r = await open(user);
      const c = await r.customers.get(user.shopId, String(customerId));
      if (!c) throw notFound('That customer does not exist.');
      const a = await r.db.get('SELECT id, balance_paise FROM accounts WHERE customer_id = ?', c.rowId);
      if (!a || !r.may.in) return { owedPaise: null, extraPaise: null, recent: [], ahead: [] };
      const all = await CR.entriesOf(r.db, Number(a.id));
      const since = clock.now() - 3 * 864e5;
      const recent = liveOf(all).filter((e) => e.kind === 'payment' && !e.withBill && e.at > since).map((e) => ({ day: e.day, amountPaise: -e.amountPaise, by: e.userName }));
      // Money that came in today without a bill named: a line beside Paid now, so the same cash isn't typed again.
      const ahead = CR.paidAhead(all, 0).filter((x) => x.day === dayOf(clock.now()));
      const s = settle(all);
      return { owedPaise: s.owedPaise, extraPaise: s.extraPaise, recent, ahead };
    },

    // ---- one account ----------------------------------------------------------------------------------------------
    async openAccount(user, body) {
      const r = await open(user, 'owner');
      const now = clock.now();
      if (body.customerId) {
        const c = await r.customers.get(user.shopId, String(body.customerId));
        if (!c) throw notFound('That customer does not exist.');
        await r.db.batch([CR.customerAccount({ shopId: user.shopId, customerRowId: c.rowId, now })]);
        return { id: (await r.db.get('SELECT public_id FROM accounts WHERE customer_id = ?', c.rowId)).public_id };
      }
      const name = cleanText(String(body.supplier ?? ''), { max: 100 });
      if (!name) throw new AppError(400, 'supplier', 'Type the supplier\'s name.');
      const phone = cleanText(String(body.phone ?? ''), { max: 20 }) ?? '';
      const nameKey = keyOf(name);
      await r.db.batch([...CR.supplierAccount({ shopId: user.shopId, name, nameKey, now }), ['UPDATE suppliers SET phone = ? WHERE shop_id = ? AND name_key = ? AND phone = \'\'', phone, user.shopId, nameKey]]);
      return { id: (await r.db.get('SELECT a.public_id FROM accounts a JOIN suppliers s ON s.id = a.supplier_id WHERE s.shop_id = ? AND s.name_key = ?', user.shopId, nameKey)).public_id };
    },

    async account(user, id, q = {}) {
      const r = await open(user);
      const a = await accountRow(r.db, user.shopId, id);
      if (!r.may[sideNeed(a)]) throw forbidden('Only the shop owner can see this.');
      const all = await CR.entriesOf(r.db, Number(a.id));
      const { s, items } = await openItems(r.db, user.shopId, all);
      // History newest first, each with the balance after it (counted back from the balance).
      let after = Number(a.balance_paise);
      const undone = new Set(all.filter((e) => e.undoOf != null).map((e) => e.undoOf));
      const byId = new Map(all.map((e) => [e.id, e]));
      const invIds = [...new Set(all.map((e) => e.invoiceId).filter(Boolean))];
      const numbers = new Map(invIds.length ? (await r.db.all(`SELECT id, number FROM invoices WHERE shop_id = ? AND id IN (${invIds.map(() => '?').join(',')})`, user.shopId, ...invIds)).map((x) => [x.id, x.number]) : []);
      const users = new Map((await r.db.all('SELECT DISTINCT user_id FROM account_entries WHERE account_id = ? AND user_name = \'\' AND user_id IS NOT NULL', a.id)).map((x) => [x.user_id, '']));
      const history = [];
      for (const e of [...all].reverse()) {
        history.push({ id: e.publicId, at: e.at, day: e.day, kind: e.kind, amountPaise: e.amountPaise, balanceAfterPaise: after, invoiceId: e.invoiceId, number: e.invoiceId ? numbers.get(e.invoiceId) || null : null,
          how: e.how, note: e.note, by: e.userName || (users.has(e.userId) ? 'The shop' : ''), undone: undone.has(e.id), undoOf: e.undoOf ? byId.get(e.undoOf)?.publicId ?? null : null, withBill: e.withBill, forOpening: e.forOpening });
        after -= e.amountPaise;
      }
      const before = q.before ? history.findIndex((h) => h.id === String(q.before)) + 1 : 0;
      const page = history.slice(before, before + 50);
      // Other accounts that may be the same person, by name or mobile: "They are also in To pay: ₹4,000". Only pointed to.
      const also = (await CR.alsoOn(r.db, { shopId: user.shopId, accountRowId: Number(a.id), keyOf })).filter((x) => r.may[x.side]);
      const cancelled = a.side === 'in' ? await openCancelsOut(r.db, user.shopId, Number(a.id)) : [];
      return {
        account: { id: a.public_id, side: a.side, name: a.name, phone: a.phone, city: a.city, customerId: a.customer_id, book: a.book,
          balancePaise: Number(a.balance_paise), owedPaise: s.owedPaise, extraPaise: s.extraPaise },
        open: items.filter((x) => x.owedPaise > 0), items,
        history: page, next: before + 50 < history.length ? page[page.length - 1]?.id : null,
        also, cancelled,
      };
    },

    /** The steps on one account. kind: payments, let-off, settle, returns, opening. */
    async onAccount(user, id, kind, body) {
      const r = await open(user);
      const a = await accountRow(r.db, user.shopId, id);
      const customerPay = kind === 'payments' && a.side === 'in';
      if (customerPay ? !r.may.in : !r.may.owner) throw forbidden(customerPay ? 'Only the shop owner can add payments in this shop.' : 'Only the shop owner can do this.');
      // "Goods sent back" lowers what the shop owes a supplier; on a customer's account it would lower one side only (agency fix 11).
      if (kind === 'settle' && a.side === 'in') throw badRequest('Set off is for a supplier who is also a customer: use Set off on their account.');
      const o = stepOpts(user, body, `account ${a.public_id} ${kind}`, { accountId: a.public_id });
      const amountPaise = toPaiseOr400(body.amount);
      if (body.itemId !== undefined && body.itemId !== null && body.itemId !== '' && !Number.isSafeInteger(body.itemId)) throw badRequest('Pick the bill again.');
      const step = { payments: [CR.addPayment, 'payment_added'], 'let-off': [CR.letOff, 'credit_let_off'], settle: [CR.settleOther, 'credit_settled'], returns: [CR.giveBack, 'money_returned'], opening: [CR.addOpening, 'old_balance_added'] }[kind];
      if (!step) throw notFound('Not found.');
      try {
        return await step[0](r.db, { ...o, amountPaise, how: body.how ?? '', note: noteOf(body.note), itemId: body.itemId || undefined, also: act(r, user, step[1], a.name) });
      } catch (e) { throw hideFor(r.may, a.side, e); }
    },

    async correct(user, entryId, body) {
      const r = await open(user, 'owner');
      const w = body.with === null ? null : body.with && typeof body.with === 'object' ? { amountPaise: toPaiseOr400(body.with.amount), day: body.with.day || undefined, how: body.with.how, note: body.with.note === undefined ? undefined : noteOf(body.with.note) } : undefined;
      if (w === undefined) throw badRequest('Send the right entry, or null to take it off.');
      const reason = cleanText(String(body.reason ?? ''), { max: 200 });
      if (reason === null) throw badRequest('Keep the reason to 200 letters or fewer.');
      const target = await r.db.get('SELECT COALESCE(c.name, s.name) AS name FROM account_entries e JOIN accounts a ON a.id = e.account_id LEFT JOIN customers c ON c.id = a.customer_id LEFT JOIN suppliers s ON s.id = a.supplier_id WHERE e.public_id = ? AND e.shop_id = ?', String(entryId), user.shopId);
      if (!target) throw notFound('That entry does not exist.');
      const o = stepOpts(user, body, `entry ${entryId} correct`, { entryId: String(entryId), reason, with: w, also: act(r, user, 'payment_corrected', target.name) });
      if (w && o.checkDay && body.with.day) { /* checked by the step */ }
      return CR.correct(r.db, o);
    },

    /** A customer who also supplies: one amount off both accounts, in one write, up to the smaller balance. */
    async setOff(user, body) {
      const r = await open(user, 'owner');
      const o = stepOpts(user, body, 'set-off', { customerAccountId: String(body.customerAccountId || ''), supplierAccountId: String(body.supplierAccountId || '') });
      return CR.setOff(r.db, { ...o, amountPaise: toPaiseOr400(body.amount), note: noteOf(body.note), also: act(r, user, 'credit_settled', '') });
    },
    /** The late answer about a cancelled bill nobody was asked about. The owner, and anyone who may cancel bills. */
    async answerCancel(user, invoiceId, body) {
      const r = await open(user);
      if (!r.may.cancel) throw forbidden('Only the shop owner can answer this.');
      const o = stepOpts(user, body, `bill ${invoiceId} cancel answer`, { invoiceId: String(invoiceId) });
      const amountPaise = ['back', 'other'].includes(body.answer) ? toPaiseOr400(body.amount) : undefined;
      return CR.answerCancel(r.db, { ...o, answer: String(body.answer || ''), amountPaise, how: body.how ?? 'cash', sameAs: body.sameAs ? String(body.sameAs) : undefined, also: act(r, user, 'money_returned', '') });
    },

    // ---- a supplier's bill without new stock, and the check while adding stock --------------------------------------
    async addSupplierBill(user, body) {
      const r = await open(user, 'owner');
      const o = stepOpts(user, body, 'supplier-bill');
      const m = supplierMoney(body, { mode: body.mode || (String(body.paid ?? '').trim() === '' ? 'credit' : 'credit') });
      return stepDelivery(r, user, o, m, []);
    },
    async checkSupplierBill(user, body) {
      const r = await open(user);
      const supplier = cleanText(String(body.supplier ?? ''), { max: 100 }) || '';
      const nameKey = keyOf(supplier);
      const billNo = cleanText(String(body.billNo ?? ''), { max: 40 }) || '';
      const billDate = typeof body.billDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.billDate) ? body.billDate : undefined; // anything else: today's year, never a 500
      const fy = financialYear(billDate || today());
      const known = supplier && billNo ? await CR.knownBill(r.db, { shopId: user.shopId, nameKey, billNo, fy }) : null;
      const names = (await r.db.all('SELECT name, name_key FROM suppliers WHERE shop_id = ? ORDER BY name LIMIT 500', user.shopId));
      const near = supplier && !names.some((n) => n.name_key === nameKey) ? names.filter((n) => alike(n.name_key, nameKey) >= 0.6).slice(0, 3).map((n) => n.name) : [];
      const out = { known: Boolean(known && known.totalPaise != null), near };
      if (known && known.totalPaise != null && r.may.out) Object.assign(out, { totalPaise: known.totalPaise, paidPaise: known.paidPaise, owedPaise: Math.max(0, known.totalPaise - known.paidPaise) });
      if (known && known.totalPaise == null && known.paidPaise && r.may.out) out.paidPaise = known.paidPaise;
      // The same number known in another financial year: "Is this the bill of 28 March?"
      const other = supplier && billNo ? await CR.otherYear(r.db, { shopId: user.shopId, nameKey, billNo, fy }) : null;
      if (supplier && r.may.out) out.ahead = await CR.supplierPaidAhead(r.db, { shopId: user.shopId, nameKey, now: clock.now() });
      if (other) out.otherYear = { billNo: other.billNo, day: other.day, ...(r.may.out && other.totalPaise != null ? { totalPaise: other.totalPaise } : {}) };
      return out;
    },

    // ---- a bill's money -------------------------------------------------------------------------------------------
    async billMoney(user, invoiceId) {
      const r = await open(user);
      if (!r.may.in && !r.may.cancel) throw forbidden('Only the shop owner can see this.');
      const inv = await r.db.get('SELECT i.id, i.status, i.total_paise, m.state, m.how, m.account_id, m.later FROM invoices i LEFT JOIN bill_money m ON m.invoice_id = i.id WHERE i.id = ? AND i.shop_id = ?', String(invoiceId), user.shopId);
      if (!inv) throw notFound('That bill does not exist.');
      const out = { state: inv.state || 'none', how: inv.how || '', totalPaise: Number(inv.total_paise), cancelled: inv.status === 'cancelled', recordedLater: Number(inv.later || 0) === 1 };
      if (inv.state === 'account') {
        const a = await r.db.get('SELECT public_id FROM accounts WHERE id = ?', inv.account_id);
        const all = await CR.entriesOf(r.db, Number(inv.account_id));
        const it = settle(all).items.find((x) => x.kind === 'bill' && x.ref === `i${inv.id}`);
        const live = liveOf(all).filter((x) => x.invoiceId === inv.id);
        const paidOnIt = it ? it.paidPaise : live.filter((x) => ['payment', 'settled'].includes(x.kind)).reduce((n, x) => n - x.amountPaise, 0);
        Object.assign(out, { accountId: a.public_id, paidPaise: paidOnIt, letOffPaise: it?.letOffPaise ?? 0, owedPaise: it?.owedPaise ?? 0,
          givenBackPaise: live.filter((x) => x.kind === 'returned').reduce((n, x) => n + x.amountPaise, 0) });
        if (!out.cancelled) {
          const cm = await CR.cancelMoney(r.db, { shopId: user.shopId, invoiceId: inv.id });
          const later = cm?.later?.length ? await r.db.all(`SELECT id, number FROM invoices WHERE id IN (${cm.later.map(() => '?').join(',')})`, ...cm.later.map((x) => x.invoiceId)) : [];
          out.cancelMoney = cm && { paidPaise: cm.paidPaise, owedElsewherePaise: cm.owedElsewherePaise,
            later: cm.later.map((x) => ({ invoiceId: x.invoiceId, number: later.find((y) => y.id === x.invoiceId)?.number || '', paidPaise: -x.amountPaise })) };
        }
        // A cancelled bill: what was saved at its cancel, so a lost answer is told right (agency's second check, point 5).
        if (out.cancelled) out.outcome = await CR.cancelOutcome(r.db, { shopId: user.shopId, invoiceId: inv.id });
        if (!r.may.in) { // staff who may cancel see only what was paid on it, and what was saved at the cancel
          return { state: out.state, cancelled: out.cancelled, totalPaise: out.totalPaise, paidPaise: out.paidPaise, ...(out.outcome ? { outcome: out.outcome } : {}), cancelMoney: out.cancelMoney ? { paidPaise: out.cancelMoney.paidPaise, owedElsewherePaise: 0, later: [] } : out.cancelMoney };
        }
      } else if (inv.state === 'counter') {
        out.paidPaise = out.totalPaise;
      } else if (r.may.in && !out.cancelled) {
        // Not recorded: it may be inside an old balance. "If this bill is in the old balance, correct that too."
        out.inOpening = await CR.inOpening(r.db, { shopId: user.shopId, invoiceId: inv.id });
      }
      return out;
    },
    async recordBill(user, invoiceId, body) {
      const r = await open(user, 'owner');
      const o = stepOpts(user, body, `bill ${invoiceId} money`, { invoiceId: String(invoiceId) });
      const paidPaise = toPaiseOr400(body.paid, { zero: true });
      if (body.paidDay) { const why = checkPastDate(body.paidDay, today(), 'date'); if (why) throw new AppError(400, 'day', why); }
      return CR.recordBill(r.db, { ...o, paidPaise, how: body.how ?? '', paidDay: body.paidDay || undefined, customerId: body.customerId || undefined, also: act(r, user, 'bill_money_recorded', '') });
    },
    async unrecordBill(user, invoiceId, body) {
      const r = await open(user, 'owner');
      const o = stepOpts(user, body, `bill ${invoiceId} money undo`, { invoiceId: String(invoiceId), reason: cleanText(String(body.reason ?? ''), { max: 200 }) ?? '' });
      return CR.unrecordBill(r.db, { ...o, also: act(r, user, 'bill_money_recorded', '') });
    },

    // ---- dealers --------------------------------------------------------------------------------------------------
    async dealers(user) {
      const r = await open(user, 'in');
      const rows = await r.db.all(`SELECT c.public_id, c.name, c.city, c.gstin, c.phone, c.book, c.state_code, c.address, a.balance_paise,
          (SELECT MAX(i.date) FROM invoices i WHERE i.customer_id = c.id AND i.status = 'saved') AS last
        FROM dealers d JOIN customers c ON c.id = d.customer_id LEFT JOIN accounts a ON a.customer_id = c.id WHERE d.shop_id = ? ORDER BY c.name_key, c.id`, user.shopId);
      return { dealers: rows.map((x) => ({ customerId: x.public_id, name: x.name, city: x.city, gstin: x.gstin, phone: x.phone, book: x.book, stateCode: x.state_code, address: x.address, owedPaise: Math.max(0, Number(x.balance_paise || 0)), lastSupply: x.last || null })) };
    },
    async setDealer(user, customerId, on) {
      const r = await open(user, 'in');
      if (typeof on !== 'boolean') throw badRequest('Send on as true or false.');
      const c = await r.customers.get(user.shopId, String(customerId));
      if (!c) throw notFound('That customer does not exist.');
      await r.db.batch([on ? ['INSERT INTO dealers (customer_id, shop_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', c.rowId, user.shopId, clock.now()] : ['DELETE FROM dealers WHERE customer_id = ? AND shop_id = ?', c.rowId, user.shopId],
        ...act(r, user, on ? 'dealer_added' : 'dealer_removed', c.name)]);
      return { dealer: on };
    },
    async supplies(user, q) {
      const r = await open(user, 'in');
      const from = /^\d{4}-\d{2}-\d{2}$/.test(q.from || '') ? q.from : `${today().slice(0, 8)}01`;
      const to = /^\d{4}-\d{2}-\d{2}$/.test(q.to || '') ? q.to : today();
      const rows = await r.db.all(`SELECT i.id, i.number, i.date, i.total_paise, c.name, m.account_id, m.state FROM invoices i JOIN dealers d ON d.customer_id = i.customer_id JOIN customers c ON c.id = i.customer_id
          LEFT JOIN bill_money m ON m.invoice_id = i.id WHERE i.shop_id = ? AND i.status = 'saved' AND i.date BETWEEN ? AND ? ORDER BY i.date DESC, i.seq DESC LIMIT 200`, user.shopId, from, to);
      const byAcc = new Map();
      const out = [];
      for (const x of rows) {
        let paid = null;
        if (x.state === 'counter') paid = Number(x.total_paise);
        if (x.state === 'account') {
          if (!byAcc.has(x.account_id)) byAcc.set(x.account_id, settle(await CR.entriesOf(r.db, Number(x.account_id))));
          paid = byAcc.get(x.account_id).items.find((y) => y.ref === `i${x.id}`)?.paidPaise ?? null;
        }
        out.push({ invoiceId: x.id, number: x.number, day: x.date, name: x.name, totalPaise: Number(x.total_paise), paidPaise: paid, onCreditPaise: paid == null ? null : Number(x.total_paise) - paid });
      }
      return { from, to, supplies: out };
    },
  };

  /** A supplier bill's money as typed: { supplier, billNo, billDate, total, mode, paid, how }. */
  function supplierMoney(body) {
    const supplier = cleanText(String(body.supplier ?? ''), { max: 100 }) || '';
    const billNo = cleanText(String(body.billNo ?? ''), { max: 40 }) || '';
    const totalPaise = toPaiseOr400(body.total);
    const mode = body.mode === 'full' ? 'full' : 'credit';
    const paidPaise = mode === 'full' ? totalPaise : toPaiseOr400(body.paid ?? '', { zero: true });
    return { supplier, nameKey: keyOf(supplier), billNo, billDate: body.billDate ? String(body.billDate) : '', totalPaise, paidPaise, how: mode === 'full' || paidPaise ? (body.how ?? '') : '' };
  }
  async function stepDelivery(r, user, o, m, receipts) {
    return r.db.transaction(async (tx) => {
      const hit = await tx.get('SELECT kind, result, body_hash FROM request_keys WHERE shop_id = ? AND key = ?', user.shopId, o.key);
      if (hit) {
        if (hit.kind !== 'credit_supplier_bill') throw new AppError(400, 'key_reused', 'Reload the page and try again.');
        if (hit.body_hash !== o.hash) throw conflict('repeat_changed', 'This was already saved a moment ago, before your change. Your change was not saved.');
        return { ...JSON.parse(hit.result), replayed: true };
      }
      const now = clock.now(); const day = dayOf(now);
      const fy = financialYear(m.billDate || day);
      const known = await CR.knownBill(tx, { shopId: user.shopId, nameKey: m.nameKey, billNo: m.billNo, fy });
      const state = m.nameKey ? await CR.supplierState(tx, { shopId: user.shopId, nameKey: m.nameKey, billNo: m.billNo, billDate: m.billDate, fy, totalPaise: m.totalPaise, paidPaise: m.paidPaise, now, today: day, knownRowId: known?.rowId ?? null }) : { theirsPaise: 0, openingDay: null, same: null };
      CR.checkDelivery({ ...m, known, state, today: day, seenPaid: o.seenPaidPaise ?? 0, newMoney: o.newMoney, okOpening: o.okOpening, okRepeat: o.okRepeat, checkDay: o.checkDay });
      const result = { added: true };
      await tx.batch([...CR.delivery({ shopId: user.shopId, receipts, ...m, fy, today: day, userId: user.id, userName: user.name, now, known }),
        r.audit.statement({ shopId: user.shopId, userId: user.id, userName: user.name, action: 'supplier_bill_added', target: m.supplier, detail: {}, now }),
        ['INSERT INTO request_keys (shop_id, key, kind, result, created_at, body_hash) VALUES (?, ?, ?, ?, ?, ?)', user.shopId, o.key, 'credit_supplier_bill', JSON.stringify(result), now, o.hash]]);
      return result;
    });
  }
}

/** Cancelled bills with money nobody was asked about, with their account's public id and name. */
async function openCancelsOut(db, shopId, accountRowId = null) {
  const rows = await CR.openCancels(db, { shopId, accountRowId });
  if (!rows.length) return [];
  const acc = new Map((await db.all(`SELECT a.id, a.public_id, c.name FROM accounts a JOIN customers c ON c.id = a.customer_id WHERE a.id IN (${rows.map(() => '?').join(',')})`, ...rows.map((x) => x.accountRowId))).map((x) => [Number(x.id), x]));
  return rows.map((x) => ({ invoiceId: x.invoiceId, number: x.number, day: x.day, paidPaise: x.paidPaise, accountId: acc.get(x.accountRowId)?.public_id, name: acc.get(x.accountRowId)?.name }));
}

/** How alike two supplier keys are, 0 to 1 (letter pairs in common). "Did you mean Sample Mills?" */
export function alike(a, b) {
  const pairs = (s) => { const out = []; for (let i = 0; i < s.length - 1; i += 1) out.push(s.slice(i, i + 2)); return out; };
  const x = pairs(String(a)); const y = pairs(String(b));
  if (!x.length || !y.length) return a === b ? 1 : 0;
  const left = [...y]; let same = 0;
  for (const p of x) { const k = left.indexOf(p); if (k >= 0) { same += 1; left.splice(k, 1); } }
  return (2 * same) / (x.length + y.length);
}

/** For the bill's own save and cancel, and for deliveries: what credit adds at the end of their batch. */
export const creditParts = { CR, refOf };

/** A delivery's fingerprint without the answers to credit's questions (they are answers, not what was saved). */
export function stockHashBody(body) {
  if (!body?.money || typeof body.money !== 'object') return body;
  const m = { ...body.money };
  for (const k of ['seenPaid', 'newMoney', 'okOpening', 'okRepeat']) delete m[k];
  return { ...body, money: m };
}

/**
 * Add stock and stock from a file: the supplier bill's money, added at the END of the delivery's own batch, so the
 * delivery and its money are saved together or not at all. money: { total, mode, paid, how, seenPaid?, newMoney?,
 * okOpening?, okRepeat? }. Without money, a later part of a bill whose total is known is only linked to it.
 */
export async function deliveryCredit(db, { user, cache: c, body, supplier, billNo, billDate, receiptId, now, billKey }) {
  const money = body.money;
  const on = Boolean(c.features?.credit);
  const today = dayOf(now);
  const nameKey = keyOf(supplier || '');
  const fy = financialYear(billDate || today);
  if (money === undefined || money === null) {
    if (!on || !nameKey || !billNo) return [];
    const known = await CR.knownBill(db, { shopId: user.shopId, nameKey, billNo, fy });
    return known && known.totalPaise != null ? [CR.linkReceipt({ shopId: user.shopId, receiptPublicId: receiptId, supplierBillId: known.id })] : [];
  }
  if (!on) throw new AppError(400, 'credit_off', 'Credit is switched off for this shop, so the supplier bill\'s total can\'t be recorded. Save the stock without it.');
  if (typeof money !== 'object' || Array.isArray(money)) throw badRequest('Check the supplier bill\'s total.');
  if (!isRequestKey(body.requestKey)) throw badRequest('Reload the page and try again (request key missing).');
  const may = mayOf(user, c);
  const totalPaise = toPaiseOr400(money.total);
  const mode = money.mode === 'full' ? 'full' : money.mode === 'credit' ? 'credit' : null;
  if (!mode) throw new AppError(400, 'payment', 'Pick Paid in full or Some on credit.');
  const paidPaise = mode === 'full' ? totalPaise : toPaiseOr400(money.paid ?? '', { zero: true });
  const m = { supplier, nameKey, billNo: billNo || '', billDate: billDate || '', totalPaise, paidPaise, how: paidPaise ? (money.how ?? '') : '' };
  try {
    // The supplier's highest line first, then the figures (agency fix 6): another device's line in between refuses this save.
    const seen = nameKey ? await CR.lastEntryId(db, { shopId: user.shopId, nameKey }) : 0;
    const known = await CR.knownBill(db, { shopId: user.shopId, nameKey, billNo, fy });
    const state = nameKey ? await CR.supplierState(db, { shopId: user.shopId, nameKey, billNo, billDate, fy, totalPaise, paidPaise, now, today, knownRowId: known?.rowId ?? null }) : { theirsPaise: 0, openingDay: null, same: null };
    CR.checkDelivery({ ...m, known, state, today, seenPaid: paise(money.seenPaid) ?? 0, newMoney: money.newMoney === true, okOpening: money.okOpening === true, okRepeat: money.okRepeat === true,
      checkDay: (d) => checkPastDate(d, today, 'date') });
    const older = await CR.unlinked(db, { shopId: user.shopId, billKey, billNo });
    return [...(nameKey ? [CR.sinceGuard({ shopId: user.shopId, now, day: today, seen, nameKey })] : []),
      ...CR.delivery({ ...m, shopId: user.shopId, receipts: [receiptId, ...older], fy, today, known, userId: user.id, userName: user.name, now })];
  } catch (e) {
    if (!may.out && e instanceof AppError && e.extra) e.extra = Object.fromEntries(Object.entries(e.extra).filter(([k]) => !/Paise$/.test(k)));
    throw e;
  }
}
