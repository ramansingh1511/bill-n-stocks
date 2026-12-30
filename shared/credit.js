// What each bill on a credit account still owes, worked out from the account's history. Pure: no database, used by the server and the page.
// entries: every entry of ONE account, { id, day, kind, amountPaise, invoiceId, supplierBillId, forOpening, undoOf }.
// Always true: what the items owe, minus `extra`, is the account's balance; for each item total = paid + let off + owed.
const ITEM = ['bill', 'supplier_bill', 'opening'];
/** What an entry is, or is for: one bill, one supplier bill, the old balance, or nothing in particular. */
export const refOf = (e) => (e.kind === 'opening' || e.forOpening ? 'o' : e.invoiceId ? `i${e.invoiceId}` : e.supplierBillId ? `s${e.supplierBillId}` : null);
const oldest = (a, b) => (a.day === b.day ? a.id - b.id : a.day < b.day ? -1 : 1);

/** The entries that count: without those undone, and without cancelled bills. */
export function liveOf(entries) {
  const undone = new Set(entries.filter((e) => e.undoOf != null).map((e) => e.undoOf));
  const cancelled = new Set(entries.filter((e) => e.kind === 'bill_cancelled').map((e) => e.invoiceId));
  return entries.filter((e) => e.kind !== 'undo' && e.kind !== 'bill_cancelled' && !undone.has(e.id) && !(e.kind === 'bill' && cancelled.has(e.invoiceId)));
}

export function settle(entries) {
  const live = liveOf(entries);
  const item = (e, owed = e.amountPaise) => ({ id: e.id, kind: e.kind, ref: ITEM.includes(e.kind) ? refOf(e) : null, day: e.day, totalPaise: e.amountPaise, letOffPaise: 0, owedPaise: owed });
  const items = live.filter((e) => ITEM.includes(e.kind)).map((e) => item(e));
  const byRef = new Map(items.map((x) => [x.ref, x]));
  let free = 0;
  // A let-off lowers its own bill and nothing else. (The database takes it back when the bill is cancelled.)
  for (const e of live.filter((x) => x.kind === 'reduced')) { const it = byRef.get(refOf(e)); if (it) { it.letOffPaise -= e.amountPaise; it.owedPaise += e.amountPaise; } else free -= e.amountPaise; }
  // Money for one bill goes to that bill. What is left of it, or whose bill is cancelled or gone, is free.
  for (const e of live.filter((x) => x.kind === 'payment' || x.kind === 'settled')) {
    let left = -e.amountPaise; const it = byRef.get(refOf(e));
    if (it) { const take = Math.min(left, it.owedPaise); it.owedPaise -= take; left -= take; }
    free += left;
  }
  // Money given back came out of the free money. If that money turned out not to exist (a payment corrected after it was
  // given back), what was given back is itself owed again.
  for (const e of live.filter((x) => x.kind === 'returned')) { const take = Math.min(free, e.amountPaise); free -= take; if (take < e.amountPaise) items.push(item(e, e.amountPaise - take)); }
  items.sort(oldest);
  for (const it of items) { const take = Math.min(free, it.owedPaise); it.owedPaise -= take; free -= take; } // the oldest first
  for (const it of items) it.paidPaise = it.totalPaise - it.letOffPaise - it.owedPaise;
  const open = items.filter((x) => x.owedPaise > 0);
  return { items, extraPaise: free, owedPaise: open.reduce((n, x) => n + x.owedPaise, 0), oldestDay: open[0]?.day ?? null, openItems: open.length };
}
/** Live money (payments and settlements) meant for one bill, and what was let off on it. */
export const moneyFor = (entries, ref) => liveOf(entries).filter((e) => ['payment', 'settled'].includes(e.kind) && refOf(e) === ref).reduce((n, e) => n - e.amountPaise, 0);
export const letOffFor = (entries, ref) => liveOf(entries).filter((e) => e.kind === 'reduced' && refOf(e) === ref).reduce((n, e) => n - e.amountPaise, 0);

/** A supplier's bill number for matching: "SM-101" and "sm 101" are one; "1/12" and "11/2" are two. */
export const billNoKey = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/(\p{N})[^\p{L}\p{M}\p{N}]+(?=\p{N})/gu, '$1-').replace(/[^\p{L}\p{M}\p{N}-]+/gu, '').replace(/(?<!\p{N})-|-(?!\p{N})/gu, '');
