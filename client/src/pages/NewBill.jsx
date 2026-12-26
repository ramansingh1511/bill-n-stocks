import { useEffect, useMemo, useRef, useState } from 'react';
import { get, newClientKey, post } from '../api.js';
import { go, hashQuery } from '../App.jsx';
import { ErrorBox, Field, Segmented, money, qty, todayIso, useLoad } from '../ui.jsx';
import { checkPastDate } from '../../../shared/dates.js';
import { clearLeaveGuard, useLeaveGuard } from '../dialog.jsx';
import { STATE_CODES, computeInvoice, formatPaise, parseDiscount, parseQty, parseRupees, taxModeFor } from '../../../shared/gst.js';
import { EXAMPLES, whatsappNumber } from '../../../shared/validate.js';
import BillDetails from './BillDetails.jsx';
import ProductPicker from '../ProductPicker.jsx';

const emptyLine = () => ({ key: Math.random().toString(36).slice(2), productId: '', designId: '', qty: '1', rate: '', discountPct: '', unitIds: [] });

export default function NewBill({ ctx }) {
  const { shop, flags } = ctx.me;
  // A shop without a GSTIN can't charge GST, so all its bills are to customers without GSTIN.
  const canGst = Boolean(shop.gstin);
  const canNg = Boolean(flags.non_gst_billing);
  const [book, setBook] = useState(!canGst || (hashQuery().get('book') === 'ng' && canNg) ? 'ng' : 'gst');
  const products = useLoad(() => get('/products'), [], { pollMs: 20000 });
  const [customer, setCustomer] = useState(null);
  const [buyerName, setBuyerName] = useState('Cash customer');
  const [placeOfSupply, setPlaceOfSupply] = useState(shop.stateCode);
  const [lines, setLines] = useState([emptyLine()]);
  const [meta, setMeta] = useState({});
  const [note, setNote] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const clientKey = useRef(newClientKey()); // the same key for every retry of this bill
  const running = useRef(false); // a second press before the page redraws sends nothing more
  // The last Save got no answer (the connection dropped): it may have been saved. Until a real answer comes, the page
  // doesn't judge the stock itself, because this bill's own sale may already be counted, and it sends the very same
  // bill again, which the server answers with the saved bill or a real refusal.
  const unanswered = useRef(false);
  const waReady = Boolean(ctx.me.whatsapp?.ready);
  const [wa, setWa] = useState({ send: Boolean(ctx.me.whatsapp?.sendByDefault), phone: '' });

  useEffect(() => { setCustomer(null); }, [book]);
  useEffect(() => { setPlaceOfSupply(customer?.stateCode || shop.stateCode); }, [customer, shop.stateCode]);
  useEffect(() => { if (customer?.phone) setWa((w) => ({ ...w, phone: customer.phone })); }, [customer]);

  const list = products.data?.products || [];
  const byId = useMemo(() => new Map(list.map((p) => [p.id, p])), [list]);
  const taxMode = taxModeFor({ book, nonGstMode: shop.nonGstMode, shopHasGstin: Boolean(shop.gstin), shopStateCode: shop.stateCode, placeOfSupplyCode: placeOfSupply });

  // The live preview uses the same maths as the server, which works the bill out again when it is saved.
  const preview = useMemo(() => {
    const ready = lines.map((l) => {
      const p = byId.get(l.productId);
      if (!p) return null;
      const q = p.trackSerials ? l.unitIds.length * 1000 : parseQty(l.qty);
      const r = l.rate === '' ? p.pricePaise : parseRupees(l.rate);
      const discountBp = flags.line_discounts ? parseDiscount(l.discountPct) : 0;
      if (!q || r === null || discountBp === null) return null; // a wrong discount shows its message at the box, never an odd total
      return { qtyMilli: q, ratePaise: r, discountBp, gstRateBp: p.gstRateBp, rateIncludesTax: p.priceIncludesTax, hsn: p.hsn };
    });
    const ok = ready.filter(Boolean);
    return { sums: computeInvoice(ok, taxMode), perLine: ready.map((x) => (x ? computeInvoice([x], taxMode).totalPaise - computeInvoice([x], taxMode).roundOffPaise : null)) };
  }, [lines, byId, taxMode]);

  const started = lines.some((l) => l.productId) || Boolean(customer) || Object.values(meta).some(Boolean) || Boolean(note);
  useLeaveGuard(started, 'This bill is not saved yet. If you leave, its lines are lost and no stock is taken.');

  const update = (i, patch) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const [stockRound, setStockRound] = useState(0); // reloads the serial lists after a refused save

  // What each line takes, so every other line shows only what is left and offers no piece twice.
  const taken = useMemo(() => lines.map((l) => {
    const p = byId.get(l.productId);
    if (!p) return null;
    const milli = p.trackSerials ? l.unitIds.length * 1000 : (parseQty(l.qty) || 0);
    return { productId: p.id, designId: l.designId, milli, unitIds: p.trackSerials ? l.unitIds : [] };
  }), [lines, byId]);
  const elsewhere = (i) => {
    const product = new Map(); const design = new Map(); const units = new Map(); const linesOf = new Map();
    taken.forEach((t, j) => {
      if (!t || j === i) return;
      product.set(t.productId, (product.get(t.productId) || 0) + t.milli);
      if (t.designId) design.set(t.designId, (design.get(t.designId) || 0) + t.milli);
      for (const u of t.unitIds) units.set(u, j + 1);
      linesOf.set(t.productId, [...(linesOf.get(t.productId) || []), j + 1]);
    });
    return { product, design, units, linesOf };
  };

  // Rows together may not take more than the stock (unless the owner allows negative stock).
  function shortage() {
    if (flags.allow_negative_stock) return null;
    const need = new Map();
    taken.forEach((t, j) => {
      if (!t || !t.designId) return;
      const n = need.get(t.designId) || { milli: 0, lines: [], productId: t.productId };
      n.milli += t.milli; n.lines.push(j + 1); need.set(t.designId, n);
    });
    for (const [designId, n] of need) {
      const p = byId.get(n.productId); const d = p?.designs.find((x) => x.id === designId);
      if (d && n.milli > d.stockMilli) {
        const name = `${p.name}${p.designs.length > 1 ? ` (${d.design || 'Default'})` : ''}`;
        const where = n.lines.length > 1 ? `lines ${n.lines.join(' and ')} together ask for ${qty(n.milli)}` : `line ${n.lines[0]} asks for ${qty(n.milli)}`;
        return `${name}: ${where}, but only ${qty(d.stockMilli)} is in stock. Lower the quantity, or add the stock you received first.`;
      }
    }
    return null;
  }

  async function save() {
    setError(null);
    if (book === 'gst' && !customer) { setError({ message: 'Pick or add the customer with GSTIN for this bill.' }); return; }
    const short = unanswered.current ? null : shortage();
    if (short) { setError({ message: short }); return; }
    for (const [k, label] of [['buyerOrderDate', "buyer's order date"], ['deliveryNoteDate', 'delivery note date']]) {
      const why = checkPastDate(meta[k], todayIso(), label);
      if (why) { setError({ message: `${why} It is under Transport and order details.` }); return; }
    }
    if (waReady && wa.send) {
      const n = whatsappNumber(wa.phone);
      if (n.error) { setError({ message: `WhatsApp number: ${n.error} Or untick "Send on WhatsApp" to save the bill without sending it.` }); return; }
    }
    const body = {
      book, clientKey: clientKey.current, placeOfSupply, meta, note,
      ...(customer ? { customerId: customer.id } : { buyer: { name: buyerName, stateCode: placeOfSupply } }),
      ...(waReady && wa.send ? { whatsapp: { send: true, phone: wa.phone } } : {}),
      lines: lines.filter((l) => l.productId).map((l) => {
        const p = byId.get(l.productId);
        // Discounts switched off (maybe on another device while this bill was typed): none is sent, as the total shows.
        const discountPct = flags.line_discounts ? l.discountPct : '';
        return p?.trackSerials ? { designId: l.designId, unitIds: l.unitIds, rate: l.rate, discountPct }
          : { designId: l.designId, qty: l.qty, rate: l.rate, discountPct };
      }),
    };
    if (running.current) return;
    running.current = true; setBusy(true);
    try {
      const { invoice, whatsapp } = await post('/invoices', body);
      unanswered.current = false;
      // The bill is saved either way; a WhatsApp problem is shown on the bill, where it can be sent again.
      if (whatsapp?.error) window.sessionStorage.setItem(`wa-note-${invoice.id}`, whatsapp.error);
      clientKey.current = newClientKey();
      clearLeaveGuard();
      go(`bill/${invoice.id}?saved=1`);
    } catch (e) {
      if (!e.status || e.status >= 500) {
        // No answer: nothing on screen changes, so pressing Save bill again sends the same bill.
        unanswered.current = true;
        setError({ message: `${e.message} The bill may already be saved. Press Save bill again: if it was saved, it opens; it is never saved twice.` });
        return;
      }
      unanswered.current = false;
      // A piece sold meanwhile on another device comes off this bill, so what is left on screen can be saved.
      const sold = e.extra?.soldUnitIds || [];
      if (sold.length) setLines((ls) => ls.map((l) => ({ ...l, unitIds: l.unitIds.filter((u) => !sold.includes(u)) })));
      // The first Save went through before the connection dropped, and the bill was changed since: the next Save
      // makes a new bill, as the message says.
      if (e.code === 'repeat_changed') clientKey.current = newClientKey();
      setError(e); products.reload(); setStockRound((r) => r + 1);
    } finally { running.current = false; setBusy(false); }
  }

  if (!canGst && !canNg) {
    return (
      <div className="page">
        <h1>New bill</h1>
        <div className="card">
          <p><b>No bill can be made in this shop yet.</b></p>
          <p className="muted">The shop has no GSTIN, so it can't charge GST, and bills to customers without GSTIN are switched off.
            {ctx.isOwner ? ' Switch on "Bills to customers without GSTIN" in Settings, or ask the administrator to add the shop\'s GSTIN.'
              : ' Ask the shop owner to switch on "Bills to customers without GSTIN" in Settings.'}</p>
          {ctx.isOwner && <div className="actions"><a className="btn primary" href="#settings">Open Settings</a></div>}
        </div>
      </div>
    );
  }
  return (
    <div className="page">
      <div className="head">
        <h1>New bill</h1>
        {canGst && canNg && (
          <Segmented label="Bill type" value={book} onChange={setBook}
            options={[['gst', 'Customer with GSTIN', 'gst-text'], ['ng', 'Customer without GSTIN', 'ng-text']]} />
        )}
        {!canGst && <span className="muted">No GST: the shop has no GSTIN</span>}
      </div>
      <ErrorBox error={error} />
      <div className="card grid3">
        <CustomerPicker shopState={shop.stateCode} book={book} customer={customer} setCustomer={setCustomer} buyerName={buyerName} setBuyerName={setBuyerName} />
        <Field label="Place of supply" id="pos" hint={taxMode === 'inter' ? 'Another state: IGST' : taxMode === 'intra' ? 'Same state: CGST + SGST' : (shop.gstin ? 'Bill of supply: no GST (set in Settings)' : 'No GST: the shop has no GSTIN')}>
          <select id="pos" value={placeOfSupply} onChange={(e) => setPlaceOfSupply(e.target.value)}>
            {Object.entries(STATE_CODES).map(([c, n]) => <option key={c} value={c}>{n} ({c})</option>)}
          </select>
        </Field>
        <Field label="Bill number" id="no" hint="Given automatically when you save, in the next free number.">
          <input id="no" readOnly value={book === 'gst' ? 'GST/…' : 'NG/…'} />
        </Field>
      </div>

      <section className="card scroll-x lines-card">
        <table className="lines">
          <thead><tr><th style={{ width: '34%' }}>Product and design</th><th>Qty</th><th>Rate (₹)</th>{flags.line_discounts && <th>Disc %</th>}{taxMode !== 'none' && <th>GST</th>}<th className="num">Amount (₹)</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <BillLine key={l.key} line={l} i={i} products={list} product={byId.get(l.productId)} update={update} flags={flags} taxMode={taxMode}
                others={elsewhere(i)} stockRound={stockRound} canAdd={ctx.isOwner}
                amount={preview.perLine[i]} remove={() => setLines((ls) => (ls.length > 1 ? ls.filter((_, j) => j !== i) : [emptyLine()]))} />
            ))}
          </tbody>
        </table>
        <button type="button" className="btn soft add-line" onClick={() => setLines((ls) => [...ls, emptyLine()])}>Add product line</button>
        {products.data && !list.length && <div className="empty"><p className="muted">No products yet, so there is nothing to bill. {ctx.isOwner ? 'Add a product and its stock first.' : 'Ask the owner to add products first.'}</p>{ctx.isOwner && <a className="btn primary" href="#products?do=add">Add product</a>}</div>}
      </section>

      <div className="row">
        <div className="card grow1">
          <BillDetails meta={meta} setMeta={setMeta} />
          {waReady && (
            <div className="wa-choice">
              <label className="check"><input type="checkbox" checked={wa.send} onChange={(e) => setWa({ ...wa, send: e.target.checked })} /> Send on WhatsApp</label>
              {wa.send && (
                <Field label="Customer's WhatsApp number" id="wa-phone" hint="Send only to customers who agreed to get their bill on WhatsApp. The bill is saved first; sending follows.">
                  <input id="wa-phone" inputMode="tel" autoComplete="off" placeholder={EXAMPLES.mobile} value={wa.phone} onChange={(e) => setWa({ ...wa, phone: e.target.value })} />
                </Field>
              )}
            </div>
          )}
          <Field label="Note on the bill (optional)" id="note" hint="Printed at the bottom of the bill, like a guarantee period or a thank-you."><input id="note" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
        <div className="card grow1 totals">
          <div className="t-row"><span>{taxMode === 'none' ? 'Subtotal' : 'Taxable value'}</span><span>{money(preview.sums.taxablePaise)}</span></div>
          {taxMode === 'intra' && <><div className="t-row muted"><span>CGST</span><span>{money(preview.sums.cgstPaise)}</span></div><div className="t-row muted"><span>SGST</span><span>{money(preview.sums.sgstPaise)}</span></div></>}
          {taxMode === 'inter' && <div className="t-row muted"><span>IGST</span><span>{money(preview.sums.igstPaise)}</span></div>}
          <div className="t-row muted"><span>Round off</span><span>{formatPaise(preview.sums.roundOffPaise)}</span></div>
          <div className="t-row total"><span>Total</span><span>{money(preview.sums.totalPaise)}</span></div>
          <button type="button" className={`btn ${book === 'gst' ? 'gst' : 'ng'}`} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save bill'}</button>
          <p className="hint">Saving takes these items off stock. You can print the bill on the next screen.</p>
        </div>
      </div>
      <div className="phone-bar no-print" aria-hidden="false">
        <div><div className="small muted">Total</div><b>{money(preview.sums.totalPaise)}</b></div>
        <button type="button" className={`btn ${book === 'gst' ? 'gst' : 'ng'}`} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save bill'}</button>
      </div>
    </div>
  );
}

