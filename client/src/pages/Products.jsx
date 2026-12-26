import { useState } from 'react';
import { get, patch, post } from '../api.js';
import { ErrorBox, Field, money, qty, useForm, useLoad } from '../ui.jsx';
import { HINTS } from '../../../shared/validate.js';
import { PRODUCT_CHECKS } from '../idFields.js';
import { clearLeaveGuard, okToLeave, useLeaveGuard } from '../dialog.jsx';
import { GST_RATES_BP, formatPaise, formatQty } from '../../../shared/gst.js';

export default function Products({ ctx }) {
  const { data, error, reload } = useLoad(() => get('/products?all=1'), []);
  const [editing, setEditing] = useState(null);
  const [round, setRound] = useState(0); // a new, empty form after each save
  const [notice, setNotice] = useState('');
  const pick = async (x) => { if (await okToLeave()) { setNotice(''); setEditing(x); } };
  const off = !ctx.me.flags?.product_listing;
  return (
    <div className="page">
      <div className="head">
        <div><h1>Products</h1><div className="muted">Everything here shows in the New bill list while it is active.</div></div>
        <span className={`tag ${off ? 'tag-bad' : 'tag-ok'}`}>Product listing {off ? 'off' : 'on'}</span>
      </div>
      {off && <div className="error">Product changes are switched off. Turn on "Product listing" in Settings to add or change products.</div>}
      <ErrorBox error={error} />
      {notice && <div className="ok" role="status">{notice} It shows in the New bill list{' '}while it is active.</div>}
      <div className="row">
        <section className="card grow2 scroll-x">
          <table>
            <thead><tr><th>Product</th><th>HSN</th><th>GST</th><th className="num">Price</th><th>Designs</th><th>Status</th><th /></tr></thead>
            <tbody>{(data?.products || []).map((p) => (
              <tr key={p.id}><td><b>{p.name}</b>{p.sku && <div className="small muted">{p.sku}</div>}</td><td>{p.hsn}</td><td>{p.gstRateBp / 100}%</td>
                <td className="num">{money(p.pricePaise)}{p.priceIncludesTax ? ' incl.' : ''}</td>
                <td className="small">{p.designs.filter((d) => d.active && d.design).map((d) => d.design).join(', ')}</td>
                <td><span className={`tag ${p.active ? 'tag-ok' : 'tag-off'}`}>{p.active ? 'Active' : 'Inactive'}</span></td>
                <td><button type="button" className="link-btn" onClick={() => pick(p)}>Edit</button></td></tr>))}</tbody>
          </table>
          {data && !data.products.length && <p className="muted">No products yet. Add the first one with the form.</p>}
        </section>
        <ProductForm key={editing?.id || `new${round}`} product={editing} units={data?.units || ['No.']} disabled={off}
          onSaved={(n) => { clearLeaveGuard(); setNotice(`${n} saved.`); setEditing(null); setRound((r) => r + 1); reload(); }} onCancel={() => pick(null)} />
      </div>
    </div>
  );
}

