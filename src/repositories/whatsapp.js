// SQL for WhatsApp: each shop's connection (main database) and the bills it sent (the shop's own database).

const toSettings = (r) => r && ({
  shopId: Number(r.shop_id), phoneNumberId: r.phone_number_id, wabaId: r.waba_id, displayNumber: r.display_number,
  verifiedName: r.verified_name, tokenEnc: r.token_enc, appSecretEnc: r.app_secret_enc, hookId: r.hook_id, verifyToken: r.verify_token,
  templateName: r.template_name, templateLang: r.template_lang, templateStatus: r.template_status, enabled: Number(r.enabled) === 1,
  sendByDefault: Number(r.send_by_default) === 1, lastError: r.last_error, connectedAt: Number(r.connected_at), connectedBy: r.connected_by,
  updatedAt: Number(r.updated_at),
  registeredAt: r.registered_at == null ? null : Number(r.registered_at), subscribedAt: r.subscribed_at == null ? null : Number(r.subscribed_at),
  subscribeError: r.subscribe_error || '', hookVerifiedAt: r.hook_verified_at == null ? null : Number(r.hook_verified_at),
  hookOkAt: r.hook_ok_at == null ? null : Number(r.hook_ok_at), hookBadAt: r.hook_bad_at == null ? null : Number(r.hook_bad_at),
  lastErrorAt: r.last_error_at == null ? null : Number(r.last_error_at),
  templateCheckedAt: r.template_checked_at == null ? null : Number(r.template_checked_at), templateError: r.template_error || '',
});

const SAME = `excluded.app_secret_enc = whatsapp_settings.app_secret_enc AND excluded.phone_number_id = whatsapp_settings.phone_number_id
            AND excluded.waba_id = whatsapp_settings.waba_id`;

