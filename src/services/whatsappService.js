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

// "accepted": Meta took the request, but no report has said it was sent yet, so it is not shown as Sent.
const LABEL = { queued: 'Sending', sending: 'Sending', accepted: 'Given to WhatsApp, not confirmed yet', sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Failed', unknown: 'Not sure it went' };
const RANK = { queued: 0, sending: 1, accepted: 2, sent: 3, delivered: 4, read: 5 };
const STUCK_MS = 2 * 60_000;
const NOT_SURE = "The app stopped while sending, so it can't tell whether the bill went. Ask the customer before pressing Send again, so they don't get it twice.";

const show = (to) => (to?.length === 12 ? `+91 ${to.slice(2, 7)} ${to.slice(7)}` : to);
export const publicMessage = (m) => m && ({
  id: m.id, to: show(m.to), status: m.status, label: LABEL[m.status], error: m.errorText || '', errorCode: m.errorCode,
  createdAt: m.createdAt, createdByName: m.createdByName, updatedAt: m.updatedAt, dismissed: Boolean(m.dismissedAt), done: !['queued', 'sending'].includes(m.status),
});
/** One line of text for a template field: Meta refuses new lines, tabs and long runs of spaces. */
const field = (s, max = 60) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, max) || '-';
const randomId = (bytes) => crypto.randomBytes(bytes).toString('base64url');

