-- Migration: 137_gst_reminders.sql
-- GST return reminders on the Today page.
--
-- billing_settings.gst_filing says how we file: 'monthly' or 'quarterly'
-- (QRMP). NULL: not set, so no reminders. The due days are the usual ones
-- unless typed here (the government sometimes extends them):
--   monthly:   GSTR-1 the 11th, GSTR-3B the 20th of the next month;
--   quarterly: GSTR-1 the 13th after the quarter, GSTR-3B the 22nd or 24th
--              (by our state), tax for months 1 and 2 (PMT-06) the 25th.
-- A return shows on Today gst_remind_days before it is due and stays until it
-- is marked filed. Only returns due on or after gst_reminders_since show, so
-- switching reminders on does not list years of returns filed elsewhere.

ALTER TABLE billing_settings ADD COLUMN gst_filing TEXT CHECK (gst_filing IS NULL OR gst_filing IN ('monthly', 'quarterly'));
ALTER TABLE billing_settings ADD COLUMN gst_remind_days INTEGER NOT NULL DEFAULT 7 CHECK (gst_remind_days >= 0 AND gst_remind_days <= 60);
ALTER TABLE billing_settings ADD COLUMN gstr1_day INTEGER CHECK (gstr1_day IS NULL OR (gstr1_day >= 1 AND gstr1_day <= 28));
ALTER TABLE billing_settings ADD COLUMN gstr3b_day INTEGER CHECK (gstr3b_day IS NULL OR (gstr3b_day >= 1 AND gstr3b_day <= 28));
ALTER TABLE billing_settings ADD COLUMN pmt06_day INTEGER CHECK (pmt06_day IS NULL OR (pmt06_day >= 1 AND pmt06_day <= 28));
ALTER TABLE billing_settings ADD COLUMN gst_reminders_since TEXT;

-- One row per return marked filed.
-- period_key: '2026-11' for a month, '2026-Q3' for October to December 2026
-- (financial-year quarters: Q1 April-June ... Q4 January-March, keyed by the
-- calendar year the quarter starts in).
CREATE TABLE IF NOT EXISTS gst_filings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_type TEXT NOT NULL CHECK (return_type IN ('gstr1', 'gstr3b', 'pmt06')),
  period_key TEXT NOT NULL,
  due_on TEXT NOT NULL,
  filed_on TEXT NOT NULL,
  note TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (return_type, period_key)
);
