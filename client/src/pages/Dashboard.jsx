import { get } from '../api.js';
import { BookTag, ErrorBox, money, plural, qty, useLoad, when } from '../ui.jsx';

export default function Dashboard({ ctx }) {
  const { data, error } = useLoad(() => get('/dashboard'), [], { pollMs: 15000 });
  const t = data?.totals || {};
  const gst = t.gst || { invoices: 0, totalPaise: 0, taxPaise: 0 };
  const ng = t.ng || { invoices: 0, totalPaise: 0, taxPaise: 0 };
  const hasGstin = Boolean(ctx.me.shop?.gstin);
  return (
    <div className="page">
      <div className="head">
        <div><h1>Today</h1><div className="muted">{data ? new Date(`${data.today}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' }) : ''}</div></div>
        <div className="actions">
          {hasGstin && <a className="btn gst" href="#new?book=gst">New bill: with GSTIN</a>}
          {ctx.me.flags?.non_gst_billing && <a className={`btn ${hasGstin ? 'ng-outline' : 'ng'}`} href="#new?book=ng">New bill: without GSTIN</a>}
        </div>
      </div>
      <ErrorBox error={error} />
      {ctx.isOwner && <WhatsAppNotice />}
      <div className="stats">
        {(hasGstin || gst.invoices > 0) && <div className="stat"><div className="label">Sales, customers with GSTIN</div><div className="value">{money(gst.totalPaise)}</div><div className="sub gst-text">{plural(gst.invoices, 'bill')}</div></div>}
        <div className="stat"><div className="label">Sales, customers without GSTIN</div><div className="value">{money(ng.totalPaise)}</div><div className="sub ng-text">{plural(ng.invoices, 'bill')}</div></div>
        {(hasGstin || gst.taxPaise + ng.taxPaise > 0) && <div className="stat"><div className="label">GST collected</div><div className="value">{money(gst.taxPaise + ng.taxPaise)}</div><div className="sub muted">on today's bills</div></div>}
        <div className="stat"><div className="label">Running low</div><div className={`value ${data?.lowCount ? 'bad' : ''}`}>{plural(data?.lowCount ?? data?.lowStock?.length ?? 0, 'product')}</div><a className="link-btn sub" href="#stock">See stock</a></div>
      </div>
      <div className="row">
        <section className="card grow2 scroll-x">
          <div className="card-head"><h2>Recent bills</h2><a className="link-btn" href="#bills">View all bills</a></div>
          {data && !data.recent.length && <div className="empty"><p className="muted">No bills yet today.</p><a className="btn primary" href="#new">New bill</a></div>}
          {!!data?.recent.length && (
            <table>
              <thead><tr><th>Bill no.</th><th>Book</th><th>Customer</th><th className="num">Amount</th><th>Billed by</th><th /></tr></thead>
              <tbody>{data.recent.map((i) => (
                <tr key={i.id} className={i.status === 'cancelled' ? 'struck' : ''}>
                  <td><a href={`#bill/${i.id}`}>{i.number}</a></td><td><BookTag book={i.book} /></td><td>{i.buyer.name}</td>
                  <td className="num">{money(i.totalPaise)}</td><td>{i.createdByName}</td>
                  <td><a className="link-btn" href={`#bill/${i.id}`}>Open</a></td>
                </tr>))}</tbody>
            </table>)}
        </section>
        {ctx.me.flags?.low_stock_alerts && (
          <section className="card grow1">
            <h2>Running low</h2>
            {data && !data.lowStock.length && <p className="muted">Nothing is below its low-stock level.</p>}
            {data?.lowStock.map((p) => (
              <div key={p.id} className="line-item low-item"><span><b>{p.name}</b> <span className={p.stockMilli <= 0 ? 'bad' : 'warn'}>{qty(p.stockMilli)} {p.unit} left</span></span><a className="link-btn" href={`#stock?do=add&product=${p.id}`}>Add stock</a></div>
            ))}
            {data?.lowCount > (data?.lowStock?.length ?? 0) && <p className="small muted">The {data.lowStock.length} lowest are shown here; Stock lists all {data.lowCount}.</p>}
            <a className="btn" href="#stock">Go to Stock</a>
            <p className="hint">Refreshes every few seconds on every signed-in device.</p>
          </section>
        )}
      </div>
    </div>
  );
}

/** For the owner: WhatsApp bills that didn't go, and a shop-wide problem (key, balance, template), with where to look. */
function WhatsAppNotice() {
  const { data } = useLoad(() => get('/shop/whatsapp/problems'), [], { pollMs: 60000 });
  if (!data?.connected || (!data.count && !data.shopProblem)) return null;
  return (
    <div className="error wa-notice" role="alert">
      <b>WhatsApp: {data.count ? `${plural(data.count, 'bill')} in the last 30 days didn't go${data.notSure ? ` or may not have gone (${data.notSure} not sure)` : ''}.` : 'bills can\'t go right now.'}</b>
      {' '}{data.shopProblem || data.lastReason}{data.shopProblem && data.shopProblemAt ? ` (since ${when(data.shopProblemAt)})` : ''}
      {data.shopProblem && <div className="small">This goes by itself once a bill goes through again.</div>}
      <div className="actions">
        {data.count > 0 && <a className="btn small" href="#bills?wa=problem">See those bills</a>}
        <a className="btn small" href="#settings">Open WhatsApp settings</a>
      </div>
    </div>
  );
}
