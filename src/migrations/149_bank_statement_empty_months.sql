-- Months a bank account had no transactions. There is no line to import for
-- them, so Today would ask for their statement for ever without this.
CREATE TABLE IF NOT EXISTS bank_statement_empty_months (
  bank_account_id INTEGER NOT NULL REFERENCES our_bank_accounts(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (bank_account_id, month)
);
