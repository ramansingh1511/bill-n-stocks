-- The main database: the list of shops with their details and where each shop's own database is, the logins, sessions,
-- rate limits and each shop's feature flags. A shop's products, stock, customers and bills live in its own database
-- (migrations/shop), which may sit in another Turso account.

CREATE TABLE shops (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,                 -- the shop ID people see, e.g. SH-7K3Q9
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  state_code TEXT NOT NULL,                  -- two digits, e.g. 23 for Madhya Pradesh
  gstin TEXT,                                -- NULL for a shop without GST registration
  pan TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  bank_name TEXT NOT NULL DEFAULT '',
  bank_account TEXT NOT NULL DEFAULT '',
  bank_ifsc TEXT NOT NULL DEFAULT '',
  bank_branch TEXT NOT NULL DEFAULT '',
  terms TEXT NOT NULL DEFAULT '',
  declaration TEXT NOT NULL DEFAULT 'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.',
  jurisdiction TEXT NOT NULL DEFAULT '',
  non_gst_mode TEXT NOT NULL DEFAULT 'bill_of_supply' CHECK (non_gst_mode IN ('bill_of_supply', 'tax_invoice')),
  invoice_layout TEXT NOT NULL DEFAULT 'standard',
  active INTEGER NOT NULL DEFAULT 1,
  db_url TEXT NOT NULL UNIQUE,               -- the shop's own database (libsql://...turso.io)
  db_token_enc TEXT NOT NULL DEFAULT '',     -- its access token, encrypted with SHOP_TOKEN_KEY (AES-256-GCM)
  db_status TEXT NOT NULL DEFAULT 'new',     -- new, ready or error
  db_error TEXT NOT NULL DEFAULT '',         -- the last problem reaching or updating it, never holding the token
  db_checked_at INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  shop_id INTEGER REFERENCES shops(id),      -- NULL only for platform admins
  username TEXT NOT NULL UNIQUE,             -- lower case
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('platform_admin', 'owner', 'staff')),
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((role = 'platform_admin') = (shop_id IS NULL))
);
CREATE INDEX users_shop ON users (shop_id);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  user_agent TEXT
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);

CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
CREATE INDEX rate_limits_start ON rate_limits (window_start);

CREATE TABLE shop_flags (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  key TEXT NOT NULL,
  is_on INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by INTEGER,
  PRIMARY KEY (shop_id, key)
) WITHOUT ROWID;

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  shop_id INTEGER,
  at INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_shop ON audit_log (shop_id, id);
