-- Migration: 153_account_books.sql
-- The books: balance sheet, profit and loss, month-end checks.
--
-- * bank_lines.category: what a payment was for (keys in
--   src/services/accounts/categories.js). NULL: not sorted yet. A line matched
--   to an invoice needs none. gst_paise / tds_paise: the GST inside the payment
--   and the TDS kept back from it, with the % they were worked out from.
-- * bank_lines.suggested_category: a guess waiting for a person. It never
--   counts in any figure until it is confirmed.
-- * book_openings: what we had and owed the day before the books start. A
--   figure nobody typed has no row. Whole paise; may be negative.
-- * bank_month_balances: the closing balance the bank's statement shows.

ALTER TABLE bank_lines ADD COLUMN category TEXT;
ALTER TABLE bank_lines ADD COLUMN category_gst_bp INTEGER;
ALTER TABLE bank_lines ADD COLUMN category_tds_bp INTEGER;
ALTER TABLE bank_lines ADD COLUMN category_gst_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bank_lines ADD COLUMN category_tds_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bank_lines ADD COLUMN category_note TEXT;
ALTER TABLE bank_lines ADD COLUMN categorised_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bank_lines ADD COLUMN categorised_at TEXT;
ALTER TABLE bank_lines ADD COLUMN suggested_category TEXT;
ALTER TABLE bank_lines ADD COLUMN suggested_reason TEXT;
CREATE INDEX IF NOT EXISTS idx_bank_lines_date ON bank_lines(value_date);

ALTER TABLE billing_settings ADD COLUMN books_start_on TEXT NOT NULL DEFAULT '2026-04-01';

CREATE TABLE IF NOT EXISTS book_openings (
  account TEXT PRIMARY KEY,
  amount_paise INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bank_month_balances (
  bank_account_id INTEGER NOT NULL REFERENCES our_bank_accounts(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  balance_paise INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (bank_account_id, month)
);
