-- What the app knows of each shop's WhatsApp setup beyond the keys (WhatsApp setup review, 27 Dec 2026):
-- registered_at: when this app registered the number for sending with Meta (null: not by this app yet).
-- subscribed_at / subscribe_error: whether the app asked Meta to send this WhatsApp account's delivery reports.
-- hook_verified_at: when Meta confirmed the report address. hook_ok_at: the last report that passed the signature
-- check. hook_bad_at: the last report refused because its signature didn't match the app secret.
-- last_error_at: when last_error was written.
ALTER TABLE whatsapp_settings ADD COLUMN registered_at INTEGER;
ALTER TABLE whatsapp_settings ADD COLUMN subscribed_at INTEGER;
ALTER TABLE whatsapp_settings ADD COLUMN subscribe_error TEXT NOT NULL DEFAULT '';
ALTER TABLE whatsapp_settings ADD COLUMN hook_verified_at INTEGER;
ALTER TABLE whatsapp_settings ADD COLUMN hook_ok_at INTEGER;
ALTER TABLE whatsapp_settings ADD COLUMN hook_bad_at INTEGER;
ALTER TABLE whatsapp_settings ADD COLUMN last_error_at INTEGER;
