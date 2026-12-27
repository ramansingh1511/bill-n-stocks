-- A send that didn't go, marked "Done, don't show again" (the owner dealt with it another way): it leaves the
-- dashboard notice and the "WhatsApp didn't go" list.
ALTER TABLE whatsapp_messages ADD COLUMN dismissed_at INTEGER;
