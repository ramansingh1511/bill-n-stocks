import { get } from '../api.js';
import { BookTag, ErrorBox, money, qty, useLoad } from '../ui.jsx';

export default function Dashboard({ ctx }) {
  const { data, error } = useLoad(() => get('/dashboard'), [], { pollMs: 15000 });
  const t = data?.totals || {};
  const gst = t.gst || { invoices: 0, totalPaise: 0, taxPaise: 0 };
  const ng = t.ng || { invoices: 0, totalPaise: 0, taxPaise: 0 };
  return (
    <div className="page">
      <div className="head">
        <div><h1>Today</h1><div className="muted">{data ? new Date(`${data.today}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' }) : ''}</div></div>
        <div className="actions">
          <a className="btn gst" href="#new?book=gst">+ GST bill</a>
          {ctx.me.flags?.non_gst_billing && <a className="btn ng-outline" href="#new?book=ng">+ Non-GST bill</a>}
        </div>
      </div>
      <ErrorBox error={error} />
      <div className="stats">
        <div className="stat"><div className="label">GST sales</div><div className="value">{money(gst.totalPaise)}</div><div className="sub gst-text">{gst.invoices} bills</div></div>
        <div className="stat"><div className="label">Non-GST sales</div><div className="value">{money(ng.totalPaise)}</div><div className="sub ng-text">{ng.invoices} bills</div></div>
        <div className="stat"><div className="label">GST collected</div><div className="value">{money(gst.taxPaise + ng.taxPaise)}</div><div className="sub muted">on today's bills</div></div>
        <div className="stat"><div className="label">Running low</div><div className={`value ${data?.lowStock?.length ? 'bad' : ''}`}>{data?.lowStock?.length ?? 0} products</div><a className="sub" href="#stock">See stock</a></div>
      </div>
      <div className="row">
        <section className="card grow2 scroll-x">
          <div className="card-head"><h2>Recent bills</h2><a href="#bills">View all</a></div>
          {data && !data.recent.length && <p className="muted">No bills yet. Make the first one with + GST bill.</p>}
          {!!data?.recent.length && (
            <table>
              <thead><tr><th>Bill no.</th><th>Book</th><th>Customer</th><th className="num">Amount</th><th>Billed by</th></tr></thead>
              <tbody>{data.recent.map((i) => (
                <tr key={i.id} className={i.status === 'cancelled' ? 'struck' : ''}>
                  <td><a href={`#bill/${i.id}`}>{i.number}</a></td><td><BookTag book={i.book} /></td><td>{i.buyer.name}</td>
                  <td className="num">{money(i.totalPaise)}</td><td>{i.createdByName}</td>
                </tr>))}</tbody>
            </table>)}
        </section>
        {ctx.me.flags?.low_stock_alerts && (
          <section className="card grow1">
            <h2>Running low</h2>
            {data && !data.lowStock.length && <p className="muted">Nothing is below its low-stock level.</p>}
            {data?.lowStock.map((p) => (
              <div key={p.id} className="line-item"><a href={`#product/${p.id}`}>{p.name}</a><span className={p.stockMilli <= 0 ? 'bad' : 'warn'}>{qty(p.stockMilli)} {p.unit} left</span></div>
            ))}
            <a className="btn soft" href="#stock">Add stock</a>
            <p className="hint">Refreshes every few seconds on every signed-in device.</p>
          </section>
        )}
      </div>
    </div>
  );
}
