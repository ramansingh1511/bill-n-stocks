// Dealers (credit): customers the shop supplies to other dealers, each with what they still owe and their last supply.
// A supply is a proper bill in the same number series (New supply opens New bill with that dealer).
import { useState } from 'react';
import { get, put } from '../api.js';
import { ErrorBox, Segmented, money, monthStart, todayIso, useLoad } from '../ui.jsx';
import { dayText } from './Credit.jsx';

export default function Dealers({ ctx }) {
  const [tab, setTab] = useState('dealers');
  const list = useLoad(() => get('/dealers'), []);
  const [q, setQ] = useState('');
  const [book, setBook] = useState('gst');
  const found = useLoad(async () => (q.trim() ? get(`/customers?book=${book}&q=${encodeURIComponent(q.trim())}`) : null), [q, book]);
  const [range, setRange] = useState({ from: monthStart(), to: todayIso() });
  const supplies = useLoad(async () => (tab === 'supplies' ? get(`/dealers/supplies?from=${range.from}&to=${range.to}`) : null), [tab, range.from, range.to]);
  const [err, setErr] = useState(null);
  const mark = async (c, on) => { try { setErr(null); await put(`/customers/${c.customerId || c.id}/dealer`, { on }); list.reload(); setQ(''); } catch (e) { setErr(e); } };
  const supply = (d) => {
    // A bill kept on this device comes first: New bill opens it, and the dealer waits until it is saved.
    try { window.sessionStorage.setItem('new-bill-dealer', JSON.stringify({ id: d.customerId, name: d.name, gstin: d.gstin, city: d.city, phone: d.phone, book: d.book, stateCode: d.stateCode, address: d.address })); } catch { /* not kept */ }
    window.location.hash = `#new?book=${d.book}&dealer=1`;
  };
  if (!ctx.isOwner && !ctx.me.credit?.staff) return <div className="page"><h1>Dealers</h1><p>Only the shop owner can see dealers in this shop.</p></div>;
  return (
    <div className="page">
      <div className="head"><h1>Dealers</h1><Segmented label="Dealers" value={tab} onChange={setTab} options={[['dealers', 'Dealers'], ['supplies', 'Supplies']]} /></div>
      <ErrorBox error={list.error || err || supplies.error} />
      {tab === 'dealers' && (
        <>
          <div className="card">
            {list.data && !list.data.dealers.length && <p className="muted">No dealers yet. Find a saved customer below to add one.</p>}
            {list.data?.dealers.length > 0 && (
              <table className="list"><thead><tr><th>Dealer</th><th>Last supply</th><th className="num">Still owed</th><th /></tr></thead>
                <tbody>{list.data.dealers.map((d) => <tr key={d.customerId}><td><b>{d.name}</b><div className="small muted">{[d.city, d.gstin].filter(Boolean).join(' · ')}</div></td>
                  <td>{d.lastSupply ? dayText(d.lastSupply) : '—'}</td><td className="num">{money(d.owedPaise)}</td>
                  <td className="actions-cell"><button type="button" className="btn small primary" onClick={() => supply(d)}>New supply</button> <button type="button" className="btn small" onClick={() => mark(d, false)}>Not a dealer</button></td></tr>)}</tbody></table>
            )}
          </div>
          <div className="card">
            <h2>Add a dealer</h2>
            <Segmented label="Customer list" value={book} onChange={setBook} options={[['gst', 'With GSTIN'], ['ng', 'Without GSTIN']]} />
            <input aria-label="Find a saved customer" placeholder="Find a saved customer" value={q} onChange={(e) => setQ(e.target.value)} />
            {found.data?.customers.slice(0, 8).map((c) => <div key={c.id} className="row-line"><span>{c.name}{c.city ? ` · ${c.city}` : ''}</span><button type="button" className="btn small" onClick={() => mark(c, true)}>Make a dealer</button></div>)}
          </div>
        </>
      )}
      {tab === 'supplies' && (
        <div className="card">
          <div className="row"><input type="date" aria-label="From" value={range.from} max={todayIso()} onChange={(e) => setRange({ ...range, from: e.target.value })} /><input type="date" aria-label="To" value={range.to} max={todayIso()} onChange={(e) => setRange({ ...range, to: e.target.value })} /></div>
          {supplies.data && !supplies.data.supplies.length && <p className="muted">No supplies in these days.</p>}
          {supplies.data?.supplies.length > 0 && (
            <table className="list"><thead><tr><th>Bill</th><th>Dealer</th><th className="num">Total</th><th className="num">Paid</th><th className="num">On credit</th></tr></thead>
              <tbody>{supplies.data.supplies.map((x) => <tr key={x.invoiceId}><td><a href={`#bill/${x.invoiceId}`}>{x.number}</a><div className="small muted">{dayText(x.day)}</div></td><td>{x.name}</td>
                <td className="num">{money(x.totalPaise)}</td><td className="num">{x.paidPaise == null ? 'Not recorded' : money(x.paidPaise)}</td><td className="num">{x.onCreditPaise == null ? '—' : money(x.onCreditPaise)}</td></tr>)}</tbody></table>
          )}
        </div>
      )}
    </div>
  );
}