function ProductForm({ product, units, disabled, onSaved, onCancel }) {
  const f = useForm(product
    ? { name: product.name, sku: product.sku || '', hsn: product.hsn, unit: product.unit, gstRateBp: product.gstRateBp, price: formatPaise(product.pricePaise).replace(/,/g, ''),
      priceIncludesTax: product.priceIncludesTax, trackSerials: product.trackSerials, lowStock: product.lowStockMilli ? formatQty(product.lowStockMilli) : '', active: product.active, newDesigns: '' }
    : { name: '', sku: '', hsn: '', unit: 'No.', gstRateBp: 1800, price: '', priceIncludesTax: false, trackSerials: false, lowStock: '', active: true, newDesigns: '' }, PRODUCT_CHECKS);
  useLeaveGuard(f.dirty, product ? `Changes to ${product.name} are not saved yet.` : 'The new product is not saved yet.');
  const [designsActive, setDesignsActive] = useState({});
  const save = (e) => {
    e.preventDefault();
    f.submit(async (v) => {
      const designs = v.newDesigns.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
      const body = { name: v.name, sku: v.sku, hsn: v.hsn, unit: v.unit, gstRateBp: Number(v.gstRateBp), price: v.price, priceIncludesTax: v.priceIncludesTax,
        trackSerials: v.trackSerials, lowStock: v.lowStock, active: v.active };
      if (product) await patch(`/products/${product.id}`, { ...body, version: product.version, addDesigns: designs, designsActive });
      else await post('/products', { ...body, designs });
      onSaved(v.name);
    });
  };
  return (
    <form className="card grow1" onSubmit={save} noValidate>
      <h2>{product ? `Edit ${product.name}` : 'Add product'}</h2>
      <ErrorBox error={f.error} />
      <fieldset disabled={disabled} className="plain">
        <Field label="Product name" id="p-name" error={f.errors.name}><input id="p-name" value={f.values.name} onChange={f.set('name')} /></Field>
        <div className="grid2">
          <Field label="SKU (optional)" id="p-sku" error={f.errors.sku}><input id="p-sku" value={f.values.sku} onChange={f.set('sku')} /></Field>
          <Field label="HSN code" id="p-hsn" error={f.errors.hsn} hint={HINTS.hsn}><input id="p-hsn" inputMode="numeric" maxLength={8} value={f.values.hsn} onChange={f.set('hsn')} onBlur={f.blur('hsn')} /></Field>
          <Field label="GST rate" id="p-rate" error={f.errors.gstRateBp}><select id="p-rate" value={f.values.gstRateBp} onChange={f.set('gstRateBp')}>{GST_RATES_BP.map((r) => <option key={r} value={r}>{r / 100}%</option>)}</select></Field>
          <Field label="Unit" id="p-unit" error={f.errors.unit}><select id="p-unit" value={f.values.unit} onChange={f.set('unit')}>{units.map((u) => <option key={u}>{u}</option>)}</select></Field>
          <Field label="Sale price (₹)" id="p-price" error={f.errors.price}><input id="p-price" inputMode="decimal" value={f.values.price} onChange={f.set('price')} /></Field>
          <Field label="Low-stock level" id="p-low" error={f.errors.lowStock}><input id="p-low" inputMode="decimal" value={f.values.lowStock} onChange={f.set('lowStock')} /></Field>
        </div>
        <label className="check"><input type="checkbox" checked={f.values.priceIncludesTax} onChange={f.set('priceIncludesTax')} /> Price includes GST</label>
        <label className="check"><input type="checkbox" checked={f.values.trackSerials} onChange={f.set('trackSerials')} /> Track each piece by serial number</label>
        {f.errors.trackSerials && <div className="field-error">{f.errors.trackSerials}</div>}
        {product && <label className="check"><input type="checkbox" checked={f.values.active} onChange={f.set('active')} /> Active (shows on New bill)</label>}
        {product && product.designs.some((d) => d.design) && (
          <fieldset className="serials"><legend>Designs</legend>
            {product.designs.filter((d) => d.design).map((d) => {
              const on = designsActive[d.id] ?? d.active;
              return <label key={d.id}><input type="checkbox" checked={on} onChange={(e) => setDesignsActive({ ...designsActive, [d.id]: e.target.checked })} /> {d.design} · {qty(d.stockMilli)} in stock</label>;
            })}
          </fieldset>
        )}
        <Field label={product ? 'Add designs or colours' : 'Designs or colours (optional)'} id="p-designs" hint="One per line, like Blue Star. Leave empty for a product with no designs.">
          <textarea id="p-designs" rows={3} value={f.values.newDesigns} onChange={f.set('newDesigns')} />
        </Field>
        <div className="actions"><button className="btn primary" disabled={f.busy}>Save product</button>{product && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}</div>
        {!product && <p className="hint">Then add its stock on the Stock page, with the supplier's bill.</p>}
      </fieldset>
    </form>
  );
}
