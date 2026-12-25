import { useState } from 'react';
import { get, post, put } from '../api.js';
import { go } from '../App.jsx';
import { ErrorBox, Field, useForm, useLoad, when } from '../ui.jsx';
import { STATE_CODES } from '../../../shared/gst.js';

export default function AdminShops({ arg }) {
  const { data, error, reload } = useLoad(() => get('/admin/shops'), [], { pollMs: 30000 });
  const shops = data?.shops || [];
  const open = shops.find((s) => s.code === arg);
  return (
    <div className="page">
      <div className="head"><h1>Shops</h1><a className="btn primary" href="#shops/new">+ Add shop</a></div>
      <ErrorBox error={error} />
      <div className="row">
        <section className="card grow2 scroll-x">
          <table>
            <thead><tr><th>Shop</th><th>Shop ID</th><th>GSTIN</th><th>People</th><th>Database</th><th /></tr></thead>
            <tbody>{shops.map((s) => (
              <tr key={s.code} className={s.active ? '' : 'struck'}>
                <td><b>{s.name}</b><div className="small muted">{s.city}</div></td><td>{s.code}</td><td>{s.gstin}</td><td>{s.userCount}</td>
                <td><span className={`tag ${s.database.status === 'ready' ? 'tag-ok' : s.database.status === 'error' ? 'tag-bad' : 'tag-off'}`}>{s.database.status === 'ready' ? 'Working' : s.database.status === 'error' ? 'Problem' : 'Not opened yet'}</span>
                  {s.database.error && <div className="small bad">{s.database.error}</div>}</td>
                <td><a href={`#shops/${s.code}`}>Manage</a></td>
              </tr>))}</tbody>
          </table>
          {data && !shops.length && <p className="muted">No shops yet. Add the first with + Add shop.</p>}
        </section>
        {arg === 'new' && <NewShop onDone={(code) => { reload(); go(`shops/${code}`); }} />}
        {open && <ManageShop key={`${open.code}-${open.version}`} shop={open} onChange={reload} />}
      </div>
    </div>
  );
}

const DB_HELP = 'In Turso: create a database for this shop, then copy its URL (libsql://…turso.io) and create a token for it. The token is stored encrypted and never shown again.';