function CustomerPicker({ shopState, book, customer, setCustomer, buyerName, setBuyerName }) {
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const found = useLoad(() => get(`/customers?book=${book}&q=${encodeURIComponent(q)}`), [book, q]);
  if (customer) {
    return (
      <Field label={book === 'gst' ? 'Customer with GSTIN' : 'Customer without GSTIN'} id="cust">
        <div className="picked"><b>{customer.name}</b>{customer.gstin && <span className="muted"> · {customer.gstin}</span>}
          <button type="button" className="link-btn" onClick={() => setCustomer(null)}>Change</button></div>
      </Field>
    );
  }
  return (
    <div className="field">
      <label htmlFor="cust">{book === 'gst' ? 'Customer with GSTIN' : 'Customer (optional)'}</label>
      {book === 'ng' && <input aria-label="Buyer name" value={buyerName} onChange={(e) => setBuyerName(e.target.value)} placeholder="Cash customer" />}
      <input id="cust" placeholder={book === 'gst' ? 'Search name or GSTIN' : 'Or search saved customers'} value={q} onChange={(e) => setQ(e.target.value)} />
      {q && found.data && (
        <ul className="pick-list">
          {found.data.customers.slice(0, 8).map((c) => <li key={c.id}><button type="button" onClick={() => setCustomer(c)}>{c.name}{c.gstin ? ` · ${c.gstin}` : ''}</button></li>)}
          {!found.data.customers.length && <li className="muted">No match.</li>}
        </ul>
      )}
      {!adding ? <button type="button" className="link-btn" onClick={() => setAdding(true)}>Add new customer</button>
        : <QuickCustomer shopState={shopState} book={book} onSaved={(c) => { setCustomer(c); setAdding(false); }} onCancel={() => setAdding(false)} />}
    </div>
  );
}

