-- What each keyed save carried (a fingerprint of its details), so a repeat with changed details is told apart from a
-- plain retry and never answered as saved. Older rows keep an empty fingerprint and are answered as before.
ALTER TABLE request_keys ADD COLUMN body_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN request_hash TEXT NOT NULL DEFAULT '';

-- A serial piece can be put back in stock only from "taken off" (or by cancelling its bill): two devices putting the
-- same piece back at once can't both count it.
CREATE TRIGGER units_back_once BEFORE UPDATE OF status ON stock_units
WHEN NEW.status = 'in_stock' AND OLD.status = 'in_stock'
BEGIN
  SELECT RAISE(ABORT, 'unit_already_in_stock');
END;
