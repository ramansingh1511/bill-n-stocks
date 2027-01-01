import { useState } from 'react';
import { get, patch, post, put } from '../api.js';
import { ErrorBox, Field, OkBox, Toggle, useForm, useLoad, when } from '../ui.jsx';
import { HINTS } from '../../../shared/validate.js';
import { SHOP_CHECKS, STAFF_CHECKS } from '../idFields.js';
import { clearLeaveGuard, useConfirm, useLeaveGuard } from '../dialog.jsx';
import { checkPassword } from '../../../shared/validate.js';
import { STATE_CODES } from '../../../shared/gst.js';
import WhatsAppSettings from './WhatsAppSettings.jsx';
import { activityText } from '../activity.js';

const FLAGS = [
  ['product_listing', 'Product listing', 'You can add and change products'],
  ['non_gst_billing', 'Bills to customers without GSTIN', 'Shows the "Customer without GSTIN" option on New bill'],
  ['allow_negative_stock', 'Allow negative stock', 'A sale saves even when stock shows zero'],
  ['line_discounts', 'Line discounts', 'A discount column on bill lines'],
  ['final_price_billing', 'Final price on New bill', 'You type what the customer pays. The app works out the GST in it. Starts with the next bill.'],
  ['staff_can_cancel', 'Staff can cancel and change bills', 'Also lets staff change saved bills, prices included. Off means only owners can cancel or change them'],
  ['staff_see_costs', 'Staff see purchase costs', 'Off means only owners see what stock cost in product history'],
  ['low_stock_alerts', 'Low-stock alerts', 'Running-low products on the dashboard'],
];

export default function Settings({ ctx }) {
  const [detailsRound, setDetailsRound] = useState(0);
  const [detailsConflict, setDetailsConflict] = useState(null);
  return (
    <div className="page">
      <h1>Settings</h1>
      <div className="row">
        <Flags ctx={ctx} />
        {ctx.me.credit && <StaffCredit ctx={ctx} />}
        <ShopDetails key={detailsRound} ctx={ctx} conflict={detailsConflict}
          onConflict={async (cur, e) => { clearLeaveGuard(); setDetailsConflict(e); await ctx.reloadMe(); setDetailsRound((r) => r + 1); }} />
      </div>
      <WhatsAppSettings ctx={ctx} />
      <div className="row">
        <People ctx={ctx} />
        <Activity />
      </div>
    </div>
  );
}

function Flags({ ctx }) {
  const [flags, setFlags] = useState(ctx.me.flags);
  const [err, setErr] = useState(null);
  const flip = async (k, on) => {
    setErr(null);
    try { setFlags(await put(`/shop/flags/${k}`, { on })); ctx.reloadMe(); } catch (e) { setErr(e); }
  };
  return (
    <section className="card grow1">
      <h2>Switches</h2>
      <ErrorBox error={err} />
      {FLAGS.filter(([k]) => k !== 'final_price_billing' || ctx.me.shop?.gstin).map(([k, name, desc]) => (
        <div key={k} className="flag"><div><b>{name}</b><div className="small muted">{desc}</div></div><Toggle on={flags[k]} label={name} onChange={(on) => flip(k, on)} /></div>
      ))}
      <p className="hint">Other devices pick up a change within half a minute.</p>
    </section>
  );
}

