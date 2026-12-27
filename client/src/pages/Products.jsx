import { useEffect, useRef, useState } from 'react';
import { get, patch, post } from '../api.js';
import { ErrorBox, Field, OkBox, PanelHead, money, qty, useForm, useLoad } from '../ui.jsx';
import { hashQuery } from '../App.jsx';
import { HINTS } from '../../../shared/validate.js';
import { PRODUCT_CHECKS } from '../idFields.js';
import { clearLeaveGuard, okToLeave, useLeaveGuard } from '../dialog.jsx';
import { GST_RATES_BP, formatPaise, formatQty, parseRupees, splitIncluded, withGst } from '../../../shared/gst.js';

export default function Products({ ctx }) {
  const { data, error, reload } = useLoad(() => get('/products?all=1'), []);
  // The form: null (closed), 'new', or the product being edited.
  const [editing, setEditing] = useState(() => (hashQuery().get('do') === 'add' ? 'new' : null));
  const editId = useRef(hashQuery().get('edit')); // #products?edit=ID opens that product ("Add the price" on Stock)
  const [round, setRound] = useState(0); // a new, empty form after each save
  const [saved, setSaved] = useState(null); // the product just saved, to offer adding its stock
  const [conflict, setConflict] = useState(null); // someone else saved first: their version is now in the form
  useEffect(() => { const p = editId.current && data?.products?.find((x) => x.id === editId.current); if (p) { editId.current = null; setEditing(p); } }, [data]);
  const pick = async (x) => { if (editing && !(await okToLeave())) return; setSaved(null); setConflict(null); setEditing(x); };
  const off = !ctx.me.flags?.product_listing;
  const products = data?.products || [];
  return (
    <div className="page">
      <div className="head">
        <div><h1>Products</h1><div className="muted">What you sell. Active products show in the New bill list.</div></div>
        <div className="actions">
          <button type="button" className="btn primary" onClick={() => pick('new')} disabled={off}>Add product</button>
          <a className="btn" href="#stock?do=add">Update stock</a>
        </div>
      </div>
      {off && <div className="error">Adding and changing products is switched off. Turn on "Product listing" in Settings to change products.</div>}
      <ErrorBox error={error} />
      {(data?.products || []).some((p) => p.pricePaise == null) && (
        <p className="hint">{(data.products.filter((p) => p.pricePaise == null)).length} {data.products.filter((p) => p.pricePaise == null).length === 1 ? 'product has' : 'products have'} no price yet: {data.products.filter((p) => p.pricePaise == null).map((p) => p.name).join(', ')}. New bill asks for the price each time, until you add it here.</p>
      )}
      {saved && (
        <OkBox id={`${saved.id}-${saved.name}-${saved.at || ''}`}>
          <span>{saved.name} is saved{saved.isNew ? ' and shows in New bill' : ''}.</span>
          {saved.isNew && <a className="btn small primary" href={`#stock?do=add&product=${saved.id}`}>Add its stock now</a>}
          <button type="button" className="link-btn" onClick={() => setSaved(null)}>Dismiss</button>
        </OkBox>
      )}
      {data && !products.length && !editing ? (
        <section className="card empty">
          <p><b>No products yet.</b></p>
          <p className="muted">Add each item you sell with its price and GST rate. Designs or colours (like Blue Star) can be added to the same product.</p>
          <button type="button" className="btn primary" onClick={() => pick('new')} disabled={off}>Add your first product</button>
        </section>
      ) : (
        <div className="row">
          {products.length > 0 && (
            <section className="card grow2 scroll-x">
              <table>
                <thead><tr><th>Product</th><th>HSN</th><th>GST</th><th className="num">Price</th><th>Designs</th><th>Status</th><th /></tr></thead>
                <tbody>{products.map((p) => (
                  <tr key={p.id}><td><b>{p.name}</b>{p.sku && <div className="small muted">{p.sku}</div>}</td><td>{p.hsn}</td><td>{p.gstRateBp / 100}%</td>
                    <td className="num">{p.pricePaise == null ? <span className="bad">No price yet</span> : money(p.pricePaise)}{p.pricePaise != null && p.gstRateBp && ctx.me.shop?.gstin ? (p.priceIncludesTax ? ' GST included' : ' GST extra') : ''}</td>
                    <td className="small">{p.designs.filter((d) => d.active && d.design).map((d) => d.design).join(', ')}</td>
                    <td><span className={`tag ${p.active ? 'tag-ok' : 'tag-off'}`}>{p.active ? 'Active' : 'Inactive'}</span></td>
                    <td><div className="row-actions">
                      <button type="button" className="link-btn" onClick={() => pick(p)} disabled={off}>Edit</button>
                      <a className="link-btn" href={`#stock?do=add&product=${p.id}`}>Add stock</a>
                    </div></td></tr>))}</tbody>
              </table>
            </section>
          )}
          {editing && (
            <ProductForm key={editing === 'new' ? `new${round}` : `${editing.id}-${editing.version}`} conflict={conflict}
              onConflict={(cur, e) => { clearLeaveGuard(); setConflict(e); setEditing(cur); reload(); }} product={editing === 'new' ? null : editing} units={data?.units || ['No.']} disabled={off}
              onSaved={(p, isNew) => { clearLeaveGuard(); setConflict(null); setSaved({ ...p, isNew, at: Date.now() }); setEditing(null); setRound((r) => r + 1); reload(); }}
              onHide={async () => { if (await okToLeave()) { setConflict(null); setEditing(null); } }} />
          )}
        </div>
      )}
    </div>
  );
}

