import { useEffect, useMemo, useRef, useState } from 'react';
import { get, newClientKey, post } from '../api.js';
import { ErrorBox, Field, OkBox, PaidAhead, PanelHead, Segmented, money, qty, todayIso, useLoad, when } from '../ui.jsx';
import { useConfirm } from '../dialog.jsx';
import { parseQty, parseRupees } from '../../../shared/gst.js';
import { checkPastDate } from '../../../shared/dates.js';
import { hashQuery } from '../App.jsx';
import ProductPicker from '../ProductPicker.jsx';
import { okToLeave, useLeaveGuard } from '../dialog.jsx';
import { PlaceLine, PlacePick, usualOf } from '../places.jsx';

export default function Stock({ ctx }) {
  const { data, error, reload } = useLoad(() => get('/products'), [], { pollMs: 20000 });
  const [q, setQ] = useState('');
  // "Saved. 20 pieces from ..." after stock from a file, shown once.
  const [flash] = useState(() => { try { const f = window.sessionStorage.getItem('stock-flash'); window.sessionStorage.removeItem('stock-flash'); return f || ''; } catch { return ''; } });
  const query = hashQuery();
  // Which panel is open: 'add' (stock received), 'fix' (correction, owner only) or none.
  const [panel, setPanel] = useState(() => (query.get('do') === 'fix' && ctx.isOwner ? 'fix' : query.get('do') === 'add' ? 'add' : null));
  const [forProduct, setForProduct] = useState(query.get('product') || '');
  // Warehouses (only while the administrator has them on): the open ones, as the server lists them.
  const places = data?.places || null;
  const [nudge, setNudge] = useState(0); // each press of a panel's button brings the panel into view, open or not
  const aside = useRef(null);
  useEffect(() => { if (nudge) aside.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }); }, [nudge]);
  const open = async (which, productId = '') => {
    const same = panel === which && (!productId || productId === forProduct);
    if (panel && !same && !(await okToLeave())) return;
    if (!same) { setForProduct(productId); setPanel(which); }
    setNudge((n) => n + 1);
  };
  const close = async () => { if (await okToLeave()) setPanel(null); };
  const all = data?.products || [];
  const products = all.filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()) || (p.sku || '').toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="page">
      <div className="head">
        <div><h1>Stock</h1><div className="muted">{all.length} {all.length === 1 ? 'product' : 'products'} · one stock for every bill</div></div>
        <div className="actions">
          <button type="button" className="btn primary" onClick={() => open('add')} disabled={!all.length}>Add stock received</button>
          {ctx.isOwner && <button type="button" className="btn" onClick={() => open('fix')} disabled={!all.length}>Correct stock</button>}
          {ctx.isOwner && <a className="btn" href="#stock-file">Add from a file</a>}
          {ctx.isOwner && <a className="btn" href="#products?do=add">Add product</a>}
        </div>
      </div>
      {!ctx.isOwner && all.length > 0 && <p className="hint">Counted a different number, or found damaged goods? Ask the shop owner to correct the stock: only the owner can.</p>}
      <OkBox show={Boolean(flash)}>{flash}</OkBox>
      <ErrorBox error={error} />
      {data && !all.length ? (
        <section className="card empty">
          <p><b>No products yet.</b></p>
          {ctx.isOwner
            ? <><p className="muted">First add the products you sell. Then add the stock you have of each.</p><a className="btn primary" href="#products?do=add">Add your first product</a> <a className="btn" href="#stock-file">or add products and stock from a file</a></>
            : <p className="muted">The shop owner adds products first. Then stock can be added here.</p>}
        </section>
      ) : (
        <div className="row">
          <section className="card grow2 scroll-x">
            <input aria-label="Search products" placeholder="Search by name or SKU" value={q} onChange={(e) => setQ(e.target.value)} />
            <table>
              <thead><tr><th>Product</th><th>Designs and stock</th><th className="num">In stock</th><th className="num">Low at</th><th /></tr></thead>
              <tbody>{products.map((p) => (
                <tr key={p.id}>
                  <td><b>{p.name}</b>{p.trackSerials && <div className="small muted">Serial numbers</div>}
                    {p.pricePaise == null && <div className="small bad">No price yet{ctx.isOwner && <> · <a href={`#products?edit=${p.id}`}>Add the price</a></>}</div>}</td>
                  <td className="small">{p.designs.some((d) => d.design) ? p.designs.filter((d) => d.design || d.stockMilli).map((d) => `${d.design || 'Default'} ${qty(d.stockMilli)}`).join(' · ') : '—'}
                    {ctx.isOwner && <PlaceLine product={p} places={places} />}</td>
                  <td className={`num ${p.isLow ? 'bad' : ''}`}><b>{qty(p.stockMilli)}</b> {p.unit}</td>
                  <td className="num">{p.lowStockMilli ? qty(p.lowStockMilli) : ''}</td>
                  <td><div className="row-actions">
                    <button type="button" className="link-btn" onClick={() => open('add', p.id)}>Add stock</button>
                    <a className="link-btn" href={`#product/${p.id}`}>History</a>
                  </div></td>
                </tr>))}</tbody>
            </table>
            {q && !products.length && <p className="muted">No product matches "{q}".</p>}
          </section>
          {panel && data && (
            <aside className="card grow1" ref={aside}>
              {panel === 'add'
                ? <AddStock key={`add-${forProduct}`} products={all} productId={forProduct} onDone={reload} onHide={close} places={places} credit={Boolean(ctx.me.credit)} />
                : <Adjust key={`fix-${forProduct}`} products={all} productId={forProduct} onDone={reload} onHide={close} places={places}
                  designId={query.get('design') || ''} placeId={query.get('place') || ''} />}
            </aside>
          )}
        </div>
      )}
    </div>
  );
}

