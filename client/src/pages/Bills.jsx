import { useState } from 'react';
import { get } from '../api.js';
import { BookTag, ErrorBox, Field, Segmented, StatusTag, money, monthStart, todayIso, useLoad } from '../ui.jsx';
import { checkDateRange, quickRanges } from '../../../shared/dates.js';
import { hashQuery } from '../App.jsx';

export default function Bills({ ctx }) {
  const hasGstin = Boolean(ctx.me.shop?.gstin);
  const [book, setBook] = useState(hasGstin ? 'gst' : 'ng');
  // A shop without a GSTIN bills only customers without GSTIN; its "with GSTIN" list shows only if it has old GST bills.
  const oldGst = useLoad(() => (hasGstin ? Promise.resolve(null) : get(`/invoices?book=gst&from=2017-07-01&to=${todayIso()}`)), []);
  const showGst = hasGstin || Boolean(oldGst.data?.invoices?.length);
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayIso());
  // 'wa': bills whose WhatsApp send didn't go or may not have, from any date (the dashboard links here).
  const [status, setStatus] = useState(() => (hashQuery().get('wa') === 'problem' ? 'wa' : ''));
  const [q, setQ] = useState('');
  const [pages, setPages] = useState([]);
  const today = todayIso();
  const waView = status === 'wa'; // both lists, any date
  const bad = waView ? null : checkDateRange(from, to, today); // a broken range shows its reason at the box, never an empty list
  const query = status === 'wa' ? `book=${book}&wa=problem&q=${encodeURIComponent(q)}` : `book=${book}&from=${from}&to=${to}&status=${status}&q=${encodeURIComponent(q)}`;
  const first = useLoad(() => (bad ? Promise.resolve(null) : get(`/invoices?${query}`)), [query, Boolean(bad)], { pollMs: bad ? 0 : 20000 });
  const pickFrom = (v) => { setPages([]); setFrom(v); if (v && to && v > to && v <= today) setTo(v); }; // To moves along, so it is never before From
  const csv = (kind, label) => (bad
    ? <button type="button" className="btn" disabled title="Fix the dates first">{label}</button>
    : <a className="btn" href={`api/exports/${kind}.csv?from=${from}&to=${to}`}>{label}</a>);
  const all = [...(first.data?.invoices || []), ...pages.flatMap((p) => p.invoices)];
  const next = pages.length ? pages[pages.length - 1].next : first.data?.next;
  const more = async () => setPages([...pages, await get(`/invoices?${query}&before=${next}`)]);
  const reset = (fn) => (v) => { setPages([]); fn(v?.target ? v.target.value : v); };
  return (
    <div className="page">
      <div className="head">
        <h1>Bills</h1>
        <div className="actions">
          {ctx.isOwner && (book === 'gst' ? csv('b2b', 'GSTR-1 B2B CSV') : <>{csv('b2cs', 'GSTR-1 B2CS CSV')}{csv('b2cl', 'GSTR-1 B2CL CSV')}</>)}
          {ctx.isOwner && csv(book === 'gst' ? 'hsn_b2b' : 'hsn_b2c', `HSN summary ${book === 'gst' ? 'B2B' : 'B2C'} CSV`)}
          <a className="btn primary" href={`#new?book=${hasGstin ? book : 'ng'}`}>New bill</a>
        </div>
      </div>
      {waView && <p className="hint">Bills whose WhatsApp send didn't go, or may not have, from both lists and any date. A bill leaves this list once it is sent, cancelled, or marked "Done, don't show again" on the bill.</p>}
      {showGst && !waView && <Segmented label="Book" value={book} onChange={reset(setBook)} options={[['gst', hasGstin ? 'Customers with GSTIN' : 'With GSTIN (old bills)', 'gst-text'], ['ng', 'Customers without GSTIN', 'ng-text']]} />}
      <div className="card grid4">
        <Field label="Search" id="q"><input id="q" placeholder="Bill no. or customer, in the dates below" value={q} onChange={reset(setQ)} /></Field>
 {!waView && <><Field label="From" id="from" error={bad?.field === 'from' ? bad.message : undefined}><input id="from" type="date" max={today} value={from} onChange={(e) => pickFrom(e.target.value)} /></Field>
        <Field label="To" id="to" error={bad?.field === 'to' ? bad.message : undefined}><input id="to" type="date" min={from || undefined} max={today} value={to} onChange={reset(setTo)} /></Field></>}
        <Field label="Status" id="st"><select id="st" value={status} onChange={reset(setStatus)}><option value="">All</option><option value="saved">Saved</option><option value="cancelled">Cancelled</option>{ctx.me.whatsapp?.connected !== false && <option value="wa">WhatsApp didn't go (any date)</option>}</select></Field>
      </div>
      {!waView && <div className="quick-dates" role="group" aria-label="Quick dates">
        {quickRanges(today).map(([label, f, t]) => (
          <button key={label} type="button" className={`btn small ${from === f && to === t ? 'primary' : ''}`} aria-pressed={from === f && to === t}
            onClick={() => { setPages([]); setFrom(f); setTo(t); }}>{label}</button>
        ))}
      </div>}
      <ErrorBox error={first.error} />
      <section className="card scroll-x">
        <table>
          <thead><tr><th>Bill no.</th><th>Date</th><th>Customer</th>{waView ? <th>List</th> : book === 'gst' && <th>GSTIN</th>}<th className="num">Taxable</th><th className="num">GST</th><th className="num">Total</th><th>Status</th><th /></tr></thead>
          <tbody>{all.map((i) => (
            <tr key={i.id}>
              <td><a href={`#bill/${i.id}`}>{i.number}</a></td><td>{i.date.split('-').reverse().join('/')}</td><td>{i.buyer.name}</td>
              {waView ? <td><BookTag book={i.book} /></td> : book === 'gst' && <td>{i.buyer.gstin}</td>}
              <td className="num">{money(i.taxablePaise)}</td><td className="num">{money(i.cgstPaise + i.sgstPaise + i.igstPaise)}{i.igstPaise ? ' IGST' : ''}</td>
              <td className="num">{money(i.totalPaise)}</td><td><StatusTag status={i.status} /></td>
              <td><a className="link-btn" href={`#bill/${i.id}`}>Open</a></td>
            </tr>))}</tbody>
        </table>
        {bad && <p className="bad">{bad.message}</p>}
        {waView && first.data && !all.length && <p className="muted">{q.trim() ? `No bill whose WhatsApp send didn't go matches "${q.trim()}".`
          : 'No bill has a WhatsApp send that didn\'t go. Every bill sent on WhatsApp went through, or was marked done.'}</p>}
        {!waView && !bad && first.data && !all.length && (q.trim()
          ? <div className="empty"><p className="muted">No bill matches "{q.trim()}" from {from.split('-').reverse().join('/')} to {to.split('-').reverse().join('/')}. The search looks only in these dates.</p>
            <button type="button" className="btn" onClick={() => { setPages([]); setFrom('2017-07-01'); setTo(today); }}>Search all dates</button></div>
          : <p className="muted">No bills in these dates.</p>)}
        {next && <button type="button" className="btn" onClick={more}>Show more bills</button>}
        <p className="hint">A cancelled bill keeps its number and its stock went back.</p>
      </section>
    </div>
  );
}
