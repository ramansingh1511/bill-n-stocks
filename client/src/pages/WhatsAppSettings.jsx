// Settings > WhatsApp: the owner connects the shop's own WhatsApp Business number (Meta's Cloud API), tries it with a
// test message, switches sending on or off, and disconnects. The access key and app secret are typed here once and
// never shown again: the server keeps them encrypted.
import { useState } from 'react';
import { get, patch, post, put } from '../api.js';
import { ErrorBox, Field, Toggle, useLoad, when } from '../ui.jsx';
import { useConfirm } from '../dialog.jsx';
import { EXAMPLES } from '../../../shared/validate.js';

const TEMPLATE_STATUS = {
  APPROVED: ['Approved', 'ok-text'], PENDING: ['Waiting for Meta\'s approval', 'warn'], REJECTED: ['Rejected by Meta', 'bad'],
  PAUSED: ['Paused by Meta', 'bad'], DISABLED: ['Switched off by Meta', 'bad'], MISSING: ['Not found in Meta', 'bad'],
};

export default function WhatsAppSettings({ ctx }) {
  const { data, error, reload } = useLoad(() => get('/shop/whatsapp'), []);
  const [view, setView] = useState(null);
  const [editing, setEditing] = useState(false);
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState('');
  const confirm = useConfirm();
  const w = view || data;
  const after = async (p, message) => {
    setErr(null); setOk('');
    try { const v = await p; setView(v); setOk(message); await ctx.reloadMe(); return v; } catch (e) { setErr(e); return null; }
  };
  if (error) return <section className="card"><h2>WhatsApp</h2><ErrorBox error={error} /></section>;
  if (!w) return <section className="card"><h2>WhatsApp</h2><p className="muted">Loading…</p></section>;
  const tpl = TEMPLATE_STATUS[w.templateStatus];
  return (
    <section className="card wa-settings" aria-label="WhatsApp">
      <h2>WhatsApp</h2>
      <p className="muted">Send bills as a PDF to customers' WhatsApp from this shop's own WhatsApp Business number. Optional: billing works the same without it.</p>
      <ErrorBox error={err} showFields />{ok && <div className="ok" role="status">{ok}</div>}
      {w.connected && !editing ? (
        <>
          <div className="wa-number"><b>{w.verifiedName || 'Connected'}</b> · {w.displayNumber}</div>
          <p className="small muted">Connected by {w.connectedBy} on {when(w.connectedAt)}. Meta charges the shop's own WhatsApp account for each bill sent.</p>
          {w.lastError && <div className="error" role="alert">Last problem: {w.lastError}</div>}
          <div className="wa-template">
            Bill template <code>{w.templateName}</code> ({w.templateLang}): {tpl ? <span className={tpl[1]}>{tpl[0]}</span> : <span className="muted">not checked</span>}
            {w.wabaId && <button type="button" className="btn small" onClick={() => after(post('/shop/whatsapp/template-check'), 'Template status checked with Meta.')}>Check again</button>}
          </div>
          <div className="flag"><div><b>Send bills on WhatsApp</b><div className="small muted">Off stops every send from this shop, on every device.</div></div>
            <Toggle label="Send bills on WhatsApp" on={w.enabled} onChange={(on) => after(patch('/shop/whatsapp', { enabled: on }), on ? 'Sending on WhatsApp is on.' : 'Sending on WhatsApp is off. Nothing is sent until you switch it on again.')} /></div>
          <div className="flag"><div><b>Tick "Send on WhatsApp" on every new bill</b><div className="small muted">The person billing can still untick it. Send only to customers who agreed to get bills on WhatsApp.</div></div>
            <Toggle label={'Tick "Send on WhatsApp" on every new bill'} on={w.sendByDefault} disabled={!w.enabled}
              onChange={(on) => after(patch('/shop/whatsapp', { sendByDefault: on }), on ? 'New bills start with "Send on WhatsApp" ticked.' : 'New bills start with "Send on WhatsApp" not ticked.')} /></div>
          <TestMessage after={after} />
          <details className="wa-hook">
            <summary>Webhook for Sent, Delivered and Read</summary>
            <p className="hint">In Meta's App Dashboard &gt; WhatsApp &gt; Configuration, paste these two, then subscribe to the <b>messages</b> field.</p>
            <Field label="Callback URL" id="wa-url"><input id="wa-url" readOnly value={w.webhookUrl} onFocus={(e) => e.target.select()} /></Field>
            <Field label="Verify token" id="wa-vt"><input id="wa-vt" readOnly value={w.verifyToken} onFocus={(e) => e.target.select()} /></Field>
            {!w.hasAppSecret && <p className="bad small">Add the app secret (Change keys) so the app can check Meta's reports. Without it, bills still go but stay at "Sent".</p>}
          </details>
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
          onSave={async (body) => { const v = await after(put('/shop/whatsapp', body), 'WhatsApp is connected. Send a test message to check it.'); if (v) { setEditing(false); reload(); } }} />
      )}
    </section>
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
  const [v, setV] = useState({ phoneNumberId: w.phoneNumberId || '', wabaId: w.wabaId || '', accessToken: '', appSecret: '',
    templateName: w.templateName || w.template.name, templateLang: w.templateLang || w.template.lang });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const t = w.template;
  return (
    <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); await onSave(v); setBusy(false); }}>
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
          <li>After connecting, paste the Callback URL and Verify token shown here into WhatsApp &gt; Configuration, and subscribe to <b>messages</b>.</li>
        </ol>
      </details>
      <div className="grid2">
        <Field label="Phone number ID" id="wa-pid" hint="Only digits, from WhatsApp > API Setup."><input id="wa-pid" inputMode="numeric" value={v.phoneNumberId} onChange={set('phoneNumberId')} /></Field>
        <Field label="WhatsApp Business Account ID" id="wa-waba" hint="Only digits. Lets the app check the template."><input id="wa-waba" inputMode="numeric" value={v.wabaId} onChange={set('wabaId')} /></Field>
        <Field label="Access key" id="wa-key" hint={w.hasAccessKey ? 'Leave empty to keep the saved key.' : "The system user's key from Meta. It is stored encrypted and never shown again."}>
          <input id="wa-key" type="password" autoComplete="off" spellCheck={false} value={v.accessToken} onChange={set('accessToken')} /></Field>
        <Field label="App secret" id="wa-secret" hint={w.hasAppSecret ? 'Leave empty to keep the saved secret.' : 'From App settings > Basic. Used to check Meta\'s delivery reports.'}>
          <input id="wa-secret" type="password" autoComplete="off" spellCheck={false} value={v.appSecret} onChange={set('appSecret')} /></Field>
        <Field label="Template name" id="wa-tn"><input id="wa-tn" value={v.templateName} onChange={set('templateName')} /></Field>
        <Field label="Template language" id="wa-tl" hint="en, or the code Meta shows, like en_US."><input id="wa-tl" value={v.templateLang} onChange={set('templateLang')} /></Field>
      </div>
      <div className="actions">
        <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Checking with Meta…' : w.connected ? 'Save keys' : 'Connect WhatsApp'}</button>
        {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}
