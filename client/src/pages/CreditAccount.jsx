// One credit account: still owed, the open bills, Add payment, and the history with what was owed after each line.
// Let off, Old balance, Give back and Settle are the owner's, under More. A key is kept until a save is answered as
// saved: after a lost answer the first amount may already be saved, and a new key would count it twice.
import { useRef, useState } from 'react';
import { get, newClientKey, post } from '../api.js';
import { useConfirm } from '../dialog.jsx';
import { parseRupees } from '../../../shared/gst.js';
import { BackButton, ErrorBox, Field, Segmented, money, todayIso, useLoad } from '../ui.jsx';
import { CancelQuestions, dayText } from './Credit.jsx';

const KIND = {
  bill: 'Bill', supplier_bill: 'Supplier bill', opening: 'Old balance', payment: 'Payment', settled: 'Settled', reduced: 'Let off',
  returned: 'Given back', bill_cancelled: 'Bill cancelled', undo: 'Corrected',
};
const HOW = { cash: 'cash', upi: 'UPI', bank: 'bank' };
const CORRECTABLE = ['payment', 'settled', 'reduced', 'returned', 'opening', 'supplier_bill'];

/** Asks the questions the server answers with, once each, for the figure it asked about. Returns the body to send again, or null. */
export async function answer(e, body, confirm) {
  const x = e.extra || {};
  const ask = (title, b, label) => confirm({ title, body: b, confirmLabel: label });
  if (e.code === 'more_than_owed' && await ask('More than is owed', `${money(x.extraPaise)} more than is owed. Keep it for the next bill?`, 'Keep it')) return { ...body, okExtra: x.extraPaise };
  if (e.code === 'looks_repeated' && await ask('The same amount again?', `${e.message}`, 'Add it again')) return { ...body, okRepeat: true };
  if (e.code === 'pays_bills' && await ask('Given back, owed again', `That money has paid their bills. Given back, ${money(x.owePaise)} is owed again.`, 'Give it back')) return { ...body, okOwe: x.owePaise };
  if (e.code === 'bills_before' && await ask('Bills already on this account', `${x.count} bill${x.count === 1 ? '' : 's'} up to this day (${money(x.owedPaise)}) are already on this account. Is the old balance without them?`, 'Yes, without them')) return { ...body, okBills: x.owedPaise };
  if (e.code === 'already_paid' && await ask('Money already recorded', `${money(x.paidPaise)} already recorded will pay part of this. Is the old balance typed as it was before that money?`, 'Yes')) return { ...body, seenPaid: x.paidPaise };
  if (e.code === 'paid_above_bill' && await ask('Is the payment right?', `${money(x.paidPaise)} is recorded as paid for it. Is the payment right?`, 'Yes, it is right')) return { ...body, okPaid: x.paidPaise };
  if (e.code === 'later_money') {
    const take = await ask('Money added for it later', `${money(x.paidPaise)} was added for this later. Take it off too? Cancel leaves it on this account.`, 'Take it off too');
    return { ...body, moneyToo: Boolean(take) };
  }
  return null;
}

/** A save with its own key, kept until it is answered as saved. */
export function useKeyed() {
  const key = useRef(newClientKey());
  const busy = useRef(false);
  return async (path, body, confirm, { onSaved, setErr, reload }) => {
    if (busy.current) return; busy.current = true; setErr(null);
    let b = { ...body, requestKey: key.current };
    try {
      for (let round = 0; round < 4; round += 1) {
        try { const r = await post(path, b); key.current = newClientKey(); onSaved(r); return; } catch (e) {
          if (e.code === 'repeat_changed') { await reload(); key.current = newClientKey(); setErr({ message: 'This was already saved a moment ago, before your change. The account shows what was saved. Your change was not saved.' }); return; }
          const again = await answer(e, b, confirm);
          if (!again) { setErr(e); return; }
          b = again;
        }
      }
    } finally { busy.current = false; }
  };
}

