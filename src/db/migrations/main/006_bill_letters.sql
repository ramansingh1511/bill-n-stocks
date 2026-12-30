-- Each shop's own letters for bill numbers, like AVS in AVS/26-27/0001 (30 Dec 2026). Empty: GST/... and NG/... as before.
ALTER TABLE shops ADD COLUMN bill_letters TEXT NOT NULL DEFAULT '';
