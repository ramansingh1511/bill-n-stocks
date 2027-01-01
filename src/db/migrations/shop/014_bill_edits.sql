-- Editing a saved bill (1 Jan 2027). The bill keeps its number and date; each edit raises `version` by one, and the
-- bill as it was before is kept whole in invoice_revisions, with who changed it, when and why. Nothing is overwritten
-- without a copy. Rules: the build notes BILL-EDIT.md.
ALTER TABLE invoices ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE invoices ADD COLUMN edited_at INTEGER;
ALTER TABLE invoices ADD COLUMN edited_by_name TEXT NOT NULL DEFAULT '';

-- One row per edit: the bill as it was (version), kept as printed. Never changed or deleted.
CREATE TABLE invoice_revisions (
  id INTEGER PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  shop_id INTEGER NOT NULL,
  version INTEGER NOT NULL,                  -- the version this row keeps; the bill became version + 1
  at INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  edit_key TEXT NOT NULL,                    -- the page's key for this edit: a Save sent again gets this edit back
  request_hash TEXT NOT NULL DEFAULT '',
  before TEXT NOT NULL,                      -- JSON: the bill and its lines as they were
  total_before_paise INTEGER NOT NULL,
  total_after_paise INTEGER NOT NULL,
  UNIQUE (invoice_id, version),
  UNIQUE (shop_id, edit_key)
);
CREATE INDEX invoice_revisions_invoice ON invoice_revisions (invoice_id, version);
CREATE TRIGGER revisions_never_changed BEFORE UPDATE ON invoice_revisions BEGIN SELECT RAISE(ABORT, 'revision_is_final'); END;
CREATE TRIGGER revisions_never_deleted BEFORE DELETE ON invoice_revisions BEGIN SELECT RAISE(ABORT, 'revision_is_final'); END;
-- An edit is made from the version on the screen, of a bill that isn't cancelled: two devices never both edit one version.
CREATE TRIGGER revisions_from_current BEFORE INSERT ON invoice_revisions
WHEN NOT EXISTS (SELECT 1 FROM invoices i WHERE i.id = NEW.invoice_id AND i.shop_id = NEW.shop_id AND i.version = NEW.version AND i.status = 'saved')
BEGIN SELECT RAISE(ABORT, 'bill_changed'); END;

-- Saved bills keep their figures, except through an edit: the next version, with the copy of the one before already
-- kept, and never a new number, book, year, date or seller.
DROP TRIGGER invoices_frozen;
CREATE TRIGGER invoices_frozen BEFORE UPDATE OF number, seq, fy, book, shop_id, seller, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise, buyer, date, version ON invoices
WHEN NOT (NEW.version = OLD.version + 1 AND OLD.status = 'saved' AND NEW.status = 'saved'
  AND NEW.number = OLD.number AND NEW.seq = OLD.seq AND NEW.fy = OLD.fy AND NEW.book = OLD.book AND NEW.shop_id = OLD.shop_id
  AND NEW.date = OLD.date AND NEW.seller = OLD.seller
  AND EXISTS (SELECT 1 FROM invoice_revisions r WHERE r.invoice_id = OLD.id AND r.version = OLD.version))
BEGIN SELECT RAISE(ABORT, 'invoice_is_final'); END;

-- The lines of a saved bill change only in the same write as its edit (its copy is kept first).
CREATE TRIGGER invoice_items_kept BEFORE DELETE ON invoice_items
WHEN NOT EXISTS (SELECT 1 FROM invoice_revisions r JOIN invoices i ON i.id = r.invoice_id WHERE r.invoice_id = OLD.invoice_id AND r.version = i.version)
BEGIN SELECT RAISE(ABORT, 'invoice_is_final'); END;

-- A write that was worked out from one version of a bill (a cancel, an edit): refused if the bill changed meanwhile.
-- No row is ever kept here: the check refuses the only row that could be written.
CREATE TABLE bill_checks (
  x INTEGER NOT NULL,
  CONSTRAINT bill_changed CHECK (x = 0)
);
