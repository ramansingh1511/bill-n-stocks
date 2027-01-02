// A saved bill's money (credit): a card outside the bill, never printed. "₹8,000 still owed · ₹12,000 paid".
import { useState } from 'react';
import { get, post } from '../api.js';
import { useConfirm } from '../dialog.jsx';
import { ErrorBox, Field, money, useLoad } from '../ui.jsx';
import { useKeyed } from './CreditAccount.jsx';

export default function BillMoney({ ctx, inv, m, reload }) {
  const confirm = useConfirm();
  const save = useKeyed();
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState('');
  const [onCredit, setOnCredit] = useState(false);
  if (m.cancelled && m.state !== 'account') return null;
  const record = async () => {
    const paid = await confirm({ title: `Record the money of ${inv.number}`, body: `The bill is ${money(m.totalPaise)}. How much was paid for it?${inv.customerId ? '' : ' A bill with a typed name can only be paid in full.'}`, confirmLabel: 'Record it', input: { label: 'Paid (₹)', value: String(m.totalPaise / 100) } });
    if (paid === null || paid === false) return;
    await save(`/invoices/${inv.id}/money`, { paid: String(paid).trim(), how: 'cash' }, confirm, { onSaved: () => { setOk('Recorded.'); reload(); }, setErr, reload });
  };
  // Recorded by mistake (it was paid at the counter, or on the wrong customer): taken off, with its money typed together with it. Asked first.
  const takeOff = async () => {
    const reason = await confirm({ title: `Take ${inv.number} off the account?`, body: 'The bill stays as it is. Its amount, and the money recorded with it, come off the customer\'s account, and its payment shows as not recorded. Why?', confirmLabel: 'Take it off', input: { label: 'Reason' }, danger: true });
    if (!reason) return;
    await save(`/invoices/${inv.id}/money/undo`, { reason }, confirm, { onSaved: () => { setOk('Taken off the account. Its payment shows as not recorded.'); reload(); }, setErr, reload });
  };
  return (
    <section className="card bill-money no-print">
      <ErrorBox error={err} />
      {ok && <div className="ok" role="status">{ok}</div>}
      {m.state === 'account' && !m.cancelled && typeof m.owedPaise === 'number' && <p>{m.owedPaise > 0 ? <><b>{money(m.owedPaise)} still owed</b> · {money(m.paidPaise)} paid{m.letOffPaise ? ` · ${money(m.letOffPaise)} let off` : ''}.</> : <>Paid in full: {money(m.paidPaise)}{m.letOffPaise ? `, ${money(m.letOffPaise)} let off` : ''}.</>}
        {m.accountId && <> <a className="btn small" href={`#credit-account/${m.accountId}?pay=1`}>Add payment</a></>}
        {ctx.isOwner && m.accountId && m.recordedLater && <> <button type="button" className="link-btn" onClick={takeOff}>Take it off the account</button></>}</p>}
      {m.state === 'account' && m.cancelled && <p>Cancelled. {m.givenBackPaise ? `${money(m.givenBackPaise)} given back.` : m.paidPaise ? `${money(m.paidPaise)} was paid on it.` : ''}</p>}
      {m.state === 'counter' && <p>Paid in full at the counter.{ctx.isOwner && !m.cancelled && !onCredit && <> <button type="button" className="btn small" onClick={() => setOnCredit(true)}>This was on credit</button></>}</p>}
      {m.state === 'counter' && onCredit && <OnCredit inv={inv} total={m.totalPaise} save={save} confirm={confirm} setErr={setErr} reload={reload} onSaved={() => { setOnCredit(false); setOk('Saved on the customer\'s account. The bill keeps the name typed on it.'); reload(); }} onBack={() => setOnCredit(false)} />}
      {m.state === 'none' && <p>Payment not recorded.{ctx.isOwner && !m.cancelled && <> <button type="button" className="btn small" onClick={record}>Record it</button></>}</p>}
      <p className="small muted">Only your shop sees this. It isn't on the bill.</p>
    </section>
  );
}

/** A bill paid at the counter that was really on credit: the owner picks the customer who owes it. The bill itself doesn't change. */
function OnCredit({ inv, total, save, confirm, setErr, reload, onSaved, onBack }) {
  const [q, setQ] = useState('');
  const [who, setWho] = useState(null);
  const [paid, setPaid] = useState('0');
  // Either list of customers: the bill keeps the name typed on it, and the money goes on the account of the one picked.
  const found = useLoad(async () => {
    if (q.trim().length < 2) return null;
    const [g, n] = await Promise.all(['gst', 'ng'].map((b) => get(`/customers?book=${b}&q=${encodeURIComponent(q.trim())}`).catch(() => ({ customers: [] }))));
    return { customers: [...g.customers, ...n.customers] };
  }, [q]);
  const submit = async () => {
    if (!who) { setErr({ message: 'Pick the customer who owes this.' }); return; }
    await save(`/invoices/${inv.id}/money`, { customerId: who.id, paid: paid.trim(), how: 'cash' }, confirm, { onSaved, setErr, reload });
  };
  return (
    <div className="on-credit-pick">
      {!who ? (
        <>
          <Field label="Who owes it?" id="oc-q" hint="Search the saved customers by name or mobile."><input id="oc-q" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
          {(found.data?.customers || []).slice(0, 8).map((c) => <button key={c.id} type="button" className="btn small" onClick={() => setWho(c)}>{c.name}{c.phone ? `, ${c.phone}` : ''}</button>)}
        </>
      ) : (
        <>
          <p><b>{who.name}</b> <button type="button" className="link-btn" onClick={() => setWho(null)}>Change</button></p>
          <Field label="Paid now (₹)" id="oc-paid" hint={`The bill is ${money(total)}. Type 0 if nothing was paid.`}><input id="oc-paid" inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} /></Field>
          <button type="button" className="btn primary" onClick={submit}>Save on {who.name}'s account</button>
        </>
      )}
      {' '}<button type="button" className="link-btn" onClick={onBack}>Back</button>
    </div>
  );
}
