import { useRef, useState } from 'react';
import { get, newClientKey, post } from '../api.js';
import { qty, useLoad } from '../ui.jsx';
import { parseQty } from '../../../shared/gst.js';

// "Goods came from": the owner's own record of which warehouse a saved bill's goods left. A card under the bill,
// never printed and never part of the bill. "Wrong warehouse?" moves the record; the bill doesn't change.

const lineName = (l) => `${l.productName}${l.design ? ` (${l.design})` : ''}`;
const what = (l) => `${qty(l.qtyMilli)} ${lineName(l)}${l.serials.length ? ` (${l.serials.join(', ')})` : ''}`;

export default function BillPlaces({ inv }) {
  const { data, error, reload } = useLoad(() => get(`/invoices/${inv.id}/places`), [inv.id, inv.status]);
  const [fixing, setFixing] = useState(false);
  const [said, setSaid] = useState('');
  if (error) return <section className="card place-card no-print small">Could not load where the goods came from. <button type="button" className="link-btn" onClick={reload}>Try again</button></section>;
  if (!data || !data.lines.length) return null;
  const firstOnly = data.places.length <= 1 && data.lines.every((l) => data.places.some((p) => p.id === l.placeId && p.isFirst));
  if (firstOnly && !data.returned) return null;
  const by = new Map();
  for (const l of data.lines) { if (!by.has(l.place)) by.set(l.place, []); by.get(l.place).push(l); }
  const canFix = !data.returned && data.lines.some((l) => l.fixTo.length);
  if (data.returned) {
    return (
      <section className="card place-card no-print small" aria-label="Goods went back to">
        <b>Goods went back to</b> · {[...by].map(([place, ls]) => `${place}: ${ls.map(what).join(', ')}`).join(' · ')}. Not there? <a href="#warehouses?move=1">Move stock</a>
      </section>
    );
  }
  return (
    <section className="card place-card no-print small" aria-label="Goods came from">
      <b>Goods came from</b> · {by.size === 1 ? `All from ${[...by.keys()][0]}` : [...by].map(([place, ls]) => `${place}: ${ls.map(what).join(', ')}`).join(' · ')}.
      {said && <span role="status"> {said}</span>}
      {canFix && !fixing && <> <button type="button" className="link-btn" onClick={() => { setSaid(''); setFixing(true); }}>Wrong warehouse?</button></>}
      <div className="muted">Only you see this. It isn't on the bill.</div>
      {fixing && <FixBox inv={inv} data={data} onDone={(m) => { setSaid(m); setFixing(false); reload(); }} onClose={() => setFixing(false)} />}
    </section>
  );
}