export function createWhatsappService({ settings, shopRepos, cache, box, clock, log = console, meta, renderPdf, audit, appOrigin = () => '' }) {
  const jobs = new Set();
  const track = (p) => { jobs.add(p); p.finally(() => jobs.delete(p)); return p; };

  /** Why bills can't go now, even with sending switched on: the number isn't registered, or the template isn't usable. */
  const blockers = (s) => {
    if (!s) return [];
    const out = [];
    if (!s.registeredAt) out.push('The number is not registered for sending yet. Press Change keys, type the 6-digit PIN and save.');
    const t = s.templateStatus;
    if (t === 'APPROVED') return out;
    if (!t) out.push(`The app couldn't confirm with Meta that the bill template "${s.templateName}" is approved${s.templateError ? `: ${s.templateError}` : '.'} It checks again by itself every few minutes, or the owner can press Check again.`);
    else if (t === 'PENDING') out.push(`Meta hasn't approved the bill template "${s.templateName}" yet. Press Check again once Meta shows it as Approved.`);
    else if (t === 'REJECTED') out.push(`Meta rejected the bill template "${s.templateName}". Submit it again exactly as the steps say, then press Check again.`);
    else if (t === 'PAUSED') out.push(`Meta has paused the bill template "${s.templateName}". Press Check again once Meta lifts the pause.`);
    else if (t === 'DISABLED') out.push(`Meta has switched off the bill template "${s.templateName}". Submit a new one and enter its name under Change keys.`);
    else if (t === 'MISSING') out.push(`Meta has no template "${s.templateName}" (${s.templateLang}) for this account. Create it as the steps say, then press Check again.`);
    else out.push(`Meta shows the bill template "${s.templateName}" as "${t}", not Approved. Bills go once Meta approves it; the app checks again by itself every few minutes.`);
    return out;
  };
  const ready = (s) => Boolean(s && s.enabled && !blockers(s).length);
  const tokenOf = (s) => box.open(s.tokenEnc);

  function view(s) {
    if (!s) return { connected: false, template: BILL_TEMPLATE };
    return {
      connected: true, phoneNumberId: s.phoneNumberId, wabaId: s.wabaId, displayNumber: s.displayNumber, verifiedName: s.verifiedName,
      templateName: s.templateName, templateLang: s.templateLang, templateStatus: s.templateStatus, enabled: s.enabled,
      sendByDefault: s.sendByDefault, lastError: s.lastError, lastErrorAt: s.lastErrorAt, connectedAt: s.connectedAt, connectedBy: s.connectedBy,
      registeredAt: s.registeredAt, subscribedAt: s.subscribedAt, subscribeError: s.subscribeError,
      hookVerifiedAt: s.hookVerifiedAt, hookOkAt: s.hookOkAt, hookBadAt: s.hookBadAt, blockers: blockers(s), canSend: ready(s),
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
      if (!ready(s)) {
        await fail(!s ? 'WhatsApp is not connected for this shop any more, so the bill was not sent.'
          : !s.enabled ? 'Sending on WhatsApp is switched off in Settings, so the bill was not sent.' : `The bill was not sent. ${blockers(s)[0]}`);
        return;
      }
      const inv = await invoices.get(shopId, m.invoiceId);
      if (!inv) { await fail('The bill was not found.'); return; }
      if (inv.status === 'cancelled') { await fail('The bill was cancelled before it went, so it was not sent.'); return; }
      const wamid = await deliver(s, { ...inv, seller: inv.seller }, m.to);
      await whatsapp.accepted(shopId, id, wamid, clock.now());
      await repaired(shopId, m.claimedAt ?? clock.now()).catch(() => {});
    } catch (err) {
      if (err instanceof MetaError) {
        await fail(err.reason, err.code, err.maybeSent ? 'unknown' : 'failed');
        if (['auth', 'permission', 'payment', 'account', 'template'].includes(err.kind)) await settings.setLastError(shopId, err.reason, clock.now()).catch(() => {});
        if (err.kind === 'template') await recheckTemplate(shopId).catch(() => {}); // a paused or missing template stops the next bills
        if (err.code === 133010) await settings.setRegistered(shopId, null, clock.now()).catch(() => {}); // Meta says the number isn't registered
      } else {
        log.error(`WhatsApp send for a bill of shop ${shopId} failed: ${String(err?.message || err).slice(0, 200)}`);
        await fail("The bill couldn't be prepared for sending. Press Send again; if it keeps happening, tell the administrator.").catch(() => {});
      }
    }
  }
  const schedule = (shopId, id) => track(new Promise((resolve) => setImmediate(resolve)).then(() => process(shopId, id)).catch((err) => log.error(`WhatsApp: ${String(err?.message || err).slice(0, 200)}`)));

  async function ownSettings(user) { return settings.get(user.shopId); }

  /** Asks Meta for the template's status again (by itself while it isn't approved, and after a bill failed over it). */
  async function recheckTemplate(shopId) {
    const s = await settings.get(shopId);
    if (!s?.wabaId) return;
    const asked = { name: s.templateName, lang: s.templateLang, wabaId: s.wabaId, startedAt: clock.now() };
    try {
      await settings.setTemplateStatus(shopId, await meta.templateStatus({ wabaId: s.wabaId, token: tokenOf(s), name: s.templateName, lang: s.templateLang }), clock.now(), '', asked);
    } catch (err) {
      if (!(err instanceof MetaError)) throw err;
      await settings.setTemplateStatus(shopId, null, clock.now(), err.reason, asked);
    }
  }
  /**
   * A bill went through again: a shop-wide problem recorded before (a key, the balance) is over. Only a bill sent after
   * the problem was recorded proves that; a late report about an older bill doesn't.
   */
  async function repaired(shopId, sentAt) {
    const s = await settings.get(shopId);
    if (s?.lastError && (!s.lastErrorAt || sentAt >= s.lastErrorAt)) await settings.setLastError(shopId, '', clock.now());
  }

  return {
    BILL_TEMPLATE,
    /** For the page: is sending possible, and is "Send on WhatsApp" ticked on new bills? */
    async status(user) {
      const s = await ownSettings(user);
      return { connected: Boolean(s), ready: ready(s), sendByDefault: Boolean(s?.enabled && s?.sendByDefault) };
    },
    async get(user) { return view(await ownSettings(user)); },

    /** Connects (or reconnects) the shop's own WhatsApp number. A blank key or secret keeps the saved one. */
    async connect(user, body) {
      const b = body || {};
      const phoneNumberId = String(b.phoneNumberId ?? '').replace(/\s/g, '');
      const wabaId = String(b.wabaId ?? '').replace(/\s/g, '');
      const fields = {};
      if (!/^\d{5,25}$/.test(phoneNumberId)) fields.phoneNumberId = 'Copy the "Phone number ID" from Meta: a long number, only digits.';
      if (!wabaId) fields.wabaId = 'Copy the "WhatsApp Business Account ID" from Meta (WhatsApp > API Setup). It is needed for the template and the delivery reports.';
      else if (!/^\d{5,25}$/.test(wabaId)) fields.wabaId = 'Copy the "WhatsApp Business Account ID" from Meta: a long number, only digits.';
      const old = await ownSettings(user);
      // The number is registered for sending when it is new to this app, changed, never registered here, or on request.
      const pin = String(b.pin ?? '').replace(/\s/g, '');
      const mustRegister = !old || old.phoneNumberId !== phoneNumberId || !old.registeredAt || b.registerAgain === true;
      if (mustRegister && !/^\d{6}$/.test(pin)) fields.pin = pin ? 'The PIN is 6 digits.' : 'Type a 6-digit PIN. The app uses it to register the number for sending. Keep it safe: it is the number\'s two-step verification PIN.';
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
      let registeredAt = old?.phoneNumberId === phoneNumberId ? old.registeredAt : null;
      if (mustRegister) {
        try {
          await meta.register({ phoneNumberId, token: useToken, pin });
          registeredAt = clock.now();
        } catch (err) {
          if (!(err instanceof MetaError)) throw err;
          throw badRequest(`The number could not be registered for sending, so nothing was changed. ${err.reason}`, { fields: { pin: err.reason } });
        }
      }
      // Delivery reports: Meta sends them only to apps subscribed to the WhatsApp account.
      let subscribedAt = null; let subscribeError = '';
      try { await meta.subscribe({ wabaId, token: useToken }); subscribedAt = clock.now(); } catch (err) {
        if (!(err instanceof MetaError)) throw err;
        subscribeError = `The app couldn't ask Meta for delivery reports: ${err.reason}`;
      }
      let templateStatus = ''; let templateError = '';
      try { templateStatus = await meta.templateStatus({ wabaId, token: useToken, name: templateName, lang: templateLang }); } catch (err) {
        if (!(err instanceof MetaError)) throw err;
        templateError = err.code === 100 ? 'Meta has no WhatsApp Business Account with this ID that this access key can use. Check the ID in WhatsApp > API Setup.' : err.reason;
        // A short outage while changing keys doesn't stop a shop whose template was already approved.
        if (old && old.templateStatus === 'APPROVED' && old.templateName === templateName && old.templateLang === templateLang && old.wabaId === wabaId) templateStatus = 'APPROVED';
      }
      const now = clock.now();
      await settings.save({
        shopId: user.shopId, phoneNumberId, wabaId, displayNumber: info.displayNumber, verifiedName: info.verifiedName, tokenEnc,
        appSecretEnc: secret ? box.seal(secret) : (old?.appSecretEnc || ''), hookId: old?.hookId || randomId(18), verifyToken: old?.verifyToken || randomId(18),
        // The owner's own choice of on or off stays as it was when the keys change.
        templateName, templateLang, templateStatus, enabled: old ? old.enabled : true, sendByDefault: old?.sendByDefault || false, connectedBy: user.name,
        registeredAt, subscribedAt, subscribeError, templateCheckedAt: now, templateError,
      }, now);
      await audit.add({ shopId: user.shopId, userId: user.id, userName: user.name, action: old ? 'whatsapp_updated' : 'whatsapp_connected', target: info.displayNumber, now });
      const v = view(await ownSettings(user));
      // What is true now, in one line for the owner.
      v.notice = old && !old.enabled ? 'Keys saved. Sending on WhatsApp is still off: switch it on when you are ready.'
        : v.canSend ? `${old ? 'Keys saved' : 'WhatsApp is connected'}. Send a test message to check it.`
          : `${old ? 'Keys saved' : 'The number is connected'}, but bills can't go yet. ${v.blockers[0]}`;
      return v;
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
      const asked = { name: s.templateName, lang: s.templateLang, wabaId: s.wabaId, startedAt: clock.now() };
      try {
        const status = await meta.templateStatus({ wabaId: s.wabaId, token: tokenOf(s), name: s.templateName, lang: s.templateLang });
        await settings.setTemplateStatus(user.shopId, status, clock.now(), '', asked);
      } catch (err) {
        if (!(err instanceof MetaError)) throw err;
        await settings.setTemplateStatus(user.shopId, null, clock.now(), err.reason, asked);
        throw badRequest(`The template couldn't be checked: ${err.reason}`);
      }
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
      if (blockers(s).length) throw badRequest(`Bills can't go on WhatsApp yet. ${blockers(s)[0]}`);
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

    /** For the owner's dashboard: bills whose WhatsApp send didn't go (or may not have) in the last 30 days, and why. */
    async problems(user) {
      const s = await ownSettings(user);
      if (!s) return { connected: false, count: 0 };
      const { whatsapp } = await shopRepos(user.shopId);
      const list = await whatsapp.problems(user.shopId, clock.now() - 30 * 86_400_000);
      return {
        connected: true, enabled: s.enabled, count: list.length, notSure: list.filter((m) => m.status === 'unknown').length,
        lastReason: list[0]?.errorText || '', lastAt: list[0]?.updatedAt || null,
        shopProblem: s.enabled ? (blockers(s)[0] || s.lastError || '') : '', shopProblemAt: s.enabled ? (blockers(s).length ? null : s.lastErrorAt) : null,
      };
    },
    /** "Done, don't show again" on a bill whose send didn't go: the owner dealt with it another way. */
    async dismiss(user, invoiceId) {
      const { invoices, whatsapp } = await shopRepos(user.shopId);
      const inv = await invoices.get(user.shopId, String(invoiceId));
      if (!inv) throw notFound('That bill does not exist.');
      await whatsapp.dismiss(user.shopId, inv.id, clock.now());
      return { messages: (await whatsapp.forInvoice(user.shopId, inv.id)).map(publicMessage) };
    },
    /**
     * A bill saved with "Send on WhatsApp" ticked that couldn't be queued (setup waiting for the owner, sending off):
     * kept as a send that didn't go, so the bill shows it and the owner's dashboard counts it.
     */
    async recordNotSent(user, invoiceId, { phone, requestKey, reason }) {
      const { whatsapp } = await shopRepos(user.shopId);
      const n = whatsappNumber(phone);
      const added = await whatsapp.add({ id: randomId(12), shopId: user.shopId, invoiceId, requestKey, to: n.to || String(phone || '').slice(0, 30) || '-',
        createdBy: user.id, createdByName: user.name, now: clock.now() });
      if (added?.created) await whatsapp.finish(user.shopId, added.message.id, 'failed', { text: reason }, clock.now());
    },
    /** Bills whose newest send failed or may not have gone (for the Bills filter). */
    async problemInvoiceIds(shopId) { const { whatsapp } = await shopRepos(shopId); return whatsapp.problemInvoiceIds(shopId); },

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
      await settings.markHook(s.shopId, 'hook_verified_at', clock.now()).catch(() => {});
      return String(q['hub.challenge'] ?? '').slice(0, 200);
    },

    /** A status report from Meta. Returns the HTTP status to answer with. */
    async receiveHook(hookId, raw, signature) {
      const s = await settings.byHook(hookId);
      if (!s || !s.appSecretEnc) return 404;
      const want = crypto.createHmac('sha256', box.open(s.appSecretEnc)).update(raw).digest();
      const got = Buffer.from(String(signature || '').replace(/^sha256=/, ''), 'hex');
      if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
        await settings.markHook(s.shopId, 'hook_bad_at', clock.now()).catch(() => {}); // shown in Settings: the app secret is likely wrong
        return 401;
      }
      let body;
      try { body = JSON.parse(raw.toString('utf8')); } catch { return 400; }
      const { whatsapp } = await shopRepos(s.shopId);
      let ours = false; // a report about this shop's present number: only that shows the reports working
      for (const entry of Array.isArray(body?.entry) ? body.entry : []) {
        for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
          const v = change?.value;
          if (String(v?.metadata?.phone_number_id) !== s.phoneNumberId) continue; // another number's report: not this shop's
          ours = true;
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
              const ex = explainMetaError(e?.code, e?.title || e?.message, { template: { name: s.templateName, lang: s.templateLang } });
              text = ex.reason;
              // A shop-wide problem reported later (key, payment, account, template) reaches Settings and the dashboard too.
              if (['auth', 'permission', 'payment', 'account', 'template'].includes(ex.kind)) await settings.setLastError(s.shopId, ex.reason, clock.now()).catch(() => {});
            }
            await whatsapp.setStatus(s.shopId, m.rowId, m.status, to, { code: e?.code ?? null, text }, at, clock.now());
            if (to !== 'failed') await repaired(s.shopId, m.claimedAt ?? m.createdAt).catch(() => {});
            else if (e?.code >= 132000 && e?.code < 133000) await recheckTemplate(s.shopId).catch(() => {});
          }
        }
      }
      if (ours) await settings.markHook(s.shopId, 'hook_ok_at', clock.now()).catch(() => {});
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
      // A template that isn't approved yet (or couldn't be checked) is asked about again every 5 minutes, so bills
      // start going once Meta approves it, without anyone pressing Check again.
      for (const shopId of await settings.templateToCheck(clock.now() - 5 * 60_000)) {
        await recheckTemplate(shopId).catch((err) => log.error(`WhatsApp template check, shop ${shopId}: ${String(err?.message || err).slice(0, 200)}`));
      }
      await this.drain();
    },
    /** Waits for sends under way (tests, and a clean stop). */
    async drain() { while (jobs.size) await Promise.allSettled([...jobs]); },
  };
}
