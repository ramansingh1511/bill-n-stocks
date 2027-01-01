// Credit (CREDIT.md section 8): To receive (customers and dealers) and To pay (suppliers). The shop's own record: never
// on a bill. The list is read on opening, on coming back to the tab and after a save; it is not polled.
import { useEffect, useState } from 'react';
import { get, post } from '../api.js';
import { useConfirm } from '../dialog.jsx';
import { useKeyed } from './CreditAccount.jsx';
import { ErrorBox, Field, PaidAhead, Segmented, money, plural, todayIso, useLoad } from '../ui.jsx';
import { parseRupees } from '../../../shared/gst.js';
import { go } from '../App.jsx';

export const dayText = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '');
export const daysAgo = (iso) => {
  if (!iso) return '';
  const n = Math.round((Date.parse(`${todayIso()}T00:00:00Z`) - Date.parse(`${iso}T00:00:00Z`)) / 864e5);
  return n <= 0 ? 'today' : n === 1 ? '1 day ago' : `${n} days ago`;
};

export default function Credit({ ctx, side: startSide }) {
  const { me, isOwner } = ctx;
  const mayOut = isOwner || me.flags?.staff_see_costs;
  const mayIn = isOwner || me.credit?.staff;
  const [side, setSide] = useState(startSide === 'out' && mayOut ? 'out' : mayIn ? 'in' : 'out');
  const [q, setQ] = useState('');
  const [show, setShow] = useState('open');
  const [adding, setAdding] = useState(''); // 'bill' (To pay) or 'old' (an old balance)
  const list = useLoad(() => get(`/credit?side=${side}&show=${show}&q=${encodeURIComponent(q.trim())}`), [side, show, q]);
  useEffect(() => { // read again on coming back to the tab
    const onVis = () => { if (document.visibilityState === 'visible') list.reload(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [list.reload]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!mayIn && !mayOut) return <div className="page"><h1>Credit</h1><p>Only the shop owner can see credit in this shop.</p></div>;
  const d = list.data;
  const accounts = d?.accounts || [];
  const owing = accounts.filter((a) => a.owedPaise > 0);
  const extra = accounts.filter((a) => a.extraPaise > 0);
  const settled = accounts.filter((a) => !a.owedPaise && !a.extraPaise);
  const who = side === 'in' ? 'customer' : 'supplier';
  return (
    <div className="page credit">
      <div className="head">
        <h1>Credit</h1>
        {mayIn && mayOut && <Segmented label="Credit side" value={side} onChange={(v) => { setSide(v); setQ(''); setShow('open'); }} options={[['in', 'To receive'], ['out', 'To pay']]} />}
      </div>
      <ErrorBox error={list.error} />
      {list.error && <button type="button" className="btn" onClick={list.reload}>Try again</button>}
      {d && (
        <div className="card credit-total">
          <div className="muted">{side === 'in' ? 'Customers owe you' : 'You owe suppliers'}</div>
          <div className="big-figure">{money(d.totals.owedPaise)}</div>
          <div className="muted">{d.totals.accounts ? `${plural(owing.length, who)}, oldest first` : side === 'in' ? 'Nobody owes you anything.' : 'You owe no supplier anything.'}</div>
        </div>
      )}
      {d && side === 'in' && isOwner && d.totals.notRecorded > 0 && (
        <div className="notice warn">{plural(d.totals.notRecorded, 'bill has', 'bills have')} no payment recorded. <a className="btn small" href="#credit-not-recorded">Look at them</a></div>
      )}
      {isOwner && (
        <div className="actions">
          {side === 'out' && <button type="button" className="btn" onClick={() => setAdding(adding === 'bill' ? '' : 'bill')}>Add a bill</button>}
          <button type="button" className="btn" onClick={() => setAdding(adding === 'old' ? '' : 'old')}>Add an old balance</button>
        </div>
      )}
      {isOwner && adding === 'bill' && side === 'out' && <AddBill onBack={() => setAdding('')} />}
      {isOwner && adding === 'old' && <AddOldBalance key={side} side={side} onBack={() => setAdding('')} />}
      {d && side === 'in' && <CancelQuestions list={d.cancelled} reload={list.reload} />}
      <div className="card">
        <input aria-label="Search by name or mobile" placeholder="Search by name or mobile" value={q} onChange={(e) => setQ(e.target.value)} />
        {list.loading && !d && <p className="muted">Loading…</p>}
        {d && !owing.length && !q && <p className="muted">{side === 'in' ? 'Nobody owes you anything.' : 'You owe no supplier anything.'}</p>}
        {owing.length > 0 && (
          <table className="list credit-list">
            <thead><tr><th>{side === 'in' ? 'Customer' : 'Supplier'}</th><th>Oldest unpaid</th><th>Unpaid bills</th><th className="num">Still owed</th><th /></tr></thead>
            <tbody>{owing.map((a) => (
              <tr key={a.id}>
                <td data-label={side === 'in' ? 'Customer' : 'Supplier'}><b>{a.name}</b>{a.dealer && <span className="tag tag-ng"> Dealer</span>}<div className="small muted">{[a.phone, a.city].filter(Boolean).join(' · ')}</div></td>
                <td data-label="Oldest unpaid">{dayText(a.oldestDay)}<div className="small muted">{daysAgo(a.oldestDay)}</div></td>
                <td data-label="Unpaid bills">{a.openItems}</td>
                <td className="num" data-label="Still owed"><b>{money(a.owedPaise)}</b></td>
                <td className="actions-cell"><a className="btn small" href={`#credit-account/${a.id}`}>Open</a>{(side === 'in' || isOwner) && <a className="btn small" href={`#credit-account/${a.id}?pay=1`}>Add payment</a>}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
      {extra.length > 0 && (
        <div className="card">
          <h2>{side === 'in' ? 'To give back' : 'Paid in advance'}</h2>
          {extra.map((a) => <div key={a.id} className="row-line"><a href={`#credit-account/${a.id}`}><b>{a.name}</b></a> <span className="small muted">{a.phone}</span><span className="num"><b>{money(a.extraPaise)}</b></span></div>)}
          <p className="small muted">{side === 'in' ? 'They paid more than they owed. Their next bill uses it.' : 'You paid them more than you owed. Their next bill uses it.'}</p>
        </div>
      )}
      {q && settled.length > 0 && (
        <div className="card"><h2>Settled</h2>{settled.map((a) => <div key={a.id} className="row-line"><a href={`#credit-account/${a.id}`}>{a.name}</a> <span className="small muted">{a.phone}</span></div>)}</div>
      )}
      {!q && (show === 'open'
        ? <button type="button" className="link-btn" onClick={() => setShow('settled')}>Show settled</button>
        : <><div className="card"><h2>Settled</h2>{accounts.length ? accounts.map((a) => <div key={a.id} className="row-line"><a href={`#credit-account/${a.id}`}>{a.name}</a> <span className="small muted">{a.phone}</span></div>) : <p className="muted">Nobody yet.</p>}</div>
          <button type="button" className="link-btn" onClick={() => setShow('open')}>Back to who owes</button></>)}
    </div>
  );
}

/** The owner's list of bills saved since credit was switched on whose money isn't recorded. */
export function NotRecorded({ ctx }) {
  const confirm = useConfirm();
  const [after, setAfter] = useState('');
  const [rows, setRows] = useState([]);
  const page = useLoad(async () => { const r = await get(`/credit/not-recorded${after ? `?after=${encodeURIComponent(after)}` : ''}`); setRows((x) => (after ? [...x, ...r.notRecorded] : r.notRecorded)); return r; }, [after]);
  const [err, setErr] = useState(null);
  if (!ctx.isOwner) return <div className="page credit"><h1>Payment not recorded</h1><p>Only the shop owner can see this.</p></div>;
  return (
    <div className="page credit">
      <h1>Payment not recorded</h1>
      <p className="muted">Bills saved while credit was on, from an older page or kept from before, without their money. Open one and record how it was paid.</p>
      <ErrorBox error={page.error || err} />
      <div className="card">
        {rows.map((b) => <div key={b.invoiceId} className="row-line"><a href={`#bill/${b.invoiceId}`}><b>{b.number}</b></a> <span className="muted">{dayText(b.day)}</span><span className="num">{money(b.totalPaise)}</span></div>)}
        {page.data && !rows.length && <p className="muted">Every bill has its payment recorded.</p>}
        {page.data?.next && <button type="button" className="btn" onClick={() => setAfter(page.data.next)}>Show more</button>}
      </div>
      {rows.length > 0 && <button type="button" className="link-btn" onClick={async () => {
        // Asked first: the list can't be brought back (agency fix 10).
        const n = rows.length + (page.data?.next ? '+' : '');
        const ok = await confirm({ title: 'Clear this list?', body: `${n} ${rows.length === 1 && !page.data?.next ? 'bill has' : 'bills have'} no payment recorded. Clear them from this list? They won't be counted as owed, and the list can't be brought back.`, confirmLabel: `Clear ${n} ${rows.length === 1 && !page.data?.next ? 'bill' : 'bills'}`, cancelLabel: 'Back', danger: true });
        if (!ok) return;
        try { await post('/credit/not-recorded/start-again'); setAfter(''); setRows([]); page.reload(); } catch (e) { setErr(e); }
      }}>Start this list again from today</button>}
    </div>
  );
}

/**
 * Bills cancelled where nobody was asked about their money (an older page, or "Ask the owner later"): the owner, or
 * whoever may cancel bills, answers here. "₹3,000 was paid on NG/26-27/0031, cancelled. Given back, or still with you?"
 */
export function CancelQuestions({ list, reload }) {
  const confirm = useConfirm();
  const save = useKeyed();
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState('');
  const [typing, setTyping] = useState(null); // { invoiceId, answer, amount }
  if (!list?.length) return ok ? <div className="ok" role="status">{ok}</div> : null;
  const send = async (c, answer, amount) => {
    const words = answer === 'keep' ? `${money(c.paidPaise)} stays with you as ${c.name}'s money. Their next bill can use it.`
      : answer === 'back' ? `₹${amount} was given back to ${c.name}.` : `₹${amount} of it paid another customer's bill. Record that bill's money there.`;
    if (!await confirm({ title: `${c.number}: save this answer?`, body: words, confirmLabel: 'Save answer' })) return;
    await save(`/invoices/${c.invoiceId}/cancel-answer`, { answer, ...(amount ? { amount, how: 'cash' } : {}) }, confirm,
      { onSaved: () => { setOk(`Saved for ${c.number}.`); setTyping(null); reload(); }, setErr, reload });
  };
  return (
    <div className="card cancel-questions">
      <h2>Cancelled bills: was the money given back?</h2>
      <ErrorBox error={err} />{ok && <div className="ok" role="status">{ok}</div>}
      {list.map((c) => (
        <div key={c.invoiceId} className="cancel-question">
          <p>{money(c.paidPaise)} was paid on <a href={`#bill/${c.invoiceId}`}><b>{c.number}</b></a>{c.name ? `, ${c.name}` : ''}, cancelled {dayText(c.day)}. Nobody was asked whether it was given back.</p>
          {typing?.invoiceId === c.invoiceId ? (
            <div className="row">
              <input aria-label={typing.answer === 'back' ? 'Given back (₹)' : 'Paid another customer\'s bill (₹)'} inputMode="decimal" value={typing.amount} onChange={(e) => setTyping({ ...typing, amount: e.target.value })} />
              <button type="button" className="btn primary small" onClick={() => send(c, typing.answer, typing.amount.trim())}>Save</button>
              <button type="button" className="link-btn" onClick={() => setTyping(null)}>Back</button>
            </div>
          ) : (
            <div className="actions">
              <button type="button" className="btn small" onClick={() => send(c, 'keep')}>Still with us</button>
              <button type="button" className="btn small" onClick={() => setTyping({ invoiceId: c.invoiceId, answer: 'back', amount: String(c.paidPaise / 100) })}>Given back…</button>
              <button type="button" className="btn small" onClick={() => setTyping({ invoiceId: c.invoiceId, answer: 'other', amount: String(c.paidPaise / 100) })}>Paid another customer's bill…</button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * To pay: a supplier's bill without new stock (the stock is already in, or it is transport). The same check while typing
 * as Add stock, the same questions, then that supplier's account opens. No stock is added by this.
 */
function AddBill({ onBack }) {
  const confirm = useConfirm();
  const save = useKeyed();
  const empty = { supplier: '', billNo: '', billDate: '', total: '', mode: '', paid: '', how: 'bank' };
  const [v, setV] = useState(empty);
  const [err, setErr] = useState(null);
  const set = (k) => (e) => setV({ ...v, [k]: typeof e === 'string' ? e : e.target.value });
  const check = useLoad(async () => (v.supplier.trim() ? post('/credit/supplier-bills/check', { supplier: v.supplier, billNo: v.billNo, billDate: v.billDate || undefined }) : null), [v.supplier, v.billNo, v.billDate]);
  const total = parseRupees(v.total.trim()); const paid = v.mode === 'full' ? total : parseRupees(v.paid.trim() || '0');
  const submit = async (e) => {
    e.preventDefault();
    if (!v.supplier.trim()) { setErr({ message: 'Type the supplier\'s name.' }); return; }
    if (!v.total.trim()) { setErr({ message: 'Type the bill\'s total, with GST.' }); return; }
    if (!v.mode) { setErr({ message: 'Is the bill paid in full, or is some on credit?' }); return; }
    await save('/credit/supplier-bills', { supplier: v.supplier.trim(), billNo: v.billNo.trim(), billDate: v.billDate || undefined, total: v.total.trim(), mode: v.mode, paid: v.mode === 'full' ? '' : (v.paid.trim() || '0'), how: v.how }, confirm, {
      setErr, reload: async () => {}, onRepeat: () => setV(empty),
      onSaved: async () => {
        try { const a = await post('/credit/accounts', { supplier: v.supplier.trim() }); go(`credit-account/${a.id}`); } catch { setV(empty); setErr({ message: `The bill is saved. Its supplier's account didn't open: find ${v.supplier.trim()} under To pay.` }); }
      },
    });
  };
  return (
    <form className="card payment-form" onSubmit={submit}>
      <h2>Add a bill</h2>
      <p className="small muted">A supplier's bill whose stock is already in, or for transport. No stock is added by this.</p>
      <ErrorBox error={err} />
      <Field label="Supplier" id="ab-sup"><input id="ab-sup" value={v.supplier} onChange={set('supplier')} /></Field>
      {check.data?.near?.length > 0 && <p className="small">Did you mean {check.data.near.join(' or ')}?</p>}
      <Field label="Bill number (optional)" id="ab-no"><input id="ab-no" value={v.billNo} onChange={set('billNo')} /></Field>
      <Field label="Bill date" id="ab-day"><input id="ab-day" type="date" max={todayIso()} value={v.billDate} onChange={set('billDate')} /></Field>
      {check.data?.known && <p className="notice warn small">This bill is already recorded{check.data.totalPaise != null ? `: ${money(check.data.totalPaise)}` : ''}.</p>}
      {check.data?.otherYear && <p className="small">Is this the bill of {check.data.otherYear.day}? Bill {check.data.otherYear.billNo} is known in the other year.</p>}
      <Field label="Total with GST (₹)" id="ab-total"><input id="ab-total" inputMode="decimal" value={v.total} onChange={set('total')} /></Field>
      <Segmented label="Bill paid" value={v.mode} onChange={set('mode')} options={[['full', 'Paid in full'], ['credit', 'Some on credit']]} />
      {v.mode === 'credit' && <Field label="Paid now (₹)" id="ab-paid" hint="Type 0 if nothing is paid."><input id="ab-paid" inputMode="decimal" value={v.paid} onChange={set('paid')} /></Field>}
      {v.mode && (v.mode === 'full' || paid > 0) && <PaidAhead list={check.data?.ahead} />}
      {v.mode && (v.mode === 'full' || paid > 0) && <div className="field"><span className="label">How paid</span><Segmented label="How paid" value={v.how} onChange={set('how')} options={[['cash', 'Cash'], ['upi', 'UPI'], ['bank', 'Bank']]} /></div>}
      {v.mode === 'credit' && total != null && paid != null && total >= paid && <p className="small">Goes on credit: {money(total - paid)}</p>}
      <div className="actions"><button type="submit" className="btn primary">Save bill</button><button type="button" className="link-btn" onClick={onBack}>Back</button></div>
    </form>
  );
}

/**
 * An old balance for someone with no bill here yet: what was owed before credit was used in this shop. To receive: one
 * of the saved customers; to pay: a supplier by name. The account is made first (pressing twice makes one), then the
 * balance, with its own key; if that fails, the account opens with the error and the form filled in.
 */
function AddOldBalance({ side, onBack }) {
  const confirm = useConfirm();
  const save = useKeyed();
  const [q, setQ] = useState('');
  const [who, setWho] = useState(null);
  const [v, setV] = useState({ amount: '', day: todayIso() });
  const [err, setErr] = useState(null);
  const found = useLoad(async () => {
    if (side !== 'in' || q.trim().length < 2) return null;
    const [g, n] = await Promise.all(['gst', 'ng'].map((b) => get(`/customers?book=${b}&q=${encodeURIComponent(q.trim())}`).catch(() => ({ customers: [] }))));
    return { customers: [...g.customers, ...n.customers] };
  }, [q, side]);
  const near = useLoad(async () => (side === 'out' && q.trim() ? post('/credit/supplier-bills/check', { supplier: q.trim() }) : null), [q, side]);
  const submit = async (e) => {
    e.preventDefault(); setErr(null);
    if (side === 'in' && !who) { setErr({ message: 'Pick the customer. Nobody found? Add them under Customers first.' }); return; }
    if (side === 'out' && !q.trim()) { setErr({ message: 'Type the supplier\'s name.' }); return; }
    let id;
    try { id = (await post('/credit/accounts', side === 'in' ? { customerId: who.id } : { supplier: q.trim() })).id; } catch (x) { setErr(x); return; }
    await save(`/credit/accounts/${id}/opening`, { amount: v.amount.trim(), day: v.day }, confirm, {
      setErr: (x) => { if (x) go(`credit-account/${id}?old=${encodeURIComponent(v.amount.trim())}&day=${v.day}&err=${encodeURIComponent(x.message || '')}`); },
      reload: async () => {}, onSaved: () => go(`credit-account/${id}`),
    });
  };
  return (
    <form className="card payment-form" onSubmit={submit}>
      <h2>Add an old balance</h2>
      <ErrorBox error={err} />
      {side === 'in' ? (!who ? (
        <>
          <Field label="Customer" id="ob-q" hint="Search the saved customers by name or mobile."><input id="ob-q" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
          {(found.data?.customers || []).slice(0, 8).map((c) => <button key={c.id} type="button" className="btn small" onClick={() => setWho(c)}>{c.name}{c.phone ? `, ${c.phone}` : ''}</button>)}
          {found.data && !found.data.customers.length && <p className="small">Nobody found. Add them under Customers first.</p>}
        </>
      ) : <p><b>{who.name}</b> <button type="button" className="link-btn" onClick={() => setWho(null)}>Change</button></p>) : (
        <>
          <Field label="Supplier" id="ob-sup"><input id="ob-sup" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
          {near.data?.near?.length > 0 && <p className="small">Did you mean {near.data.near.join(' or ')}?</p>}
        </>
      )}
      <Field label={side === 'in' ? 'What they owed (₹)' : 'What you owed them (₹)'} id="ob-amount" hint="What was owed before you started using credit here. Leave out bills already on this account.">
        <input id="ob-amount" inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} />
      </Field>
      <Field label="Day" id="ob-day"><input id="ob-day" type="date" max={todayIso()} value={v.day} onChange={(e) => setV({ ...v, day: e.target.value })} /></Field>
      <div className="actions"><button type="submit" className="btn primary">Save old balance</button><button type="button" className="link-btn" onClick={onBack}>Back</button></div>
    </form>
  );
}
