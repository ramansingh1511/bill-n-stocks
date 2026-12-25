-- One shop's own database: its products and designs, stock, customers, GST and non-GST bills and history.
-- Rows still carry shop_id, and every query filters by it, so even two shops pointed at one database by mistake
-- could not see each other's rows. Money is whole paise, quantities whole thousandths of a unit, rates basis points.

-- Settings that rules inside this database need. Kept in step with the main database's flags.
CREATE TABLE shop_settings (
  shop_id INTEGER PRIMARY KEY,
  allow_negative_stock INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  shop_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,                    -- lower case, for uniqueness within the shop
  sku TEXT,
  hsn TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT 'No.',
  gst_rate_bp INTEGER NOT NULL,
  price_paise INTEGER NOT NULL,
  price_includes_tax INTEGER NOT NULL DEFAULT 0,
  track_serials INTEGER NOT NULL DEFAULT 0,
  low_stock_milli INTEGER NOT NULL DEFAULT 0,
  stock_milli INTEGER NOT NULL DEFAULT 0,    -- sum of its designs' stock, kept in the same batch
  active INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  is_low INTEGER GENERATED ALWAYS AS (active = 1 AND low_stock_milli > 0 AND stock_milli <= low_stock_milli) VIRTUAL,
  UNIQUE (shop_id, name_key)
);
CREATE UNIQUE INDEX products_sku ON products (shop_id, sku) WHERE sku IS NOT NULL;
CREATE INDEX products_low ON products (shop_id, is_low) WHERE is_low = 1;

-- A design (colour, model, pattern) of a product. Stock is kept per design; a product without designs has one
-- design with an empty name.
CREATE TABLE variants (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  shop_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL REFERENCES products(id),
  design TEXT NOT NULL DEFAULT '',
  stock_milli INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE (product_id, design)
);
CREATE INDEX variants_shop ON variants (shop_id, product_id);

-- One piece with its own serial number, for products that track serials.
CREATE TABLE stock_units (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  shop_id INTEGER NOT NULL,
  variant_id INTEGER NOT NULL REFERENCES variants(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  serial TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_stock', 'sold', 'removed')),
  invoice_id TEXT,
  added_at INTEGER NOT NULL,
  UNIQUE (product_id, serial)
);
CREATE INDEX stock_units_variant ON stock_units (variant_id, status);

-- A delivery from a supplier: "Add stock".
CREATE TABLE stock_receipts (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  shop_id INTEGER NOT NULL,
  supplier TEXT NOT NULL DEFAULT '',
  bill_no TEXT NOT NULL DEFAULT '',
  bill_date TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX stock_receipts_shop ON stock_receipts (shop_id, id);

-- Every change to stock, never edited afterwards.
CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY,
  shop_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  variant_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('purchase', 'sale', 'sale_cancelled', 'correction', 'damaged')),
  qty_milli INTEGER NOT NULL,                -- signed
  stock_after_milli INTEGER NOT NULL,        -- the design's stock after this change
  invoice_id TEXT,
  receipt_id INTEGER,
  cost_paise INTEGER,                        -- per unit, for purchases
  note TEXT NOT NULL DEFAULT '',
  user_id INTEGER NOT NULL,
  user_name TEXT NOT NULL DEFAULT ''
);
CREATE INDEX stock_movements_product ON stock_movements (shop_id, product_id, id);

CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  shop_id INTEGER NOT NULL,
  book TEXT NOT NULL CHECK (book IN ('gst', 'ng')),
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  gstin TEXT,
  state_code TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX customers_name ON customers (shop_id, book, name_key);
CREATE UNIQUE INDEX customers_gstin ON customers (shop_id, book, gstin) WHERE gstin IS NOT NULL;

CREATE TABLE invoice_counters (
  shop_id INTEGER NOT NULL,
  book TEXT NOT NULL,
  fy TEXT NOT NULL,                          -- "26-27"
  last INTEGER NOT NULL,
  PRIMARY KEY (shop_id, book, fy)
) WITHOUT ROWID;