export function whatsappSettingsRepo(db) {
  return {
    get: async (shopId) => toSettings(await db.get('SELECT * FROM whatsapp_settings WHERE shop_id = ?', shopId)),
    byHook: async (hookId) => toSettings(await db.get('SELECT * FROM whatsapp_settings WHERE hook_id = ?', String(hookId))),
    /** Shops whose sending is on, for picking up bills left waiting when the server stopped. */
    enabledShopIds: async () => (await db.all(`SELECT w.shop_id FROM whatsapp_settings w JOIN shops s ON s.id = w.shop_id
      WHERE w.enabled = 1 AND s.active = 1`)).map((r) => Number(r.shop_id)),
    async save(s, now) {
      await db.run(`INSERT INTO whatsapp_settings (shop_id, phone_number_id, waba_id, display_number, verified_name, token_enc, app_secret_enc,
          hook_id, verify_token, template_name, template_lang, template_status, enabled, send_by_default, last_error, connected_at, connected_by, updated_at,
          registered_at, subscribed_at, subscribe_error, template_checked_at, template_error)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (shop_id) DO UPDATE SET phone_number_id = excluded.phone_number_id, waba_id = excluded.waba_id,
          display_number = excluded.display_number, verified_name = excluded.verified_name, token_enc = excluded.token_enc,
          app_secret_enc = excluded.app_secret_enc, template_name = excluded.template_name, template_lang = excluded.template_lang,
          template_status = excluded.template_status, enabled = excluded.enabled, last_error = '', connected_at = excluded.connected_at,
          connected_by = excluded.connected_by, updated_at = excluded.updated_at, registered_at = excluded.registered_at,
          subscribed_at = excluded.subscribed_at, subscribe_error = excluded.subscribe_error,
          template_checked_at = excluded.template_checked_at, template_error = excluded.template_error,
          -- Marks of the report address belong to one number, account and app: another of these starts them afresh.
          hook_bad_at = CASE WHEN ${SAME} THEN whatsapp_settings.hook_bad_at END,
          hook_ok_at = CASE WHEN ${SAME} THEN whatsapp_settings.hook_ok_at END,
          hook_verified_at = CASE WHEN ${SAME} THEN whatsapp_settings.hook_verified_at END`,
      s.shopId, s.phoneNumberId, s.wabaId, s.displayNumber, s.verifiedName, s.tokenEnc, s.appSecretEnc, s.hookId, s.verifyToken,
      s.templateName, s.templateLang, s.templateStatus, s.enabled ? 1 : 0, s.sendByDefault ? 1 : 0, now, s.connectedBy, now,
      s.registeredAt ?? null, s.subscribedAt ?? null, s.subscribeError || '', s.templateCheckedAt ?? null, s.templateError || '');
    },
    setOptions: (shopId, { enabled, sendByDefault }, now) => db.run(`UPDATE whatsapp_settings SET enabled = COALESCE(?, enabled),
      send_by_default = COALESCE(?, send_by_default), updated_at = ? WHERE shop_id = ?`,
    enabled === undefined ? null : (enabled ? 1 : 0), sendByDefault === undefined ? null : (sendByDefault ? 1 : 0), now, shopId),
    /** A template check: its status when Meta answered, or (status null) why it couldn't be checked, which keeps the status known before. */
    // `asked`: the template and account the check was made for, and when it started. An answer that arrives after the
    // owner saved other keys or another template (or after a newer check) is about an older setup, and is dropped.
    setTemplateStatus: (shopId, status, now, error = '', asked = null) => db.run(`UPDATE whatsapp_settings SET template_status = COALESCE(?, template_status),
      template_error = ?, template_checked_at = ?, updated_at = ? WHERE shop_id = ?${asked ? ` AND template_name = ? AND template_lang = ? AND waba_id = ?
      AND (template_checked_at IS NULL OR template_checked_at <= ?) AND connected_at <= ?` : ''}`,
    status, String(error || '').slice(0, 300), now, now, shopId, ...(asked ? [asked.name, asked.lang, asked.wabaId, asked.startedAt, asked.startedAt] : [])),
    /** Connected shops whose sending is on but whose template isn't approved (or wasn't checked) since `before`. */
    templateToCheck: async (before) => (await db.all(`SELECT w.shop_id FROM whatsapp_settings w JOIN shops s ON s.id = w.shop_id
      WHERE w.enabled = 1 AND s.active = 1 AND w.template_status <> 'APPROVED' AND (w.template_checked_at IS NULL OR w.template_checked_at < ?)`, before))
      .map((r) => Number(r.shop_id)),
    setLastError: (shopId, text, now) => db.run('UPDATE whatsapp_settings SET last_error = ?, last_error_at = ?, updated_at = ? WHERE shop_id = ?',
      String(text || '').slice(0, 300), text ? now : null, now, shopId),
    /** Marks of Meta's report address at work: 'hook_verified_at', 'hook_ok_at' or 'hook_bad_at'. */
    markHook: (shopId, column, now) => {
      if (!['hook_verified_at', 'hook_ok_at', 'hook_bad_at'].includes(column)) throw new Error('bad column');
      return db.run(`UPDATE whatsapp_settings SET ${column} = ? WHERE shop_id = ?`, now, shopId);
    },
    setRegistered: (shopId, at, now) => db.run('UPDATE whatsapp_settings SET registered_at = ?, updated_at = ? WHERE shop_id = ?', at, now, shopId),
    setSubscribed: (shopId, at, error, now) => db.run('UPDATE whatsapp_settings SET subscribed_at = ?, subscribe_error = ?, updated_at = ? WHERE shop_id = ?',
      at, String(error || '').slice(0, 300), now, shopId),
    remove: (shopId) => db.run('DELETE FROM whatsapp_settings WHERE shop_id = ?', shopId),
  };
}

const toMessage = (r) => r && ({
  rowId: Number(r.id), id: r.public_id, invoiceId: r.invoice_id, requestKey: r.request_key, to: r.to_phone, status: r.status,
  wamid: r.wamid, errorCode: r.error_code == null ? null : Number(r.error_code), errorText: r.error_text, createdBy: Number(r.created_by),
  createdByName: r.created_by_name, createdAt: Number(r.created_at), claimedAt: r.claimed_at == null ? null : Number(r.claimed_at),
  statusAt: Number(r.status_at), updatedAt: Number(r.updated_at), dismissedAt: r.dismissed_at == null ? null : Number(r.dismissed_at),
});

// A bill's WhatsApp problem that is still open: its newest send didn't go (or may not have), nobody marked it done, and
// the bill isn't cancelled.
const OPEN_PROBLEM = `status IN ('failed', 'unknown') AND dismissed_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM whatsapp_messages n WHERE n.shop_id = m.shop_id AND n.invoice_id = m.invoice_id AND n.id > m.id)
  AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.id = m.invoice_id AND i.status = 'cancelled')`;

