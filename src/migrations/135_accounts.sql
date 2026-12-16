-- Migration: 135_accounts.sql
-- Accounts: what Hyphening bills its clients, and what they actually paid.
-- Adapted from F16s's platform billing and bank reconciliation, without the
-- freight parts (jobs, AWBs, GST e-invoice, the ledger).
--
-- MONEY IS WHOLE PAISE IN INTEGER COLUMNS (every *_paise column). SQLite has no
-- decimal type: a decimal(12,2) column would be stored as a float. Paise are
-- exact, and only the screen and the PDF show rupees. Tax rates are basis
-- points (1800 = 18.00%) for the same reason.
--
-- Nothing here is pre-filled. A figure or a GSTIN nobody typed stays NULL.

-- One row: what Hyphening prints as itself on an invoice.
CREATE TABLE IF NOT EXISTS billing_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  supplier_name TEXT,
  supplier_address TEXT,
  supplier_tax_id TEXT,
  -- How to pay (bank, account, IFSC, UPI): printed on the invoice as typed.
  payment_details TEXT,
  -- NULL: no tax line at all. Never assumed.
  tax_percent_bp INTEGER CHECK (tax_percent_bp IS NULL OR (tax_percent_bp >= 0 AND tax_percent_bp <= 10000)),
  due_days INTEGER NOT NULL DEFAULT 7 CHECK (due_days >= 0 AND due_days <= 365),
  invoice_prefix TEXT NOT NULL DEFAULT 'HYP',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO billing_settings (id) VALUES (1);

-- Hyphening's own bank accounts. Each imported statement belongs to one.
CREATE TABLE IF NOT EXISTS our_bank_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bank_name TEXT NOT NULL,
  last_four TEXT NOT NULL CHECK (length(last_four) = 4),
  ifsc TEXT,
  currency TEXT NOT NULL DEFAULT 'INR',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One per client: the price, how often, and who is billed.
CREATE TABLE IF NOT EXISTS client_billing (
  client_id INTEGER PRIMARY KEY REFERENCES crm_clients(id) ON DELETE CASCADE,
  -- Net of tax, for one cycle. NULL: no price agreed, so nothing is drafted.
  price_paise INTEGER CHECK (price_paise IS NULL OR price_paise >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  cycle TEXT NOT NULL DEFAULT 'monthly' CHECK (cycle IN ('monthly', 'quarterly', 'one_off')),
  -- Draft each cycle's invoice without being asked. It still waits for a staff click to go out.
  auto_draft INTEGER NOT NULL DEFAULT 0,
  -- The first day of the next cycle to draft.
  next_invoice_on TEXT,
  billing_name TEXT,
  billing_address TEXT,
  billing_tax_id TEXT,
  emails TEXT NOT NULL DEFAULT '[]',   -- JSON array of mail IDs invoices go to
  whatsapp TEXT,                        -- digits with country code, e.g. 919812345678
  due_days INTEGER CHECK (due_days IS NULL OR (due_days >= 0 AND due_days <= 365)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE RESTRICT,
  -- Given on approval, one run per financial year. A draft has none.
  invoice_no TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'partially_paid', 'paid', 'void')),
  period_from TEXT,
  period_to TEXT,
  description TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  subtotal_paise INTEGER NOT NULL CHECK (subtotal_paise > 0),
  tax_percent_bp INTEGER,
  -- 'cgst_sgst', 'igst', 'gst' (a GSTIN is missing, so not split), or NULL: no tax.
  tax_kind TEXT CHECK (tax_kind IS NULL OR tax_kind IN ('cgst_sgst', 'igst', 'gst')),
  tax_paise INTEGER NOT NULL DEFAULT 0,
  total_paise INTEGER NOT NULL,
  -- Money received against it (bank matches and "mark paid").
  amount_paid_paise INTEGER NOT NULL DEFAULT 0,
  -- A shortfall closed as TDS, bank charges or a discount: counts as settled, not received.
  adjusted_paise INTEGER NOT NULL DEFAULT 0,
  issued_on TEXT,
  due_on TEXT,
  message TEXT,
  -- Both parties as they stood on approval (JSON).
  supplier TEXT,
  bill_to TEXT,
  sent_to TEXT,
  sent_at TEXT,
  send_error TEXT,
  reminded_at TEXT,
  paid_at TEXT,
  paid_note TEXT,
  voided_at TEXT,
  approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- One invoice per client per cycle: a scheduled run that fires twice drafts once.
  UNIQUE (client_id, period_from)
);
CREATE INDEX IF NOT EXISTS idx_invoices_client_status ON invoices(client_id, status);
CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status);

-- The last number used in each financial year ('2627' = April 2026 to March 2027).
-- Approval bumps it inside a write-locked transaction, so two approvals at the
-- same moment take their numbers one after the other.
CREATE TABLE IF NOT EXISTS invoice_counters (
  fy TEXT PRIMARY KEY,
  last_no INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS statement_imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bank_account_id INTEGER NOT NULL REFERENCES our_bank_accounts(id) ON DELETE RESTRICT,
  filename TEXT,
  format TEXT NOT NULL,
  imported INTEGER NOT NULL DEFAULT 0,
  repeated INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One line of a bank statement. The bank's reference is the guard against
-- counting money twice: the same reference on the same account is the same line.
CREATE TABLE IF NOT EXISTS bank_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bank_account_id INTEGER NOT NULL REFERENCES our_bank_accounts(id) ON DELETE RESTRICT,
  reference TEXT NOT NULL,
  value_date TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  direction TEXT NOT NULL DEFAULT 'credit' CHECK (direction IN ('credit', 'debit')),
  narration TEXT,
  counterparty TEXT,
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'unreconciled' CHECK (status IN ('unreconciled', 'matched')),
  invoice_id INTEGER REFERENCES invoices(id) ON DELETE RESTRICT,
  matched_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  matched_at TEXT,
  last_import_id INTEGER REFERENCES statement_imports(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (bank_account_id, reference)
);
CREATE INDEX IF NOT EXISTS idx_bank_lines_status ON bank_lines(direction, status);
CREATE INDEX IF NOT EXISTS idx_bank_lines_invoice ON bank_lines(invoice_id);

-- Each settlement of an invoice: a bank line matched to it, or staff marking it paid.
-- A shortfall closed as TDS is the TDS receivable: the client paid it to the
-- government in our name, and it comes back against our own tax.
CREATE TABLE IF NOT EXISTS invoice_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  bank_line_id INTEGER UNIQUE REFERENCES bank_lines(id) ON DELETE RESTRICT,
  received_paise INTEGER NOT NULL CHECK (received_paise >= 0),
  adjustment_paise INTEGER NOT NULL DEFAULT 0 CHECK (adjustment_paise >= 0),
  adjustment_kind TEXT CHECK (adjustment_kind IS NULL OR adjustment_kind IN ('tds', 'bank_charges', 'discount')),
  paid_on TEXT NOT NULL,
  note TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_invoice_payments_invoice ON invoice_payments(invoice_id);
