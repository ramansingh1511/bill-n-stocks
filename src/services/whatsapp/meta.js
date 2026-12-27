// Talks to Meta's WhatsApp Cloud API for one shop at a time: its own phone number id and access key are passed in on
// every call, never kept here. The key goes only in the Authorization header, and no request or answer is logged,
// so a key can't end up in a log or an error message.

/** A failure from Meta or on the way there, in plain words for the shop. */
export class MetaError extends Error {
  /**
   * kind: 'auth' | 'permission' | 'template' | 'number' | 'payment' | 'limit' | 'account' | 'down' | 'timeout' | 'other'
   * retry: true when trying again later may work. maybeSent: true when Meta may have taken the message anyway.
   */
  constructor({ code = null, kind, reason, retry = false, maybeSent = false, title = '' }) {
    super(reason);
    this.code = code; this.kind = kind; this.reason = reason; this.retry = retry; this.maybeSent = maybeSent; this.title = title;
  }
}

const TEMPLATE_HELP = 'Settings > WhatsApp shows the exact template to submit.';

/** Plain words for one of Meta's error codes (https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes). */
export function explainMetaError(code, title = '', { template } = {}) {
  const c = Number(code);
  const tpl = template ? `"${template.name}" (${template.lang})` : 'the bill template';
  const e = (kind, reason, retry = false) => ({ code: c || null, kind, reason, retry, title: String(title || '').slice(0, 120) });
  if (c === 190 || c === 0 || c === 102) return e('auth', "WhatsApp refused the shop's access key: it is wrong or has expired. The owner can paste a new one in Settings > WhatsApp.");
  if (c === 3 || c === 10 || (c >= 200 && c <= 299)) return e('permission', "The shop's access key isn't allowed to send from this number. In Meta, give the system user the whatsapp_business_messaging permission for this WhatsApp account, make a new key and paste it in Settings > WhatsApp.");
  if (c === 132001) return e('template', `Meta has no approved template ${tpl}. It may still be waiting for approval, have been rejected, or have another name or language. ${TEMPLATE_HELP}`);
  if (c === 132000 || c === 132012) return e('template', `The template ${tpl} doesn't have the fields this app fills in. ${TEMPLATE_HELP}`);
  if (c === 132015) return e('template', `Meta has paused the template ${tpl} because of low quality. Sending works again once Meta lifts the pause.`, true);
  if (c === 132016) return e('template', `Meta has switched off the template ${tpl} for good. Submit a new one with different wording and enter its name in Settings > WhatsApp.`);
  if (c === 132007) return e('template', `Meta says the template ${tpl} breaks its rules. Submit a new one. ${TEMPLATE_HELP}`);
  if (c === 131026) return e('number', "WhatsApp couldn't deliver to this number. It may not be on WhatsApp, or the customer's WhatsApp may need updating. Check the number with the customer.");
  if (c === 131042) return e('payment', "Meta couldn't charge the shop's WhatsApp account. The owner can check the payment method or the prepaid balance in Meta Business Settings > Billing and payments; Indian accounts should be billed in rupees.");
  if (c === 130429 || c === 4 || c === 80007) return e('limit', 'WhatsApp is limiting how fast this shop can send just now. Press Send again in a few minutes.', true);
  if (c === 131056) return e('limit', 'Too many messages went to this customer in a short time. Wait a few minutes, then press Send again.', true);
  if (c === 131048) return e('limit', "WhatsApp has slowed this shop's number because many messages were blocked or reported as spam. Check the number's quality in WhatsApp Manager.");
  if (c === 131064) return e('limit', "The shop's WhatsApp account has reached a messaging limit. Check its limits in WhatsApp Manager, then press Send again later.", true);
  if (c === 131047) return e('other', 'WhatsApp only lets this message go as an approved template. Check the template in Settings > WhatsApp.');
  if (c === 131049) return e('limit', "WhatsApp held this message back to avoid too many business messages to this customer. Try again after a day.", true);
  if (c === 368 || c === 131031 || c === 130497) return e('account', "Meta has restricted the shop's WhatsApp account. The owner can see why in WhatsApp Manager > Account health.");
  if (c === 133005) return e('pin', "Meta says the 6-digit PIN doesn't match this number's two-step verification PIN. Type the PIN set for this number, or change the PIN in WhatsApp Manager > Phone numbers > Two-step verification.");
  if (c === 133008 || c === 133009) return e('pin', 'Too many wrong PINs or tries for this number. Wait as long as Meta asks, then try once more with the right PIN.', true);
  if (c === 133016) return e('limit', 'Meta allows only 10 registrations of a number in 3 days, and this number has reached it. Try again after 72 hours.');
  if (c === 133006) return e('number', 'Meta wants the number confirmed again. In WhatsApp Manager > Phone numbers, confirm it with the code Meta sends, then connect again.');
  if (c === 133010) return e('account', "This business number isn't registered for the WhatsApp Cloud API yet. Finish registering it in Meta, then press Send again.");
  if (c === 131053) return e('other', "WhatsApp couldn't take the bill's PDF. Press Send again; if it keeps happening, tell the administrator.", true);
  if (c === 1 || c === 2 || c === 131000 || c === 131016 || c === 131005) return e('down', "WhatsApp's service had a problem just now. Press Send again in a few minutes.", true);
  if (c === 100) return e('other', 'WhatsApp refused the request as badly formed. Check the phone number id and template in Settings > WhatsApp.');
  return e('other', `WhatsApp didn't send it${c ? ` (code ${c}${title ? `: ${String(title).slice(0, 100)}` : ''})` : ''}. Press Send again; if it keeps happening, check the shop's account in WhatsApp Manager.`, true);
}