export default function CreditAccount({ ctx, id }) {
  const { isOwner } = ctx;
  const confirm = useConfirm();
  const acc = useLoad(() => get(`/credit/accounts/${id}`), [id]);
  const [err, setErr] = useState(null);
  const [okMsg, setOkMsg] = useState('');
  const [more, setMore] = useState('');
  const save = useKeyed();
  if (acc.error) return <div className="page"><BackButton fallback="credit" /><ErrorBox error={acc.error} /><button type="button" className="btn" onClick={acc.reload}>Try again</button></div>;
  if (!acc.data) return <div className="page"><p className="muted">Loading…</p></div>;
  const { account: a, open, history } = acc.data;
  const also = acc.data.also || [];
  const otherSide = also.find((x) => x.side !== a.side) || null; // the same person on the other side: set off is offered
  const mayPay = a.side === 'in' || isOwner;
  const done = (m) => () => { setOkMsg(m); setMore(''); acc.reload(); };
  const correct = async (h) => {
    const amount = await confirm({ title: `Correct: ${KIND[h.kind] || h.kind} ${money(Math.abs(h.amountPaise))}`, body: 'Type the right amount, or 0 to take it off. The wrong line stays, crossed out, with the right one below.', confirmLabel: 'Next', input: { label: 'Right amount (₹)', value: String(Math.abs(h.amountPaise) / 100) } });
    if (amount === null || amount === false) return;
    const reason = await confirm({ title: 'Why is it corrected?', body: 'The reason is kept with the correction.', confirmLabel: 'Correct it', input: { label: 'Reason' } });
    if (!reason) return;
    const zero = parseRupees(String(amount).trim()) === 0;
    await save(`/credit/entries/${h.id}/correct`, { reason, with: zero ? null : { amount: String(amount).trim() } }, confirm, { onSaved: done('Corrected.'), setErr, reload: acc.reload });
  };
  return (
    <div className="page credit-account">
      <BackButton fallback="credit" label="Credit" />
      <div className="head">
        <div><h1>{a.name}</h1><div className="muted">{[a.phone, a.city].filter(Boolean).join(' · ')}</div></div>
        {isOwner && <select aria-label="More" value={more} onChange={(e) => setMore(e.target.value)}>
          <option value="">More</option>
          {a.side === 'in' && <option value="let-off">Let off</option>}
          <option value="settle">{a.side === 'out' ? 'Goods sent back, set off' : 'Set off'}</option>
          <option value="opening">Old balance</option>
          <option value="returns">{a.side === 'in' ? 'Give money back' : 'Money they gave back'}</option>
          {a.side === 'in' && <option value="let-off-bill">Let off on one bill</option>}
          {otherSide && <option value="set-off">{a.side === 'in' ? 'Set off against what you owe them' : 'Set off against what they owe you'}</option>}
        </select>}
      </div>
      {okMsg && <div className="ok" role="status">{okMsg}</div>}
      <ErrorBox error={err} />
      {acc.data.cancelled?.length > 0 && <CancelQuestions list={acc.data.cancelled} reload={acc.reload} />}
      {also.map((x) => <p key={x.id} className="notice">{x.side === a.side ? `${x.name} may be the same person, kept as another customer` : `${x.name} is also in ${x.side === 'out' ? 'To pay' : 'To receive'}`}: {money(Math.abs(x.balancePaise))}. <a href={`#credit-account/${x.id}`}>Open</a></p>)}
      <div className="credit-grid">
        <div>
          <div className="card">
            <div className="muted">{a.balancePaise < 0 ? (a.side === 'in' ? 'To give back' : 'Paid in advance') : 'Still owed'}</div>
            <div className="big-figure">{money(Math.abs(a.balancePaise))}</div>
            {open.length > 0 && (
              <table className="list"><thead><tr><th>Unpaid bills</th><th className="num">Total</th><th className="num">Paid</th><th className="num">Still owed</th></tr></thead>
                <tbody>{open.map((x) => <tr key={x.itemId}><td>{x.invoiceId ? <a href={`#bill/${x.invoiceId}`}><b>{x.number}</b></a> : <b>{x.number}</b>}<div className="small muted">{dayText(x.day)}</div></td>
                  <td className="num">{money(x.totalPaise)}</td><td className="num">{money(x.paidPaise)}{x.letOffPaise ? <div className="small muted">{money(x.letOffPaise)} let off</div> : null}</td><td className="num"><b>{money(x.owedPaise)}</b></td></tr>)}</tbody></table>
            )}
          </div>
          <div className="card">
            <h2>History</h2>
            <table className="list"><thead><tr><th>Day</th><th>What</th><th className="num">Amount</th><th className="num">Owed after</th><th /></tr></thead>
              <tbody>{history.map((h) => (
                <tr key={h.id} className={h.undone ? 'undone' : ''}>
                  <td>{dayText(h.day)}</td>
                  <td>{h.withBill && h.kind === 'payment' ? 'Paid with the bill' : KIND[h.kind] || h.kind}{h.number ? ` ${h.number}` : ''}{h.how ? `, ${HOW[h.how] || h.how}` : ''}{h.note ? <div className="small muted">{h.note}</div> : null}{h.by ? <div className="small muted">by {h.by}</div> : null}</td>
                  <td className={`num ${h.amountPaise < 0 ? 'good' : ''}`}>{h.amountPaise < 0 ? `− ${money(-h.amountPaise)}` : money(h.amountPaise)}</td>
                  <td className="num">{money(h.balanceAfterPaise)}</td>
                  <td>{isOwner && !h.undone && CORRECTABLE.includes(h.kind) && <button type="button" className="btn small" onClick={() => correct(h)}>Correct</button>}</td>
                </tr>
              ))}</tbody></table>
            {acc.data.next && <p className="small muted">Older lines are not shown.</p>}
          </div>
        </div>
        {mayPay && !more && <PaymentForm title="Add payment" path={`/credit/accounts/${a.id}/payments`} open={open} owed={Math.max(0, a.balancePaise)} save={save} confirm={confirm} setErr={setErr} reload={acc.reload} onSaved={done('Payment saved.')} />}
        {more === 'let-off' && <PaymentForm title="Let off" path={`/credit/accounts/${a.id}/let-off`} open={open} owed={Math.max(0, a.balancePaise)} reason save={save} confirm={confirm} setErr={setErr} reload={acc.reload} onSaved={done('Let off saved.')} />}
        {more === 'let-off-bill' && <PaymentForm title="Let off on one bill" path={`/credit/accounts/${a.id}/let-off`} open={open} owed={Math.max(0, a.balancePaise)} reason save={save} confirm={confirm} setErr={setErr} reload={acc.reload} onSaved={done('Let off saved.')} />}
        {more === 'settle' && <PaymentForm title={a.side === 'out' ? 'Goods sent back, set off' : 'Set off'} path={`/credit/accounts/${a.id}/settle`} open={open} owed={Math.max(0, a.balancePaise)} reason save={save} confirm={confirm} setErr={setErr} reload={acc.reload} onSaved={done('Saved.')} />}
        {more === 'opening' && <PaymentForm title="Old balance" hint="Money owed from before the app, one for each account, with its day." path={`/credit/accounts/${a.id}/opening`} open={[]} owed={0} noHow save={save} confirm={confirm} setErr={setErr} reload={acc.reload} onSaved={done('Old balance saved.')} />}
        {more === 'set-off' && otherSide && <SetOffForm a={a} other={otherSide} save={save} confirm={confirm} setErr={setErr} reload={acc.reload} onSaved={done('Set off saved, on both accounts.')} />}
        {more === 'returns' && <PaymentForm title={a.side === 'in' ? 'Give money back' : 'Money they gave back'} path={`/credit/accounts/${a.id}/returns`} open={[]} owed={0} save={save} confirm={confirm} setErr={setErr} reload={acc.reload} onSaved={done('Saved.')} />}
      </div>
    </div>
  );
}