function ShopDetails({ ctx, conflict, onConflict }) {
  const s = ctx.me.shop;
  const f = useForm({ ...s }, SHOP_CHECKS, { onConflict });
  useLeaveGuard(f.dirty, 'Changes to the details on every bill are not saved yet.');
  const [ok, setOk] = useState('');
  const save = (e) => {
    e.preventDefault(); setOk('');
    f.submit(async (v) => {
      const { address, city, phone, email, bankName, bankAccount, bankIfsc, bankBranch, terms, declaration, jurisdiction, nonGstMode } = v;
      const billLetters = String(v.billLetters || '').trim().toUpperCase();
      await put('/shop', { version: s.version, address, city, phone, email, bankName, bankAccount, bankIfsc, bankBranch, terms, declaration, jurisdiction, nonGstMode, ...(billLetters !== (s.billLetters || '') ? { billLetters } : {}) });
      setOk('Saved. New bills will show these details.'); ctx.reloadMe();
    });
  };
  return (
    <form className="card grow1" onSubmit={save} noValidate>
      <h2>Details on every bill</h2>
      <p className="muted small">Name, GSTIN, PAN and state are set by the administrator: <b>{s.name}</b> · {s.gstin || 'no GSTIN'} · {STATE_CODES[s.stateCode]}{s.pan ? ` · PAN ${s.pan}` : ''}</p>
      <ErrorBox error={f.error || (ok ? null : conflict)} /><OkBox show={Boolean(ok)}>{ok}</OkBox>
      <Field label="Address" id="s-addr" error={f.errors.address}><textarea id="s-addr" rows={2} value={f.values.address} onChange={f.set('address')} /></Field>
      <div className="grid2">
        <Field label="City" id="s-city" error={f.errors.city}><input id="s-city" value={f.values.city} onChange={f.set('city')} /></Field>
        <Field label="Phone" id="s-phone" error={f.errors.phone} hint={HINTS.phone}><input id="s-phone" type="tel" inputMode="tel" value={f.values.phone} onChange={f.set('phone')} onBlur={f.blur('phone')} /></Field>
        <Field label="Email" id="s-email" error={f.errors.email}><input id="s-email" value={f.values.email} onChange={f.set('email')} /></Field>
        <Field label="Court for disputes (city)" id="s-jur" error={f.errors.jurisdiction} hint='Printed as "Subject to … jurisdiction"'><input id="s-jur" value={f.values.jurisdiction} onChange={f.set('jurisdiction')} /></Field>
        <Field label="Bank name" id="s-bank" error={f.errors.bankName}><input id="s-bank" value={f.values.bankName} onChange={f.set('bankName')} /></Field>
        <Field label="Account number" id="s-acc" error={f.errors.bankAccount}><input id="s-acc" value={f.values.bankAccount} onChange={f.set('bankAccount')} /></Field>
        <Field label="IFSC" id="s-ifsc" error={f.errors.bankIfsc} hint={HINTS.ifsc}><input id="s-ifsc" autoCapitalize="characters" spellCheck={false} maxLength={14} value={f.values.bankIfsc} onChange={(e) => f.set('bankIfsc')(e.target.value.toUpperCase())} onBlur={f.blur('bankIfsc')} /></Field>
        <Field label="Branch" id="s-br" error={f.errors.bankBranch}><input id="s-br" value={f.values.bankBranch} onChange={f.set('bankBranch')} /></Field>
      </div>
      <BillLetters value={f.values.billLetters || ''} onChange={f.set('billLetters')} saved={s.billLetters || ''} error={f.errors.billLetters} />
      <Field label="Terms printed on bills" id="s-terms" error={f.errors.terms}><textarea id="s-terms" rows={2} value={f.values.terms} onChange={f.set('terms')} /></Field>
      <Field label="Declaration" id="s-decl" error={f.errors.declaration}><textarea id="s-decl" rows={2} value={f.values.declaration} onChange={f.set('declaration')} /></Field>
      {s.gstin ? (
        <Field label="Bills to customers without GSTIN" id="s-ng" hint="A GST-registered shop charges GST to customers without a GSTIN too. Choose a bill of supply only if every item is GST-exempt or the shop is a composition dealer. Ask your CA if unsure.">
          <select id="s-ng" value={f.values.nonGstMode} onChange={f.set('nonGstMode')}>
            <option value="tax_invoice">Tax invoice with GST (usual)</option>
            <option value="bill_of_supply">Bill of supply, no GST (exempt goods or composition dealer only)</option>
          </select>
        </Field>
      ) : <p className="hint">This shop has no GSTIN, so its bills carry no GST. When the administrator adds a GSTIN, bills charge GST.</p>}
      <button className="btn primary" disabled={f.busy}>Save details</button>
    </form>
  );
}

