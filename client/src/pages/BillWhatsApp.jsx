// The bill's WhatsApp box: where it went and what happened (Sending, Sent, Delivered, Read, Failed or Not sure), with
// Send on WhatsApp or Send again. Shown when the shop has WhatsApp on, or when this bill was ever sent.
import { useEffect, useRef, useState } from 'react';
import { get, newClientKey, post } from '../api.js';
import { ErrorBox, Field, useLoad, when } from '../ui.jsx';
import { useConfirm } from '../dialog.jsx';
import { EXAMPLES, whatsappNumber } from '../../../shared/validate.js';

const TONE = { Sending: 'muted', 'Given to WhatsApp, not confirmed yet': 'muted', Sent: 'ok-text', Delivered: 'ok-text', Read: 'ok-text', Failed: 'bad', 'Not sure it went': 'warn' };

export default function BillWhatsApp({ ctx, inv }) {
  const ready = Boolean(ctx.me.whatsapp?.ready);
  const connected = Boolean(ctx.me.whatsapp?.connected);
  const { data, reload } = useLoad(() => get(`/invoices/${inv.id}/whatsapp`), [inv.id]);
  const list = data?.messages || [];
  const last = list[0];
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note] = useState(() => { const k = `wa-note-${inv.id}`; const v = window.sessionStorage.getItem(k); window.sessionStorage.removeItem(k); return v; });
  const confirm = useConfirm();
  const filled = useRef(false);
  useEffect(() => { // start from the number it last went to, or the customer's
    if (filled.current || !data) return;
    filled.current = true;
    setPhone(last?.to || inv.buyer?.phone || '');
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { // follow a send under way, and Meta's reports for a while after
    if (!last || (last.done && Date.now() - last.updatedAt > 10 * 60_000)) return undefined;
    const t = setInterval(reload, last.done ? 15_000 : 2_000);
    return () => clearInterval(t);
  }, [last?.id, last?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ready && !connected && !list.length && !note) return null;
  async function send(again = false, requestKey = newClientKey()) {
    setErr(null);
    const n = whatsappNumber(phone);
    if (n.error) { setErr({ message: n.error }); return; }
    setBusy(true);
    try {
      await post(`/invoices/${inv.id}/whatsapp`, { phone, requestKey, again });
      reload();
    } catch (e) {
      if (e.code === 'whatsapp_already_sent') {
        const yes = await confirm({ title: 'Send this bill again?', body: `${e.message.replace(/ Press Send again.*$/, '')} The customer will get it a second time.`, confirmLabel: 'Send again', cancelLabel: 'Don\'t send' });
        if (yes) { setBusy(false); await send(true, requestKey); return; }
      } else setErr(e);
    } finally { setBusy(false); }
  }
  const sending = last && !last.done;
  return (
    <section className="card wa-box no-print" aria-label="WhatsApp">
      <h2>WhatsApp</h2>
      {note && !last && <div className="error" role="alert">The bill is saved, but it was not sent on WhatsApp: {note}</div>}
      {last && (
        <div className="wa-status" role="status" aria-live="polite">
          <span className={TONE[last.label]}><b>{last.label}</b></span> to {last.to}
          <span className="small muted"> · {when(last.createdAt)} by {last.createdByName}</span>
          {last.error && <div className={last.status === 'unknown' ? 'warn small' : 'bad small'}>{last.error}</div>}
        </div>
      )}
      {list.length > 1 && (
        <details className="small"><summary>Earlier sends ({list.length - 1})</summary>
          <ul>{list.slice(1).map((m) => <li key={m.id}>{m.label} to {m.to} · {when(m.createdAt)}{m.error ? `: ${m.error}` : ''}</li>)}</ul>
        </details>
      )}
      {inv.status === 'saved' && inv.editedAt && (() => { const went = list.find((m) => m.status !== 'failed'); return went && went.createdAt < inv.editedAt; })() && (
        <p className="warn small" role="status">This bill was changed after it was sent on WhatsApp, so the customer has the bill as it was. Send it again to give them the new one.</p>
      )}
      <ErrorBox error={err} />
      {ready && inv.status === 'saved' && (
        <div className="wa-send">
          <Field label="Customer's WhatsApp number" id="wa-bill-phone" hint="Send only to customers who agreed to get their bill on WhatsApp.">
            <input id="wa-bill-phone" inputMode="tel" placeholder={EXAMPLES.mobile} value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
          <button type="button" className="btn" disabled={busy || sending} onClick={() => send(false)}>
            {sending ? 'Sending…' : last ? 'Send again' : 'Send on WhatsApp'}
          </button>
        </div>
      )}
      {last && ['failed', 'unknown'].includes(last.status) && ctx.isOwner && inv.status === 'saved' && (last.dismissed
        ? <p className="small muted">Marked done: this bill no longer shows in the WhatsApp notice.</p>
        : <button type="button" className="link-btn" onClick={async () => {
          try { await post(`/invoices/${inv.id}/whatsapp/dismiss`, {}); reload(); } catch (e) { setErr(e); }
        }}>Done, don't show again</button>)}
      {!ready && connected && <p className="small muted">Bills aren't sent on WhatsApp right now: it is waiting for the shop owner{ctx.isOwner ? ' (see Settings > WhatsApp)' : ''}.</p>}
      {!ready && !connected && list.length > 0 && <p className="small muted">WhatsApp is not connected for this shop.</p>}
      {inv.status === 'cancelled' && list.length > 0 && <p className="small muted">This bill is cancelled. A bill already sent can't be taken back from the customer's WhatsApp.</p>}
    </section>
  );
}
