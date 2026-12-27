-- Final price with GST inside (27 Dec 2026): the rate printed before GST for each new bill line. NULL means the line
-- was saved before this change, and it prints exactly as it did then.
ALTER TABLE invoice_items ADD COLUMN rate_before_tax_paise INTEGER;
