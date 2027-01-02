-- Credit: money to receive from customers and dealers, and money to pay to suppliers. The shop's own record, never on a
-- bill. It sits beside bills and stock: no table is rebuilt, no old row is changed, and nothing here needs migration 010.
-- Switched on per shop by the administrator. While these tables are empty, both triggers on bills do nothing.

CREATE TABLE suppliers (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  shop_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,                    -- keyOf(name) of shared/importCsv.js: capitals, spaces and signs ignored
  phone TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (shop_id, name_key)
);

-- A customer the shop supplies as a dealer. A row here and nothing on the customer itself.
CREATE TABLE dealers (
  customer_id INTEGER PRIMARY KEY REFERENCES customers(id),
  shop_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- One account for each customer ('in': they owe the shop) and each supplier ('out': the shop owes them).
-- balance_paise: above 0 still owed; below 0 money too much ("to give back", or paid to a supplier in advance).
-- It is only ever changed by the trigger entries_balance. oldest_day and open_items are for the list only, worked out
-- again by the app whenever stale = 1.
CREATE TABLE accounts (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  shop_id INTEGER NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('in', 'out')),
  customer_id INTEGER REFERENCES customers(id),
  supplier_id INTEGER REFERENCES suppliers(id),
  balance_paise INTEGER NOT NULL DEFAULT 0,
  oldest_day TEXT,
  open_items INTEGER NOT NULL DEFAULT 0,
  stale INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  CHECK ((side = 'in' AND customer_id IS NOT NULL AND supplier_id IS NULL) OR (side = 'out' AND supplier_id IS NOT NULL AND customer_id IS NULL))
);
CREATE UNIQUE INDEX accounts_customer ON accounts (customer_id) WHERE customer_id IS NOT NULL;
CREATE UNIQUE INDEX accounts_supplier ON accounts (supplier_id) WHERE supplier_id IS NOT NULL;
CREATE INDEX accounts_open ON accounts (shop_id, side) WHERE balance_paise <> 0;

-- One supplier's bill, however many deliveries it came in. Its amount is the entry of kind 'supplier_bill', so it is
-- counted once. bill_no_key '' (no number typed): every delivery is its own bill.
CREATE TABLE supplier_bills (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  shop_id INTEGER NOT NULL,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  bill_no TEXT NOT NULL DEFAULT '',
  bill_no_key TEXT NOT NULL DEFAULT '',
  bill_date TEXT NOT NULL,
  fy TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX supplier_bills_account ON supplier_bills (account_id);
CREATE UNIQUE INDEX supplier_bills_number ON supplier_bills (account_id, bill_no_key, fy) WHERE bill_no_key <> '';
ALTER TABLE stock_receipts ADD COLUMN supplier_bill_id INTEGER;
CREATE INDEX stock_receipts_supplier_bill ON stock_receipts (supplier_bill_id) WHERE supplier_bill_id IS NOT NULL;

-- What was recorded about a bill's money. No row: "not recorded" (saved before the switch, or by an older page).
-- 'counter': paid in full, no account (a typed name). 'account': its figures are in account_entries, never here.
CREATE TABLE bill_money (
  invoice_id TEXT PRIMARY KEY REFERENCES invoices(id),
  shop_id INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('counter', 'account')),
  account_id INTEGER REFERENCES accounts(id),
  how TEXT NOT NULL DEFAULT '',
  later INTEGER NOT NULL DEFAULT 0,          -- 1: recorded after the bill was saved (only these can be taken off again)
  -- What was said about its money when it was cancelled: 'open' nobody was asked (an older page, or credit switched off),
  -- 'keep', 'back' given back, 'other' it pays another customer's bill, 'same' the cash typed on a later bill, 'none' no money.
  cancel_answer TEXT NOT NULL DEFAULT '' CHECK (cancel_answer IN ('', 'open', 'keep', 'back', 'other', 'same', 'none')),
  CHECK ((state = 'account') = (account_id IS NOT NULL))
);
CREATE INDEX bill_money_account ON bill_money (account_id);
CREATE INDEX bill_money_open ON bill_money (shop_id, account_id) WHERE cancel_answer = 'open';

