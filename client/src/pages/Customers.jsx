import { useRef, useState } from 'react';
import { get, newClientKey, patch, post } from '../api.js';
import { ErrorBox, Field, PanelHead, Segmented, useForm, useLoad } from '../ui.jsx';
import { HINTS } from '../../../shared/validate.js';
import { CUSTOMER_CHECKS, onGstin } from '../idFields.js';
import { clearLeaveGuard, okToLeave, useLeaveGuard } from '../dialog.jsx';
import { STATE_CODES } from '../../../shared/gst.js';

export default function Customers({ ctx }) {
  const hasGstin = Boolean(ctx.me.shop?.gstin);
  const [book, setBook] = useState(hasGstin ? 'gst' : 'ng');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null);
  const [round, setRound] = useState(0); // a new, empty form after each save
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(null);
  const pick = async (x) => { if (editing && !(await okToLeave())) return; setNotice(''); setConflict(null); setEditing(x); }; // null: adding; a customer: editing
  const { data, error, reload } = useLoad(() => get(`/customers?book=${book}&q=${encodeURIComponent(q)}`), [book, q]);
  const [more, setMore] = useState({ for: '', pages: [] }); // later pages, for the list they were loaded for
  const listKey = `${book}|${q}|${data?.next ?? ''}`;
  const pages = more.for === listKey ? more.pages : [];
  const all = [...(data?.customers || []), ...pages.flatMap((p) => p.customers)];
  const next = pages.length ? pages[pages.length - 1].next : data?.next;
  const loadMore = async () => setMore({ for: listKey, pages: [...pages, await get(`/customers?book=${book}&q=${encodeURIComponent(q)}&after=${encodeURIComponent(next)}`)] });
  return (
    <div className="page">
      <div className="head">
        <div><h1>Customers</h1><div className="muted">{hasGstin ? 'Kept in two lists: customers with a GSTIN and customers without GSTIN.' : 'The shop has no GSTIN, so every bill is to a customer without GSTIN.'}</div></div>
        <div className="actions"><button type="button" className="btn primary" onClick={() => pick('new')}>Add {book === 'gst' ? 'customer with GSTIN' : 'customer without GSTIN'}</button></div>
      </div>
      {notice && <div className="ok" role="status">{notice}</div>}
      {(hasGstin || (data?.counts?.gst ?? 0) > 0) && <Segmented label="Book" value={book} onChange={async (b) => { if (await okToLeave()) { setBook(b); setEditing(null); setNotice(''); setConflict(null); } }}
        options={[['gst', `With GSTIN · ${data?.counts?.gst ?? 0}`, 'gst-text'], ['ng', `Without GSTIN · ${data?.counts?.ng ?? 0}`, 'ng-text']]} />}
      <div className="row">
        <section className="grow2">
          <div className="card"><Field label="Search" id="cq"><input id="cq" placeholder={book === 'gst' ? 'Name, GSTIN or phone' : 'Name or phone'} value={q} onChange={(e) => setQ(e.target.value)} /></Field></div>
          <ErrorBox error={error} />
          <div className="card scroll-x">
            <table>
              <thead><tr><th>Name</th><th>{book === 'gst' ? 'GSTIN' : 'Phone'}</th><th>City</th><th>State</th><th /></tr></thead>
              <tbody>{all.map((c) => (
                <tr key={c.id}><td><b>{c.name}</b></td><td>{book === 'gst' ? c.gstin : c.phone}</td><td>{c.city}</td><td>{STATE_CODES[c.stateCode]}</td>
                  <td><button type="button" className="link-btn" onClick={() => pick(c)}>Edit</button></td></tr>))}</tbody>
            </table>
            {next && <button type="button" className="btn" onClick={loadMore}>Show more customers</button>}
            {data && !data.customers.length && (q ? <p className="muted">No customer matches "{q}".</p>
              : <div className="empty"><p className="muted">No customers in this list yet. You can also add one while making a bill.</p><button type="button" className="btn primary" onClick={() => pick('new')}>Add a customer</button></div>)}
          </div>
        </section>
        {editing && <CustomerForm key={`${book}-${editing === 'new' ? `new${round}` : `${editing.id}-${editing.version}`}`} conflict={conflict}
          onConflict={(cur, e) => { clearLeaveGuard(); setConflict(e); setEditing(cur); reload(); }} book={book} customer={editing === 'new' ? null : editing} shopState={ctx.me.shop.stateCode}
          onSaved={(n) => { clearLeaveGuard(); setConflict(null); setNotice(`${n} saved.`); setEditing(null); setRound((r) => r + 1); reload(); }} onHide={async () => { if (await okToLeave()) { setConflict(null); setEditing(null); } }} />}
      </div>
    </div>
  );
}

function CustomerForm({ book, customer, shopState, onSaved, onHide, conflict, onConflict }) {
  const f = useForm(customer ? { ...customer, gstin: customer.gstin || '' } : { name: '', gstin: '', stateCode: shopState, address: '', city: '', phone: '' }, CUSTOMER_CHECKS, { onConflict });
  useLeaveGuard(f.dirty, customer ? `Changes to ${customer.name} are not saved yet.` : 'The new customer is not saved yet.');
  const requestKey = useRef(newClientKey()); // a new customer sent twice is added once
  const save = (e) => {
    e.preventDefault();
    f.submit(async (v) => {
      if (customer) await patch(`/customers/${customer.id}`, { ...v, version: customer.version });
      else {
        try { await post('/customers', { ...v, book, requestKey: requestKey.current }); } catch (e) { if (e.code === 'repeat_changed') requestKey.current = newClientKey(); throw e; }
      }
      onSaved(v.name);
    });
  };
  return (
    <form className="card grow1" onSubmit={save} noValidate>
      <PanelHead title={customer ? `Edit ${customer.name}` : `Add ${book === 'gst' ? 'customer with GSTIN' : 'customer without GSTIN'}`} onHide={onHide} />
      <ErrorBox error={f.error || conflict} />
      <Field label="Name" id="c-name" error={f.errors.name}><input id="c-name" value={f.values.name} onChange={f.set('name')} onBlur={f.blur('name')} /></Field>
      {book === 'gst'
        ? <Field label="GSTIN" id="c-gstin" error={f.errors.gstin} hint={`15 characters, like ${HINTS.gstin.split('like ')[1].split('.')[0]}. The state is taken from its first two digits.`}><input id="c-gstin" autoCapitalize="characters" spellCheck={false} maxLength={20} value={f.values.gstin} onChange={onGstin(f, { pan: false })} onBlur={f.blur('gstin')} /></Field>
        : <Field label="State" id="c-state" error={f.errors.stateCode}><select id="c-state" value={f.values.stateCode} onChange={f.set('stateCode')}>{Object.entries(STATE_CODES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></Field>}
      <Field label="Phone" id="c-phone" error={f.errors.phone} hint={HINTS.phone}><input id="c-phone" type="tel" inputMode="tel" value={f.values.phone} onChange={f.set('phone')} onBlur={f.blur('phone')} /></Field>
      <Field label="Address" id="c-addr" error={f.errors.address}><textarea id="c-addr" rows={2} value={f.values.address} onChange={f.set('address')} /></Field>
      <Field label="City" id="c-city" error={f.errors.city}><input id="c-city" value={f.values.city} onChange={f.set('city')} /></Field>
      <div className="actions"><button className="btn primary" disabled={f.busy}>{f.busy ? 'Saving…' : 'Save customer'}</button><button type="button" className="btn" onClick={onHide}>Cancel</button></div>
    </form>
  );
}