/** What the customer pays for one unit, worked out as on a bill, so "price before GST" can't be mistaken. */
function CustomerPays({ price, rateBp, included, unit }) {
  const paise = parseRupees(price);
  if (paise === null || price === '' || rateBp === '') return <p className="hint">Pick the GST rate and type the price to see what the customer pays.</p>;
  const r = Number(rateBp);
  // The same split as on the bill (equal CGST and SGST halves), so the two never differ by a paisa.
  const total = included ? paise : withGst(paise, r);
  const base = included ? splitIncluded(paise, r, 'intra').taxable : paise;
  return <p className="customer-pays" role="status">Customer pays <b>{money(total)}</b> for each {unit}: {money(base)} + {r / 100}% GST {money(total - base)}.</p>;
}

function ProductForm({ product, units, disabled, onSaved, onHide, conflict, onConflict }) {
  const f = useForm(product
    ? { name: product.name, sku: product.sku || '', hsn: product.hsn, unit: product.unit, gstRateBp: product.gstRateBp, price: product.pricePaise == null ? '' : formatPaise(product.pricePaise).replace(/,/g, ''),
      priceIncludesTax: product.priceIncludesTax, trackSerials: product.trackSerials, lowStock: product.lowStockMilli ? formatQty(product.lowStockMilli) : '', active: product.active, newDesigns: '' }
    : { name: '', sku: '', hsn: '', unit: 'No.', gstRateBp: '', price: '', priceIncludesTax: false, trackSerials: false, lowStock: '', active: true, newDesigns: '' }, PRODUCT_CHECKS, { onConflict });
  useLeaveGuard(f.dirty, product ? `Changes to ${product.name} are not saved yet.` : 'The new product is not saved yet.');
  const [designsActive, setDesignsActive] = useState({});
  const save = (e) => {
    e.preventDefault();
    f.submit(async (v) => {
      const designs = v.newDesigns.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
      const body = { name: v.name, sku: v.sku, hsn: v.hsn, unit: v.unit, gstRateBp: v.gstRateBp === '' ? null : Number(v.gstRateBp), price: v.price, priceIncludesTax: v.priceIncludesTax,
        trackSerials: v.trackSerials, lowStock: v.lowStock, active: v.active, priceMeant: v.price.trim() !== '' };
      const saved = product ? await patch(`/products/${product.id}`, { ...body, version: product.version, addDesigns: designs, designsActive })
        : await post('/products', { ...body, designs });
      onSaved({ id: saved?.id || product?.id, name: v.name }, !product);
    });
  };
  return (
    <form className="card grow1" onSubmit={save} noValidate>
      <PanelHead title={product ? `Edit ${product.name}` : 'Add product'} onHide={onHide} />
      <ErrorBox error={f.error || conflict} />
      <fieldset disabled={disabled} className="plain">
        <Field label="Product name" id="p-name" error={f.errors.name} hint="As it should print on the bill, like Atta Chakki Classic 200."><input id="p-name" value={f.values.name} onChange={f.set('name')} /></Field>
        <div className="grid2">
          <Field label="SKU (optional)" id="p-sku" error={f.errors.sku}><input id="p-sku" value={f.values.sku} onChange={f.set('sku')} /></Field>
          <Field label="HSN code" id="p-hsn" error={f.errors.hsn} hint={HINTS.hsn}><input id="p-hsn" inputMode="numeric" maxLength={8} value={f.values.hsn} onChange={f.set('hsn')} onBlur={f.blur('hsn')} /></Field>
          <Field label="GST rate" id="p-rate" error={f.errors.gstRateBp}><select id="p-rate" value={f.values.gstRateBp} onChange={f.set('gstRateBp')}>{f.values.gstRateBp === '' && <option value="">Pick the GST rate…</option>}{GST_RATES_BP.map((r) => <option key={r} value={r}>{r / 100}%</option>)}</select></Field>
          <Field label="Unit" id="p-unit" error={f.errors.unit}><select id="p-unit" value={f.values.unit} onChange={f.set('unit')}>{units.map((u) => <option key={u}>{u}</option>)}</select></Field>
          <Field label="Sale price (₹)" id="p-price" error={f.errors.price} hint="Per unit, like 1250 or 1250.50. Not known yet? Leave it empty: New bill asks for the price. 0 is a real price."><input id="p-price" inputMode="decimal" value={f.values.price} onChange={f.set('price')} /></Field>
          <Field label="Warn me below (optional)" id="p-low" error={f.errors.lowStock} hint="The dashboard warns when stock falls to this."><input id="p-low" inputMode="decimal" value={f.values.lowStock} onChange={f.set('lowStock')} /></Field>
        </div>
        <fieldset className="radios"><legend>The sale price is</legend>
          <label><input type="radio" name="p-tax" checked={!f.values.priceIncludesTax} onChange={() => f.set('priceIncludesTax')(false)} /> GST extra: added on the bill</label>
          <label><input type="radio" name="p-tax" checked={Boolean(f.values.priceIncludesTax)} onChange={() => f.set('priceIncludesTax')(true)} /> With GST included: the customer pays this price</label>
        </fieldset>
        <CustomerPays price={f.values.price} rateBp={f.values.gstRateBp} included={f.values.priceIncludesTax} unit={f.values.unit} />
        <label className="check"><input type="checkbox" checked={f.values.trackSerials} onChange={f.set('trackSerials')} disabled={Boolean(product && product.stockMilli !== 0)} /> Track each piece by its serial number</label>
        <p className="hint">For machines and appliances with a serial number on each piece, like flour mills: you type each piece's number when stock comes in, and pick the exact pieces on the bill. Leave it off for things sold by count or weight.{product && product.stockMilli !== 0 ? ' It can change only when this product\'s stock is 0.' : ' It can be changed later only while the stock is 0.'}</p>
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
        <div className="actions"><button className="btn primary" disabled={f.busy}>{f.busy ? 'Saving…' : 'Save product'}</button><button type="button" className="btn" onClick={onHide}>Cancel</button></div>
        {!product && <p className="hint">After saving, you can add its stock straight away.</p>}
      </fieldset>
    </form>
  );
}