function People({ ctx }) {
  const confirm = useConfirm();
  const { data, reload } = useLoad(() => get('/shop/users'), []);
  const f = useForm({ username: '', name: '', password: '', role: 'staff' }, STAFF_CHECKS);
  useLeaveGuard(f.dirty, 'The new person is not added yet.');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState(null);
  const add = (e) => { e.preventDefault(); f.submit(async (v) => { await post('/shop/users', v); f.setValues({ username: '', name: '', password: '', role: 'staff' }); setMsg(`Added. Give ${v.name} the username and temporary password; they choose their own at first login.`); reload(); }); };
  const act = async (fn, done) => { setErr(null); setMsg(''); try { await fn(); setMsg(done); reload(); } catch (e2) { setErr(e2); } };
  return (
    <section className="card grow1">
      <h2>People</h2>
      <ErrorBox error={err} /><OkBox show={Boolean(msg)}>{msg}</OkBox>
      {(data?.users || []).map((u) => (
        <div key={u.id} className="person">
          <div><b>{u.name}</b> <span className="muted">{u.username} · {u.role === 'owner' ? 'Owner' : 'Staff'}{u.active ? '' : ' · switched off'}</span></div>
          {u.id !== ctx.me.user.id && (
            <div className="actions">
              <button type="button" className="link-btn" onClick={async () => {
                const pw = await confirm({
                  title: `Reset ${u.name}'s password?`,
                  body: `${u.name} is signed out of every device and signs in next with the temporary password you set here, then chooses their own.`,
                  input: { label: 'Temporary password', type: 'password', hint: 'At least 8 characters. Tell it to them in person.', check: (v) => checkPassword(v, { username: u.username, name: u.name }) },
                  confirmLabel: 'Reset password', danger: true,
                });
                if (pw !== null) act(() => post(`/shop/users/${u.id}/password`, { password: pw }), `Password reset. ${u.name} chooses a new one at their next sign-in.`);
              }}>Reset password</button>
              <button type="button" className="link-btn" onClick={async () => {
                if (await confirm({ title: `Sign ${u.name} out of every device?`, body: 'They stay able to sign in again with their password. Use this when a phone or laptop is lost or shared.', confirmLabel: 'Sign out everywhere' })) {
                  act(() => post(`/shop/users/${u.id}/sign-out`), `${u.name} is signed out of every device.`);
                }
              }}>Sign out devices</button>
              <button type="button" className="link-btn" onClick={async () => {
                if (u.active && !(await confirm({ title: `Switch off ${u.name}'s login?`, body: `${u.name} is signed out at once and can't sign in until you switch the login on again. Their bills and history stay.`, confirmLabel: 'Switch off login', danger: true }))) return;
                act(() => patch(`/shop/users/${u.id}`, { active: !u.active }), u.active ? `${u.name}'s login is switched off.` : `${u.name} can sign in again.`);
              }}>{u.active ? 'Switch off login' : 'Switch login on'}</button>
            </div>
          )}
        </div>
      ))}
      <form onSubmit={add} noValidate className="add-person">
        <h3>Add a person</h3>
        <ErrorBox error={f.error} />
        <div className="grid2">
          <Field label="Name" id="u-name" error={f.errors.name}><input id="u-name" value={f.values.name} onChange={f.set('name')} /></Field>
          <Field label="Username" id="u-user" error={f.errors.username}><input id="u-user" autoCapitalize="none" value={f.values.username} onChange={f.set('username')} /></Field>
          <Field label="Temporary password" id="u-pw" error={f.errors.password}><input id="u-pw" type="password" autoComplete="new-password" value={f.values.password} onChange={f.set('password')} /></Field>
          <Field label="Role" id="u-role"><select id="u-role" value={f.values.role} onChange={f.set('role')}><option value="staff">Staff: bills, customers, stock in</option><option value="owner">Owner: everything</option></select></Field>
        </div>
        <button className="btn primary" disabled={f.busy}>Add person</button>
      </form>
    </section>
  );
}

function ActivityLine({ e }) {
  const t = activityText(e);
  return <div className="line-item small"><span>{t.who} {t.what} <b>{t.target}</b>{t.note ? `: ${t.note}` : ''}</span><span className="muted">{when(e.at)}</span></div>;
}

function Activity() {
  const [want, setWant] = useState(50); // every entry shown is read again on each refresh
  const { data } = useLoad(() => get(`/shop/activity?limit=${want}`), [want], { pollMs: 30000 });
  const next = data?.next;
  const entries = data?.entries || [];
  return (
    <section className="card grow1">
      <h2>Activity</h2>
      {entries.map((e) => (
        <ActivityLine key={`${e.at}-${e.id}-${e.action}`} e={e} />
      ))}
      {data && !entries.length && <p className="muted">Nothing yet.</p>}
      {next && <button type="button" className="btn" onClick={() => setWant((w) => w + 50)}>Show older activity</button>}
    </section>
  );
}

