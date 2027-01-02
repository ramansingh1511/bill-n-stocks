import { useEffect, useState } from 'react';
import { get, post } from '../api.js';
import { hashQuery } from '../App.jsx';
import { formatQty, parseRupees } from '../../../shared/gst.js';
import { EDIT_DAYS, canEditOn, dayOf, lastEditDay, printDate } from '../../../shared/dates.js';
import { BackButton, ErrorBox, OkBox, StatusTag, todayIso, useLoad } from '../ui.jsx';
import { useConfirm } from '../dialog.jsx';
import StandardLayout from '../bill/StandardLayout.jsx';
import BillWhatsApp from './BillWhatsApp.jsx';
import BillPlaces from './BillPlaces.jsx';
import BillMoney from './BillMoney.jsx';

const LAYOUTS = { standard: StandardLayout, compact: StandardLayout };
const fmt = (p) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/** The Cancel box when money was paid on the bill: one answer must be picked (credit, CREDIT.md section 8). */
function CancelMoney({ inv, m, onClose, onDone }) {
  const c = m.cancelMoney;
  const [answer, setAnswer] = useState('');
  const [back, setBack] = useState(String(c.paidPaise / 100));
  const [reason, setReason] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!reason.trim()) { setErr({ message: 'Write why the bill is cancelled.' }); return; }
    if (!answer) { setErr({ message: 'Say what happens to the money paid on this bill.' }); return; }
    const sameAs = answer.startsWith('same:') ? answer.slice(5) : null;
    const givenBack = answer === 'back' ? parseRupees(String(back).trim()) : answer === 'other' ? c.paidPaise : undefined;
    if (answer === 'back' && !(givenBack > 0 && givenBack <= c.paidPaise)) { setErr({ message: `Type what was given back, up to ${fmt(c.paidPaise)}.` }); return; }
    setBusy(true); setErr(null);
    try {
      await post(`/invoices/${inv.id}/cancel`, { reason: reason.trim(), answer: sameAs ? 'same' : answer, seenPaid: c.paidPaise, ...(givenBack ? { givenBack } : {}), ...(sameAs ? { sameAs } : {}) });
      onDone(`Bill ${inv.number} is cancelled. ${answer === 'back' ? `${fmt(givenBack)} given back.` : answer === 'keep' ? `${fmt(c.paidPaise)} kept for them.` : answer === 'other' ? 'Its money pays another customer\'s bill.' : 'It was the same money as the later bill.'}`);
    } catch (e) {
      if (e.code === 'already_cancelled') {
        // Cancelled a moment ago, maybe by this very press with its answer lost: say what was saved, never "cancelled" alone (agency fix 7).
        try {
          const o = (await get(`/invoices/${inv.id}/money`)).outcome;
          if (!o) throw new Error('no outcome');
          const said = [o.backPaise ? `${fmt(o.backPaise)} was given back.` : '', o.otherPaise ? `${fmt(o.otherPaise)} paid another customer's bill.` : '',
            o.keptPaise ? `${fmt(o.keptPaise)} was kept for them. Don't hand money over unless you record it under Give money back.` : ''].filter(Boolean);
          onDone(`Bill ${inv.number} is already cancelled. ${said.length ? said.join(' ') : o.answer === 'same' ? 'Its money was the same as on a later bill.' : 'Nothing was paid on it.'}`);
        } catch { onDone(`Bill ${inv.number} is already cancelled. What happened to its money could not be read: open the customer's account before handing any money over.`); }
        return;
      }
      if (e.code === 'give_back_changed') { setErr({ message: `What was paid on this bill changed a moment ago: it is now ${fmt(e.extra?.paidPaise || 0)}. Close this box and press Cancel bill again.` }); return; }
      setErr(e);
    } finally { setBusy(false); }
  };
  return (
    <section className="card cancel-money no-print" role="dialog" aria-label={`Cancel bill ${inv.number}`}>
      <h2>Cancel bill {inv.number}?</h2>
      <p>{fmt(c.paidPaise)} was paid on this bill. What happens to it?</p>
      <ErrorBox error={err} />
      <label className="check"><input type="radio" name="cm" checked={answer === 'back'} onChange={() => setAnswer('back')} /> Given back now</label>
      {answer === 'back' && <input aria-label="Given back now (₹)" inputMode="decimal" value={back} onChange={(e) => setBack(e.target.value)} />}
      <label className="check"><input type="radio" name="cm" checked={answer === 'keep'} onChange={() => setAnswer('keep')} /> Keep it for them</label>
      {answer === 'keep' && c.owedElsewherePaise > 0 && <p className="small">They also owe {fmt(c.owedElsewherePaise)} on other bills. Keep it, and it pays those.</p>}
      <label className="check"><input type="radio" name="cm" checked={answer === 'other'} onChange={() => setAnswer('other')} /> It pays another customer's bill</label>
      {(c.later || []).map((l) => <label key={l.invoiceId} className="check"><input type="radio" name="cm" checked={answer === `same:${l.invoiceId}`} onChange={() => setAnswer(`same:${l.invoiceId}`)} /> It's the same money as on bill {l.number}</label>)}
      <label htmlFor="cm-reason"><b>Why is it cancelled?</b></label>
      <input id="cm-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: wrong customer, goods returned." />
      <p className="small muted">The reason prints on the bill. Don't write about money here.</p>
      <div className="actions"><button type="button" className="btn danger" disabled={busy} onClick={send}>Cancel this bill</button><button type="button" className="btn" onClick={onClose}>Keep the bill</button></div>
    </section>
  );
}

/** "2 Atta Chakki (Blue Star), 1 Gift Box": what the bill took off stock; a long bill is cut short. */
function stockSummary(items) {
  const parts = items.map((it) => `${formatQty(it.qtyMilli)} ${it.description}${it.design ? ` (${it.design})` : ''}`);
  return parts.length > 3 ? `${parts.slice(0, 3).join(', ')} and ${parts.length - 3} more ${parts.length - 3 === 1 ? 'line' : 'lines'}` : parts.join(', ');
}

/** Why Edit is not offered on a saved bill, or null when it is. */
export function editBlock(inv, today) {
  if (!canEditOn(inv.date, today)) return `This bill is more than ${EDIT_DAYS} days old (the last day to change it was ${printDate(lastEditDay(inv.date))}), so it can't be changed here. For goods added, make a new bill.`;
  if (inv.meta?.irn) return 'This bill has an e-invoice number (IRN), which can\'t be changed. To change it, cancel the e-invoice and this bill, then make a new bill.';
  return null;
}

/** "Changed 2 times": each earlier version, who changed it, when and why, and its total then. */
function Changes({ inv }) {
  const { data, error } = useLoad(() => (inv.version > 1 ? get(`/invoices/${inv.id}/revisions`) : Promise.resolve({ revisions: [] })), [inv.id, inv.version]);
  if (inv.version <= 1) return null;
  const list = data?.revisions || [];
  return (
    <details className="card bill-changes no-print">
      <summary>Changed {inv.version - 1 === 1 ? 'once' : `${inv.version - 1} times`}. Last on {printDate(dayOf(inv.editedAt))}{inv.editedByName ? ` by ${inv.editedByName}` : ''}.</summary>
      {error && <p className="bad small">The earlier versions could not be loaded. {error.message}</p>}
      <ul>{list.map((r) => (
        <li key={r.version}>{printDate(dayOf(r.at))}, {new Date(r.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })} by {r.userName}: {r.reason}.
          {' '}Before: {fmt(r.totalBeforePaise)}, {stockSummary(r.before.items)}{r.before.buyer?.name && r.before.buyer.name !== inv.buyer.name ? `, to ${r.before.buyer.name}` : ''}. After: {fmt(r.totalAfterPaise)}.</li>
      ))}</ul>
    </details>
  );
}