-- The history. Every rupee that raises (+) or lowers (-) what is owed is one row. Rows are never changed or deleted:
-- a mistake is put right by a second row that cancels the first one exactly.
-- payment: money. settled: worth money without cash (goods sent back to a supplier, set off). reduced: let off, worth
-- nothing by itself, so it lapses with its bill and can never become money to give back. returned: cash given back.
CREATE TABLE account_entries (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  shop_id INTEGER NOT NULL,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  at INTEGER NOT NULL,                       -- when it was typed
  day TEXT NOT NULL,                         -- the day it happened, YYYY-MM-DD, India time
  kind TEXT NOT NULL,
  amount_paise INTEGER NOT NULL,
  invoice_id TEXT,                           -- the bill it is, or the bill the money is for
  supplier_bill_id INTEGER REFERENCES supplier_bills(id),
  part INTEGER NOT NULL DEFAULT 1,           -- a bill's amount taken off and put in again gets the next number
  with_bill INTEGER NOT NULL DEFAULT 0,      -- 1: the money typed together with the bill
  for_opening INTEGER NOT NULL DEFAULT 0,    -- 1: for the account's old balance (it has at most one)
  undo_of INTEGER REFERENCES account_entries(id),
  pair TEXT NOT NULL DEFAULT '',             -- a set off: its two lines, one on each account. 'The same money' at a cancel: the cancelled bill
  how TEXT NOT NULL DEFAULT '',              -- cash, upi, bank
  note TEXT NOT NULL DEFAULT '',
  user_id INTEGER,
  user_name TEXT NOT NULL DEFAULT '',
  CONSTRAINT entry_amount CHECK ((kind IN ('bill', 'supplier_bill', 'opening', 'returned') AND amount_paise > 0 AND undo_of IS NULL)
    OR (kind IN ('payment', 'settled', 'reduced', 'bill_cancelled') AND amount_paise < 0 AND undo_of IS NULL)
    OR (kind = 'undo' AND amount_paise <> 0 AND undo_of IS NOT NULL))
);
CREATE INDEX account_entries_account ON account_entries (account_id, id);
CREATE INDEX account_entries_invoice ON account_entries (invoice_id) WHERE invoice_id IS NOT NULL;
CREATE UNIQUE INDEX account_entries_bill_once ON account_entries (invoice_id, kind, part) WHERE kind IN ('bill', 'bill_cancelled');
CREATE UNIQUE INDEX account_entries_supplier_bill_once ON account_entries (supplier_bill_id, part) WHERE kind = 'supplier_bill';
CREATE INDEX account_entries_pair ON account_entries (pair) WHERE pair <> '';
CREATE UNIQUE INDEX account_entries_undo_once ON account_entries (undo_of) WHERE undo_of IS NOT NULL;

-- The balance is the sum of the history, kept by the database itself in the same write.
CREATE TRIGGER entries_balance AFTER INSERT ON account_entries
BEGIN
  UPDATE accounts SET balance_paise = balance_paise + NEW.amount_paise, stale = 1 WHERE id = NEW.account_id;
END;
CREATE TRIGGER entries_never_changed BEFORE UPDATE ON account_entries BEGIN SELECT RAISE(ABORT, 'entry_is_final'); END;
CREATE TRIGGER entries_never_deleted BEFORE DELETE ON account_entries BEGIN SELECT RAISE(ABORT, 'entry_is_final'); END;

-- Money, a settlement or a let-off for one bill is for a bill of that very account. A let-off always names what it lets off.
CREATE TRIGGER entries_pin_exact BEFORE INSERT ON account_entries
WHEN NEW.kind IN ('payment', 'settled', 'reduced') AND (
  (NEW.invoice_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_entries e WHERE e.invoice_id = NEW.invoice_id AND e.kind = 'bill' AND e.account_id = NEW.account_id))
  OR (NEW.supplier_bill_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM supplier_bills b WHERE b.id = NEW.supplier_bill_id AND b.account_id = NEW.account_id))
  OR (NEW.kind = 'reduced' AND NEW.invoice_id IS NULL AND NEW.supplier_bill_id IS NULL AND NEW.for_opening = 0))
BEGIN SELECT RAISE(ABORT, 'pin_mismatch'); END;

