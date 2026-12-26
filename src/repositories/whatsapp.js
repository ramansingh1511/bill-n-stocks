// SQL for WhatsApp: each shop's connection (main database) and the bills it sent (the shop's own database).

const toSettings = (r) => r && ({
  shopId: Number(r.shop_id), phoneNumberId: r.phone_number_id, wabaId: r.waba_id, displayNumber: r.display_number,
  verifiedName: r.verified_name, tokenEnc: r.token_enc, appSecretEnc: r.app_secret_enc, hookId: r.hook_id, verifyToken: r.verify_token,
  templateName: r.template_name, templateLang: r.template_lang, templateStatus: r.template_status, enabled: Number(r.enabled) === 1,
  sendByDefault: Number(r.send_by_default) === 1, lastError: r.last_error, connectedAt: Number(r.connected_at), connectedBy: r.connected_by,
  updatedAt: Number(r.updated_at),
});

export function whatsappSettingsRepo(db) {
  return {
    get: async (shopId) => toSettings(await db.get('SELECT * FROM whatsapp_settings WHERE shop_id = ?', shopId)),
    byHook: async (hookId) => toSettings(await db.get('SELECT * FROM whatsapp_settings WHERE hook_id = ?', String(hookId))),
    /** Shops whose sending is on, for picking up bills left waiting when the server stopped. */
    enabledShopIds: async () => (await db.all(`SELECT w.shop_id FROM whatsapp_settings w JOIN shops s ON s.id = w.shop_id
      WHERE w.enabled = 1 AND s.active = 1`)).map((r) => Number(r.shop_id)),
    async save(s, now) {
      await db.run(`INSERT INTO whatsapp_settings (shop_id, phone_number_id, waba_id, display_number, verified_name, token_enc, app_secret_enc,
          hook_id, verify_token, template_name, template_lang, template_status, enabled, send_by_default, last_error, connected_at, connected_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)
        ON CONFLICT (shop_id) DO UPDATE SET phone_number_id = excluded.phone_number_id, waba_id = excluded.waba_id,
          display_number = excluded.display_number, verified_name = excluded.verified_name, token_enc = excluded.token_enc,
          app_secret_enc = excluded.app_secret_enc, template_name = excluded.template_name, template_lang = excluded.template_lang,
          template_status = excluded.template_status, enabled = excluded.enabled, last_error = '', connected_at = excluded.connected_at,
          connected_by = excluded.connected_by, updated_at = excluded.updated_at`,
      s.shopId, s.phoneNumberId, s.wabaId, s.displayNumber, s.verifiedName, s.tokenEnc, s.appSecretEnc, s.hookId, s.verifyToken,
      s.templateName, s.templateLang, s.templateStatus, s.enabled ? 1 : 0, s.sendByDefault ? 1 : 0, now, s.connectedBy, now);
    },
    setOptions: (shopId, { enabled, sendByDefault }, now) => db.run(`UPDATE whatsapp_settings SET enabled = COALESCE(?, enabled),
      send_by_default = COALESCE(?, send_by_default), updated_at = ? WHERE shop_id = ?`,
    enabled === undefined ? null : (enabled ? 1 : 0), sendByDefault === undefined ? null : (sendByDefault ? 1 : 0), now, shopId),
    setTemplateStatus: (shopId, status, now) => db.run('UPDATE whatsapp_settings SET template_status = ?, updated_at = ? WHERE shop_id = ?', status, now, shopId),
    setLastError: (shopId, text, now) => db.run('UPDATE whatsapp_settings SET last_error = ?, updated_at = ? WHERE shop_id = ?', String(text || '').slice(0, 300), now, shopId),
    remove: (shopId) => db.run('DELETE FROM whatsapp_settings WHERE shop_id = ?', shopId),
  };
}

const toMessage = (r) => r && ({
  rowId: Number(r.id), id: r.public_id, invoiceId: r.invoice_id, requestKey: r.request_key, to: r.to_phone, status: r.status,
  wamid: r.wamid, errorCode: r.error_code == null ? null : Number(r.error_code), errorText: r.error_text, createdBy: Number(r.created_by),
  createdByName: r.created_by_name, createdAt: Number(r.created_at), claimedAt: r.claimed_at == null ? null : Number(r.claimed_at),
  statusAt: Number(r.status_at), updatedAt: Number(r.updated_at),
});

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
    /** Sends a worker took but never finished (the server stopped): they may or may not have gone. */
    stuck: async (shopId, before) => (await db.all(`SELECT * FROM whatsapp_messages WHERE shop_id = ? AND status = 'sending' AND claimed_at < ?`,
      shopId, before)).map(toMessage),
  };
}