export function whatsappMessagesRepo(db) {
  return {
    /** Adds a waiting send. Returns { message, created: false } when this request was already made, or null when one is waiting already. */
    async add(m) {
      try {
        await db.run(`INSERT INTO whatsapp_messages (public_id, shop_id, invoice_id, request_key, to_phone, status, created_by, created_by_name,
            created_at, status_at, updated_at) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)`,
        m.id, m.shopId, m.invoiceId, m.requestKey, m.to, m.createdBy, m.createdByName, m.now, m.now, m.now);
        return { message: await this.byId(m.shopId, m.id), created: true };
      } catch (err) {
        if (!/UNIQUE|constraint/i.test(String(err.message))) throw err;
        const same = toMessage(await db.get('SELECT * FROM whatsapp_messages WHERE request_key = ?', m.requestKey));
        if (same && same.invoiceId === m.invoiceId) return { message: same, created: false };
        return null;
      }
    },
    byId: async (shopId, id) => toMessage(await db.get('SELECT * FROM whatsapp_messages WHERE shop_id = ? AND public_id = ?', shopId, id)),
    byWamid: async (shopId, wamid) => toMessage(await db.get('SELECT * FROM whatsapp_messages WHERE shop_id = ? AND wamid = ?', shopId, String(wamid))),
    forInvoice: async (shopId, invoiceId) => (await db.all('SELECT * FROM whatsapp_messages WHERE shop_id = ? AND invoice_id = ? ORDER BY id DESC LIMIT 20',
      shopId, invoiceId)).map(toMessage),
    /** Takes a waiting send for this worker. False when another worker or device took it first. */
    claim: async (shopId, id, now) => (await db.run(`UPDATE whatsapp_messages SET status = 'sending', claimed_at = ?, updated_at = ?
      WHERE shop_id = ? AND public_id = ? AND status = 'queued'`, now, now, shopId, id)).rowsAffected === 1,
    accepted: (shopId, id, wamid, now) => db.run(`UPDATE whatsapp_messages SET status = 'accepted', wamid = ?, status_at = ?, updated_at = ?
      WHERE shop_id = ? AND public_id = ? AND status = 'sending'`, wamid, now, now, shopId, id),
    finish: (shopId, id, status, { code = null, text = '' }, now) => db.run(`UPDATE whatsapp_messages SET status = ?, error_code = ?, error_text = ?,
      updated_at = ? WHERE shop_id = ? AND public_id = ? AND status IN ('queued', 'sending')`, status, code, String(text).slice(0, 400), now, shopId, id),
    /** A status from Meta's webhook, taken only if it moves the message forward (see whatsappService). */
    setStatus: (shopId, rowId, from, to, { code = null, text = '' }, at, now) => db.run(`UPDATE whatsapp_messages SET status = ?, error_code = ?, error_text = ?,
      status_at = ?, updated_at = ? WHERE shop_id = ? AND id = ? AND status = ?`, to, code, String(text).slice(0, 400), at, now, shopId, rowId, from),
    waiting: async (shopId, limit = 50) => (await db.all(`SELECT * FROM whatsapp_messages WHERE shop_id = ? AND status = 'queued' ORDER BY id LIMIT ?`,
      shopId, limit)).map(toMessage),
    /** Sends since `since` that didn't go (failed) or may not have (not sure), newest first. */
    problems: async (shopId, since, limit = 1000) => (await db.all(`SELECT * FROM whatsapp_messages m WHERE shop_id = ? AND ${OPEN_PROBLEM}
      AND updated_at >= ? ORDER BY id DESC LIMIT ?`, shopId, since, limit)).map(toMessage),
    /** The bills whose newest send failed or may not have gone. */
    problemInvoiceIds: async (shopId) => (await db.all(`SELECT DISTINCT invoice_id FROM whatsapp_messages m WHERE shop_id = ? AND ${OPEN_PROBLEM}`, shopId)).map((r) => r.invoice_id),
    /** "Done, don't show again" on a bill's newest send that didn't go. */
    dismiss: (shopId, invoiceId, now) => db.run(`UPDATE whatsapp_messages SET dismissed_at = ? WHERE shop_id = ? AND invoice_id = ?
      AND id = (SELECT MAX(id) FROM whatsapp_messages WHERE shop_id = ? AND invoice_id = ?) AND status IN ('failed', 'unknown')`, now, shopId, invoiceId, shopId, invoiceId),
    /** Sends a worker took but never finished (the server stopped): they may or may not have gone. */
    stuck: async (shopId, before) => (await db.all(`SELECT * FROM whatsapp_messages WHERE shop_id = ? AND status = 'sending' AND claimed_at < ?`,
      shopId, before)).map(toMessage),
  };
}