const DIGITS = /^\d{5,25}$/;

export function createMetaClient({ base = 'https://graph.facebook.com/v26.0', fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {}) {
  async function call(method, path, { token, json, form, sent = false, template } = {}) {
    let res;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(json ? { 'Content-Type': 'application/json' } : {}) },
        body: json ? JSON.stringify(json) : form,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const slow = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      throw new MetaError({
        kind: slow ? 'timeout' : 'down', retry: !sent, maybeSent: sent,
        reason: sent
          ? `WhatsApp didn't answer ${slow ? 'in time' : ''}, so the app can't tell whether the bill went. Ask the customer before pressing Send again, so they don't get it twice.`.replace('  ', ' ')
          : `WhatsApp couldn't be reached${slow ? ' in time' : ''}. Press Send again in a few minutes.`,
      });
    }
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    if (res.ok) return body || {};
    const err = body?.error || {};
    if (res.status >= 500 && !err.code) {
      // Meta's own fault. For a send this is rare and Meta says nothing went, but it can't be proven: say so.
      throw new MetaError({ kind: 'down', retry: true, maybeSent: false, code: null, reason: "WhatsApp's service had a problem just now. Press Send again in a few minutes." });
    }
    throw new MetaError(explainMetaError(err.code ?? (res.status === 401 ? 190 : res.status === 429 ? 130429 : null), err.error_user_title || err.message, { template }));
  }

  return {
    /** The number's details, which also proves the key works for it. */
    async phoneInfo({ phoneNumberId, token }) {
      if (!DIGITS.test(String(phoneNumberId))) throw new MetaError({ kind: 'other', reason: 'The phone number id is the long number Meta shows under "Phone number ID", only digits.' });
      const r = await call('GET', `/${phoneNumberId}?fields=display_phone_number,verified_name`, { token });
      return { displayNumber: String(r.display_phone_number || ''), verifiedName: String(r.verified_name || '') };
    },
    /** The template's status at Meta: APPROVED, PENDING, REJECTED, PAUSED, DISABLED, or MISSING. */
    async templateStatus({ wabaId, token, name, lang }) {
      if (!DIGITS.test(String(wabaId))) return '';
      const r = await call('GET', `/${wabaId}/message_templates?name=${encodeURIComponent(name)}&fields=name,language,status`, { token });
      const t = (r.data || []).find((x) => x.name === name && x.language === lang);
      return t ? String(t.status || '').toUpperCase() : 'MISSING';
    },
    /**
     * Registers the number for sending (Meta: POST /{phone-number-id}/register). Only a program can do this; adding and
     * confirming a number in Meta doesn't. The PIN becomes the number's two-step verification PIN, or must match it
     * when one is already set. Meta allows 10 registrations of a number in 72 hours.
     */
    async register({ phoneNumberId, token, pin }) {
      if (!/^\d{6}$/.test(String(pin))) throw new MetaError({ kind: 'pin', reason: 'The PIN is 6 digits.' });
      await call('POST', `/${phoneNumberId}/register`, { token, json: { messaging_product: 'whatsapp', pin: String(pin) } });
    },
    /** Asks Meta to send this WhatsApp account's reports to the app (POST /{waba-id}/subscribed_apps). */
    async subscribe({ wabaId, token }) {
      const r = await call('POST', `/${wabaId}/subscribed_apps`, { token });
      if (r.success === false) throw new MetaError({ kind: 'other', reason: "Meta didn't take the request for delivery reports." });
    },
    /** Uploads a PDF; returns its media id. Safe to retry: nothing reaches the customer. */
    async uploadPdf({ phoneNumberId, token, pdf, filename }) {
      const form = new FormData();
      form.append('messaging_product', 'whatsapp');
      form.append('type', 'application/pdf');
      form.append('file', new Blob([pdf], { type: 'application/pdf' }), filename);
      const r = await call('POST', `/${phoneNumberId}/media`, { token, form });
      if (!r.id) throw new MetaError({ kind: 'other', retry: true, reason: "WhatsApp didn't take the bill's PDF. Press Send again." });
      return String(r.id);
    },
    /** Sends the bill template with the PDF on top. Returns Meta's message id. */
    async sendBill({ phoneNumberId, token, to, template, mediaId, filename, params }) {
      const json = {
        messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'template',
        template: {
          name: template.name, language: { code: template.lang },
          components: [
            { type: 'header', parameters: [{ type: 'document', document: { id: mediaId, filename } }] },
            { type: 'body', parameters: params.map((text) => ({ type: 'text', text: String(text) })) },
          ],
        },
      };
      const r = await call('POST', `/${phoneNumberId}/messages`, { token, json, sent: true, template });
      const id = r.messages?.[0]?.id;
      if (!id) throw new MetaError({ kind: 'other', maybeSent: true, reason: "WhatsApp answered without a message id, so the app can't tell whether the bill went. Ask the customer before pressing Send again." });
      return String(id);
    },
  };
}
