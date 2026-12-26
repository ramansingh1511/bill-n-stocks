// Bills on WhatsApp, through each shop's own WhatsApp Business account (Meta's Cloud API).
//
// - The owner connects the shop's own number in Settings. Its access key and app secret are stored encrypted and never
//   leave the server; every call reads the setup of the signed-in person's own shop, so one shop can't use another's.
// - A bill is sent only when someone chooses it for that bill. Sending runs after the bill is saved, in the background:
//   it never slows, blocks or undoes the save.
// - At most one send of a bill waits or runs at a time (enforced by the database), and a repeated request returns the
//   first one, so a double tap, a retry or two devices can't send it twice. A send cut off where Meta may already have
//   taken it is marked "not sure", never resent by itself.
// - Meta reports Sent, Delivered, Read or Failed to the shop's own webhook address; each report's signature is checked
//   with that shop's app secret, and a status only ever moves forward.
import crypto from 'node:crypto';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { formatPaise } from '../../shared/gst.js';
import { whatsappNumber } from '../../shared/validate.js';
import { MetaError, explainMetaError } from './whatsapp/meta.js';

export const BILL_TEMPLATE = Object.freeze({
  name: 'bill_document',
  lang: 'en',
  category: 'UTILITY',
  header: 'DOCUMENT',
  body: 'Hello {{1}}, thank you for shopping at {{2}}. Your bill {{3}} for {{4}} is attached as a PDF.',
  example: ['Ravi', 'Gwalior Traders', 'GST/26-27/0001', '₹12,200.00'],
});

const LABEL = { queued: 'Sending', sending: 'Sending', accepted: 'Sent', sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Failed', unknown: 'Not sure it went' };
const RANK = { queued: 0, sending: 1, accepted: 2, sent: 3, delivered: 4, read: 5 };
const STUCK_MS = 2 * 60_000;
const NOT_SURE = "The app stopped while sending, so it can't tell whether the bill went. Ask the customer before pressing Send again, so they don't get it twice.";

const show = (to) => (to?.length === 12 ? `+91 ${to.slice(2, 7)} ${to.slice(7)}` : to);
export const publicMessage = (m) => m && ({
  id: m.id, to: show(m.to), status: m.status, label: LABEL[m.status], error: m.errorText || '', errorCode: m.errorCode,
  createdAt: m.createdAt, createdByName: m.createdByName, updatedAt: m.updatedAt, done: !['queued', 'sending'].includes(m.status),
});
/** One line of text for a template field: Meta refuses new lines, tabs and long runs of spaces. */
const field = (s, max = 60) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, max) || '-';
const randomId = (bytes) => crypto.randomBytes(bytes).toString('base64url');