function QuickCustomer({ shopState, book, onSaved, onCancel }) {
  const [v, setV] = useState({ name: '', gstin: '', stateCode: shopState, address: '', city: '', phone: '' });
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const requestKey = useRef(newClientKey()); // a double press adds the customer once
  const save = async () => {
    if (running.current) return; // a second press before the page redraws
    running.current = true; setBusy(true);
    try { onSaved(await post('/customers', { book, ...v, requestKey: requestKey.current })); } catch (e) { if (e.code === 'repeat_changed') requestKey.current = newClientKey(); setErr(e); } finally { running.current = false; setBusy(false); }
  };
  return (
    <div className="quick">
      <ErrorBox error={err} showFields />
      <input aria-label="Name" placeholder="Name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
      {book === 'gst' ? <input aria-label="GSTIN" placeholder={`GSTIN, like ${EXAMPLES.gstin}`} autoCapitalize="characters" spellCheck={false} maxLength={20} value={v.gstin} onChange={(e) => setV({ ...v, gstin: e.target.value.toUpperCase() })} />
        : <select aria-label="State" value={v.stateCode} onChange={(e) => setV({ ...v, stateCode: e.target.value })}>{Object.entries(STATE_CODES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select>}
      <input aria-label="Address" placeholder="Address" value={v.address} onChange={(e) => setV({ ...v, address: e.target.value })} />
      <input aria-label="City" placeholder="City" value={v.city} onChange={(e) => setV({ ...v, city: e.target.value })} />
      <div className="actions"><button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save customer'}</button><button type="button" className="btn" onClick={onCancel}>Cancel</button></div>
    </div>
  );
}

const findSerial = async (serial) => (await get(`/units/find?serial=${encodeURIComponent(serial)}`)).unit;

function BillLine({ line, i, products, product, update, flags, taxMode, amount, remove, others, stockRound, canAdd }) {
  const units = useLoad(async () => ({ forProduct: product?.id, ...(product?.trackSerials ? await get(`/products/${product.id}/units`) : { units: [] }) }), [product?.id, stockRound]);
  // Only a list loaded for this very product may take pieces off the line (not the list of the product picked before).
  const inStockIds = units.data && !units.loading && product?.trackSerials && units.data.forProduct === product.id ? units.data.units.map((u) => u.id) : null;
  useEffect(() => { // a ticked piece that is no longer in stock comes off this line
    if (inStockIds && line.unitIds.some((u) => !inStockIds.includes(u))) update(i, { unitIds: line.unitIds.filter((u) => inStockIds.includes(u)) });
  }, [inStockIds?.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const negativeOk = Boolean(flags.allow_negative_stock);
  const productLeft = (p) => p.stockMilli - (others.product.get(p.id) || 0);
  const designLeft = (d) => d.stockMilli - (others.design.get(d.id) || 0);
  const stockNote = (left, onBill, whole) => {
    if (!onBill) return whole <= 0 ? 'out of stock' : `${qty(whole)} in stock`;
    if (left <= 0) return 'none left, the rest is on this bill';
    return `${qty(left)} left after this bill's other lines`;
  };
  const designs = product?.designs || [];
  const design = designs.find((d) => d.id === line.designId);
  const pickProduct = (id, serial) => {
    const p = products.find((x) => x.id === id);
    if (serial) { // a serial number typed in full: that very piece, unless another line already has it
      const elsewhereLine = others.units.get(serial.unitId);
      update(i, { productId: id, designId: serial.designId, rate: p ? formatPaise(p.pricePaise).replace(/,/g, '') : '', unitIds: elsewhereLine ? [] : [serial.unitId] });
      return;
    }
    if (id === line.productId) return;
    update(i, { productId: id, designId: p?.designs.length === 1 ? p.designs[0].id : '', rate: p ? formatPaise(p.pricePaise).replace(/,/g, '') : '', unitIds: [] });
  };
  const free = (units.data?.units || []).filter((u) => u.variantId === line.designId);
  const asked = parseQty(line.qty) || 0;
  return (
    <tr className="line-row">
      <td className="c-product" data-label={`Product ${i + 1}`}>
        <ProductPicker label={`Line ${i + 1} product`} products={products} value={line.productId} onPick={pickProduct}
          findSerial={findSerial} addHref={canAdd ? '#products?do=add' : undefined} placeholder="Type a name, design or serial"
          describe={(p) => {
            const left = productLeft(p);
            return { note: stockNote(left, others.product.has(p.id), p.stockMilli), disabled: !negativeOk && left <= 0 && p.id !== line.productId };
          }} />
        {designs.length > 1 && (
          <select aria-label={`Line ${i + 1} design`} value={line.designId} onChange={(e) => update(i, { designId: e.target.value, unitIds: [] })}>
            <option value="">Pick the design…</option>
            {designs.map((d) => {
              const left = designLeft(d);
              return <option key={d.id} value={d.id} disabled={!negativeOk && left <= 0 && d.id !== line.designId}>{d.design || 'Default'} · {stockNote(left, others.design.has(d.id), d.stockMilli)}</option>;
            })}
          </select>
        )}
        {product?.trackSerials && line.designId && (
          <fieldset className="serials"><legend>Serial numbers sold</legend>
            {free.map((u) => {
              const onLine = others.units.get(u.id);
              return (
                <label key={u.id} className={onLine ? 'muted' : ''}><input type="checkbox" checked={line.unitIds.includes(u.id)} disabled={Boolean(onLine)}
                  onChange={(e) => update(i, { unitIds: e.target.checked ? [...line.unitIds, u.id] : line.unitIds.filter((x) => x !== u.id) })} /> {u.serial}{onLine ? ` (already on line ${onLine})` : ''}</label>
              );
            })}
            {!free.length && <span className="bad">None in stock.</span>}
            {free.length > 0 && free.every((u) => others.units.has(u.id)) && <span className="bad small">Every piece of this design is already on this bill.</span>}
          </fieldset>
        )}
        {design && !product.trackSerials && asked > designLeft(design) && (
          <div className="bad small">{others.design.has(design.id)
            ? `Only ${qty(Math.max(0, designLeft(design)))} left after line ${(others.linesOf.get(product.id) || []).join(' and ')}.`
            : `Only ${qty(design.stockMilli)} in stock.`} {negativeOk ? 'Stock will go below zero.' : 'Lower the quantity, or add the stock you received first.'}</div>
        )}
        {product && !product.trackSerials && others.linesOf.has(product.id) && <div className="small muted">Also on line {others.linesOf.get(product.id).join(' and ')} of this bill.</div>}
      </td>
      <td className="c-qty" data-label="Qty">{product?.trackSerials ? <span className="qty-fixed">{line.unitIds.length}</span>
        : <input aria-label={`Line ${i + 1} quantity`} inputMode="decimal" value={line.qty} onChange={(e) => update(i, { qty: e.target.value })} />}</td>
      <td className="c-rate" data-label="Rate (₹)"><input aria-label={`Line ${i + 1} rate`} inputMode="decimal" value={line.rate} onChange={(e) => update(i, { rate: e.target.value })} /></td>
      {flags.line_discounts && <td className="c-disc" data-label="Discount %"><input aria-label={`Line ${i + 1} discount`} inputMode="decimal" aria-invalid={parseDiscount(line.discountPct) === null || undefined} value={line.discountPct} onChange={(e) => update(i, { discountPct: e.target.value })} />
        {parseDiscount(line.discountPct) === null && <div className="bad small">A percent from 0 to 100, like 2.5.</div>}</td>}
      {taxMode !== 'none' && <td className="pad c-gst" data-label="GST">{product ? `${product.gstRateBp / 100}%` : '—'}</td>}
      <td className="num pad c-amt" data-label="Amount (₹)">{amount == null ? '—' : formatPaise(amount)}</td>
      <td className="c-remove"><button type="button" className="icon-btn" aria-label={`Remove line ${i + 1}`} onClick={remove}><span aria-hidden="true">×</span><span className="only-phone"> Remove this line</span></button></td>
    </tr>
  );
}
