// A saved bill's money (credit): a card outside the bill, never printed. "₹8,000 still owed · ₹12,000 paid".
import { useState } from 'react';
import { post } from '../api.js';
import { useConfirm } from '../dialog.jsx';
import { ErrorBox, money } from '../ui.jsx';
import { useKeyed } from './CreditAccount.jsx';

export default function BillMoney({ ctx, inv, m, reload }) {
  const confirm = useConfirm();
  const save = useKeyed();
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState('');
  if (m.cancelled && m.state !== 'account') return null;
  const record = async () => {
    const paid = await confirm({ title: `Record the money of ${inv.number}`, body: `The bill is ${money(m.totalPaise)}. How much was paid for it?${inv.customerId ? '' : ' A bill with a typed name can only be paid in full.'}`, confirmLabel: 'Record it', input: { label: 'Paid (₹)', value: String(m.totalPaise / 100) } });
    if (paid === null || paid === false) return;
    await save(`/invoices/${inv.id}/money`, { paid: String(paid).trim(), how: 'cash' }, confirm, { onSaved: () => { setOk('Recorded.'); reload(); }, setErr, reload });
  };
  return (
    <section className="card bill-money no-print">
      <ErrorBox error={err} />
      {ok && <div className="ok" role="status">{ok}</div>}
      {m.state === 'account' && !m.cancelled && <p>{m.owedPaise > 0 ? <><b>{money(m.owedPaise)} still owed</b> · {money(m.paidPaise)} paid{m.letOffPaise ? ` · ${money(m.letOffPaise)} let off` : ''}.</> : <>Paid in full: {money(m.paidPaise)}{m.letOffPaise ? `, ${money(m.letOffPaise)} let off` : ''}.</>}
        {m.accountId && <> <a className="btn small" href={`#credit-account/${m.accountId}?pay=1`}>Add payment</a></>}</p>}
      {m.state === 'account' && m.cancelled && <p>Cancelled. {m.givenBackPaise ? `${money(m.givenBackPaise)} given back.` : m.paidPaise ? `${money(m.paidPaise)} was paid on it.` : ''}</p>}
      {m.state === 'counter' && <p>Paid in full at the counter.</p>}
      {m.state === 'none' && <p>Payment not recorded.{ctx.isOwner && !m.cancelled && <> <button type="button" className="btn small" onClick={record}>Record it</button></>}</p>}
      <p className="small muted">Only your shop sees this. It isn't on the bill.</p>
    </section>
  );
}
