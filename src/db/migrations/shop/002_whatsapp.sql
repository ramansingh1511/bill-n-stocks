-- Bills sent to customers on WhatsApp. One row for each attempt. A bill has at most one attempt waiting or being sent
-- at a time (the partial unique index), so a double tap or two devices can never send the same bill twice at once.
-- request_key makes a repeated request (a retry over a bad network) return the first attempt instead of a second one.
CREATE TABLE whatsapp_messages (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  shop_id INTEGER NOT NULL,
  invoice_id TEXT NOT NULL,                  -- the bill's public id
  request_key TEXT NOT NULL UNIQUE,
  to_phone TEXT NOT NULL,                    -- 91 and the 10-digit mobile number
  status TEXT NOT NULL CHECK (status IN ('queued', 'sending', 'accepted', 'sent', 'delivered', 'read', 'failed', 'unknown')),
  wamid TEXT UNIQUE,                         -- Meta's id for the message, once Meta has taken it
  error_code INTEGER,
  error_text TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL,
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  claimed_at INTEGER,
  status_at INTEGER NOT NULL,                -- Meta's time for the newest status taken
  updated_at INTEGER NOT NULL
);
CREATE INDEX whatsapp_messages_invoice ON whatsapp_messages (shop_id, invoice_id, id);
CREATE INDEX whatsapp_messages_open ON whatsapp_messages (status, created_at) WHERE status IN ('queued', 'sending');
CREATE UNIQUE INDEX whatsapp_one_active_per_bill ON whatsapp_messages (shop_id, invoice_id) WHERE status IN ('queued', 'sending');
