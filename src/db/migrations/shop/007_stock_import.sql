-- Stock from a file (plan step 2, 27 Dec 2026). No table is rebuilt and no old row is changed.
-- rows_key: a fingerprint of a file's rows as read; bill_key: supplier + bill number + financial year, ignoring capitals
-- and spaces. Each has a part number, 1 for the first delivery with that mark, then 2, 3 ... With the unique indexes,
-- the same file or the same supplier bill can't add stock twice, even from two devices at once: the second save is
-- refused, and the owner is asked whether it is a new delivery or another part of that bill.
-- Deliveries saved before this change keep empty marks, so nothing already in the data can stop this migration.
ALTER TABLE stock_receipts ADD COLUMN rows_key TEXT;
ALTER TABLE stock_receipts ADD COLUMN rows_part INTEGER;
ALTER TABLE stock_receipts ADD COLUMN bill_key TEXT;
ALTER TABLE stock_receipts ADD COLUMN bill_part INTEGER;
CREATE UNIQUE INDEX stock_receipts_rows ON stock_receipts (shop_id, rows_key, rows_part) WHERE rows_key IS NOT NULL;
CREATE UNIQUE INDEX stock_receipts_bill ON stock_receipts (shop_id, bill_key, bill_part) WHERE bill_key IS NOT NULL;

-- What a supplier's wording meant in this shop, learnt when the owner settles it on the check screen and the save goes
-- through. Used next time for that supplier only, never guessed from a likeness. design_key '' is the product itself.
CREATE TABLE import_matches (
  shop_id INTEGER NOT NULL,
  supplier_key TEXT NOT NULL,
  product_key TEXT NOT NULL,
  design_key TEXT NOT NULL DEFAULT '',
  product_id TEXT NOT NULL,                  -- public ids
  design_id TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (shop_id, supplier_key, product_key, design_key)
);
