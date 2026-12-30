-- Bill numbers with the shop's own letters (30 Dec 2026): every bill of the shop, with or without GST, in one series per
-- letters and financial year, kept in invoice_counters under book 'S:<letters>'. seq still counts per book, as before,
-- for the lists and for an older version of the app. Here the database itself refuses one number twice within a shop.
CREATE UNIQUE INDEX invoices_number_once ON invoices (shop_id, number);
