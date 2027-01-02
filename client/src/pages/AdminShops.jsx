import { useCallback, useState } from 'react';
import { get, post, put } from '../api.js';
import { go } from '../App.jsx';
import { ErrorBox, Field, PanelHead, useForm, useLoad, when } from '../ui.jsx';
import { HINTS, checkPassword } from '../../../shared/validate.js';
import { SHOP_CHECKS, onGstin } from '../idFields.js';
import { useConfirm, useLeaveGuard, clearLeaveGuard } from '../dialog.jsx';
import { STATE_CODES } from '../../../shared/gst.js';

export default function AdminShops({ arg }) {
  const { data, error, reload } = useLoad(() => get('/admin/shops'), [], { pollMs: 30000 });
  const shops = data?.shops || [];
  const open = shops.find((s) => s.code === arg);
  const hide = useCallback(() => go('shops'), []);
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(null);
  const [conflictRound, setConflictRound] = useState(0);
  return (
    <div className="page">
      <div className="head"><h1>Shops</h1><a className="btn primary" href="#shops/new">Add shop</a></div>
      <ErrorBox error={error} />
      {notice && <div className="ok" role="status">{notice} <button type="button" className="link-btn" onClick={() => setNotice('')}>Dismiss</button></div>}
      <div className="row">
        <section className="card grow2 scroll-x">
          <table>
            <thead><tr><th>Shop</th><th>Shop ID</th><th>GSTIN</th><th>People</th><th>Database</th><th /></tr></thead>
            <tbody>{shops.map((s) => (
              <tr key={s.code} className={s.active ? '' : 'struck'}>
                <td><b>{s.name}</b><div className="small muted">{s.city}</div></td><td>{s.code}</td><td>{s.gstin}</td><td>{s.userCount}</td>
                <td><span className={`tag ${s.database.status === 'ready' ? 'tag-ok' : s.database.status === 'error' ? 'tag-bad' : 'tag-off'}`}>{s.database.status === 'ready' ? 'Working' : s.database.status === 'error' ? 'Problem' : 'Not opened yet'}</span>
                  {s.database.error && <div className="small bad">{s.database.error}</div>}</td>
                <td><a className="link-btn" href={arg === s.code ? '#shops' : `#shops/${s.code}`} aria-expanded={arg === s.code}>{arg === s.code ? 'Hide' : 'Manage'}</a></td>
              </tr>))}</tbody>
          </table>
          {data && !shops.length && <div className="empty"><p><b>No shops yet.</b></p><p className="muted">Add the first shop with its owner's login and its own database. Steps are in the hosting guide.</p><a className="btn primary" href="#shops/new">Add shop</a></div>}
        </section>
        {arg === 'new' && <NewShop onDone={(s, owner) => { setNotice(`${s.name} is added as ${s.code}. Give the owner the username ${owner} and the temporary password; they choose their own at first sign-in.`); reload(); go(`shops/${s.code}`); }} onHide={hide} />}
        {open && <ManageShop key={`${open.code}-${conflictRound}`} shop={open} onChange={reload} onHide={hide} conflict={conflict}
          onConflict={async (cur, e) => { clearLeaveGuard(); setConflict(e); await reload(); setConflictRound((r) => r + 1); }} />}
      </div>
    </div>
  );
}

const DB_HELP = 'In Turso: create a database for this shop, then copy its URL (libsql://…turso.io) and create a token for it. The token is stored encrypted and never shown again.';

function NewShop({ onDone, onHide }) {
  const f = useForm({ name: '', gstin: '', stateCode: '23', pan: '', address: '', city: '', phone: '', ownerName: '', ownerUsername: '', ownerPassword: '', dbUrl: '', dbToken: '' }, SHOP_CHECKS);
  const v = f.values;
  useLeaveGuard(Object.entries(v).some(([k, x]) => k !== 'stateCode' && x !== ''), 'The new shop is not added yet.');
  const save = (e) => {
    e.preventDefault();
    f.submit(async () => {
      const s = await post('/admin/shops', {
        shop: { name: v.name, gstin: v.gstin, stateCode: v.stateCode, pan: v.pan, address: v.address, city: v.city, phone: v.phone },
        owner: { name: v.ownerName, username: v.ownerUsername, password: v.ownerPassword },
        database: { url: v.dbUrl.trim(), token: v.dbToken.trim() },
      });
      clearLeaveGuard();
      onDone(s, v.ownerUsername);
    });
  };
  const e = f.errors;
  return (
    <form className="card grow1" onSubmit={save} noValidate>
      <PanelHead title="Add a shop" onHide={onHide} />
      <ErrorBox error={f.error} />
      <div className="part"><h3>Shop</h3>
      <Field label="Shop name" id="n-name" error={e.name}><input id="n-name" value={v.name} onChange={f.set('name')} onBlur={f.blur('name')} /></Field>
      <div className="grid2">
        <Field label="GSTIN" id="n-gstin" error={e.gstin} hint={`${HINTS.gstin} Leave empty if the shop has no GST registration.`}><input id="n-gstin" autoCapitalize="characters" spellCheck={false} maxLength={20} value={v.gstin} onChange={onGstin(f)} onBlur={f.blur('gstin')} /></Field>
        <Field label="State" id="n-state" error={e.stateCode}><select id="n-state" value={v.stateCode} onChange={f.set('stateCode')}>{Object.entries(STATE_CODES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></Field>
        <Field label="PAN" id="n-pan" error={e.pan} hint={HINTS.pan}><input id="n-pan" autoCapitalize="characters" spellCheck={false} maxLength={14} value={v.pan} onChange={(x) => f.set('pan')(x.target.value.toUpperCase())} onBlur={f.blur('pan')} /></Field>
        <Field label="Phone" id="n-phone" error={e.phone} hint={HINTS.phone}><input id="n-phone" type="tel" inputMode="tel" value={v.phone} onChange={f.set('phone')} onBlur={f.blur('phone')} /></Field>
      </div>
      <Field label="Address" id="n-addr" error={e.address}><textarea id="n-addr" rows={2} value={v.address} onChange={f.set('address')} /></Field>
      <Field label="City" id="n-city" error={e.city}><input id="n-city" value={v.city} onChange={f.set('city')} /></Field>
      </div>
      <div className="part"><h3>Owner's login</h3>
      <div className="grid2">
        <Field label="Owner's name" id="n-oname" error={e.ownerName}><input id="n-oname" value={v.ownerName} onChange={f.set('ownerName')} onBlur={f.blur('ownerName')} /></Field>
        <Field label="Username" id="n-ouser" error={e.ownerUsername}><input id="n-ouser" autoCapitalize="none" value={v.ownerUsername} onChange={f.set('ownerUsername')} onBlur={f.blur('ownerUsername')} /></Field>
      </div>
      <Field label="Temporary password" id="n-opw" error={e.ownerPassword} hint="At least 8 characters. The owner picks their own at first login."><input id="n-opw" type="password" autoComplete="new-password" value={v.ownerPassword} onChange={f.set('ownerPassword')} onBlur={f.blur('ownerPassword')} /></Field>
      </div>
      <div className="part"><h3>Shop's database <span className="muted small">(admin setup)</span></h3>
      <p className="hint">{DB_HELP}</p>
      <Field label="Database URL" id="n-url" error={e.dbUrl}><input id="n-url" autoCapitalize="none" placeholder="libsql://shop-name-owner.turso.io" value={v.dbUrl} onChange={f.set('dbUrl')} /></Field>
      <Field label="Database token" id="n-tok" error={e.dbToken}><input id="n-tok" type="password" autoComplete="off" value={v.dbToken} onChange={f.set('dbToken')} /></Field>
      </div>
      <div className="actions"><button className="btn primary" disabled={f.busy}>{f.busy ? 'Checking the database…' : 'Save shop'}</button></div>
    </form>
  );
}

function ManageShop({ shop, onChange, onHide, conflict, onConflict }) {
  const f = useForm({ name: shop.name, gstin: shop.gstin || '', stateCode: shop.stateCode, pan: shop.pan, address: shop.address, city: shop.city, phone: shop.phone }, SHOP_CHECKS, { onConflict });
  const db = useForm({ url: shop.database.url, token: '' });
  const confirm = useConfirm();
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState(null);
  const run = async (fn, done) => { setErr(null); setMsg(''); try { await fn(); setMsg(done); onChange(); } catch (e) { setErr(e); } };
  const dirty = ['name', 'gstin', 'stateCode', 'pan', 'address', 'city', 'phone'].some((k) => String(f.values[k] ?? '') !== String((k === 'gstin' ? shop.gstin || '' : shop[k]) ?? ''));
  useLeaveGuard(dirty || db.values.token !== '', `Changes to ${shop.name} are not saved yet.`);
  const statusText = { ready: 'Working', error: 'Problem', new: 'Not opened yet' }[shop.database.status] || shop.database.status;

  const resetOwner = async () => {
    const pw = await confirm({
      title: `Reset the owner's password for ${shop.name}?`,
      body: 'The owner is signed out of every device and signs in next with the temporary password you set here, then chooses their own.',
      input: { label: 'Temporary password', type: 'password', hint: 'At least 8 characters. Give it to the owner in person or by phone.', check: (v) => checkPassword(v) },
      confirmLabel: 'Reset password', danger: true,
    });
    if (pw !== null) run(() => post(`/admin/shops/${shop.code}/owner-password`, { password: pw }), 'Owner password reset. The owner chooses a new one at their next sign-in.');
  };
  const saveDb = (e) => {
    e.preventDefault();
    db.submit(async (v) => {
      const changing = v.url.trim() !== shop.database.url;
      const ok = await confirm({
        title: changing ? `Move ${shop.name} to another database?` : `Replace the token for ${shop.name}?`,
        body: changing
          ? 'The shop will read and write only the new database from now on. Bills and stock in the old database are not copied. Use a new, empty database, or a restored copy of this shop\'s own.'
          : 'The shop uses the new token from now on. The old one is no longer stored.',
        confirmLabel: changing ? 'Move database' : 'Replace token', danger: changing,
      });
      if (!ok) return;
      await put(`/admin/shops/${shop.code}/database`, v);
      db.setValue('token', '');
      setMsg('Database saved and checked.'); onChange();
    });
  };
  const toggleOpen = async () => {
    if (shop.active) {
      const ok = await confirm({
        title: `Close ${shop.name}?`,
        body: `Everyone at ${shop.name} is signed out at once and can't sign in while it is closed. Its products, stock, customers and bills stay, and you can reopen it here at any time.`,
        confirmLabel: 'Close shop', cancelLabel: 'Keep it open', danger: true,
      });
      if (!ok) return;
    }
    run(() => put(`/admin/shops/${shop.code}`, { version: shop.version, active: !shop.active }), shop.active ? `${shop.name} is closed. Its people can't sign in until you reopen it.` : `${shop.name} is open again.`);
  };

  return (
    <section className="card grow1 manage">
      <PanelHead title={shop.name} onHide={onHide}> <span className="muted small">{shop.code}</span></PanelHead>
      <ErrorBox error={err} />{msg && <div className="ok" role="status">{msg}</div>}

      <div className="part">
        <h3>Shop details</h3>
        <form onSubmit={(e) => { e.preventDefault(); f.submit(async (v) => { await put(`/admin/shops/${shop.code}`, { ...v, version: shop.version }); setMsg('Shop details saved.'); onChange(); }); }} noValidate>
          <ErrorBox error={f.error || conflict} />
          <Field label="Shop name" id="m-name" error={f.errors.name}><input id="m-name" value={f.values.name} onChange={f.set('name')} onBlur={f.blur('name')} /></Field>
          <div className="grid2">
            <Field label="GSTIN" id="m-gstin" error={f.errors.gstin} hint={HINTS.gstin}><input id="m-gstin" autoCapitalize="characters" spellCheck={false} maxLength={20} value={f.values.gstin} onChange={onGstin(f)} onBlur={f.blur('gstin')} /></Field>
            <Field label="State" id="m-state" error={f.errors.stateCode}><select id="m-state" value={f.values.stateCode} onChange={f.set('stateCode')}>{Object.entries(STATE_CODES).map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></Field>
            <Field label="PAN" id="m-pan" error={f.errors.pan} hint={HINTS.pan}><input id="m-pan" autoCapitalize="characters" spellCheck={false} maxLength={14} value={f.values.pan} onChange={(x) => f.set('pan')(x.target.value.toUpperCase())} onBlur={f.blur('pan')} /></Field>
            <Field label="Phone" id="m-phone" error={f.errors.phone} hint={HINTS.phone}><input id="m-phone" type="tel" inputMode="tel" value={f.values.phone} onChange={f.set('phone')} onBlur={f.blur('phone')} /></Field>
          </div>
          <Field label="Address" id="m-addr" error={f.errors.address}><textarea id="m-addr" rows={2} value={f.values.address} onChange={f.set('address')} /></Field>
          <Field label="City" id="m-city" error={f.errors.city}><input id="m-city" value={f.values.city} onChange={f.set('city')} /></Field>
          <div className="actions"><button className="btn primary" disabled={f.busy || !dirty}>{f.busy ? 'Saving…' : 'Save shop details'}</button></div>
        </form>
      </div>

      <ExtraFeatures shop={shop} onChange={onChange} />
      <CreditFeature shop={shop} onChange={onChange} />

      <div className="part">
        <h3>Owner's password</h3>
        <p className="hint">When the owner forgets their password, set a temporary one. They choose their own at the next sign-in.</p>
        <div className="actions"><button type="button" className="btn" onClick={resetOwner}>Reset owner's password…</button></div>
      </div>

      <div className="part">
        <h3>Shop's database <span className="muted small">(admin setup)</span></h3>
        <p className="small">Status: <span className={`tag ${shop.database.status === 'ready' ? 'tag-ok' : shop.database.status === 'error' ? 'tag-bad' : 'tag-off'}`}>{statusText}</span>{shop.database.checkedAt ? <span className="muted"> · checked {when(shop.database.checkedAt)}</span> : ''}</p>
        {shop.database.error && <p className="small bad">{shop.database.error}</p>}
        <form onSubmit={saveDb} noValidate>
          <ErrorBox error={db.error} />
          <Field label="Database URL" id="d-url" error={db.errors.dbUrl} hint="From Turso, starting libsql://"><input id="d-url" autoCapitalize="none" spellCheck={false} value={db.values.url} onChange={db.set('url')} /></Field>
          <Field label="New token" id="d-tok" error={db.errors.dbToken} hint="Only when the old token expired or was replaced. It is stored encrypted and never shown."><input id="d-tok" type="password" autoComplete="off" value={db.values.token} onChange={db.set('token')} /></Field>
          <div className="actions"><button className="btn" disabled={db.busy}>{db.busy ? 'Checking…' : 'Save database…'}</button>
            <button type="button" className="btn" onClick={() => run(() => post(`/admin/shops/${shop.code}/database/retry`), 'Checked the database again.')}>Check again now</button></div>
        </form>
      </div>

      <div className="part danger-zone">
        <h3>{shop.active ? 'Close the shop' : 'Reopen the shop'}</h3>
        <p className="hint">{shop.active ? 'Signs everyone at this shop out and stops their logins until you reopen it. Nothing is deleted.' : 'Lets its people sign in again.'}</p>
        <div className="actions"><button type="button" className={`btn ${shop.active ? 'danger' : 'primary'}`} onClick={toggleOpen}>{shop.active ? 'Close shop…' : 'Reopen shop'}</button></div>
      </div>
    </section>
  );
}

/** Switches only the administrator sets for a shop. The owner can't change them. */
function ExtraFeatures({ shop, onChange }) {
  const confirm = useConfirm();
  const on = Boolean(shop.features?.warehouses);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [msg, setMsg] = useState('');
  // Before switching off: what is in each warehouse, read first; Switch off waits for it.
  const where = useLoad(() => (on ? get(`/admin/shops/${shop.code}/features/warehouses`) : Promise.resolve(null)), [shop.code, on]);
  const others = (where.data?.places || []).filter((p) => !p.isFirst && p.words);
  const first = (where.data?.places || []).find((p) => p.isFirst)?.name || 'Main shop';
  const change = async () => {
    setErr(null); setMsg('');
    const ok = await confirm(on
      ? { title: `Switch off warehouses for ${shop.name}?`,
        body: `${others.length ? `${others.map((p) => `${p.name} has ${p.words}`).join('. ')}. ${others.length === 1 ? 'They' : 'These'} will show under ${first}. ` : `Everything is in ${first}. `}Its total stays the same. If you switch it on again, the owner has to move the goods back by hand.`,
        confirmLabel: 'Switch off', danger: true }
      : { title: `Switch on warehouses for ${shop.name}?`,
        body: 'All its stock is recorded in one first warehouse, Main shop. Its bills stay the same.', confirmLabel: 'Switch on' });
    if (!ok) return;
    setBusy(true);
    try {
      await put(`/admin/shops/${shop.code}/features/warehouses`, { on: !on });
      setMsg(on ? `Warehouses are off for ${shop.name}.` : `Warehouses are on for ${shop.name}. The owner sees Warehouses in the menu within half a minute.`);
      onChange();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <div className="part">
      <h3>Extra features</h3>
      <ErrorBox error={err} />{msg && <div className="ok" role="status">{msg}</div>}
      <p><b>Warehouses</b> · {on ? 'On' : 'Off'}</p>
      <p className="hint">For a shop that keeps stock in more than one place. The owner can't change this.</p>
      {on && where.error && <p className="small bad">Could not load what is where. <button type="button" className="link-btn" onClick={where.reload}>Try again</button></p>}
      <div className="actions">
        <button type="button" className={`btn ${on ? 'danger' : ''}`} disabled={busy || (on && !where.data)} onClick={change}>
          {busy ? 'Saving…' : on ? 'Switch off warehouses…' : 'Switch on warehouses…'}</button>
      </div>
    </div>
  );
}

/**
 * Credit for one shop, set only by the administrator. Before switching off, counts only: the administrator isn't the shop
 * and sees no amounts.
 */
function CreditFeature({ shop, onChange }) {
  const confirm = useConfirm();
  const on = Boolean(shop.features?.credit);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [msg, setMsg] = useState('');
  const counts = useLoad(() => (on ? get(`/admin/shops/${shop.code}/features/credit`) : Promise.resolve(null)), [shop.code, on]);
  const change = async () => {
    setErr(null); setMsg('');
    let c = counts.data || {};
    if (on) { try { c = await get(`/admin/shops/${shop.code}/features/credit`); } catch (e) { setErr(e); return; } } // read again: the counts as they are now
    const who = [c.customers ? `${c.customers} ${c.customers === 1 ? 'customer' : 'customers'}` : '', c.suppliers ? `${c.suppliers} ${c.suppliers === 1 ? 'supplier' : 'suppliers'}` : ''].filter(Boolean).join(' and ');
    const ok = await confirm(on
      ? { title: `Switch off credit for ${shop.name}?`,
        body: `${who ? `${who} ${c.customers + c.suppliers === 1 ? 'has' : 'have'} a balance. It stays saved, but nobody can see it.` : 'Nobody has a balance.'} Bills made while it is off have no payment recorded.`,
        confirmLabel: 'Switch off', danger: true }
      : { title: `Switch on credit for ${shop.name}?`,
        body: 'The shop sees Credit in the menu. New bills ask whether they are paid in full or some on credit. Nothing about money is printed on a bill.', confirmLabel: 'Switch on' });
    if (!ok) return;
    setBusy(true);
    try {
      await put(`/admin/shops/${shop.code}/features/credit`, { on: !on });
      setMsg(on ? `Credit is off for ${shop.name}.` : `Credit is on for ${shop.name}. The owner sees Credit in the menu within half a minute.`);
      onChange();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <div className="part">
      <ErrorBox error={err} />{msg && <div className="ok" role="status">{msg}</div>}
      <p><b>Credit</b> · {on ? 'On' : 'Off'}</p>
      <p className="hint">Money to receive from customers and to pay to suppliers. The owner can't change this.</p>
      {on && counts.error && <p className="small bad">Could not load the counts. <button type="button" className="link-btn" onClick={counts.reload}>Try again</button></p>}
      <div className="actions">
        <button type="button" className={`btn ${on ? 'danger' : ''}`} disabled={busy || (on && !counts.data)} onClick={change}>
          {busy ? 'Saving…' : on ? 'Switch off credit…' : 'Switch on credit…'}</button>
      </div>
    </div>
  );
}
