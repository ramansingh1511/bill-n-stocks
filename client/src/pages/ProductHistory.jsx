import { get } from '../api.js';
import { BackButton, ErrorBox, money, qty, useLoad, when } from '../ui.jsx';

const KIND = { purchase: 'Stock added', sale: 'Sold', sale_cancelled: 'Bill cancelled', correction: 'Correction', damaged: 'Damaged' };

export default function ProductHistory({ ctx, id }) {
  const { data, error } = useLoad(() => get(`/products/${id}/history`), [id], { pollMs: 20000 });
  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!data) return <div className="page muted">Loading…</div>;
  const p = data.product;
  return (
    <div className="page">
      <BackButton fallback="stock" />
      <div className="head">
        <div><h1>{p.name}</h1><div className="muted">{[p.sku && `SKU ${p.sku}`, p.hsn && `HSN ${p.hsn}`, `GST ${p.gstRateBp / 100}%`, `${money(p.pricePaise)} per ${p.unit}`].filter(Boolean).join(' · ')}</div></div>
        <div className="actions">
          <a className="btn primary" href={`#stock?do=add&product=${p.id}`}>+ Add stock</a>
          {ctx?.isOwner && <a className="btn" href={`#stock?do=fix&product=${p.id}`}>Correct stock</a>}
        </div>
      </div>
      <div className="head">
        <div className="stats small-stats">
          <div className="stat"><div className="label">In stock</div><div className={`value ${p.isLow ? 'bad' : ''}`}>{qty(p.stockMilli)}</div></div>
          {p.designs.filter((d) => d.design).map((d) => <div key={d.id} className="stat"><div className="label">{d.design}</div><div className="value">{qty(d.stockMilli)}</div></div>)}
        </div>
      </div>
      <section className="card scroll-x">
        <table>
          <thead><tr><th>When</th><th>Change</th><th>Design</th><th>From</th><th>By</th><th className="num">Stock after</th></tr></thead>
          <tbody>{data.movements.map((m) => (
            <tr key={m.id}>
              <td>{when(m.at)}</td>
              <td className={m.qtyMilli < 0 ? 'bad' : 'good'}><b>{m.qtyMilli > 0 ? '+' : ''}{qty(m.qtyMilli)}</b> {KIND[m.kind]}</td>
              <td>{m.design}</td>
              <td>{m.invoiceId ? <a href={`#bill/${m.invoiceId}`}>{m.invoiceNumber}</a> : [m.supplier, m.billNo].filter(Boolean).join(', ')}{m.note ? ` ${m.note}` : ''}{m.costPaise != null ? ` · cost ${money(m.costPaise)}` : ''}</td>
              <td>{m.userName}</td>
              <td className="num">{qty(m.stockAfterMilli)}</td>
            </tr>))}</tbody>
        </table>
        {!data.movements.length && <p className="muted">No stock changes yet.</p>}
        <p className="hint">Every row is permanent. Sales and cancellations come from bills; additions and corrections from the Stock page.</p>
      </section>
    </div>
  );
}