function FixBox({ inv, data, onDone, onClose }) {
  const counted = data.lines.filter((l) => !l.serials.length && !l.why?.startsWith('pieces'));
  const targets = [];
  for (const l of data.lines) for (const t of l.fixTo) if (!targets.some((x) => x.id === t.id)) targets.push(t);
  const fromMany = new Set(counted.map((l) => l.placeId)).size > 1;
  // One other warehouse: it is already picked. More, or counted goods from more than one: nothing is picked.
  const [to, setTo] = useState(() => (targets.length === 1 && !fromMany ? targets[0].id : ''));
  const toName = targets.find((t) => t.id === to)?.name || '';
  const rows = data.lines.filter((l) => !to || l.placeId !== to);
  const fixableTo = (l) => l.fixTo.find((t) => t.id === to);
  const [ticks, setTicks] = useState({});
  const [amounts, setAmounts] = useState({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const key = useRef(newClientKey());
  const k = (l) => `${l.designId}|${l.placeId}`;
  const ticked = (l) => (ticks[k(l)] ?? (Boolean(fixableTo(l)) && !fixableTo(l)?.movedMilli && !fromMany));
  const amount = (l) => amounts[k(l)] ?? qty(l.qtyMilli);
  const whyWords = (l) => {
    if (l.why === 'pieces') return `${l.serials.join(', ')} ${l.serials.length === 1 ? 'leaves' : 'leave'} the warehouse ${l.serials.length === 1 ? 'it is' : 'they are'} in. To change that, use Move stock.`;
    if (l.why === 'counted_since') return `${lineName(l)} was counted in ${l.place} after this bill, so that number is already right.${toName ? ` If ${toName} looks wrong, count ${toName}.` : ''}`;
    if (l.why === 'closed_since') return `${l.place} was closed after this bill, so nothing is left to put right.`;
    if (to && !fixableTo(l)) return `${toName} was added or counted after this bill, so it can't be put right here. Use Move stock.`;
    if (l.why === 'added_since') return 'The other warehouses were added or counted after this bill, so it can\'t be put right here. Use Move stock.';
    return '';
  };
  const go = async () => {
    setErr('');
    const lines = rows.filter((l) => fixableTo(l) && ticked(l));
    if (!to) { setErr('Pick where they really left from.'); return; }
    if (!lines.length) { setErr('Tick what to put right.'); return; }
    for (const l of lines) {
      const n = parseQty(String(amount(l)));
      if (!n) { setErr('Type how many, like 2.'); return; }
      if (n > l.qtyMilli) { setErr(`This bill has only ${qty(l.qtyMilli)} from ${l.place}.`); return; }
    }
    setBusy(true);
    try {
      await post(`/invoices/${inv.id}/places`, { requestKey: key.current, toPlaceId: to, lines: lines.map((l) => ({ designId: l.designId, fromPlaceId: l.placeId, qty: String(amount(l)) })) });
      onDone(`Now recorded as from ${toName}.`);
    } catch (e) {
      // No answer (or the server failed): the same key goes again, so a fix that did arrive is never recorded twice.
      if (e.status && e.status < 500 && ![408, 429].includes(e.status)) key.current = newClientKey();
      setErr(e.code === 'changed' ? 'This bill changed a moment ago. Look again.' : e.message);
    } finally { setBusy(false); }
  };
  return (
    <div className="part" role="group" aria-label="Where did they really leave from?">
      <h3>Where did they really leave from?</h3>
      <div className="wh-tabs" role="group" aria-label="Where did they really leave from?">
        {targets.map((t) => <button key={t.id} type="button" aria-pressed={to === t.id} onClick={() => { setTo(t.id); setTicks({}); }}>{to === t.id ? '✓ ' : ''}{t.name}</button>)}
      </div>
      {to && rows.map((l) => {
        const f = fixableTo(l);
        const moved = f?.movedMilli || 0;
        return (
          <div key={k(l)} className="row-line">
            {f ? (
              <label className="fix-line"><input type="checkbox" checked={ticked(l)} onChange={(e) => setTicks({ ...ticks, [k(l)]: e.target.checked })} /> {lineName(l)}{' '}
                <input aria-label={`How many ${lineName(l)} left from ${toName}`} inputMode="decimal" size={4} value={amount(l)} onChange={(e) => setAmounts({ ...amounts, [k(l)]: e.target.value })} /> of {qty(l.qtyMilli)} from {l.place}</label>
            ) : <span>{lineName(l)} · {qty(l.qtyMilli)} from {l.place}</span>}
            {moved > 0 && <div className="small warn">{qty(moved)} {lineName(l)} were moved from {toName} to {l.place} after this bill. If that was to put this sale right, leave it.</div>}
            {!f && <div className="small muted">{whyWords(l)}</div>}
          </div>
        );
      })}
      {err && <p className="bad small" role="alert">{err}</p>}
      <p className="small">The bill doesn't change.</p>
      <div className="actions">
        <button type="button" className="btn primary" disabled={busy} onClick={go}>{busy ? 'Saving…' : 'Put it right'}</button>
        <button type="button" className="btn" onClick={onClose}>Leave it</button>
      </div>
    </div>
  );
}
