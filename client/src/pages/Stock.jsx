import { useMemo, useState } from 'react';
import { get, post } from '../api.js';
import { ErrorBox, Field, qty, useLoad } from '../ui.jsx';

export default function Stock({ ctx }) {
  const { data, error, reload } = useLoad(() => get('/products'), [], { pollMs: 20000 });
  const [q, setQ] = useState('');
  const [panel, setPanel] = useState('add');
  const products = (data?.products || []).filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()) || (p.sku || '').toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="page">
      <div className="head">
        <div><h1>Stock</h1><div className="muted">{data?.products.length ?? 0} products · shared by GST and non-GST bills</div></div>
        <input aria-label="Search products" placeholder="Search name or SKU" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 280 }} />
      </div>
      <ErrorBox error={error} />
      <div className="row">
        <section className="card grow2 scroll-x">
          <table>
            <thead><tr><th>Product</th><th>Designs and stock</th><th className="num">In stock</th><th className="num">Low at</th></tr></thead>
            <tbody>{products.map((p) => (
              <tr key={p.id}>
                <td><a href={`#product/${p.id}`}><b>{p.name}</b></a>{p.trackSerials && <div className="small muted">Serial numbers</div>}</td>
                <td className="small">{p.designs.filter((d) => d.design).map((d) => `${d.design} ${qty(d.stockMilli)}`).join(' · ') || '—'}</td>
                <td className={`num ${p.isLow ? 'bad' : ''}`}><b>{qty(p.stockMilli)}</b> {p.unit}</td>
                <td className="num">{p.lowStockMilli ? qty(p.lowStockMilli) : ''}</td>
              </tr>))}</tbody>
          </table>
          {data && !data.products.length && <p className="muted">No products yet. {ctx.isOwner ? <a href="#products">Add your first product</a> : 'Ask the shop owner to add products.'}</p>}
        </section>
        <aside className="card grow1">
          {ctx.isOwner && <div className="tabs" role="group" aria-label="Stock change">
            <button type="button" aria-pressed={panel === 'add'} className={panel === 'add' ? 'active' : ''} onClick={() => setPanel('add')}>Add stock</button>
            <button type="button" aria-pressed={panel === 'fix'} className={panel === 'fix' ? 'active' : ''} onClick={() => setPanel('fix')}>Correct stock</button>
          </div>}
          {panel === 'add' || !ctx.isOwner ? <AddStock products={data?.products || []} onDone={reload} /> : <Adjust products={data?.products || []} onDone={reload} />}
        </aside>
      </div>
    </div>
  );
}

/** "Add stock": one delivery from a supplier, a line per product and design. */
function AddStock({ products, onDone }) {
  const [head, setHead] = useState({ supplier: '', billNo: '', billDate: '' });
  const [lines, setLines] = useState([{ productId: '', designId: '', qty: '', cost: '', serials: '' }]);
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState('');
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const up = (i, patch) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  async function save() {
    setErr(null); setOk('');
    try {
      await post('/stock/receipts', { ...head, billDate: head.billDate || undefined, lines: lines.filter((l) => l.designId).map((l) => (byId.get(l.productId)?.trackSerials
        ? { designId: l.designId, cost: l.cost, serials: l.serials.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean) }
        : { designId: l.designId, qty: l.qty, cost: l.cost })) });
      setOk('Stock added.'); setLines([{ productId: '', designId: '', qty: '', cost: '', serials: '' }]); setHead({ supplier: '', billNo: '', billDate: '' }); onDone();
    } catch (e) { setErr(e); }
  }
  return (
    <div>
      <h2>Add stock</h2>
      <ErrorBox error={err} />{ok && <div className="ok" role="status">{ok}</div>}
      <Field label="Supplier" id="sup"><input id="sup" value={head.supplier} onChange={(e) => setHead({ ...head, supplier: e.target.value })} /></Field>
      <div className="grid2">
        <Field label="Supplier bill no." id="sbn"><input id="sbn" value={head.billNo} onChange={(e) => setHead({ ...head, billNo: e.target.value })} /></Field>
        <Field label="Bill date" id="sbd"><input id="sbd" type="date" value={head.billDate} onChange={(e) => setHead({ ...head, billDate: e.target.value })} /></Field>
      </div>
      {lines.map((l, i) => {
        const p = byId.get(l.productId);
        return (
          <div key={i} className="stock-line">
            <select aria-label={`Line ${i + 1} product`} value={l.productId} onChange={(e) => { const np = byId.get(e.target.value); up(i, { productId: e.target.value, designId: np?.designs.length === 1 ? np.designs[0].id : '' }); }}>
              <option value="">Pick a product…</option>{products.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
            {p && p.designs.length > 1 && <select aria-label={`Line ${i + 1} design`} value={l.designId} onChange={(e) => up(i, { designId: e.target.value })}>
              <option value="">Pick the design…</option>{p.designs.map((d) => <option key={d.id} value={d.id}>{d.design}</option>)}</select>}
            {p?.trackSerials
              ? <textarea aria-label={`Line ${i + 1} serial numbers`} rows={3} placeholder="One serial number per line" value={l.serials} onChange={(e) => up(i, { serials: e.target.value })} />
              : <input aria-label={`Line ${i + 1} quantity`} inputMode="decimal" placeholder="Quantity" value={l.qty} onChange={(e) => up(i, { qty: e.target.value })} />}
            <input aria-label={`Line ${i + 1} cost per unit`} inputMode="decimal" placeholder="Cost per unit (optional)" value={l.cost} onChange={(e) => up(i, { cost: e.target.value })} />
          </div>
        );
      })}
      <div className="actions">
        <button type="button" className="btn soft" onClick={() => setLines([...lines, { productId: '', designId: '', qty: '', cost: '', serials: '' }])}>+ Another line</button>
        <button type="button" className="btn primary" onClick={save}>Save stock</button>
      </div>
      <p className="hint">Sales and cancelled bills change stock by themselves. Every change is kept in the product's history.</p>
    </div>
  );
}

