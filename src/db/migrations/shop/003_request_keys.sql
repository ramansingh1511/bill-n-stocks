-- One row for each save that carries a request key (Add stock, Correct stock, a new customer), written in the same
-- batch as the save. A repeated request (a double press, a retry over a bad network) finds its key and gets the first
-- answer back, so nothing is saved twice.
CREATE TABLE request_keys (
  shop_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  kind TEXT NOT NULL,
  result TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (shop_id, key)
);