/** "Add stock": one delivery from a supplier, a line per product and design. */
function AddStock({ products, productId, onDone, onHide, places, credit = false }) {
  const [head, setHead] = useState({ supplier: '', billNo: '', billDate: '' });
  // Credit: the supplier bill's total, with GST, and what was paid. Optional; empty for stock already had.
  const noMoney = { total: '', mode: '', paid: '', how: 'bank' };
  const [money_, setMoney] = useState(noMoney);
  const answers = useRef({});
  const paidOf = (m) => { const t = parseRupees(String(m.total || '').trim()); return !m.total?.trim() || t == null ? 0 : m.mode === 'full' ? t : Math.max(0, parseRupees(String(m.paid || '0').trim()) || 0); };
  // An answer belongs to the exact figures it was given for: change any of them and it is forgotten (agency fix 2).
  const droppedMoney = useRef(0); // money typed that this save leaves out (a known bill): said when it is saved
  const keepDrop = useRef(false); // the page itself emptied the money to save without it: the note stays
  useEffect(() => { answers.current = {}; if (keepDrop.current) keepDrop.current = false; else droppedMoney.current = 0; }, [head.supplier, head.billNo, head.billDate, money_.total, money_.mode, money_.paid]);
  const confirm = useConfirm();
  const billKey = (h) => JSON.stringify([h.supplier.trim(), (h.billNo || '').trim(), h.billDate || '']);
  const known = useLoad(async () => { const k = billKey(head); const r = credit && head.supplier.trim() ? await post('/credit/supplier-bills/check', { supplier: head.supplier, billNo: head.billNo, billDate: head.billDate || undefined }) : null; return r && { ...r, forKey: k }; }, [credit, head.supplier, head.billNo, head.billDate]);
  /** Typed money that the server would refuse: nothing picked, the total mistyped, or Paid now empty or mistyped. */
  const moneyDone = (m) => { const t = parseRupees(String(m.total || '').trim()); if (!m.mode || t == null || t <= 0) return false; if (m.mode === 'full') return true; const p = parseRupees(String(m.paid || '').trim()); return String(m.paid || '').trim() !== '' && p != null && p <= t; };
  // Warehouses: where the goods come into, starting on the usual one. Shown from the second warehouse on.
  const [into, setInto] = useState(() => usualOf(places || [])?.id || '');
  const firstLine = () => { const p = products.find((x) => x.id === productId); return { productId: p ? p.id : '', designId: p?.designs.length === 1 ? p.designs[0].id : '', qty: '', cost: '', serials: '' }; };
  const [lines, setLines] = useState(() => [firstLine()]);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const requestKey = useRef(newClientKey()); // the same key for every press of this delivery, so it is saved once
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);
  // The same supplier bill saved before (typed, or from a file): asked once, and the owner's Yes is sent with it.
  const [ask, setAsk] = useState(null);
  const seen = useRef([]);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  useLeaveGuard(lines.some((l) => l.qty || l.serials) || Boolean(head.supplier || head.billNo), 'The stock you typed is not saved yet.');
  const up = (i, patch) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  async function save(over = null, headOver = null, dropped = 0) {
    const mm = over || money_; const hd = headOver || head; // "It's the money already with them" sends Some on credit, paid 0, at once
    setErr(null); setOk(null); setAsk(null);
    // Every line that has anything in it must be complete, so no stock is left out without a word.
    const problems = [];
    lines.forEach((l, i) => {
      const p = byId.get(l.productId);
      const started = l.productId || l.qty || l.serials || l.cost;
      if (!started) return;
      if (!p) problems.push(`Product ${i + 1}: pick the product.`);
      else if (!l.designId) problems.push(`Product ${i + 1}: pick the design or colour of ${p.name}.`);
      else if (p.trackSerials ? !l.serials.trim() : !l.qty) problems.push(`Product ${i + 1}: ${p.trackSerials ? 'add the serial numbers' : 'enter how many came in'}.`);
    });
    if (!lines.some((l) => l.designId) && !problems.length) problems.push('Pick a product and how many came in.');
    if (problems.length) {
      setErr({ message: problems.join(' ') });
      const first = Number((problems[0].match(/Product (\d+)/) || [])[1] || 1);
      document.getElementById(`sl-p-${first - 1}`)?.focus();
      return;
    }
    if (running.current) return; // a second press before the page redraws
    running.current = true; setBusy(true);
    try {
      // What was typed is always sent: the server decides whether the bill is known (agency's last look, point 1).
      // The check said this very bill is known, so its boxes are gone: half-typed money is left out, as the server would do, not asked about with no box to answer in.
      if (credit && mm.total.trim() && known.data?.known && known.data.forKey === billKey(hd) && !moneyDone(mm)) { const d = paidOf(mm); setMoney(noMoney); droppedMoney.current = d; keepDrop.current = d > 0; running.current = false; setBusy(false); save(noMoney, hd, d); return; }
      const typedTotal = credit && mm.total.trim();
      if (typedTotal && !mm.mode) { setErr({ message: 'Is the supplier\'s bill paid in full, or is some on credit?' }); return; }
      const moneyBody = typedTotal ? { money: { total: mm.total.trim(), mode: mm.mode, paid: mm.mode === 'full' ? '' : mm.paid, how: mm.how, ...answers.current } } : {};
      const saved = await post('/stock/receipts', { requestKey: requestKey.current, seen: seen.current, ...(places && into ? { placeId: into } : {}), ...hd, billDate: hd.billDate || undefined, ...moneyBody, lines: lines.filter((l) => l.designId).map((l) => (byId.get(l.productId)?.trackSerials
        ? { designId: l.designId, cost: l.cost, serials: l.serials.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean) }
        : { designId: l.designId, qty: l.qty, cost: l.cost })) });
      requestKey.current = newClientKey(); seen.current = []; answers.current = {}; setMoney(noMoney);
      // Say what was saved, so the empty form that follows doesn't look like nothing happened.
      const added = new Map();
      for (const l of lines.filter((x) => x.designId)) {
        const pr = byId.get(l.productId); const d = pr?.designs.find((x) => x.id === l.designId);
        const n = pr?.trackSerials ? l.serials.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean).length * 1000 : (parseQty(l.qty) || 0);
        const k = l.designId; const was = added.get(k);
        added.set(k, { name: `${pr?.name || ''}${pr && pr.designs.length > 1 ? ` (${d?.design || 'Default'})` : ''}`, unit: pr?.trackSerials ? '' : pr?.unit || '', n: (was?.n || 0) + n, before: d?.stockMilli ?? null });
      }
      const parts = [...added.values()].map((a) => `${qty(a.n)}${a.unit ? ` ${a.unit}` : ''} ${a.name}${a.before != null ? `, now ${qty(a.before + a.n)} in stock` : ''}`);
      const left = Math.max(dropped, droppedMoney.current); droppedMoney.current = 0;
      const lost = left > 0 ? ` The stock is saved, but ${money(left)} paid wasn't recorded: press Add payment on this supplier under Credit.` : '';
      setOk({ text: `Saved. Added ${parts.join('; ')}${saved?.into && places?.length > 1 ? `, into ${saved.into}` : ''}. The form is empty again for the next delivery.${lost}`, at: Date.now() });
      setLines([firstLine()]); setHead({ supplier: '', billNo: '', billDate: '' }); onDone();
    } catch (e) {
      if (e.code === 'repeat_changed') requestKey.current = newClientKey();
      if (e.code === 'account_changed') answers.current = {}; // read again: the answers were for the figures as they were
      // Credit's questions about the supplier bill's money: each asked once, for the figure it was asked about.
      const x = e.extra || {};
      if (e.code === 'has_extra') { // three ways out: new money, the money already with them, or back
        const a = await confirm({ title: 'Money already with this supplier', body: `${money(x.extraPaise || 0)} of yours is already with this supplier. Is this payment new money, or the money already with them?`,
          confirmLabel: 'It\'s new money', also: { label: 'It\'s the money already with them', value: 'theirs' }, cancelLabel: 'Back' });
        running.current = false; setBusy(false);
        if (a === true) { answers.current = { ...answers.current, newMoney: true }; save(over, headOver); return; }
        if (a === 'theirs') { const m2 = { ...mm, mode: 'credit', paid: '0' }; setMoney(m2); answers.current = {}; save(m2, headOver); return; }
        return;
      }
      if (e.code === 'looks_repeated') { // another bill, or the same bill typed another way: then this stock is another part of it
        const a = await confirm({ title: 'The same bill again?', body: `A bill of the same amount from this supplier is already here${x.billNo ? `: ${x.billNo}` : ''}${x.day ? `, ${x.day}` : ''}. Is this another bill?`,
          confirmLabel: 'Yes, another bill', also: { label: 'No, the same bill', value: 'same' }, cancelLabel: 'Back' });
        running.current = false; setBusy(false);
        if (a === true) { answers.current = { ...answers.current, okRepeat: true }; save(over, headOver); return; }
        if (a === 'same') { const h2 = { ...hd, billNo: x.billNo || '', billDate: x.day || hd.billDate }; setHead(h2); setMoney(noMoney); const d = paidOf(mm); droppedMoney.current = d; keepDrop.current = true; save(noMoney, h2, d); return; }
        return;
      }
      if (e.code === 'already_paid' && x.paidPaise == null) { // staff who can't see costs: no figure to answer for
        const a = await confirm({ title: 'A payment is already recorded', body: 'A payment is already recorded for this bill. Ask the owner to add the total. The stock can be saved now without it.', confirmLabel: 'Save the stock without the total', cancelLabel: 'Back' });
        running.current = false; setBusy(false);
        if (a) { setMoney(noMoney); save(noMoney, headOver); }
        return;
      }
      const q = { has_extra: ['Money already with this supplier', `${money(x.extraPaise || 0)} of yours is already with this supplier. Is this payment new money?`, 'Yes, new money', { newMoney: true }],
        has_opening: ['The old balance', 'The old balance of this supplier is dated on or after this bill. If the bill is already in it, don\'t add it again. Add it anyway?', 'Add it', { okOpening: true }],
        looks_repeated: ['The same bill again?', `A bill of the same amount from this supplier is already here${x.billNo ? `: ${x.billNo}` : ''}${x.day ? `, ${x.day}` : ''}. Is this another bill?`, 'Yes, another bill', { okRepeat: true }],
        already_paid: ['Money already recorded for this bill', `${money(x.paidPaise || 0)} is already recorded as paid for this bill. Type only what was paid besides. Go on?`, 'Go on', { seenPaid: x.paidPaise }] }[e.code];
      if (q && await confirm({ title: q[0], body: q[1], confirmLabel: q[2] })) { answers.current = { ...answers.current, ...q[3] }; running.current = false; setBusy(false); save(over, headOver); return; }
      if (e.code === 'bill_total_known') { // known after all: the stock goes on that bill, and money typed here is said to be left out
        known.reload(); setMoney(noMoney); const d = paidOf(mm); droppedMoney.current = d; keepDrop.current = true; running.current = false; setBusy(false); save(noMoney, headOver, d); return;
      }
      if (e.code === 'duplicate_bill') setAsk(e.extra.receipts || []); else setErr(e);
    } finally { running.current = false; setBusy(false); }
  }
  return (
    <div className="panel">
      {ask && (
        <div className="card warn-box" role="alert">
          <b>Bill {head.billNo} from {head.supplier} is already saved.</b>
          {ask.map((r) => <div key={r.id} className="small">{r.byName || 'Someone'} saved it on {when(r.savedAt)}: {qty(Math.round(r.pieces * 1000))} {r.pieces === 1 ? 'piece' : 'pieces'}.</div>)}
          <p>Is this another part of that bill?</p>
          <div className="actions">
            <button type="button" className="btn" onClick={() => { seen.current = ask.map((r) => r.id); save(); }}>Yes, another part</button>
            <button type="button" className="btn" onClick={() => setAsk(null)}>No, don't add it</button>
          </div>
        </div>
      )}
      <PanelHead title="Add stock received" onHide={onHide} />
      <p className="hint">For goods that came in: from a supplier, or stock you already had when you started.</p>
      <ErrorBox error={err} /><OkBox show={Boolean(ok)} id={ok?.at}>{ok?.text}</OkBox>
      {places?.length > 1 && <PlacePick id="sl-into" label="Goods come into" places={places} value={into} onChange={setInto} />}
      <Field label="Supplier (optional)" id="sup"><input id="sup" value={head.supplier} onChange={(e) => setHead({ ...head, supplier: e.target.value })} /></Field>
      <div className="grid2">
        <Field label="Supplier's bill no. (optional)" id="sbn"><input id="sbn" value={head.billNo} onChange={(e) => setHead({ ...head, billNo: e.target.value })} /></Field>
        <Field label="Bill date (optional)" id="sbd" error={checkPastDate(head.billDate, todayIso(), "supplier's bill date") || undefined}><input id="sbd" type="date" max={todayIso()} value={head.billDate} onChange={(e) => setHead({ ...head, billDate: e.target.value })} /></Field>
      </div>
      {credit && (
        <div className="supplier-money">
          {known.data?.known ? <p className="small">This bill's total{known.data.totalPaise != null ? `, ${money(known.data.totalPaise)},` : ''} is already recorded, so it isn't asked again.</p> : (
            <>
              <Field label="Supplier bill's total (₹), with GST (optional)" id="sup-total" hint="Not tracked. Leave it empty for stock you already had.">
                <input id="sup-total" inputMode="decimal" value={money_.total} onChange={(e) => setMoney({ ...money_, total: e.target.value })} />
              </Field>
              {known.data?.near?.length > 0 && <p className="small">Did you mean {known.data.near.join(' or ')}?</p>}
              {known.data?.otherYear && <p className="small">Is this the bill of {known.data.otherYear.day}? Bill {known.data.otherYear.billNo} is known in the other year.</p>}
              {money_.total.trim() && (
                <>
                  <Segmented label="Supplier bill paid" value={money_.mode} onChange={(mode) => setMoney({ ...money_, mode })} options={[['full', 'Paid in full'], ['credit', 'Some on credit']]} />
                  {money_.mode === 'credit' && <Field label="Paid now (₹)" id="sup-paid" hint="Type 0 if nothing is paid."><input id="sup-paid" inputMode="decimal" value={money_.paid} onChange={(e) => setMoney({ ...money_, paid: e.target.value })} /></Field>}
                  {money_.mode && (money_.mode === 'full' || parseRupees(money_.paid || '0') > 0) && <PaidAhead list={known.data?.ahead} />}
                  {money_.mode && <Segmented label="How paid" value={money_.how} onChange={(how) => setMoney({ ...money_, how })} options={[['cash', 'Cash'], ['upi', 'UPI'], ['bank', 'Bank']]} />}
                  {money_.mode === 'credit' && parseRupees(money_.total) != null && parseRupees(money_.paid || '0') != null && <p className="small">Goes on credit: {money(Math.max(0, parseRupees(money_.total) - parseRupees(money_.paid || '0')))}</p>}
                </>
              )}
            </>
          )}
        </div>
      )}
      {lines.map((l, i) => {
        const p = byId.get(l.productId);
        const serials = l.serials.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
        return (
          <div key={i} className="stock-line">
            <div className="stock-line-head"><b>Product {i + 1}</b>{lines.length > 1 && <button type="button" className="link-btn" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>}</div>
            <Field label="Product" id={`sl-p-${i}`}>
              <ProductPicker id={`sl-p-${i}`} label={`Line ${i + 1} product`} products={products} value={l.productId}
                describe={(x) => ({ note: `${qty(x.stockMilli)} in stock` })}
                onPick={(id) => { if (id === l.productId) return; const np = byId.get(id); up(i, { productId: id, designId: np?.designs.length === 1 ? np.designs[0].id : '', qty: '', serials: '' }); }} />
            </Field>
            {p && p.designs.length > 1 && (
              <Field label="Design or colour" id={`sl-d-${i}`}>
                <select id={`sl-d-${i}`} aria-label={`Line ${i + 1} design`} value={l.designId} onChange={(e) => up(i, { designId: e.target.value })}>
                  <option value="">Pick the design…</option>{p.designs.map((d) => <option key={d.id} value={d.id}>{d.design || 'Default'}</option>)}</select>
              </Field>
            )}
            {p?.trackSerials ? (
              <>
                <Field label="Serial numbers" id={`sl-s-${i}`} hint="This product is tracked piece by piece, so each piece needs its own serial number. Type or paste one per line.">
                  <textarea id={`sl-s-${i}`} aria-label={`Line ${i + 1} serial numbers`} rows={4} placeholder={'SN1001\nSN1002'} value={l.serials} onChange={(e) => up(i, { serials: e.target.value })} />
                </Field>
                <Field label="Quantity" id={`sl-q-${i}`} hint="Counted from the serial numbers.">
                  <input id={`sl-q-${i}`} readOnly value={serials.length ? `${serials.length} ${serials.length === 1 ? 'piece' : 'pieces'}, from ${serials.length} serial ${serials.length === 1 ? 'number' : 'numbers'}` : '0 pieces: add serial numbers above'} />
                </Field>
              </>
            ) : (
              <Field label="Quantity" id={`sl-q-${i}`} hint={p ? `In ${p.unit}` : undefined}>
                <input id={`sl-q-${i}`} aria-label={`Line ${i + 1} quantity`} inputMode="decimal" placeholder="How many came in" value={l.qty} onChange={(e) => up(i, { qty: e.target.value })} disabled={!p} />
              </Field>
            )}
            <Field label="Cost per unit (₹, optional)" id={`sl-c-${i}`} hint="What you paid. Kept in the history, not printed on bills.">
              <input id={`sl-c-${i}`} aria-label={`Line ${i + 1} cost per unit`} inputMode="decimal" value={l.cost} onChange={(e) => up(i, { cost: e.target.value })} />
            </Field>
          </div>
        );
      })}
      <div className="actions">
        <button type="button" className="btn" onClick={() => setLines([...lines, { productId: '', designId: '', qty: '', cost: '', serials: '' }])}>Another product</button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => save()}>{busy ? 'Saving…' : 'Save stock'}</button>
      </div>
      <p className="hint">Sales and cancelled bills change stock by themselves. Every change is kept in the product's history.</p>
    </div>
  );
}