function NewShop({ onDone }) {
  const f = useForm({ name: '', gstin: '', stateCode: '23', pan: '', address: '', city: '', phone: '', ownerName: '', ownerUsername: '', ownerPassword: '', dbUrl: '', dbToken: '' });
  const v = f.values;
  const save = (e) => {
    e.preventDefault();
    f.submit(async () => {
      const s = await post('/admin/shops', {
        shop: { name: v.name, gstin: v.gstin, stateCode: v.stateCode, pan: v.pan, address: v.address, city: v.city, phone: v.phone },
        owner: { name: v.ownerName, username: v.ownerUsername, password: v.ownerPassword },
        database: { url: v.dbUrl.trim(), token: v.dbToken.trim() },
      });
      onDone(s.code);
    });
  };
  const e = f.errors;
  return (
    <form className="card grow1" onSubmit={save} noValidate>
      <h2>Add a shop</h2>
      <ErrorBox error={f.error} />
      <h3>Shop</h3>
      <Field label="Shop name" id="n-name" error={e.name}><input id="n-name" value={v.name} onChange={f.set('name')} /></Field>
      <div className="grid2">
        <Field label="GSTIN" id="n-gstin" error={e.gstin} hint="Leave empty if the shop has no GST registration."><input id="n-gstin" value={v.gstin} onChange={(x) => f.set('gstin')(x.target.value.toUpperCase())} /></Field>
        <Field label="State" id="n-state" error={e.stateCode}><select id="n-state" value={v.stateCode} onChange={f.set('stateCode')}>{Object.entries(STATE_CODES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></Field>
        <Field label="PAN" id="n-pan" error={e.pan}><input id="n-pan" value={v.pan} onChange={(x) => f.set('pan')(x.target.value.toUpperCase())} /></Field>
        <Field label="Phone" id="n-phone" error={e.phone}><input id="n-phone" value={v.phone} onChange={f.set('phone')} /></Field>
      </div>
      <Field label="Address" id="n-addr" error={e.address}><textarea id="n-addr" rows={2} value={v.address} onChange={f.set('address')} /></Field>
      <Field label="City" id="n-city" error={e.city}><input id="n-city" value={v.city} onChange={f.set('city')} /></Field>
      <h3>Owner login</h3>
      <div className="grid2">
        <Field label="Owner's name" id="n-oname" error={e.ownerName}><input id="n-oname" value={v.ownerName} onChange={f.set('ownerName')} /></Field>
        <Field label="Username" id="n-ouser" error={e.ownerUsername}><input id="n-ouser" autoCapitalize="none" value={v.ownerUsername} onChange={f.set('ownerUsername')} /></Field>
      </div>
      <Field label="Temporary password" id="n-opw" error={e.ownerPassword} hint="The owner picks their own at first login."><input id="n-opw" type="password" autoComplete="new-password" value={v.ownerPassword} onChange={f.set('ownerPassword')} /></Field>
      <h3>The shop's own database</h3>
      <p className="hint">{DB_HELP}</p>
      <Field label="Database URL" id="n-url" error={e.dbUrl}><input id="n-url" autoCapitalize="none" placeholder="libsql://shop-name-owner.turso.io" value={v.dbUrl} onChange={f.set('dbUrl')} /></Field>
      <Field label="Database token" id="n-tok" error={e.dbToken}><input id="n-tok" type="password" autoComplete="off" value={v.dbToken} onChange={f.set('dbToken')} /></Field>
      <button className="btn primary" disabled={f.busy}>{f.busy ? 'Checking the database…' : 'Add shop'}</button>
    </form>
  );
}

function ManageShop({ shop, onChange }) {
  const f = useForm({ name: shop.name, gstin: shop.gstin || '', stateCode: shop.stateCode, pan: shop.pan, address: shop.address, city: shop.city, phone: shop.phone });
  const db = useForm({ url: shop.database.url, token: '' });
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState(null);
  const [ownerPw, setOwnerPw] = useState('');
  const run = async (fn, done) => { setErr(null); setMsg(''); try { await fn(); setMsg(done); onChange(); } catch (e) { setErr(e); } };
  return (
    <section className="card grow1">
      <h2>{shop.name} <span className="muted small">{shop.code}</span></h2>
      <ErrorBox error={err} />{msg && <div className="ok" role="status">{msg}</div>}
      <form onSubmit={(e) => { e.preventDefault(); f.submit(async (v) => { await put(`/admin/shops/${shop.code}`, { ...v, version: shop.version }); setMsg('Saved.'); onChange(); }); }} noValidate>
        <ErrorBox error={f.error} />
        <Field label="Shop name" id="m-name" error={f.errors.name}><input id="m-name" value={f.values.name} onChange={f.set('name')} /></Field>
        <div className="grid2">
          <Field label="GSTIN" id="m-gstin" error={f.errors.gstin}><input id="m-gstin" value={f.values.gstin} onChange={(x) => f.set('gstin')(x.target.value.toUpperCase())} /></Field>
          <Field label="State" id="m-state" error={f.errors.stateCode}><select id="m-state" value={f.values.stateCode} onChange={f.set('stateCode')}>{Object.entries(STATE_CODES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></Field>
          <Field label="PAN" id="m-pan" error={f.errors.pan}><input id="m-pan" value={f.values.pan} onChange={(x) => f.set('pan')(x.target.value.toUpperCase())} /></Field>
          <Field label="Phone" id="m-phone" error={f.errors.phone}><input id="m-phone" value={f.values.phone} onChange={f.set('phone')} /></Field>
        </div>
        <Field label="Address" id="m-addr"><textarea id="m-addr" rows={2} value={f.values.address} onChange={f.set('address')} /></Field>
        <Field label="City" id="m-city"><input id="m-city" value={f.values.city} onChange={f.set('city')} /></Field>
        <button className="btn primary" disabled={f.busy}>Save details</button>
      </form>
      <h3>Database</h3>
      <p className="small">Status: <b>{shop.database.status}</b>{shop.database.checkedAt ? `, checked ${when(shop.database.checkedAt)}` : ''}{shop.database.error ? `. ${shop.database.error}` : ''}</p>
      <form onSubmit={(e) => { e.preventDefault(); db.submit(async (v) => { await put(`/admin/shops/${shop.code}/database`, v); setMsg('Database saved and checked.'); onChange(); }); }} noValidate>
        <ErrorBox error={db.error} />
        <Field label="Database URL" id="d-url" error={db.errors.dbUrl}><input id="d-url" value={db.values.url} onChange={db.set('url')} /></Field>
        <Field label="New token" id="d-tok" error={db.errors.dbToken} hint="Paste a new token when the old one expired or was replaced."><input id="d-tok" type="password" autoComplete="off" value={db.values.token} onChange={db.set('token')} /></Field>
        <div className="actions"><button className="btn" disabled={db.busy}>Save database</button>
          <button type="button" className="btn" onClick={() => run(() => post(`/admin/shops/${shop.code}/database/retry`), 'Tried again.')}>Try again now</button></div>
      </form>
      <h3>Owner</h3>
      <div className="actions">
        <input aria-label="New temporary password for the owner" type="password" autoComplete="new-password" placeholder="New temporary password" value={ownerPw} onChange={(e) => setOwnerPw(e.target.value)} />
        <button type="button" className="btn" onClick={() => run(() => post(`/admin/shops/${shop.code}/owner-password`, { password: ownerPw }), 'Owner password reset. They choose a new one at login.')}>Reset owner password</button>
      </div>
      <h3>{shop.active ? 'Close the shop' : 'Reopen the shop'}</h3>
      <p className="hint">{shop.active ? 'Signs everyone of this shop out and stops their logins. Its data stays.' : 'Lets its people sign in again.'}</p>
      <button type="button" className={`btn ${shop.active ? 'danger' : ''}`} onClick={() => run(() => put(`/admin/shops/${shop.code}`, { version: shop.version, active: !shop.active }), shop.active ? 'Shop closed.' : 'Shop reopened.')}>{shop.active ? 'Close shop' : 'Reopen shop'}</button>
    </section>
  );
}
