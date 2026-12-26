-- Each shop's own WhatsApp Business connection, set up by its owner. The access key and the app secret are stored
-- encrypted with SHOP_TOKEN_KEY, like the shop database tokens; they are never sent back to a browser.
-- hook_id is the random, unguessable part of this shop's webhook address; verify_token is what Meta echoes when
-- the owner registers that address.
CREATE TABLE whatsapp_settings (
  shop_id INTEGER PRIMARY KEY REFERENCES shops(id),
  phone_number_id TEXT NOT NULL,
  waba_id TEXT NOT NULL DEFAULT '',
  display_number TEXT NOT NULL DEFAULT '',
  verified_name TEXT NOT NULL DEFAULT '',
  token_enc TEXT NOT NULL,
  app_secret_enc TEXT NOT NULL DEFAULT '',
  hook_id TEXT NOT NULL UNIQUE,
  verify_token TEXT NOT NULL,
  template_name TEXT NOT NULL,
  template_lang TEXT NOT NULL,
  template_status TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  send_by_default INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  connected_at INTEGER NOT NULL,
  connected_by TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