/** A correction after a count, or damaged goods: owner only, always with a reason. */
function Adjust({ products, productId, onDone, onHide, places, designId: startDesign = '', placeId: startPlace = '' }) {
  const start = products.find((x) => x.id === productId);
  const firstDesign = start?.designs.some((x) => x.id === startDesign) ? startDesign : start?.designs.length === 1 ? start.designs[0].id : '';
  const [v, setV] = useState({ productId: start ? start.id : '', designId: firstDesign, kind: 'correction', qty: '', count: '', reason: '', unitIds: [],
    placeId: places?.some((x) => x.id === startPlace) ? startPlace : '' });
  useLeaveGuard(Boolean(v.qty || v.count || v.reason || v.unitIds.length), 'The stock correction is not saved yet.');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const requestKey = useRef(newClientKey());
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);
  const p = products.find((x) => x.id === v.productId);
  const d = p?.designs.find((x) => x.id === v.designId);
  const label = p ? `${p.name}${p.designs.length > 1 && d ? ` (${d.design || 'Default'})` : ''}` : '';
  // Warehouses, for a counted product with two or more open: which one was counted (nothing picked to start with).
  const multi = Boolean(places && places.length > 1 && p && !p.trackSerials);
  const place = multi ? places.find((x) => x.id === v.placeId) : null;
  const placeMilli = place && d ? (d.places?.find((x) => x.placeId === place.id)?.stockMilli ?? 0) : null;
  const shownMilli = multi ? placeMilli : d?.stockMilli;
  const belowSomewhere = multi && d ? (d.places || []).some((x) => x.stockMilli < 0) : false;
  const units = useLoad(() => (p?.trackSerials ? get(`/products/${p.id}/units`) : Promise.resolve({ units: [] })), [p?.id]);
  // A count is typed as it is ("12"), and the page works out the change from the stock shown.
  const countText = v.count.replace(/[,\s]/g, '');
  const counted = countText === '' ? null : /^0+(\.0+)?$/.test(countText) ? 0 : parseQty(countText);
  const change = d && counted != null && shownMilli != null ? counted - shownMilli : null;
  const counting = v.kind === 'correction' && !p?.trackSerials;
  async function save() {
    setErr(null); setOk(null);
    if (multi && !place) { setErr({ message: v.kind === 'damaged' ? 'Pick the warehouse they were in.' : 'Pick the warehouse you counted.' }); document.getElementById('a-place')?.querySelector('button')?.focus(); return; }
    if (counting && d && counted != null && change === 0) { setErr({ message: `${label} already has ${qty(counted)}${place ? ` in ${place.name}` : ' in stock'}, so there is nothing to correct.` }); return; }
    if (running.current) return; // a second press before the page redraws
    running.current = true; setBusy(true);
    try {
      const body = counting
        ? { requestKey: requestKey.current, designId: v.designId, kind: v.kind, count: v.count, expectedMilli: shownMilli, reason: v.reason }
        : { requestKey: requestKey.current, designId: v.designId, kind: v.kind, qty: v.qty, reason: v.reason, unitIds: v.unitIds };
      if (place) body.placeId = place.id;
      const r = await post('/stock/adjustments', body);
      requestKey.current = newClientKey();
      const text = r?.place
        ? `Saved: ${label} in ${r.place} went from ${qty(r.placeBeforeMilli)} to ${qty(r.placeAfterMilli)}. Logged with the reason.`
        : r?.stockMilli != null && d
        ? `Saved: ${label} went from ${qty(r.stockMilli - r.deltaMilli)} to ${qty(r.stockMilli)} (${r.deltaMilli > 0 ? '+' : ''}${qty(r.deltaMilli)}). Logged with the reason.`
        : 'Correction saved and logged.';
      setOk({ text, at: Date.now() }); setV({ ...v, qty: '', count: '', reason: '', unitIds: [] }); onDone(); units.reload();
    } catch (e) {
      if (e.code === 'repeat_changed') requestKey.current = newClientKey();
      if (e.code === 'stock_moved') onDone(); // show the stock as it is now
      setErr(e);
    } finally { running.current = false; setBusy(false); }
  }
  return (
    <div className="panel">
      <PanelHead title="Correct stock" onHide={onHide} />
      <p className="hint">After counting, or for damaged goods. Sales and cancelled bills change stock by themselves.</p>
      <ErrorBox error={err} /><OkBox show={Boolean(ok)} id={ok?.at}>{ok?.text}</OkBox>
      <Field label="Product" id="ap"><ProductPicker id="ap" label="Product" products={products} value={v.productId}
        describe={(x) => ({ note: `${qty(x.stockMilli)} in stock` })}
        onPick={(id) => { if (id === v.productId) return; const np = products.find((x) => x.id === id); setV({ ...v, productId: id, designId: np?.designs.length === 1 ? np.designs[0].id : '', unitIds: [] }); }} /></Field>
      {p && p.designs.length > 1 && <Field label="Design" id="ad"><select id="ad" value={v.designId} onChange={(e) => setV({ ...v, designId: e.target.value })}>
        <option value="">Pick the design…</option>{p.designs.map((x) => <option key={x.id} value={x.id}>{x.design || 'Default'} · {qty(x.stockMilli)}</option>)}</select></Field>}
      {d && !multi && <p className="stock-now">In stock now: <b>{qty(d.stockMilli)}</b>{p.trackSerials ? '' : ` ${p.unit}`}</p>}
      <fieldset className="radios"><legend>Type</legend>
        <label><input type="radio" name="kind" checked={v.kind === 'correction'} onChange={() => setV({ ...v, kind: 'correction' })} /> Correction after a count</label>
        <label><input type="radio" name="kind" checked={v.kind === 'damaged'} onChange={() => setV({ ...v, kind: 'damaged' })} /> Damaged or returned to supplier</label>
      </fieldset>
      {multi && d && <PlacePick id="a-place" label={v.kind === 'damaged' ? 'Which warehouse were they in?' : 'Which warehouse did you count?'} places={places} value={v.placeId} onChange={(id) => setV({ ...v, placeId: id })} />}
      {d && multi && place && <p className="stock-now">In {place.name} now: <b>{qty(placeMilli)}</b> ({qty(d.stockMilli)} in all warehouses)</p>}
      {p?.trackSerials ? (
        <fieldset className="serials"><legend>Pieces to take off stock</legend>
          {(units.data?.units || []).filter((u) => u.variantId === v.designId).map((u) => (
            <label key={u.id}><input type="checkbox" checked={v.unitIds.includes(u.id)} onChange={(e) => setV({ ...v, unitIds: e.target.checked ? [...v.unitIds, u.id] : v.unitIds.filter((x) => x !== u.id) })} /> {u.serial}{u.placeName && places?.length > 1 ? ` · ${u.placeName}` : ''}</label>))}
        </fieldset>
      ) : counting ? (
        <Field label={place ? `How many are in ${place.name} now?` : 'How many are there now?'} id="aq" hint="The number you counted, like 12. The change is worked out for you.">
          <input id="aq" inputMode="decimal" value={v.count} onChange={(e) => setV({ ...v, count: e.target.value })} />
          {d && counted != null && shownMilli != null && (
            <div className={`small ${change ? '' : 'muted'}`} role="status">{change
              ? `${qty(shownMilli)} to ${qty(counted)} (${change > 0 ? '+' : ''}${qty(change)})`
              : `Already ${qty(counted)}${place ? ` in ${place.name}` : ' in stock'}: nothing to correct.`}</div>
          )}
          {belowSomewhere && change ? (
            <div className="card warn-box small" role="note">
              This changes your total stock from {qty(d.stockMilli)} to {qty(d.stockMilli + change)}. If the goods left from another warehouse, use Move stock instead.
              {' '}<a className="btn" href={`#warehouses?move=1&design=${encodeURIComponent(d.id)}`}>Move stock</a>
            </div>
          ) : null}
          {countText !== '' && counted == null && <div className="bad small">A number, like 12. Enter 0 if there are none.</div>}
        </Field>
      ) : (
        <Field label="How many to take off stock" id="aq"><input id="aq" inputMode="decimal" value={v.qty} onChange={(e) => setV({ ...v, qty: e.target.value })} /></Field>
      )}
      <Field label="Reason" id="ar"><input id="ar" value={v.reason} maxLength={200} onChange={(e) => setV({ ...v, reason: e.target.value })} placeholder="Recount found 3, motor burnt…" /></Field>
      <div className="actions"><button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save correction'}</button></div>
      <p className="hint">Logged with your name, the time and the reason.</p>
    </div>
  );
}
