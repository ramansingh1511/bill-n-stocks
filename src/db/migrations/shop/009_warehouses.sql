-- Warehouses (plan step 3): which room or godown goods are kept in and move from. A private record for the shop owner.
-- It sits beside the stock, never inside it: products, designs, bills and the stock history keep their meaning, and
-- nothing here can refuse a bill (no CHECK, no foreign key, no trigger). No table is rebuilt and no old row is changed.

-- A place that holds stock. state: 'open', 'closed' (by the owner) or 'off' (by the administrator's switch).
CREATE TABLE places (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  shop_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  is_first INTEGER NOT NULL DEFAULT 0,       -- one per shop; it holds whatever the other places don't
  is_usual INTEGER NOT NULL DEFAULT 0,       -- one per shop; bills and deliveries start on it
  state TEXT NOT NULL DEFAULT 'open',
  since_log INTEGER NOT NULL DEFAULT 0,      -- its present record begins after this place_log line (when it was made, last closed or opened again)
  created_at INTEGER NOT NULL,
  UNIQUE (shop_id, name_key)
);
CREATE UNIQUE INDEX places_first ON places (shop_id) WHERE is_first = 1;
CREATE UNIQUE INDEX places_usual ON places (shop_id) WHERE is_usual = 1;

-- Counted products only, and only the places other than the first. The first place = the design's stock minus these.
-- May be below zero: the record is then wrong and the owner counts it.
CREATE TABLE place_stock (
  variant_id INTEGER NOT NULL,
  place_id INTEGER NOT NULL,
  shop_id INTEGER NOT NULL,
  stock_milli INTEGER NOT NULL,
  PRIMARY KEY (variant_id, place_id)
) WITHOUT ROWID;

-- A piece with a serial number knows its place. Empty, or a place that isn't open: the first place.
ALTER TABLE stock_units ADD COLUMN place_id INTEGER;
CREATE INDEX stock_units_place ON stock_units (shop_id, variant_id, place_id) WHERE place_id IS NOT NULL AND status = 'in_stock';

-- Everything that came into or left a place, never edited. The bill is named here and never the other way round.
-- kind: sale, sale_cancelled, sale_fixed, purchase, correction, damaged, moved, closed, recounted.
CREATE TABLE place_log (
  id INTEGER PRIMARY KEY,
  shop_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  place_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  variant_id INTEGER NOT NULL,
  unit_id INTEGER,                           -- the piece, for one piece with a serial number
  serial TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  qty_milli INTEGER NOT NULL,                -- signed
  invoice_id TEXT,
  receipt_id INTEGER,
  transfer_id TEXT,                          -- the two sides of one move, fix or closing
  note TEXT NOT NULL DEFAULT '',
  user_id INTEGER NOT NULL,
  user_name TEXT NOT NULL DEFAULT ''
);
CREATE INDEX place_log_place ON place_log (shop_id, place_id, id);
CREATE INDEX place_log_counted ON place_log (variant_id, place_id, id) WHERE unit_id IS NULL AND kind IN ('correction', 'recounted');
CREATE INDEX place_log_moved ON place_log (variant_id, id) WHERE kind = 'moved';
CREATE INDEX place_log_invoice ON place_log (invoice_id, unit_id) WHERE invoice_id IS NOT NULL;
CREATE INDEX place_log_receipt ON place_log (receipt_id) WHERE receipt_id IS NOT NULL;
CREATE INDEX place_log_transfer ON place_log (transfer_id) WHERE transfer_id IS NOT NULL;