export default function BillView({ ctx, id }) {
  const { data: inv, error, reload } = useLoad(() => get(`/invoices/${id}`), [id]);
  const confirm = useConfirm();
  const [err, setErr] = useState(null);
  const [justSaved, setJustSaved] = useState(() => Boolean(hashQuery().get('saved')));
  const [justEdited, setJustEdited] = useState(() => Boolean(hashQuery().get('edited')));
  const [unchanged] = useState(() => Boolean(hashQuery().get('unchanged')));
  const [editNote, setEditNote] = useState('');
  const edit = () => { const why = editBlock(inv, todayIso()); if (why) { setEditNote(why); return; } window.location.hash = `#edit-bill/${inv.id}`; };
  const [done, setDone] = useState('');
  const canCancel = ctx.isOwner || ctx.me.flags?.staff_can_cancel;
  const Layout = LAYOUTS[ctx.me.shop?.invoiceLayout] || StandardLayout;

  const creditOn = Boolean(ctx.me.credit);
  const money = useLoad(async () => (creditOn ? get(`/invoices/${id}/money`).catch(() => null) : null), [id, creditOn]);
  const [cancelBox, setCancelBox] = useState(false);
  useEffect(() => { setCancelBox(false); }, [id]); // another bill: the Cancel box of the last one never stays open
  async function cancel() {
    // Money was paid on it: the Cancel box asks what happened to that money (credit).
    const m = creditOn ? await get(`/invoices/${id}/money`).catch(() => null) : null;
    if (m?.state === 'account' && m.cancelMoney?.paidPaise > 0) { setCancelBox(m); return; }
    const reason = await confirm({
      title: `Cancel bill ${inv.number}?`,
      body: `The bill keeps its number and is marked cancelled, and its stock goes back. This can't be undone: to bill again, make a new bill.${m?.state === 'counter' && m.paidPaise ? ` ${fmt(m.paidPaise)} was paid at the counter. Give it back by hand.` : ''}${m?.inOpening ? ' If this bill is in the old balance, correct that too.' : ''}${creditOn ? ' The reason prints on the bill: don\'t write about money here.' : ''}`,
      input: { label: 'Why is it cancelled?', hint: 'For example: wrong customer, goods returned.', check: (v) => (v.trim() ? null : 'Write a short reason. It is kept with the bill.') },
      confirmLabel: 'Cancel this bill', cancelLabel: 'Keep the bill', danger: true,
    });
    if (reason === null) return;
    setErr(null); setDone(''); setJustSaved(false);
    try { await post(`/invoices/${id}/cancel`, { reason: reason.trim(), ...(m?.state === 'account' ? { answer: 'none', seenPaid: 0 } : {}) }); setDone(`Bill ${inv.number} is cancelled. Its stock is back: ${stockSummary(inv.items)}.`); reload(); } catch (e) { setErr(e); }
  }
  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!inv) return <div className="page muted">Loading…</div>;
  return (
    <div className="page bill-page">
      <div className="head no-print">
        <div><BackButton fallback="bills" /><h1>{inv.number} <StatusTag status={inv.status} /></h1></div>
        <div className="actions">
          <button type="button" className="btn primary" onClick={() => window.print()}>Print or save as PDF</button>
          <a className="btn" href={`#new?book=${inv.book}`}>New bill</a>
          {inv.status === 'saved' && canCancel && <button type="button" className="btn" onClick={edit}>Edit bill</button>}
          {inv.status === 'saved' && canCancel && <button type="button" className="btn danger" onClick={cancel}>Cancel bill</button>}
        </div>
      </div>
      <div className="no-print"><ErrorBox error={err} /><OkBox show={Boolean(done)}>{done}</OkBox>
        {editNote && <p className="notice warn" role="status">{editNote}</p>}
        {unchanged && <p className="notice" role="status">Nothing on the bill was changed, so it stays as it was.</p>}</div>
      {justEdited && inv.status === 'saved' && (
        <section className="saved-box no-print" role="status" aria-live="polite">
          <div>
            <div className="saved-title">✓ Bill {inv.number} changed</div>
            <div>It keeps its number and date. It now has {stockSummary(inv.items)}, and the stock is updated to match.</div>
          </div>
          <div className="actions"><button type="button" className="btn primary" onClick={() => window.print()}>Print</button>
            <button type="button" className="btn" onClick={() => setJustEdited(false)}>OK</button></div>
        </section>
      )}
      <Changes inv={inv} />
      {inv.status === 'saved' && !canCancel && <p className="hint no-print">Wrong bill? Ask the shop owner to change or cancel it: only the owner can in this shop. A cancelled bill puts its stock back.</p>}
      {justSaved && inv.status === 'saved' && (
        <section className="saved-box no-print" role="status" aria-live="polite">
          <div>
            <div className="saved-title">✓ Bill {inv.number} saved</div>
            <div>Stock updated: {stockSummary(inv.items)}.</div>
          </div>
          <div className="actions">
            <button type="button" className="btn primary" onClick={() => window.print()}>Print</button>
            <a className="btn" href={`#new?book=${inv.book}`}>New bill</a>
          </div>
        </section>
      )}
      {ctx.isOwner && ctx.me.warehouses && <BillPlaces inv={inv} />}
      {creditOn && cancelBox && <CancelMoney inv={inv} m={cancelBox} onClose={() => setCancelBox(false)} onDone={(t) => { setCancelBox(false); setDone(t); reload(); money.reload(); }} />}
      {creditOn && money.data && (ctx.isOwner || ctx.me.credit?.staff) && <BillMoney key={inv.id} ctx={ctx} inv={inv} m={money.data} reload={() => { setCancelBox(false); money.reload(); }} />}
      <BillWhatsApp ctx={ctx} inv={inv} />
      <p className="hint only-phone no-print">The bill is A4 size. Swipe sideways inside it to see all of it, or use Print to save it as a PDF.</p>
      <div className="bill-scroll"><Layout inv={inv} /></div>
    </div>
  );
}
