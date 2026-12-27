import { useState } from 'react';
import { get, post } from '../api.js';
import { hashQuery } from '../App.jsx';
import { formatQty } from '../../../shared/gst.js';
import { BackButton, ErrorBox, OkBox, StatusTag, useLoad } from '../ui.jsx';
import { useConfirm } from '../dialog.jsx';
import StandardLayout from '../bill/StandardLayout.jsx';
import BillWhatsApp from './BillWhatsApp.jsx';
import BillPlaces from './BillPlaces.jsx';

const LAYOUTS = { standard: StandardLayout, compact: StandardLayout };

/** "2 Atta Chakki (Blue Star), 1 Gift Box": what the bill took off stock; a long bill is cut short. */
function stockSummary(items) {
  const parts = items.map((it) => `${formatQty(it.qtyMilli)} ${it.description}${it.design ? ` (${it.design})` : ''}`);
  return parts.length > 3 ? `${parts.slice(0, 3).join(', ')} and ${parts.length - 3} more ${parts.length - 3 === 1 ? 'line' : 'lines'}` : parts.join(', ');
}

export default function BillView({ ctx, id }) {
  const { data: inv, error, reload } = useLoad(() => get(`/invoices/${id}`), [id]);
  const confirm = useConfirm();
  const [err, setErr] = useState(null);
  const [justSaved, setJustSaved] = useState(() => Boolean(hashQuery().get('saved')));
  const [done, setDone] = useState('');
  const canCancel = ctx.isOwner || ctx.me.flags?.staff_can_cancel;
  const Layout = LAYOUTS[ctx.me.shop?.invoiceLayout] || StandardLayout;

  async function cancel() {
    const reason = await confirm({
      title: `Cancel bill ${inv.number}?`,
      body: 'The bill keeps its number and is marked cancelled, and its stock goes back. This can\'t be undone: to bill again, make a new bill.',
      input: { label: 'Why is it cancelled?', hint: 'For example: wrong customer, goods returned.', check: (v) => (v.trim() ? null : 'Write a short reason. It is kept with the bill.') },
      confirmLabel: 'Cancel this bill', cancelLabel: 'Keep the bill', danger: true,
    });
    if (reason === null) return;
    setErr(null); setDone(''); setJustSaved(false);
    try { await post(`/invoices/${id}/cancel`, { reason: reason.trim() }); setDone(`Bill ${inv.number} is cancelled. Its stock is back: ${stockSummary(inv.items)}.`); reload(); } catch (e) { setErr(e); }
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
          {inv.status === 'saved' && canCancel && <button type="button" className="btn danger" onClick={cancel}>Cancel bill</button>}
        </div>
      </div>
      <div className="no-print"><ErrorBox error={err} /><OkBox show={Boolean(done)}>{done}</OkBox></div>
      {inv.status === 'saved' && !canCancel && <p className="hint no-print">Wrong bill? Ask the shop owner to cancel it: only the owner can cancel bills in this shop. A cancelled bill puts its stock back.</p>}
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
      <BillWhatsApp ctx={ctx} inv={inv} />
      <p className="hint only-phone no-print">The bill is A4 size. Swipe sideways inside it to see all of it, or use Print to save it as a PDF.</p>
      <div className="bill-scroll"><Layout inv={inv} /></div>
    </div>
  );
}