CREATE TABLE invoices (
  id TEXT PRIMARY KEY,                       -- random; the only id the browser sees
  shop_id INTEGER NOT NULL,
  book TEXT NOT NULL CHECK (book IN ('gst', 'ng')),
  fy TEXT NOT NULL,
  seq INTEGER NOT NULL,
  number TEXT NOT NULL,
  date TEXT NOT NULL,                        -- YYYY-MM-DD, India time
  kind TEXT NOT NULL CHECK (kind IN ('tax_invoice', 'bill_of_supply')),
  customer_id INTEGER REFERENCES customers(id),
  seller TEXT NOT NULL,                      -- JSON snapshot of the shop's details as printed
  buyer TEXT NOT NULL,                       -- JSON snapshot of the buyer as printed
  place_of_supply TEXT NOT NULL,
  tax_mode TEXT NOT NULL CHECK (tax_mode IN ('intra', 'inter', 'none')),
  taxable_paise INTEGER NOT NULL,
  cgst_paise INTEGER NOT NULL,
  sgst_paise INTEGER NOT NULL,
  igst_paise INTEGER NOT NULL,
  round_off_paise INTEGER NOT NULL,
  total_paise INTEGER NOT NULL,
  total_qty_milli INTEGER NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',           -- order no., dispatch, vehicle, e-way bill and the like
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'saved' CHECK (status IN ('saved', 'cancelled')),
  cancel_reason TEXT,
  cancelled_at INTEGER,
  cancelled_by INTEGER,
  client_key TEXT NOT NULL,
  created_by INTEGER NOT NULL,
  created_by_name TEXT NOT NULL DEFAULT '',  -- logins live in the main database, so the name is kept here
  created_at INTEGER NOT NULL,
  UNIQUE (shop_id, book, fy, seq),
  UNIQUE (shop_id, client_key)
);
CREATE INDEX invoices_list ON invoices (shop_id, book, date, seq);
CREATE INDEX invoices_customer ON invoices (customer_id);
CREATE INDEX invoices_recent ON invoices (shop_id, created_at);

CREATE TABLE invoice_items (
  id INTEGER PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  pos INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  variant_id INTEGER NOT NULL,
  description TEXT NOT NULL,
  design TEXT NOT NULL DEFAULT '',
  hsn TEXT NOT NULL,
  unit TEXT NOT NULL,
  qty_milli INTEGER NOT NULL,
  rate_paise INTEGER NOT NULL,
  rate_includes_tax INTEGER NOT NULL,
  discount_bp INTEGER NOT NULL,
  taxable_paise INTEGER NOT NULL,
  gst_rate_bp INTEGER NOT NULL,
  cgst_paise INTEGER NOT NULL,
  sgst_paise INTEGER NOT NULL,
  igst_paise INTEGER NOT NULL,
  amount_paise INTEGER NOT NULL,
  serials TEXT NOT NULL DEFAULT '[]'         -- JSON: [{ id, serial, design }]
);
CREATE INDEX invoice_items_invoice ON invoice_items (invoice_id, pos);

-- Today's figures for the dashboard, kept up to date in the same batch as each bill and cancellation.
CREATE TABLE daily_totals (
  shop_id INTEGER NOT NULL,
  book TEXT NOT NULL,
  date TEXT NOT NULL,
  invoices INTEGER NOT NULL,
  taxable_paise INTEGER NOT NULL,
  tax_paise INTEGER NOT NULL,
  total_paise INTEGER NOT NULL,
  PRIMARY KEY (shop_id, book, date)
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

-- Stock can't go below zero unless the shop has turned on "Allow negative stock". This check runs inside the
-- same atomic batch as the bill, so two devices selling the last piece at once can never both succeed.
CREATE TRIGGER variants_no_negative BEFORE UPDATE OF stock_milli ON variants
WHEN NEW.stock_milli < 0 AND NEW.stock_milli < OLD.stock_milli
  AND COALESCE((SELECT allow_negative_stock FROM shop_settings WHERE shop_id = NEW.shop_id), 0) = 0
BEGIN
  SELECT RAISE(ABORT, 'insufficient_stock');
END;

-- A serial-numbered piece can be sold or removed only while it is in stock, so it is never sold twice.
CREATE TRIGGER units_sell_once BEFORE UPDATE OF status ON stock_units
WHEN NEW.status IN ('sold', 'removed') AND OLD.status <> 'in_stock'
BEGIN
  SELECT RAISE(ABORT, 'unit_not_available');
END;

-- A bill can be cancelled once.
CREATE TRIGGER invoices_cancel_once BEFORE UPDATE OF status ON invoices
WHEN NEW.status = 'cancelled' AND OLD.status <> 'saved'
BEGIN
  SELECT RAISE(ABORT, 'already_cancelled');
END;

-- Saved bills keep their figures: only the cancellation fields may change.
CREATE TRIGGER invoices_frozen BEFORE UPDATE OF number, seq, fy, book, shop_id, seller, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise, buyer, date ON invoices
BEGIN
  SELECT RAISE(ABORT, 'invoice_is_final');
END;