export function createWhatsappService({ settings, shopRepos, cache, box, clock, log = console, meta, renderPdf, audit, appOrigin = () => '' }) {
  const jobs = new Set();
  const track = (p) => { jobs.add(p); p.finally(() => jobs.delete(p)); return p; };

  const ready = (s) => Boolean(s && s.enabled);
  const tokenOf = (s) => box.open(s.tokenEnc);

  function view(s) {
    if (!s) return { connected: false, template: BILL_TEMPLATE };
    return {
      connected: true, phoneNumberId: s.phoneNumberId, wabaId: s.wabaId, displayNumber: s.displayNumber, verifiedName: s.verifiedName,
      templateName: s.templateName, templateLang: s.templateLang, templateStatus: s.templateStatus, enabled: s.enabled,
      sendByDefault: s.sendByDefault, lastError: s.lastError, connectedAt: s.connectedAt, connectedBy: s.connectedBy,
      hasAccessKey: Boolean(s.tokenEnc), hasAppSecret: Boolean(s.appSecretEnc),
      webhookUrl: `${appOrigin()}/api/whatsapp/hook/${s.hookId}`, verifyToken: s.verifyToken, template: BILL_TEMPLATE,
    };
  }

  function invoiceParams(inv) {
    return [field(inv.buyer?.name && inv.buyer.name !== 'Cash customer' ? inv.buyer.name : 'Customer'), field(inv.seller?.name), field(inv.number), field(`₹${formatPaise(inv.totalPaise)}`)];
  }
  const fileName = (inv) => `Bill-${String(inv.number).replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`;

  /** Uploads the bill's PDF and sends the template. Throws MetaError. */
  async function deliver(s, inv, to) {
    const token = tokenOf(s);
    const pdf = await renderPdf(inv);
    const mediaId = await meta.uploadPdf({ phoneNumberId: s.phoneNumberId, token, pdf, filename: fileName(inv) });
    // Disconnected or switched off while the PDF was going up: stop before anything reaches the customer.
    const now = await settings.get(s.shopId);
    if (!ready(now) || now.phoneNumberId !== s.phoneNumberId) throw new MetaError({ kind: 'other', reason: 'WhatsApp was disconnected or switched off in Settings before the bill went, so it was not sent.' });
    return meta.sendBill({ phoneNumberId: s.phoneNumberId, token, to, template: { name: s.templateName, lang: s.templateLang }, mediaId, filename: fileName(inv), params: invoiceParams(inv) });
  }

  /** Sends one waiting message. Safe to call twice or from two places: only the one that claims it sends. */
  async function process(shopId, id) {
    const { invoices, whatsapp } = await shopRepos(shopId);
    if (!(await whatsapp.claim(shopId, id, clock.now()))) return;
    const m = await whatsapp.byId(shopId, id);
    const fail = (text, code = null, status = 'failed') => whatsapp.finish(shopId, id, status, { code, text }, clock.now());
    try {
      const s = await settings.get(shopId);
      if (!ready(s)) { await fail(s ? 'Sending on WhatsApp is switched off in Settings, so the bill was not sent.' : 'WhatsApp is not connected for this shop any more, so the bill was not sent.'); return; }
      const inv = await invoices.get(shopId, m.invoiceId);
      if (!inv) { await fail('The bill was not found.'); return; }
      if (inv.status === 'cancelled') { await fail('The bill was cancelled before it went, so it was not sent.'); return; }
      const wamid = await deliver(s, { ...inv, seller: inv.seller }, m.to);
      await whatsapp.accepted(shopId, id, wamid, clock.now());
    } catch (err) {
      if (err instanceof MetaError) {
        await fail(err.reason, err.code, err.maybeSent ? 'unknown' : 'failed');
        if (['auth', 'permission', 'payment', 'account', 'template'].includes(err.kind)) await settings.setLastError(shopId, err.reason, clock.now()).catch(() => {});
      } else {
        log.error(`WhatsApp send for a bill of shop ${shopId} failed: ${String(err?.message || err).slice(0, 200)}`);
        await fail("The bill couldn't be prepared for sending. Press Send again; if it keeps happening, tell the administrator.").catch(() => {});
      }
    }
  }
  const schedule = (shopId, id) => track(new Promise((resolve) => setImmediate(resolve)).then(() => process(shopId, id)).catch((err) => log.error(`WhatsApp: ${String(err?.message || err).slice(0, 200)}`)));

  async function ownSettings(user) { return settings.get(user.shopId); }

  return {
    BILL_TEMPLATE,
    /** For the page: is sending possible, and is "Send on WhatsApp" ticked on new bills? */
    async status(user) {
      const s = await ownSettings(user);
      return { ready: ready(s), sendByDefault: Boolean(s?.enabled && s?.sendByDefault) };
    },
    async get(user) { return view(await ownSettings(user)); },

    /** Connects (or reconnects) the shop's own WhatsApp number. A blank key or secret keeps the saved one. */
    async connect(user, body) {
      const b = body || {};
      const phoneNumberId = String(b.phoneNumberId ?? '').replace(/\s/g, '');
      const wabaId = String(b.wabaId ?? '').replace(/\s/g, '');
      const fields = {};
      if (!/^\d{5,25}$/.test(phoneNumberId)) fields.phoneNumberId = 'Copy the "Phone number ID" from Meta: a long number, only digits.';
      if (wabaId && !/^\d{5,25}$/.test(wabaId)) fields.wabaId = 'Copy the "WhatsApp Business Account ID" from Meta: a long number, only digits.';
      const old = await ownSettings(user);
      const token = String(b.accessToken ?? '').trim();
      const secret = String(b.appSecret ?? '').trim();
      if (!token && !old) fields.accessToken = 'Paste the access key (a long code) from Meta.';
      if (token && (!/^[A-Za-z0-9_\-.|]{20,1000}$/.test(token))) fields.accessToken = 'That does not look like an access key from Meta. Copy the whole key, with no spaces.';
      if (secret && !/^[A-Za-z0-9]{16,128}$/.test(secret)) fields.appSecret = 'The app secret is a code of letters and digits from Meta (App settings > Basic > App secret).';
      const templateName = String(b.templateName || BILL_TEMPLATE.name).trim();
      const templateLang = String(b.templateLang || BILL_TEMPLATE.lang).trim();
      if (!/^[a-z0-9_]{1,512}$/.test(templateName)) fields.templateName = 'A template name has small letters, digits and _ only, like bill_document.';
      if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(templateLang)) fields.templateLang = 'Use the language code of the template, like en or en_US.';
      if (Object.keys(fields).length) throw badRequest('Check the highlighted WhatsApp details.', { fields });
      const tokenEnc = token ? box.seal(token) : old.tokenEnc;
      const useToken = token || tokenOf(old);
      let info;
      try {
        info = await meta.phoneInfo({ phoneNumberId, token: useToken });
      } catch (err) {
        if (!(err instanceof MetaError)) throw err;
        const f = err.kind === 'auth' || err.kind === 'permission' ? { accessToken: err.reason } : err.code === 100 ? { phoneNumberId: 'Meta has no number with this id for this access key.' } : {};
        throw badRequest(err.code === 100 ? "Meta has no WhatsApp number with this phone number id that this access key can use. Check both in Meta's WhatsApp > API Setup page." : err.reason, { fields: f });
      }
      let templateStatus = '';
      if (wabaId) templateStatus = await meta.templateStatus({ wabaId, token: useToken, name: templateName, lang: templateLang }).catch(() => '');
      const now = clock.now();
      await settings.save({
        shopId: user.shopId, phoneNumberId, wabaId, displayNumber: info.displayNumber, verifiedName: info.verifiedName, tokenEnc,
        appSecretEnc: secret ? box.seal(secret) : (old?.appSecretEnc || ''), hookId: old?.hookId || randomId(18), verifyToken: old?.verifyToken || randomId(18),
        templateName, templateLang, templateStatus, enabled: true, sendByDefault: old?.sendByDefault || false, connectedBy: user.name,
      }, now);
      await audit.add({ shopId: user.shopId, userId: user.id, userName: user.name, action: old ? 'whatsapp_updated' : 'whatsapp_connected', target: info.displayNumber, now });
      return view(await ownSettings(user));
    },

    async setOptions(user, body) {
      const s = await ownSettings(user);
      if (!s) throw badRequest('Connect WhatsApp first.');
      const patch = {};
      if (typeof body?.enabled === 'boolean') patch.enabled = body.enabled;
      if (typeof body?.sendByDefault === 'boolean') patch.sendByDefault = body.sendByDefault;
      await settings.setOptions(user.shopId, patch, clock.now());
      await audit.add({ shopId: user.shopId, userId: user.id, userName: user.name, action: 'whatsapp_options', target: s.displayNumber, detail: patch, now: clock.now() });
      return view(await ownSettings(user));
    },

    async checkTemplate(user) {
      const s = await ownSettings(user);
      if (!s) throw badRequest('Connect WhatsApp first.');
      if (!s.wabaId) throw badRequest('Add the WhatsApp Business Account ID first, so the app can look up the template.');
      try {
        const status = await meta.templateStatus({ wabaId: s.wabaId, token: tokenOf(s), name: s.templateName, lang: s.templateLang });
        await settings.setTemplateStatus(user.shopId, status, clock.now());
      } catch (err) { if (err instanceof MetaError) throw badRequest(err.reason); throw err; }
      return view(await ownSettings(user));
    },

    /** Sends a sample bill (marked TEST) to a number the owner gives, straight away, to try the setup. Nothing is saved. */
    async sendTest(user, body) {
      const s = await ownSettings(user);
      if (!s) throw badRequest('Connect WhatsApp first.');
      const n = whatsappNumber(body?.phone);
      if (n.error) throw badRequest(n.error, { fields: { phone: n.error } });
      const { shop } = await cache.get(user.shopId);
      const sample = {
        number: 'TEST-0001', date: new Date(clock.now()).toISOString().slice(0, 10), taxMode: 'none', status: 'saved', placeOfSupply: shop.stateCode,
        seller: { ...shop, declaration: 'This is a test message from the billing app. It is not a real bill.' }, buyer: { name: 'Test customer', stateCode: shop.stateCode },
        items: [{ pos: 1, description: 'Test item: not a real bill', hsn: '', unit: 'No.', qtyMilli: 1000, ratePaise: 100, taxablePaise: 100, gstRateBp: 0, amountPaise: 100, serials: [] }],
        taxablePaise: 100, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, roundOffPaise: 0, totalPaise: 100, meta: {}, note: 'TEST',
      };
      try {
        await deliver({ ...s, enabled: true }, sample, n.to);
      } catch (err) {
        if (err instanceof MetaError) throw badRequest(err.reason, { metaCode: err.code });
        throw err;
      }
      await settings.setLastError(user.shopId, '', clock.now());
      return { ok: true, to: n.shown };
    },

    async disconnect(user) {
      const s = await ownSettings(user);
      if (!s) return view(null);
      await settings.remove(user.shopId);
      await audit.add({ shopId: user.shopId, userId: user.id, userName: user.name, action: 'whatsapp_disconnected', target: s.displayNumber, now: clock.now() });
      return view(null);
    },

    /**
     * Queues the bill for sending to `phone`. requestKey makes a repeated request return the first attempt. A bill
     * already sent needs again: true, so a second message is always on purpose.
     */
    async send(user, invoiceId, body) {
      const s = await ownSettings(user);
      if (!s) throw badRequest('WhatsApp is not connected for this shop. The owner can connect it in Settings > WhatsApp.');
      if (!s.enabled) throw badRequest('Sending on WhatsApp is switched off in Settings.');
      const n = whatsappNumber(body?.phone);
      if (n.error) throw badRequest(n.error, { fields: { phone: n.error } });
      const requestKey = String(body?.requestKey || '');
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(requestKey)) throw badRequest('Reload the page and try again (request key missing).');
      const { invoices, whatsapp } = await shopRepos(user.shopId);
      const inv = await invoices.get(user.shopId, String(invoiceId));
      if (!inv) throw notFound('That bill does not exist.');
      const earlier = await whatsapp.forInvoice(user.shopId, inv.id);
      const same = earlier.find((m) => m.requestKey === requestKey);
      if (same) return { message: publicMessage(same), messages: earlier.map(publicMessage) };
      if (inv.status === 'cancelled') throw badRequest('This bill is cancelled, so it is not sent.');
      if (earlier.some((m) => m.status === 'queued' || m.status === 'sending')) throw conflict('whatsapp_busy', 'This bill is being sent right now. Wait for it to finish.');
      const went = earlier.find((m) => ['accepted', 'sent', 'delivered', 'read', 'unknown'].includes(m.status));
      if (went && body?.again !== true) {
        throw conflict('whatsapp_already_sent', went.status === 'unknown'
          ? `An earlier send to ${show(went.to)} may have gone. Ask the customer, then press Send again to send it anyway.`
          : `This bill was already sent on WhatsApp to ${show(went.to)}. Press Send again to send it once more.`, { to: show(went.to) });
      }
      const added = await whatsapp.add({ id: randomId(12), shopId: user.shopId, invoiceId: inv.id, requestKey, to: n.to, createdBy: user.id, createdByName: user.name, now: clock.now() });
      if (!added) throw conflict('whatsapp_busy', 'This bill is being sent right now. Wait for it to finish.');
      if (added.created) schedule(user.shopId, added.message.id);
      const all = await whatsapp.forInvoice(user.shopId, inv.id);
      return { message: publicMessage(added.message), messages: all.map(publicMessage) };
    },

    async list(user, invoiceId) {
      const { invoices, whatsapp } = await shopRepos(user.shopId);
      const inv = await invoices.get(user.shopId, String(invoiceId));
      if (!inv) throw notFound('That bill does not exist.');
      return { messages: (await whatsapp.forInvoice(user.shopId, inv.id)).map(publicMessage) };
    },

    // ---- Meta's webhook ---------------------------------------------------------------------------------------------
    /** Meta's check when the owner registers the webhook: echo the challenge only for this shop's verify token. */
    async verifyHook(hookId, q) {
      const s = await settings.byHook(hookId);
      if (!s || q['hub.mode'] !== 'subscribe' || typeof q['hub.verify_token'] !== 'string') return null;
      const a = Buffer.from(q['hub.verify_token']); const b = Buffer.from(s.verifyToken);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
      return String(q['hub.challenge'] ?? '').slice(0, 200);
    },

    /** A status report from Meta. Returns the HTTP status to answer with. */
    async receiveHook(hookId, raw, signature) {
      const s = await settings.byHook(hookId);
      if (!s || !s.appSecretEnc) return 404;
      const want = crypto.createHmac('sha256', box.open(s.appSecretEnc)).update(raw).digest();
      const got = Buffer.from(String(signature || '').replace(/^sha256=/, ''), 'hex');
      if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return 401;
      let body;
      try { body = JSON.parse(raw.toString('utf8')); } catch { return 400; }
      const { whatsapp } = await shopRepos(s.shopId);
      for (const entry of Array.isArray(body?.entry) ? body.entry : []) {
        for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
          const v = change?.value;
          if (String(v?.metadata?.phone_number_id) !== s.phoneNumberId) continue; // another number's report: not this shop's
          for (const st of Array.isArray(v?.statuses) ? v.statuses : []) {
            const m = st?.id ? await whatsapp.byWamid(s.shopId, st.id) : null;
            if (!m) continue;
            const to = String(st.status);
            const at = Number(st.timestamp) * 1000 || clock.now();
            let ok = false;
            if (to === 'failed') ok = ['accepted', 'sent'].includes(m.status);
            else if (to in RANK && RANK[to] >= RANK.sent) ok = m.status in RANK && RANK[to] > RANK[m.status];
            if (!ok) continue; // repeated, late or out of order: the newer status stays
            const e = Array.isArray(st.errors) ? st.errors[0] : null;
            let text = '';
            if (to === 'failed') {
              text = explainMetaError(e?.code, e?.title || e?.message, { template: { name: s.templateName, lang: s.templateLang } }).reason;
            }
            await whatsapp.setStatus(s.shopId, m.rowId, m.status, to, { code: e?.code ?? null, text }, at, clock.now());
          }
        }
      }
      return 200;
    },

    /** Picks up sends left waiting (a restart, a sleeping server) and marks sends cut off midway as "not sure". */
    async sweep() {
      for (const shopId of await settings.enabledShopIds()) {
        try {
          const { whatsapp } = await shopRepos(shopId);
          for (const m of await whatsapp.stuck(shopId, clock.now() - STUCK_MS)) {
            await whatsapp.finish(shopId, m.id, 'unknown', { text: NOT_SURE }, clock.now());
          }
          for (const m of await whatsapp.waiting(shopId)) schedule(shopId, m.id);
        } catch (err) { log.error(`WhatsApp sweep, shop ${shopId}: ${String(err?.message || err).slice(0, 200)}`); }
      }
      await this.drain();
    },
    /** Waits for sends under way (tests, and a clean stop). */
    async drain() { while (jobs.size) await Promise.allSettled([...jobs]); },
  };
}
