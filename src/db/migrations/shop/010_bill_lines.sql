-- One printed line per model (30 Dec 2026): the number of the line on the paper that a stored bill row belongs to.
-- Stock, cancelling, history, warehouses and GST files still work row by row. Empty for bills saved before this change,
-- which print exactly as before (one line per row, one Rate column). Never filled in for old rows.
ALTER TABLE invoice_items ADD COLUMN bill_line INTEGER;
