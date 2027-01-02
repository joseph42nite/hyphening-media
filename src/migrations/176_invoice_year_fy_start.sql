-- Migration: 176_invoice_year_fy_start.sql
-- A third choice for the year in an invoice number: 'fy_start', the financial
-- year printed as the year it starts in. -ING/2026/036 stays 2026 until 31 March
-- 2027, and April starts -ING/2027/001. It counts on the same 'Y2026' row of
-- invoice_counters as the calendar year, so the numbers carry on without a gap
-- and neither choice can give a number the other already gave.
--
-- SQLite can't change a CHECK, so the column is replaced.

ALTER TABLE billing_settings ADD COLUMN invoice_number_year_new TEXT NOT NULL DEFAULT 'fy' CHECK (invoice_number_year_new IN ('fy', 'fy_start', 'calendar'));
UPDATE billing_settings SET invoice_number_year_new = invoice_number_year;
ALTER TABLE billing_settings DROP COLUMN invoice_number_year;
ALTER TABLE billing_settings RENAME COLUMN invoice_number_year_new TO invoice_number_year;

-- Hyphening's own numbering (-ING/2026/035) moves to it.
UPDATE billing_settings SET invoice_number_year = 'fy_start' WHERE invoice_prefix = '-ING' AND invoice_number_year = 'calendar';
