// Settings > WhatsApp: the owner connects the shop's own WhatsApp Business number (Meta's Cloud API), tries it with a
// test message, switches sending on or off, and disconnects. The access key and app secret are typed here once and
// never shown again: the server keeps them encrypted.
import { useEffect, useState } from 'react';
import { get, patch, post, put } from '../api.js';
import { ErrorBox, Field, Toggle, useLoad, when } from '../ui.jsx';
import { useConfirm } from '../dialog.jsx';
import { EXAMPLES } from '../../../shared/validate.js';

const TEMPLATE_STATUS = {
  APPROVED: ['Approved', 'ok-text'], PENDING: ['Waiting for Meta\'s approval', 'warn'], REJECTED: ['Rejected by Meta', 'bad'],
  PAUSED: ['Paused by Meta', 'bad'], DISABLED: ['Switched off by Meta', 'bad'], MISSING: ['Not found in Meta', 'bad'],
};

export default function WhatsAppSettings({ ctx }) {
  // Read again while the page is open, so a step finished in Meta (the report address, a template approved) shows here.
  const { data, error, reload } = useLoad(() => get('/shop/whatsapp'), [], { pollMs: 15000 });
  const [view, setView] = useState(null);
  useEffect(() => { setView(null); }, [data]); // a fresher reading replaces the answer of the last action
  const [editing, setEditing] = useState(false);
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState('');
  const confirm = useConfirm();
  const w = view || data;
  const after = async (p, message) => {
    setErr(null); setOk('');
    try { const v = await p; setView(v); setOk(typeof message === 'function' ? message(v) : message); await ctx.reloadMe(); return v; } catch (e) { setErr(e); return null; }
  };
  // A failed read before anything loaded is the whole box; a failed background read keeps the page and what is typed
  // in it (keys, PIN), with one quiet line.
  if (error && !w) return <section className="card"><h2>WhatsApp</h2><ErrorBox error={error} /></section>;
  if (!w) return <section className="card"><h2>WhatsApp</h2><p className="muted">Loading…</p></section>;
  const tpl = TEMPLATE_STATUS[w.templateStatus];
  return (
    <section className="card wa-settings" aria-label="WhatsApp">
      <h2>WhatsApp</h2>
      <p className="muted">Send bills as a PDF to customers' WhatsApp from this shop's own WhatsApp Business number. Optional: billing works the same without it.</p>
      {error && <p className="small muted" role="status">Couldn't refresh this page just now ({error.message}). What you typed is kept; it tries again by itself.</p>}
      <ErrorBox error={err} showFields />{ok && <div className="ok" role="status">{ok}</div>}
      {w.connected && !editing ? (
        <>
          <div className="wa-number"><b>{w.verifiedName || 'Connected'}</b> · {w.displayNumber}</div>
          <p className="small muted">Connected by {w.connectedBy} on {when(w.connectedAt)}. Meta charges the shop's own WhatsApp account for each bill sent.</p>
          {w.enabled && w.blockers?.length > 0 && <div className="error" role="alert"><b>Bills can't go on WhatsApp yet.</b> {w.blockers.join(' ')}</div>}
          {w.lastError && <div className="error" role="alert">Last problem{w.lastErrorAt ? ` (${when(w.lastErrorAt)})` : ''}: {w.lastError}</div>}
          <div className="wa-template">
            Bill template <code>{w.templateName}</code> ({w.templateLang}): {tpl ? <span className={tpl[1]}>{tpl[0]}</span> : <span className="muted">not checked</span>}
            {w.wabaId && <button type="button" className="btn small" onClick={() => after(post('/shop/whatsapp/template-check'), 'Template status checked with Meta.')}>Check again</button>}
          </div>
          <div className="flag"><div><b>Send bills on WhatsApp</b><div className="small muted">Off stops every send from this shop, on every device.</div></div>
            <Toggle label="Send bills on WhatsApp" on={w.enabled} onChange={(on) => after(patch('/shop/whatsapp', { enabled: on }), on ? 'Sending on WhatsApp is on.' : 'Sending on WhatsApp is off. Nothing is sent until you switch it on again.')} /></div>
          <div className="flag"><div><b>Tick "Send on WhatsApp" on new bills</b><div className="small muted">Ticked only when the customer picked has a saved mobile number, so walk-in customers are billed as usual. The person billing can still untick it. Send only to customers who agreed to get bills on WhatsApp.</div></div>
            <Toggle label={'Tick "Send on WhatsApp" on every new bill'} on={w.sendByDefault} disabled={!w.enabled}
              onChange={(on) => after(patch('/shop/whatsapp', { sendByDefault: on }), on ? 'New bills start with "Send on WhatsApp" ticked.' : 'New bills start with "Send on WhatsApp" not ticked.')} /></div>
          <TestMessage after={after} />
          <Reports w={w} />
          <div className="actions">
            <button type="button" className="btn" onClick={() => { setEditing(true); setOk(''); }}>Change keys</button>
            <button type="button" className="btn danger" onClick={async () => {
              if (!(await confirm({ title: 'Disconnect WhatsApp?', body: 'Bills stop going on WhatsApp from every device, and the saved keys are deleted. Bills already sent stay as they are. You can connect again later.', confirmLabel: 'Disconnect', cancelLabel: 'Keep it', danger: true }))) return;
              await after(post('/shop/whatsapp/disconnect'), 'WhatsApp is disconnected and its keys are deleted.');
            }}>Disconnect</button>
          </div>
        </>
      ) : (
        <ConnectForm w={w} onCancel={w.connected ? () => setEditing(false) : null}
          onSave={async (body) => { const v = await after(put('/shop/whatsapp', body), (x) => x.notice || 'Saved.'); if (v) { setEditing(false); reload(); } }} />
      )}
    </section>
  );
}

function CopyBox({ label, id, value }) {
  const [copied, setCopied] = useState(false);
  return (
    <Field label={label} id={id}>
      <div className="copy-row">
        <input id={id} readOnly value={value} onFocus={(e) => e.target.select()} />
        <button type="button" className="btn small" onClick={async () => {
          try { await window.navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { window.document.getElementById(id)?.select(); }
        }}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
    </Field>
  );
}

/** The last setup step, delivery reports: open until a report has come in, and saying what the app has seen. */
function Reports({ w }) {
  const working = Boolean(w.hookOkAt) && !(w.hookBadAt && w.hookBadAt > w.hookOkAt);
  return (
    <details className="wa-hook" open={!working}>
      <summary>{working ? 'Delivery reports: working' : <b>One step left: delivery reports</b>}</summary>
      <p className="hint">Without them a bill stays at "Given to WhatsApp, not confirmed yet" and a failed one is never shown. In Meta's App Dashboard &gt; WhatsApp &gt; Configuration, paste these two, press Verify and save, then subscribe to the <b>messages</b> field.</p>
      <CopyBox label="Callback URL" id="wa-url" value={w.webhookUrl} />
      <CopyBox label="Verify token" id="wa-vt" value={w.verifyToken} />
      <ul className="small wa-hook-state">
        <li>{w.subscribedAt ? `The app asked Meta for this account's reports on ${when(w.subscribedAt)}.` : <span className="bad">{w.subscribeError || "The app hasn't asked Meta for this account's reports yet. Press Change keys and save to try again."}</span>}</li>
        <li>{w.hookVerifiedAt ? `Meta confirmed the address on ${when(w.hookVerifiedAt)}.` : 'Meta has not confirmed the address yet.'}</li>
        <li>{w.hookOkAt ? `Last report received ${when(w.hookOkAt)}.` : 'No report received yet. One comes after the next bill or test message is sent.'}</li>
        {w.hookBadAt && (!w.hookOkAt || w.hookBadAt > w.hookOkAt) && <li className="bad">Reports arrived on {when(w.hookBadAt)} but were refused: their signature doesn't match the app secret. Check the App secret (App settings &gt; Basic) and save it under Change keys.</li>}
        {!w.hasAppSecret && <li className="bad">Add the app secret (Change keys) so the app can check Meta's reports.</li>}
      </ul>
    </details>
  );
}

function TestMessage({ after }) {
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="wa-test">
      <Field label="Send a test message to" id="wa-test" hint={`Your own mobile, like ${EXAMPLES.mobile}. It sends a sample bill marked TEST.`}>
        <input id="wa-test" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
      </Field>
      <button type="button" className="btn" disabled={busy} onClick={async () => {
        setBusy(true);
        const r = await after(post('/shop/whatsapp/test', { phone }).then(async (x) => ({ ...(await get('/shop/whatsapp')), sentTo: x.to })), 'Test message sent. Check that WhatsApp on that phone got it.');
        setBusy(false); void r;
      }}>{busy ? 'Sending…' : 'Send test message'}</button>
    </div>
  );
}

function ConnectForm({ w, onSave, onCancel }) {
  const [v, setV] = useState({ phoneNumberId: w.phoneNumberId || '', wabaId: w.wabaId || '', accessToken: '', appSecret: '', pin: '', registerAgain: false,
    templateName: w.templateName || w.template.name, templateLang: w.templateLang || w.template.lang });
  // The number is registered for sending on the first connect, when it changes, or when asked: then a PIN is needed.
  const needPin = !w.connected || !w.registeredAt || v.phoneNumberId.replace(/\s/g, '') !== w.phoneNumberId || v.registerAgain;
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const t = w.template;
  return (
    <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); await onSave({ ...v, pin: needPin ? v.pin : '' }); setBusy(false); }}>
      {!w.connected && (
        <div className="wa-before" role="note">
          <b>Before you start</b>
          <ul>
            <li>Use a separate number for bills, like a new SIM. A number already on the WhatsApp or WhatsApp Business app must be deleted from it first, and its chats are lost. Don't use the shop's everyday WhatsApp number.</li>
            <li>Customers' replies to bills don't show in this app. They reach the number's account in Meta only.</li>
            <li>Meta charges the shop's own account for each bill sent, and its approval of the bill template can take from minutes to a day or more.</li>
          </ul>
        </div>
      )}
      <details className="wa-steps" open={!w.connected}>
        <summary>How to set it up in Meta</summary>
        <ol>
          <li>On <b>business.facebook.com</b>, make or open the shop's business portfolio. In <b>Billing and payments</b>, add a way to pay for WhatsApp, in rupees (prepaid balance or card).</li>
          <li>On <b>developers.facebook.com</b>, make an app of type Business and add <b>WhatsApp</b> to it. Add the shop's business number and confirm it with the code Meta sends. The number can't stay on the WhatsApp app on a phone.</li>
          <li>In <b>WhatsApp Manager &gt; Message templates</b>, create a template exactly like this:
            <ul>
              <li>Name: <code>{t.name}</code>, category: Utility, language: English ({t.lang})</li>
              <li>Header: Document</li>
              <li>Body: <code>{t.body}</code></li>
              <li>Sample values: {t.example.join(', ')}</li>
            </ul>
            Wait until Meta shows it as Approved.</li>
          <li>In <b>Business settings &gt; System users</b>, add a system user, give it the app and the WhatsApp account, and generate a key with the permissions <code>whatsapp_business_messaging</code> and <code>whatsapp_business_management</code>. A system user's key doesn't run out like the 24-hour test key.</li>
          <li>Copy into the boxes below: the <b>Phone number ID</b> and <b>WhatsApp Business Account ID</b> (WhatsApp &gt; API Setup), the key, and the <b>App secret</b> (App settings &gt; Basic).</li>
          <li>Choose a 6-digit PIN for the number and type it below. When you connect, the app registers the number for sending with it; Meta lets only a program do this. Keep the PIN safe: it becomes the number's two-step verification PIN. If the number already has one, type that.</li>
          <li>After connecting, paste the Callback URL and Verify token shown here into WhatsApp &gt; Configuration, and subscribe to <b>messages</b>, so the app hears whether each bill arrived.</li>
        </ol>
      </details>
      <div className="grid2">
        <Field label="Phone number ID" id="wa-pid" hint="Only digits, from WhatsApp > API Setup."><input id="wa-pid" inputMode="numeric" value={v.phoneNumberId} onChange={set('phoneNumberId')} /></Field>
        <Field label="WhatsApp Business Account ID" id="wa-waba" hint="Only digits. Lets the app check the template."><input id="wa-waba" inputMode="numeric" value={v.wabaId} onChange={set('wabaId')} /></Field>
        <Field label="Access key" id="wa-key" hint={w.hasAccessKey ? 'Leave empty to keep the saved key.' : "The system user's key from Meta. It is stored encrypted and never shown again."}>
          <input id="wa-key" type="password" autoComplete="off" spellCheck={false} value={v.accessToken} onChange={set('accessToken')} /></Field>
        <Field label="App secret" id="wa-secret" hint={w.hasAppSecret ? 'Leave empty to keep the saved secret.' : 'From App settings > Basic. Used to check Meta\'s delivery reports.'}>
          <input id="wa-secret" type="password" autoComplete="off" spellCheck={false} value={v.appSecret} onChange={set('appSecret')} /></Field>
        {needPin && (
          <Field label="6-digit PIN" id="wa-pin" hint="Registers the number for sending. It becomes the number's two-step verification PIN: keep it safe. The app doesn't store it.">
            <input id="wa-pin" type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={v.pin} onChange={set('pin')} /></Field>
        )}
        <Field label="Template name" id="wa-tn"><input id="wa-tn" value={v.templateName} onChange={set('templateName')} /></Field>
        <Field label="Template language" id="wa-tl" hint="en, or the code Meta shows, like en_US."><input id="wa-tl" value={v.templateLang} onChange={set('templateLang')} /></Field>
      </div>
      {w.connected && w.registeredAt && (
        <label className="check"><input type="checkbox" checked={v.registerAgain} onChange={(e) => setV({ ...v, registerAgain: e.target.checked })} /> Register the number again (only if Meta says it isn't registered; Meta allows 10 times in 3 days)</label>
      )}
      <div className="actions">
        <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Checking with Meta…' : w.connected ? 'Save keys' : 'Connect WhatsApp'}</button>
        {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}