/** The shop's own letters in bill numbers, with the next number as it will be. */
function BillLetters({ value, onChange, saved, error }) {
  const v = String(value).trim().toUpperCase();
  const preview = useLoad(async () => get(`/shop/next-bill-number?letters=${encodeURIComponent(v)}`).catch((e) => ({ error: e.message })), [v]);
  const p = preview.data;
  return (
    <Field label="Letters in bill numbers (optional)" id="s-letters" error={error || p?.error}
      hint={p && !p.error ? (p.letters
        ? `The next bill will be ${p.next}, then the next one after it, for every bill, with or without GST. Saved bills keep their numbers.`
        : `Empty: bills are numbered ${p.next} (customers with GSTIN) and ${p.nextNg} (without), as now.`) : 'Like AVS, for bill numbers such as AVS/26-27/0001.'}>
      <input id="s-letters" maxLength={4} autoCapitalize="characters" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} placeholder="AVS" />
      {saved && v !== saved && <div className="small">Bills made so far keep their numbers. Going back to {saved} later carries on that count.</div>}
      {saved && !v && <div className="small">GST/… and NG/… carry on from their own counts, which also moved on while {saved} was used, so they will skip some numbers.</div>}
      {saved && v === saved && p && !p.error && <StartFrom letters={saved} preview={p} reload={preview.reload} />}
    </Field>
  );
}

/** "Start from": the next number of the shop's own series this year. Only forward; asked first when numbers are skipped. */
function StartFrom({ letters, preview, reload }) {
  const confirm = useConfirm();
  const [next, setNext] = useState('');
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const n = (x) => `${letters}/${preview.fy}/${String(x).padStart(4, '0')}`;
  const set = async () => {
    setErr(''); setOk('');
    const want = Number(next.trim());
    if (!Number.isInteger(want) || want < 1 || want > 9999) { setErr('Type the next bill number, from 1 to 9999.'); return; }
    if (want < preview.nextCount) { setErr(`Bill numbers only move forward, and the next bill is already ${n(preview.nextCount)}. Pick ${preview.nextCount} or more.`); return; }
    if (want > preview.nextCount) {
      const skipped = want - preview.nextCount === 1 ? n(preview.nextCount) : `${n(preview.nextCount)} to ${n(want - 1)}`;
      const yes = await confirm({ title: `Start from ${n(want)}?`, body: `${skipped} will not be used. Numbers only move forward, so this can't be taken back.`, confirmLabel: `Start from ${n(want)}` });
      if (!yes) return;
    }
    try { const r = await put('/shop/bill-number-start', { letters, next: String(want) }); setOk(`The next bill will be ${r.next}.`); setNext(''); reload(); } catch (e) { setErr(e.message); reload(); }
  };
  return (
    <div className="start-from">
      <label htmlFor="s-next" className="small"><b>Next bill number</b> (now {n(preview.nextCount)})</label>
      <div className="row"><input id="s-next" inputMode="numeric" value={next} onChange={(e) => setNext(e.target.value.replace(/\D/g, ''))} placeholder={String(preview.nextCount)} />
        <button type="button" className="btn" onClick={set}>Set next number</button></div>
      {err && <div className="field-error" role="alert">{err}</div>}
      {ok && <div className="small" role="status">{ok}</div>}
    </div>
  );
}

/** Credit's own setting for the owner, shown only while the administrator has credit on for the shop. */
function StaffCredit({ ctx }) {
  const [on, setOn] = useState(Boolean(ctx.me.credit?.staff));
  const [err, setErr] = useState(null);
  const flip = async (v) => {
    setErr(null);
    try { setOn((await put('/shop/settings/staff-credit', { on: v })).staff); ctx.reloadMe(); } catch (e) { setErr(e); }
  };
  return (
    <section className="card grow1">
      <h2>Credit</h2>
      <ErrorBox error={err} />
      <div className="flag"><div><b>Staff can use credit</b><div className="small muted">Staff can give credit on a bill, see what customers owe and add their payments. Off: only you can. Paying suppliers is always yours.</div></div>
        <Toggle on={on} label="Staff can use credit" onChange={flip} /></div>
    </section>
  );
}