function PaymentForm({ title, hint, path, open, owed, reason = false, noHow = false, save, confirm, setErr, reload, onSaved }) {
  const [v, setV] = useState({ amount: '', itemId: '', day: todayIso(), how: 'cash', note: '' });
  const typed = parseRupees(v.amount.trim());
  const left = typed != null && owed ? owed - typed : null;
  const submit = (e) => {
    e.preventDefault();
    if (reason && !v.note.trim()) { setErr({ message: 'Write the reason.' }); return; }
    save(path, { amount: v.amount, day: v.day, ...(noHow ? {} : { how: v.how }), note: v.note, ...(v.itemId ? { itemId: Number(v.itemId) } : {}) }, confirm,
      { onSaved: () => { setV({ amount: '', itemId: '', day: todayIso(), how: 'cash', note: '' }); onSaved(); }, setErr, reload });
  };
  return (
    <form className="card payment-form" onSubmit={submit}>
      <h2>{title}</h2>
      {hint && <p className="small muted">{hint}</p>}
      <Field label="Amount (₹)" id="pay-amount" hint={left != null ? (left > 0 ? `Leaves ${money(left)} still owed.` : left === 0 ? 'Nothing left owed.' : `${money(-left)} more than is owed.`) : undefined}>
        <input id="pay-amount" inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} />
      </Field>
      {open.length > 0 && (
        <Field label="For" id="pay-for" hint="Or pick one bill.">
          <select id="pay-for" value={v.itemId} onChange={(e) => setV({ ...v, itemId: e.target.value })}>
            <option value="">Oldest bill first</option>
            {open.map((x) => <option key={x.itemId} value={x.itemId}>{x.number}, {dayText(x.day)}, {money(x.owedPaise)} owed</option>)}
          </select>
        </Field>
      )}
      <Field label="Day" id="pay-day"><input id="pay-day" type="date" max={todayIso()} value={v.day} onChange={(e) => setV({ ...v, day: e.target.value })} /></Field>
      {!noHow && <div className="field"><span className="label">How</span><Segmented label="How" value={v.how} onChange={(how) => setV({ ...v, how })} options={[['cash', 'Cash'], ['upi', 'UPI'], ['bank', 'Bank']]} /></div>}
      <Field label={reason ? 'Reason' : 'Note (optional)'} id="pay-note"><input id="pay-note" maxLength={200} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
      <button type="submit" className="btn primary">Save</button>
    </form>
  );
}

