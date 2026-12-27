import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, get, newClientKey, patch, post } from '../api.js';
import { go, hashQuery } from '../App.jsx';
import { ErrorBox, Field, OkBox, PanelHead, plural, qty, useLoad, when } from '../ui.jsx';
import { useConfirm, useLeaveGuard, okToLeave, clearLeaveGuard } from '../dialog.jsx';
import { PlacePick } from '../places.jsx';
import { parseQty } from '../../../shared/gst.js';

// Warehouses: the owner's own record of which room or godown goods are in. Never on a bill. Below zero almost always
// means a forgotten tap (goods left from another room and nobody said so), so wherever a minus shows, moving comes
// first and counting second.

const amountWords = (amounts) => (amounts.length ? amounts.map((a) => `${qty(a.qtyMilli)} ${a.unit}`).join(' and ') : 'Nothing recorded');
const designName = (d) => `${d.productName}${d.design ? ` (${d.design})` : ''}`;

export default function Warehouses({ ctx }) {
  const { data, error, reload } = useLoad(() => get('/places'), [], { pollMs: 30000 });
  const query = hashQuery();
  const [tab, setTab] = useState('all');
  const [q, setQ] = useState('');
  const [onlyBelow, setOnlyBelow] = useState(false);
  const [panel, setPanel] = useState(() => (query.get('move') ? { kind: 'move', from: query.get('from') || '', to: query.get('to') || '', design: query.get('design') || '', qty: query.get('qty') || '' } : null));
  const [openRow, setOpenRow] = useState('');
  const [flash, setFlash] = useState('');
  const [round, setRound] = useState(0); // raised after each save: the history is read again, and a panel opens afresh
  const aside = useRef(null);
  useEffect(() => { if (panel) aside.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }); }, [panel]);
  const confirm = useConfirm();
  const switchedOff = error?.code === 'warehouses_off';
  if (switchedOff) {
    return <div className="page"><h1>Warehouses</h1><p>Warehouses are switched off for this shop.</p><a className="btn" href="#stock">Open Stock</a></div>;
  }
  const places = data?.places || [];
  const open = places.filter((p) => p.state === 'open');
  const closed = places.filter((p) => p.state === 'closed');
  const designs = data?.designs || [];
  const show = async (next) => {
    if (panel && !(await okToLeave())) return;
    clearLeaveGuard();
    setRound((r) => r + 1);
    setPanel(next ? { ...next, n: Date.now() } : null); // each press opens the form afresh, even the same one
  };
  const saved = (m) => { setFlash(m); setRound((r) => r + 1); reload(); };
  const below = designs.filter((d) => d.places.some((x) => x.stockMilli < 0));
  const current = open.find((p) => p.id === tab);
  return (
    <div className="page">
      <div className="head">
        <div><h1>Warehouses</h1><div className="muted">Only you see this. It isn't on any bill.</div></div>
        <div className="actions">
          {open.length > 1 && <button type="button" className="btn primary" onClick={() => show({ kind: 'move', from: current?.id || '' })}>Move stock</button>}
          <button type="button" className="btn" onClick={() => show({ kind: 'add' })}>Add warehouse</button>
        </div>
      </div>
      <ErrorBox error={error} />
      <OkBox show={Boolean(flash)}>{flash}</OkBox>
      {data && open.length === 1 && (
        <section className="card"><p><b>All your stock is in {open[0].name}.</b> Add your second warehouse, then move stock into it.</p>
          <button type="button" className="btn primary" onClick={() => show({ kind: 'add' })}>Add warehouse</button></section>
      )}
      {below.length > 0 && (
        <p className="bad" role="status">{below.length === 1 ? '1 design is' : `${below.length} designs are`} below zero.{' '}
          <button type="button" className="link-btn" onClick={() => { setOnlyBelow((x) => !x); setTab('all'); }}>{onlyBelow ? 'Show all' : 'Show them'}</button></p>
      )}
      <div className="row">
        <section className="card grow2">
          <div className="wh-tabs" role="group" aria-label="Warehouse">
            <button type="button" aria-pressed={tab === 'all'} onClick={() => setTab('all')}>All</button>
            {open.map((p) => <button key={p.id} type="button" aria-pressed={tab === p.id} onClick={() => setTab(p.id)}>{p.name}{p.isUsual ? ' · Usual' : ''}</button>)}
          </div>
          <input aria-label="Search products" placeholder="Search products" value={q} onChange={(e) => setQ(e.target.value)} />
          {current && <PlaceHead place={current} onEdit={() => show({ kind: 'edit', id: current.id })} />}
          {data && <Stocks designs={designs} open={open} tab={tab} q={q} onlyBelow={onlyBelow} openRow={openRow} setOpenRow={setOpenRow}
            onMove={(m) => show({ kind: 'move', ...m })} />}
          {data && <History key={`${tab}-${round}`} placeId={tab} q={q} />}
          {closed.length > 0 && (
            <details className="part"><summary>Closed warehouses ({closed.length})</summary>
              {closed.map((p) => (
                <div key={p.id} className="row-line"><b>{p.name}</b>{' '}
                  <button type="button" className="btn small" onClick={async () => {
                    try { await patch(`/places/${p.id}`, { state: 'open' }); saved(`${p.name} is open again. It starts empty.`); } catch (e) { setFlash(e.message); }
                  }}>Open again</button></div>))}
            </details>
          )}
        </section>
        {panel && data && (
          <aside className="card grow1" ref={aside}>
            {panel.kind === 'move' && <MoveStock key={JSON.stringify(panel)} start={panel} open={open} designs={designs} onDone={saved} onHide={() => show(null)} />}
            {(panel.kind === 'add' || panel.kind === 'edit') && (
              <EditPlace key={panel.id || 'new'} place={places.find((p) => p.id === panel.id)} open={open} confirm={confirm}
                onOpenClosed={async (id) => { await patch(`/places/${id}`, { state: 'open' }); saved('Opened again. It starts empty.'); setPanel(null); }}
                onDone={(m) => { saved(m); setPanel(null); }} onHide={() => show(null)} />
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

function PlaceHead({ place, onEdit }) {
  return (
    <div className="part">
      <h2>{place.name}{place.isUsual && <span className="tag tag-ok"> Usual</span>}</h2>
      {place.address && <p className="small muted">{place.address}</p>}
      <p className="small">{amountWords(place.amounts)}</p>
      <button type="button" className="btn small" onClick={onEdit}>Edit {place.name}</button>
    </div>
  );
}

/** Products by warehouse; a tap opens a product's designs. A minus asks first whether goods left from another room. */
function Stocks({ designs, open, tab, q, onlyBelow, openRow, setOpenRow, onMove }) {
  const k = q.trim().toLowerCase();
  const byProduct = new Map();
  for (const d of designs) {
    if (k && !d.productName.toLowerCase().includes(k) && !d.design.toLowerCase().includes(k)) continue;
    if (onlyBelow && !d.places.some((x) => x.stockMilli < 0)) continue;
    if (!byProduct.has(d.productId)) byProduct.set(d.productId, { id: d.productId, name: d.productName, unit: d.unit, designs: [] });
    byProduct.get(d.productId).designs.push(d);
  }
  const products = [...byProduct.values()].sort((a, b) => a.name.localeCompare(b.name));
  const cols = tab === 'all' ? open : open.filter((p) => p.id === tab);
  const sum = (p, placeId) => p.designs.reduce((a, d) => a + (d.places.find((x) => x.placeId === placeId)?.stockMilli || 0), 0);
  const minusText = (p, placeId) => {
    const m = p.designs.filter((d) => (d.places.find((x) => x.placeId === placeId)?.stockMilli || 0) < 0)
      .map((d) => `${p.designs.length > 1 || d.design ? `${d.design || 'Default'}: ` : ''}${qty(-d.places.find((x) => x.placeId === placeId).stockMilli)} below zero`);
    return m.length ? ` (${m.join(', ')})` : '';
  };
  const shown = products.filter((p) => cols.some((c) => sum(p, c.id) !== 0 || minusText(p, c.id)));
  if (!shown.length) return <p className="muted">{k ? `No product matches "${q}".` : tab === 'all' ? 'No stock recorded yet.' : 'Nothing in this warehouse yet.'}</p>;
  const lines = cols.length >= 4 || tab !== 'all';
  return (
    <div className="wh-cards">
      {shown.map((p) => {
        const opened = openRow === p.id;
        return (
          <div key={p.id} className="wh-card">
            <button type="button" className="link-btn" aria-expanded={opened} onClick={() => setOpenRow(opened ? '' : p.id)}><b>{p.name}</b></button>
            <div className="small">
              {lines
                ? cols.filter((c) => sum(p, c.id) !== 0 || minusText(p, c.id)).map((c, i) => <span key={c.id}>{i ? ' · ' : ''}{tab === 'all' ? `${c.name} ` : ''}<span className={minusText(p, c.id) ? 'bad' : ''}>{qty(sum(p, c.id))}{minusText(p, c.id)}</span></span>)
                : (
                  <table className="wh-table"><thead><tr>{cols.map((c) => <th key={c.id} className="num">{c.name}</th>)}<th className="num">In all</th></tr></thead>
                    <tbody><tr>{cols.map((c) => <td key={c.id} className={`num ${minusText(p, c.id) ? 'bad' : ''}`}>{qty(sum(p, c.id))}{minusText(p, c.id)}</td>)}
                      <td className="num">{qty(p.designs.reduce((a, d) => a + d.stockMilli, 0))} {p.unit}</td></tr></tbody></table>
                )}
              {lines && tab === 'all' && <span className="muted"> · {qty(p.designs.reduce((a, d) => a + d.stockMilli, 0))} {p.unit} in all</span>}
            </div>
            {opened && p.designs.map((d) => <DesignRow key={d.designId} d={d} open={open} cols={cols} onMove={onMove} />)}
          </div>
        );
      })}
    </div>
  );
}

function DesignRow({ d, open, cols, onMove }) {
  const name = (id) => open.find((p) => p.id === id)?.name || '';
  const minus = d.places.filter((x) => x.stockMilli < 0 && cols.some((c) => c.id === x.placeId));
  return (
    <div className="part small">
      <b>{d.design || 'Default'}</b>: {d.places.filter((x) => x.stockMilli).map((x) => `${name(x.placeId)} ${qty(x.stockMilli)}`).join(' · ') || 'nothing recorded'}
      {minus.map((m) => {
        // The warehouse with the most of this design: did they leave from there?
        const best = d.places.filter((x) => x.placeId !== m.placeId && x.stockMilli > 0).sort((a, b) => b.stockMilli - a.stockMilli)[0];
        const short = -m.stockMilli;
        const take = best ? Math.min(short, best.stockMilli) : 0;
        const product = d.productId;
        return (
          <div key={m.placeId} className="place-note" role="note">
            <span className="bad">{name(m.placeId)}: {qty(m.stockMilli)}, below zero.</span>{' '}
            {best ? (take < short
              ? `${name(m.placeId)}: ${qty(short)} below zero. ${name(best.placeId)} has ${qty(best.stockMilli)}. Did they leave from ${name(best.placeId)}?`
              : `Did ${qty(take)} leave from ${name(best.placeId)}?`) : ''}
            <div className="actions">
              {best && !d.trackSerials && <button type="button" className="btn" onClick={() => onMove({ from: best.placeId, to: m.placeId, design: d.designId, qty: String(take / 1000) })}>Move {qty(take)} from {name(best.placeId)}</button>}
              <a className="btn" href={`#stock?do=fix&product=${encodeURIComponent(product)}&design=${encodeURIComponent(d.designId)}&place=${encodeURIComponent(m.placeId)}`}>Count</a>
            </div>
          </div>
        );
      })}
    </div>
  );
}

const KIND = {
  sale: (e) => (e.invoiceNumber ? <>Bill <a href={`#bill/${e.invoiceId}`}>{e.invoiceNumber}</a></> : 'Bill'),
  sale_cancelled: (e) => <>Bill <a href={`#bill/${e.invoiceId}`}>{e.invoiceNumber}</a> cancelled</>,
  sale_fixed: (e) => <>Put right on bill <a href={`#bill/${e.invoiceId}`}>{e.invoiceNumber}</a></>,
  purchase: (e) => (e.supplier || e.billNo ? `${e.supplier || 'Supplier'}${e.billNo ? `, bill ${e.billNo}` : ''}` : 'Stock received'),
  correction: () => 'Counted',
  damaged: () => 'Damaged',
  moved: (e) => (e.qtyMilli < 0 ? `Moved to ${e.otherPlace || 'another warehouse'}` : `Moved from ${e.otherPlace || 'another warehouse'}`),
  closed: (e) => (e.qtyMilli > 0 ? `${e.otherPlace || 'A warehouse'} was closed` : `${e.placeName} was closed`),
  recounted: () => 'Serial numbers switched on or off',
};

/** What came in and went out, newest first, 50 at a time. Under All, each line names its warehouse. */
function History({ placeId, q }) {
  const [rows, setRows] = useState([]);
  const [next, setNext] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(true);
  const load = async (before = null) => {
    setLoading(true); setErr(null);
    try {
      const r = await get(`/places/${placeId}/log${before ? `?before=${before}` : ''}`);
      setRows((x) => (before ? [...x, ...r.entries] : r.entries)); setNext(r.next);
    } catch (e) { setErr(e); } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, [placeId]); // eslint-disable-line react-hooks/exhaustive-deps
  const k = q.trim().toLowerCase();
  const shown = rows.filter((e) => !k || e.productName.toLowerCase().includes(k) || (e.design || '').toLowerCase().includes(k) || (e.serial || '').toLowerCase().includes(k));
  return (
    <div className="part">
      <h3>What came in and went out</h3>
      {err && <p className="small bad">Could not load the history. <button type="button" className="link-btn" onClick={() => load()}>Try again</button></p>}
      {!loading && !err && !shown.length && <p className="muted small">Nothing yet.</p>}
      <ul className="plain small">
        {shown.map((e) => (
          <li key={e.id}>{when(e.at)} · {placeId === 'all' ? `${e.placeName} · ` : ''}<b>{e.qtyMilli > 0 ? '+' : '−'}{qty(Math.abs(e.qtyMilli))}</b> {e.productName}{e.design ? ` (${e.design})` : ''}{e.serial ? ` ${e.serial}` : ''}
            {' · '}{(KIND[e.kind] || (() => e.kind))(e)}{e.byName ? ` · ${e.byName}` : ''}</li>
        ))}
      </ul>
      {next && <button type="button" className="btn small" disabled={loading} onClick={() => load(next)}>{loading ? 'Loading…' : 'Show older'}</button>}
    </div>
  );
}

function EditPlace({ place, open, confirm, onDone, onHide, onOpenClosed }) {
  const [name, setName] = useState(place?.name || '');
  const [address, setAddress] = useState(place?.address || '');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  useLeaveGuard(name !== (place?.name || '') || address !== (place?.address || ''), 'The warehouse is not saved yet.');
  const save = async () => {
    setErr(null); setBusy(true);
    try {
      if (place) { await patch(`/places/${place.id}`, { name, address }); clearLeaveGuard(); onDone(`Saved ${name}.`); }
      else { await post('/places', { name, address }); clearLeaveGuard(); onDone(`Added ${name}. Move stock into it with Move stock.`); }
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const makeUsual = async () => { try { await patch(`/places/${place.id}`, { isUsual: true }); onDone(`Bills and deliveries start in ${place.name} now.`); } catch (e) { setErr(e); } };
  const close = async () => {
    const ok = await confirm({
      title: `Close ${place.name}?`,
      body: `${place.amounts.length ? `Its ${amountWords(place.amounts)} will show under ${open.find((p) => p.isFirst)?.name || 'Main shop'}.` : 'Nothing is recorded in it.'} Your total stays the same. This changes only the record, so carry the goods yourself.`,
      confirmLabel: `Close ${place.name}`, cancelLabel: 'Keep it open', danger: true,
    });
    if (!ok) return;
    try { await patch(`/places/${place.id}`, { state: 'closed' }); clearLeaveGuard(); onDone(`${place.name} is closed.`); } catch (e) { setErr(e); }
  };
  return (
    <div className="panel">
      <PanelHead title={place ? `Edit ${place.name}` : 'Add warehouse'} onHide={onHide} />
      <ErrorBox error={err} />
      {err?.extra?.closedPlaceId && <p><button type="button" className="btn" onClick={() => onOpenClosed(err.extra.closedPlaceId)}>Open again</button></p>}
      {!place && open.length >= 6 && <p className="bad">You can have 6 open warehouses. Close one first.</p>}
      <Field label="Name" id="wh-name" hint="Up to 24 letters, like Godown or Back room."><input id="wh-name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Address" id="wh-addr" hint="Optional. For your own record."><textarea id="wh-addr" rows={2} value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
      <p className="small muted">At another address than the shop? It must be on your GST registration. Ask your CA.</p>
      <div className="actions"><button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : place ? 'Save' : 'Add warehouse'}</button></div>
      {place && (
        <>
          <div className="part">
            <h3>Bills and deliveries start here</h3>
            {place.isUsual ? <p className="small">{place.name} is the usual warehouse.</p> : <button type="button" className="btn" onClick={makeUsual}>Make {place.name} the usual one</button>}
          </div>
          <div className="part danger-zone">
            <h3>Close</h3>
            {place.isFirst ? <p className="small">This is your first warehouse, so it can't be closed. You can change its name.</p>
              : place.isUsual ? <p className="small">Make another one the usual first.</p>
                : <button type="button" className="btn danger" onClick={close}>Close {place.name}…</button>}
          </div>
        </>
      )}
    </div>
  );
}

/** Move stock: From, To, then everything recorded in From with a box for each, so moving a whole room is one screen. */
function MoveStock({ start, open, designs, onDone, onHide }) {
  const [from, setFrom] = useState(open.some((p) => p.id === start.from) ? start.from : '');
  const [to, setTo] = useState(open.some((p) => p.id === start.to) ? start.to : '');
  const [typed, setTyped] = useState(() => (start.design && start.qty ? { [start.design]: start.qty } : {}));
  const [ticked, setTicked] = useState({}); // unitId → true
  const [pieces, setPieces] = useState({}); // designId → [{ id, serial }]
  const [note, setNote] = useState('');
  const [q, setQ] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const requestKey = useRef(newClientKey());
  const any = Object.values(typed).some((v) => String(v).trim()) || Object.values(ticked).some(Boolean);
  useLeaveGuard(any, 'The goods you typed are not moved yet.');
  const fromName = open.find((p) => p.id === from)?.name || '';
  const toName = open.find((p) => p.id === to)?.name || '';
  const here = useMemo(() => designs.filter((d) => {
    const n = d.places.find((x) => x.placeId === from)?.stockMilli || 0;
    return from && (n > 0 || typed[d.designId]);
  }), [designs, from]); // eslint-disable-line react-hooks/exhaustive-deps
  // Pieces in From, per serial product.
  useEffect(() => {
    if (!from) return;
    const ids = [...new Set(here.filter((d) => d.trackSerials).map((d) => d.productId))];
    Promise.all(ids.map((id) => get(`/products/${id}/units`).then((r) => r.units).catch(() => []))).then((lists) => {
      const m = {};
      for (const u of lists.flat()) if (u.placeId === from) (m[u.variantId] ||= []).push(u);
      setPieces(m);
    });
  }, [from, here]);
  const pickFrom = async (id) => {
    if (id === from) return;
    if (any && !(await confirm({ title: 'Change where the goods come from?', body: 'The goods you typed are not moved yet.', confirmLabel: 'Change it' }))) return;
    setFrom(id); setTyped({}); setTicked({}); if (id === to) setTo('');
  };
  const k = q.trim().toLowerCase();
  const list = here.filter((d) => !k || designName(d).toLowerCase().includes(k));
  const lines = [];
  for (const d of here) {
    if (d.trackSerials) { const ids = (pieces[d.designId] || []).filter((u) => ticked[u.id]).map((u) => u.id); if (ids.length) lines.push({ designId: d.designId, unitIds: ids, d }); }
    else if (String(typed[d.designId] || '').trim()) lines.push({ designId: d.designId, qty: String(typed[d.designId]).trim(), d });
  }
  const over = lines.filter((l) => l.qty && parseQty(l.qty) > (l.d.places.find((x) => x.placeId === from)?.stockMilli || 0));
  const words = lines.length === 1
    ? `${l1(lines[0])} ${lines[0].d.productName}` : `${plural(lines.length, 'product')}`;
  function l1(l) { return l.unitIds ? String(l.unitIds.length) : l.qty; }
  const save = async () => {
    setErr(null);
    if (!from || !to) { setErr({ message: 'Pick where the goods come from and where they go.' }); return; }
    if (!lines.length) { setErr({ message: 'Type how many to move.' }); return; }
    if (lines.some((l) => l.qty && !parseQty(l.qty))) { setErr({ message: 'Type a number, like 3.' }); return; }
    if (lines.length > 100) { setErr({ message: 'You can move 100 products at a time. Move these first, then the rest.' }); return; }
    if (lines.reduce((a, l) => a + (l.unitIds?.length || 0), 0) > 500) { setErr({ message: 'You can move 500 pieces at a time. Move these first, then the rest.' }); return; }
    setBusy(true);
    try {
      await post('/stock/moves', { requestKey: requestKey.current, fromPlaceId: from, toPlaceId: to, note, lines: lines.map(({ d, ...l }) => l) });
      requestKey.current = newClientKey();
      clearLeaveGuard();
      onDone(lines.length === 1 ? `Moved ${l1(lines[0])} ${designName(lines[0].d)} from ${fromName} to ${toName}.` : `Moved ${plural(lines.length, 'product')} from ${fromName} to ${toName}.`);
      setTyped({}); setTicked({});
    } catch (e) {
      if (e.code === 'repeat_changed') requestKey.current = newClientKey();
      if (e.code === 'unit_moved') {
        // That piece is no longer there: its tick is taken off, the rest kept.
        setTicked((x) => { const n = { ...x }; for (const id of e.extra.unitIds || []) delete n[id]; return n; });
        requestKey.current = newClientKey();
      }
      setErr(e instanceof ApiError ? e : { message: String(e.message) });
    } finally { setBusy(false); }
  };
  return (
    <div className="panel">
      <PanelHead title="Move stock" onHide={onHide} />
      <p className="hint">This changes only the record. Carry the goods yourself.</p>
      <ErrorBox error={err} />
      <PlacePick id="mv-from" label="From" places={open} value={from} onChange={pickFrom} />
      <PlacePick id="mv-to" label="To" places={open.filter((p) => p.id !== from)} value={to} onChange={setTo} />
      {from && (
        <>
          <input aria-label="Search what to move" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="wh-move-list">
            {!list.length && <p className="muted small">Nothing recorded in {fromName}{k ? ` matches "${q}"` : ' yet'}.</p>}
            {list.map((d) => {
              const n = d.places.find((x) => x.placeId === from)?.stockMilli || 0;
              if (d.trackSerials) {
                return (
                  <fieldset key={d.designId} className="serials"><legend>{designName(d)} · {qty(n)} in {fromName}</legend>
                    {(pieces[d.designId] || []).map((u) => (
                      <label key={u.id}><input type="checkbox" checked={Boolean(ticked[u.id])} onChange={(e) => setTicked({ ...ticked, [u.id]: e.target.checked })} /> {u.serial}</label>))}
                  </fieldset>
                );
              }
              return (
                <div key={d.designId} className="row-line">
                  <label htmlFor={`mv-${d.designId}`}>{designName(d)} <span className="muted">· {qty(n)} {d.unit} in {fromName}</span></label>
                  <input id={`mv-${d.designId}`} inputMode="decimal" aria-label={`How many ${designName(d)} to move`} value={typed[d.designId] || ''} onChange={(e) => setTyped({ ...typed, [d.designId]: e.target.value })} />
                </div>
              );
            })}
          </div>
          {over.map((l) => {
            const n = l.d.places.find((x) => x.placeId === from)?.stockMilli || 0;
            return <p key={l.designId} className="small warn">{fromName} shows {qty(n)} {designName(l.d)}, so it will show {qty(parseQty(l.qty) - n)} below zero.</p>;
          })}
          <Field label="Note (optional)" id="mv-note"><input id="mv-note" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </>
      )}
      <div className="actions">
        <button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? 'Moving…' : lines.length && from && to ? `Move ${words} from ${fromName} to ${toName}` : 'Move stock'}</button>
      </div>
    </div>
  );
}

export { go };
