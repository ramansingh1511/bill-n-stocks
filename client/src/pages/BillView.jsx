import { useState } from 'react';
import { get, post } from '../api.js';
import { ErrorBox, StatusTag, useLoad } from '../ui.jsx';
import StandardLayout from '../bill/StandardLayout.jsx';

const LAYOUTS = { standard: StandardLayout, compact: StandardLayout };

export default function BillView({ ctx, id }) {
  const { data: inv, error, reload } = useLoad(() => get(`/invoices/${id}`), [id]);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState(null);
  const canCancel = ctx.isOwner || ctx.me.flags?.staff_can_cancel;
  const Layout = LAYOUTS[ctx.me.shop?.invoiceLayout] || StandardLayout;

  async function cancel() {
    setErr(null);
    try { await post(`/invoices/${id}/cancel`, { reason }); setCancelling(false); reload(); } catch (e) { setErr(e); }
  }
  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!inv) return <div className="page muted">Loading…</div>;
  return (
    <div className="page bill-page">
      <div className="head no-print">
        <div><a href="#bills">Back to bills</a><h1>{inv.number} <StatusTag status={inv.status} /></h1></div>
        <div className="actions">
          <button type="button" className="btn primary" onClick={() => window.print()}>Print or save as PDF</button>
          <a className="btn" href={`#new?book=${inv.book}`}>New bill</a>
          {inv.status === 'saved' && canCancel && <button type="button" className="btn danger" onClick={() => setCancelling(true)}>Cancel bill</button>}
        </div>
      </div>
      {cancelling && (
        <div className="card no-print">
          <ErrorBox error={err} />
          <label htmlFor="reason">Why is this bill cancelled?</label>
          <input id="reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="Wrong customer, returned goods…" />
          <p className="hint">The bill keeps its number, is marked cancelled, and its stock goes back.</p>
          <div className="actions"><button type="button" className="btn danger" onClick={cancel}>Cancel this bill</button><button type="button" className="btn" onClick={() => setCancelling(false)}>Keep it</button></div>
        </div>
      )}
      <Layout inv={inv} />
    </div>
  );
}