/**
 * One person who both buys and supplies: what they owe the shop set off against what the shop owes them, one line on
 * each account. Up to the smaller of the two.
 */
function SetOffForm({ a, other, save, confirm, setErr, reload, onSaved }) {
  const [v, setV] = useState({ amount: '', day: todayIso(), note: '' });
  const most = Math.min(Math.max(0, a.balancePaise), Math.max(0, other.balancePaise));
  const submit = (e) => {
    e.preventDefault();
    const [cust, sup] = a.side === 'in' ? [a.id, other.id] : [other.id, a.id];
    save('/credit/set-off', { customerAccountId: cust, supplierAccountId: sup, amount: v.amount, day: v.day, note: v.note }, confirm,
      { onSaved: () => { setV({ amount: '', day: todayIso(), note: '' }); onSaved(); }, setErr, reload });
  };
  return (
    <form className="card payment-form" onSubmit={submit}>
      <h2>Set off</h2>
      <p className="small muted">{a.name} owes you {money(Math.max(0, a.side === 'in' ? a.balancePaise : other.balancePaise))}, and you owe them {money(Math.max(0, a.side === 'in' ? other.balancePaise : a.balancePaise))}. Both go down by the amount. Up to {money(most)}.</p>
      <Field label="Amount (₹)" id="setoff-amount"><input id="setoff-amount" inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
      <Field label="Day" id="setoff-day"><input id="setoff-day" type="date" max={todayIso()} value={v.day} onChange={(e) => setV({ ...v, day: e.target.value })} /></Field>
      <Field label="Note (optional)" id="setoff-note"><input id="setoff-note" maxLength={200} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
      <button type="submit" className="btn primary" disabled={!most}>Set off</button>
    </form>
  );
}
