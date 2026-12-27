-- A product may have no sale price yet (added with stock from a file without prices, 27 Dec 2026). That is not a
-- price of 0, which is a real price (a free gift hamper). price_set = 0: no price yet; New bill then asks for one on the
-- line. Every product made before this change has its price set, so nothing about it changes.
ALTER TABLE products ADD COLUMN price_set INTEGER NOT NULL DEFAULT 1;