/** A correction after a count, or damaged goods: owner only, always with a reason. */
function Adjust({ products, onDone }) {
  const [v, setV] = useState({ productId: '', designId: '', kind: 'correction', qty: '', reason: '', unitIds: [] });
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState('');
  const p = products.find((x) => x.id === v.productId);
  const units = useLoad(() => (p?.trackSerials ? get(`/products/${p.id}/units`) : Promise.resolve({ units: [] })), [p?.id]);
  async function save() {
    setErr(null); setOk('');
    try {
      await post('/stock/adjustments', { designId: v.designId, kind: v.kind, qty: v.qty, reason: v.reason, unitIds: v.unitIds });
      setOk('Stock corrected.'); setV({ ...v, qty: '', reason: '', unitIds: [] }); onDone(); units.reload();
    } catch (e) { setErr(e); }
  }
  return (
    <div>
      <h2>Correct stock</h2>
      <ErrorBox error={err} />{ok && <div className="ok" role="status">{ok}</div>}
      <Field label="Product" id="ap"><select id="ap" value={v.productId} onChange={(e) => { const np = products.find((x) => x.id === e.target.value); setV({ ...v, productId: e.target.value, designId: np?.designs.length === 1 ? np.designs[0].id : '', unitIds: [] }); }}>
        <option value="">Pick a product…</option>{products.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
      {p && p.designs.length > 1 && <Field label="Design" id="ad"><select id="ad" value={v.designId} onChange={(e) => setV({ ...v, designId: e.target.value })}>
        <option value="">Pick the design…</option>{p.designs.map((d) => <option key={d.id} value={d.id}>{d.design} · {qty(d.stockMilli)}</option>)}</select></Field>}
      <fieldset className="radios"><legend>Type</legend>
        <label><input type="radio" name="kind" checked={v.kind === 'correction'} onChange={() => setV({ ...v, kind: 'correction' })} /> Correction after a count</label>
        <label><input type="radio" name="kind" checked={v.kind === 'damaged'} onChange={() => setV({ ...v, kind: 'damaged' })} /> Damaged or returned to supplier</label>
      </fieldset>
      {p?.trackSerials ? (
        <fieldset className="serials"><legend>Pieces to take off stock</legend>
          {(units.data?.units || []).filter((u) => u.variantId === v.designId).map((u) => (
            <label key={u.id}><input type="checkbox" checked={v.unitIds.includes(u.id)} onChange={(e) => setV({ ...v, unitIds: e.target.checked ? [...v.unitIds, u.id] : v.unitIds.filter((x) => x !== u.id) })} /> {u.serial}</label>))}
        </fieldset>
      ) : (
        <Field label={v.kind === 'damaged' ? 'How many' : 'Change (like -2 or 3)'} id="aq"><input id="aq" inputMode="decimal" value={v.qty} onChange={(e) => setV({ ...v, qty: e.target.value })} /></Field>
      )}
      <Field label="Reason" id="ar"><input id="ar" value={v.reason} maxLength={200} onChange={(e) => setV({ ...v, reason: e.target.value })} placeholder="Recount found 3, motor burnt…" /></Field>
      <button type="button" className="btn primary" onClick={save}>Save change</button>
      <p className="hint">Logged with your name, the time and the reason.</p>
    </div>
  );
}