-- An entry belongs to its account's shop.
CREATE TRIGGER entries_same_shop BEFORE INSERT ON account_entries
WHEN NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id = NEW.account_id AND a.shop_id = NEW.shop_id)
BEGIN SELECT RAISE(ABORT, 'account_mismatch'); END;

-- An undo is the exact opposite of a live entry of the same account. A bill whose cancelling is already counted can't
-- be taken off as well.
CREATE TRIGGER entries_undo_exact BEFORE INSERT ON account_entries
WHEN NEW.undo_of IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM account_entries e WHERE e.id = NEW.undo_of AND e.account_id = NEW.account_id AND e.amount_paise = -NEW.amount_paise
    AND e.kind IN ('bill', 'supplier_bill', 'opening', 'returned', 'payment', 'settled', 'reduced')
    AND NOT (e.kind = 'bill' AND EXISTS (SELECT 1 FROM account_entries c WHERE c.invoice_id = e.invoice_id AND c.kind = 'bill_cancelled')))
BEGIN SELECT RAISE(ABORT, 'undo_mismatch'); END;

-- A bill goes in with exactly its own total, only while it is saved and not cancelled, and only once at a time.
CREATE TRIGGER entries_bill_exact BEFORE INSERT ON account_entries
WHEN NEW.kind = 'bill' AND (
  NOT EXISTS (SELECT 1 FROM invoices i WHERE i.id = NEW.invoice_id AND i.shop_id = NEW.shop_id AND i.status = 'saved' AND i.total_paise = NEW.amount_paise)
  OR EXISTS (SELECT 1 FROM account_entries e WHERE e.invoice_id = NEW.invoice_id AND e.kind = 'bill' AND NOT EXISTS (SELECT 1 FROM account_entries u WHERE u.undo_of = e.id)))
BEGIN SELECT RAISE(ABORT, 'bill_mismatch'); END;
CREATE TRIGGER entries_supplier_bill_once BEFORE INSERT ON account_entries
WHEN NEW.kind = 'supplier_bill' AND EXISTS (SELECT 1 FROM account_entries e WHERE e.supplier_bill_id = NEW.supplier_bill_id AND e.kind = 'supplier_bill'
  AND NOT EXISTS (SELECT 1 FROM account_entries u WHERE u.undo_of = e.id))
BEGIN SELECT RAISE(ABORT, 'supplier_bill_known'); END;

-- Cancelling a bill takes what it added off the account, in the same write, whichever version of the app cancels it and
-- whether or not the switch is on. What was let off on it lapses. Money already taken stays in the account.
CREATE TRIGGER invoices_cancel_credit AFTER UPDATE OF status ON invoices
WHEN NEW.status = 'cancelled' AND OLD.status = 'saved'
BEGIN
  INSERT INTO account_entries (public_id, shop_id, account_id, at, day, kind, amount_paise, invoice_id, part, user_id)
  SELECT lower(hex(randomblob(12))), e.shop_id, e.account_id, NEW.cancelled_at, date(NEW.cancelled_at / 1000 + 19800, 'unixepoch'),
    'bill_cancelled', -e.amount_paise, e.invoice_id, e.part, NEW.cancelled_by
  FROM account_entries e
  WHERE e.invoice_id = NEW.id AND e.kind = 'bill' AND NOT EXISTS (SELECT 1 FROM account_entries u WHERE u.undo_of = e.id);
  INSERT INTO account_entries (public_id, shop_id, account_id, at, day, kind, amount_paise, invoice_id, part, undo_of, user_id)
  SELECT lower(hex(randomblob(12))), e.shop_id, e.account_id, NEW.cancelled_at, date(NEW.cancelled_at / 1000 + 19800, 'unixepoch'),
    'undo', -e.amount_paise, e.invoice_id, e.part, e.id, NEW.cancelled_by
  FROM account_entries e
  WHERE e.invoice_id = NEW.id AND e.kind = 'reduced' AND NOT EXISTS (SELECT 1 FROM account_entries u WHERE u.undo_of = e.id);
  UPDATE bill_money SET cancel_answer = 'open' WHERE invoice_id = NEW.id AND state = 'account'; -- the cancel's own batch then writes the answer
END;

-- One row per shop, made when credit is first switched on: bills saved since then should have their money recorded.
CREATE TABLE credit_state (
  shop_id INTEGER PRIMARY KEY,
  since INTEGER NOT NULL
);
