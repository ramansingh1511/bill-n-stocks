-- When the app last asked Meta about the bill template, and why that check failed if it did (WhatsApp fixes check,
-- 27 Dec 2026): bills go only once Meta says Approved, and the app checks again by itself while it isn't.
ALTER TABLE whatsapp_settings ADD COLUMN template_checked_at INTEGER;
ALTER TABLE whatsapp_settings ADD COLUMN template_error TEXT NOT NULL DEFAULT '';
