// A stand-in for Meta's WhatsApp Cloud API, for tests. It answers like Meta on the calls the app makes, keeps what it
// was sent, and can be told to fail in the ways Meta does. Nothing here talks to Meta. All numbers are made up.
import http from 'node:http';
import crypto from 'node:crypto';

export const FAKE = Object.freeze({
  phoneNumberId: '100000000000001', otherPhoneNumberId: '100000000000002', wabaId: '200000000000001',
  token: 'EAAtestkey0000000000000000000000000000ONE', token2: 'EAAtestkey0000000000000000000000000000TWO',
  appSecret: 'a'.repeat(32), displayNumber: '+91 90000 00001', // all made up
});

export async function startMeta() {
  const calls = [];
  const state = {
    tokens: new Map([[FAKE.token, [FAKE.phoneNumberId]], [FAKE.token2, [FAKE.otherPhoneNumberId]]]),
    templates: [{ name: 'bill_document', language: 'en', status: 'APPROVED' }],
    next: [], // one-off behaviours for the next calls to /messages or /media: { on: 'messages'|'media', error?, status?, hangMs?, drop? }
    n: 0,
    registered: new Set(), // numbers registered for sending (POST /{id}/register)
    pins: new Map(), // a number's two-step PIN, once set
    subscribed: new Set(), // WhatsApp accounts the app asked for reports from (POST /{waba}/subscribed_apps)
    failSubscribe: false,
  };
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://x');
    const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
    const call = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), token, body, json: null };
    if (/json/.test(req.headers['content-type'] || '')) try { call.json = JSON.parse(body.toString()); } catch { /* left null */ }
    call.contentType = req.headers['content-type'] || '';
    calls.push(call);
    const send = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const err = (status, code, message = 'error', extra = {}) => send(status, { error: { message, type: 'OAuthException', code, ...extra, fbtrace_id: 'x' } });
    const [first = '', second = ''] = url.pathname.split('/').filter(Boolean);
    const allowed = state.tokens.get(token);
    const kind = second === 'messages' ? 'messages' : second === 'media' ? 'media' : null;
    const k = state.next.findIndex((x) => x.on === (kind || second)); // messages, media, message_templates, register, subscribed_apps
    const special = k >= 0 ? state.next.splice(k, 1)[0] : null;
    if (special?.hangMs) await new Promise((r) => setTimeout(r, special.hangMs));
    if (special?.drop) { req.socket.destroy(); return; }
    if (special?.status && !special.error) return send(special.status, { error: { message: 'Service unavailable' } });
    if (special?.error) return err(special.status || 400, special.error, special.title || 'error');
    if (!allowed) return err(401, 190, 'Invalid OAuth access token');
    if (second === 'subscribed_apps') {
      if (first !== FAKE.wabaId) return err(400, 100, 'Unsupported post request');
      if (state.failSubscribe) return err(403, 200, 'Permissions error');
      if (req.method === 'POST') { state.subscribed.add(first); return send(200, { success: true }); }
      return send(200, { data: state.subscribed.has(first) ? [{ whatsapp_business_api_data: { id: '1', name: 'Bill app' } }] : [] });
    }
    if (second === 'message_templates') {
      if (first !== FAKE.wabaId) return err(400, 100, 'Unsupported get request');
      return send(200, { data: state.templates.filter((t) => t.name === url.searchParams.get('name')) });
    }
    if (!allowed.includes(first)) return err(400, 100, 'Unsupported request: object does not exist or no permission');
    if (second === 'register' && req.method === 'POST') {
      const j = call.json;
      if (j?.messaging_product !== 'whatsapp' || !/^\d{6}$/.test(String(j?.pin || ''))) return err(400, 100, 'Invalid parameter');
      const set = state.pins.get(first);
      if (set && set !== j.pin) return err(400, 133005, 'Two step verification PIN Mismatch');
      state.pins.set(first, j.pin); state.registered.add(first);
      return send(200, { success: true });
    }
    if (!second && req.method === 'GET') return send(200, { display_phone_number: FAKE.displayNumber, verified_name: 'Test Traders', id: first });
    if (kind === 'media' && req.method === 'POST') {
      const text = body.toString('latin1');
      if (!/name="messaging_product"\r\n\r\nwhatsapp/.test(text) || !/Content-Type: application\/pdf/.test(text) || !text.includes('%PDF-')) return err(400, 131053, 'Media upload error');
      call.pdf = body;
      return send(200, { id: `media-${++state.n}` });
    }
    if (kind === 'messages' && req.method === 'POST') {
      const j = call.json;
      if (!state.registered.has(first)) return err(400, 133010, 'Account not registered');
      const t = j?.template;
      const hdr = t?.components?.find((c) => c.type === 'header')?.parameters?.[0];
      const bodyParams = t?.components?.find((c) => c.type === 'body')?.parameters || [];
      if (j?.messaging_product !== 'whatsapp' || j?.type !== 'template' || !/^\d{12}$/.test(j?.to || '')) return err(400, 100, 'Invalid parameter');
      const tpl = state.templates.find((x) => x.name === t?.name && x.language === t?.language?.code);
      if (!tpl || tpl.status === 'PENDING' || tpl.status === 'REJECTED') return err(404, 132001, 'Template name does not exist in the translation');
      if (tpl.status === 'PAUSED') return err(400, 132015, 'Template is paused');
      if (tpl.status === 'DISABLED') return err(400, 132016, 'Template is disabled');
      if (hdr?.type !== 'document' || !/^media-\d+$/.test(hdr.document?.id || '') || !/\.pdf$/.test(hdr.document?.filename || '')) return err(400, 132012, 'Parameter format does not match');
      if (bodyParams.length !== 4 || bodyParams.some((p) => p.type !== 'text' || !p.text || /[\n\t]| {5}/.test(p.text))) return err(400, 132000, 'Number of parameters does not match');
      const id = `wamid.TEST${++state.n}`;
      call.wamid = id;
      return send(200, { messaging_product: 'whatsapp', contacts: [{ input: j.to, wa_id: j.to }], messages: [{ id }] });
    }
    return err(400, 100, 'Unknown path');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, calls, state,
    sends: () => calls.filter((c) => c.path.endsWith('/messages') && c.wamid),
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  };
}

/** A status report as Meta posts it, signed with `secret` like Meta signs with the app secret. */
export function statusReport({ phoneNumberId = FAKE.phoneNumberId, wamid, status, timestamp, errors } = {}) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: FAKE.wabaId, changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp', metadata: { display_phone_number: '919000000001', phone_number_id: phoneNumberId },
      statuses: [{ id: wamid, status, timestamp: String(timestamp), recipient_id: '919876543210', ...(errors ? { errors } : {}) }],
    } }] }],
  };
}
export const sign = (raw, secret = FAKE.appSecret) => `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
