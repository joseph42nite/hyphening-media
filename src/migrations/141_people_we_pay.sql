-- Migration: 141_people_we_pay.sql
-- The people Hyphening pays: staff on a monthly salary and freelancers paid
-- for each piece of work. What we owe them, and what we paid, is what turns
-- revenue into profit on the Accounts summary.
--
-- * payees: one per person. A staff member with a monthly_pay_paise gets a
--   salary payment each month, made on the day the month's pay falls due, from
--   pay_from on. A freelancer's payments are added by hand. tds_bp: TDS we
--   deduct before paying (often 10% for a freelancer); NULL: none.
--   payment_details_enc: their UPI or bank details, encrypted with
--   CLIENT_CREDENTIALS_KEY.
-- * payee_payments: what we owe or paid, counted in `month` (the month the work
--   or salary is for) when working out profit. A salary is once per person per
--   month. tds_paise comes off what we transfer, not off the cost.
--
-- Money is whole paise; rates are basis points, as everywhere in Accounts.

CREATE TABLE IF NOT EXISTS payees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('staff', 'freelancer')),
  role TEXT,
  monthly_pay_paise INTEGER CHECK (monthly_pay_paise IS NULL OR monthly_pay_paise > 0),
  pay_day INTEGER NOT NULL DEFAULT 1 CHECK (pay_day >= 1 AND pay_day <= 28),
  pay_from TEXT,
  tds_bp INTEGER CHECK (tds_bp IS NULL OR (tds_bp >= 0 AND tds_bp <= 10000)),
  payment_details_enc TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS payee_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payee_id INTEGER NOT NULL REFERENCES payees(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('salary', 'work')),
  -- 'YYYY-MM': the month the salary or work is for.
  month TEXT NOT NULL,
  client_id INTEGER REFERENCES crm_clients(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  tds_paise INTEGER NOT NULL DEFAULT 0 CHECK (tds_paise >= 0),
  due_on TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'paid')),
  paid_on TEXT,
  note TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_payee_payments_status ON payee_payments(status, due_on);
CREATE INDEX IF NOT EXISTS idx_payee_payments_month ON payee_payments(month);
-- One salary per person per month: a run that fires twice makes it once.
CREATE UNIQUE INDEX IF NOT EXISTS idx_payee_payments_salary ON payee_payments(payee_id, month) WHERE kind = 'salary';
