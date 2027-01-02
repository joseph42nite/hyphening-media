-- Migration: 178_museing_invoices.sql
-- Invoices Hyphening raises on Muse-ing (the platform fee a client pays to pay
-- online, and the commission on an artist's booking), sent here by Muse-ing's
-- server so they are in the books and the GST summary.
--
-- * invoices.source also takes 'muse-ing'. A column's CHECK can't be changed in
--   place, so the column is made again with the same values.
-- * museing_invoices: what Muse-ing sent. ref: its own id for the invoice. The
--   number is given here, from the same sequence as every other invoice; then
--   Muse-ing sends the PDF with that number on it, which is the one downloaded
--   here. digest: to tell a repeat from a correction.

ALTER TABLE invoices ADD COLUMN source_new TEXT CHECK (source_new IS NULL OR source_new IN ('zoho', 'muse-ing'));
UPDATE invoices SET source_new = source WHERE source IS NOT NULL;
ALTER TABLE invoices DROP COLUMN source;
ALTER TABLE invoices RENAME COLUMN source_new TO source;

CREATE TABLE IF NOT EXISTS museing_invoices (
  invoice_id INTEGER PRIMARY KEY REFERENCES invoices(id) ON DELETE CASCADE,
  ref TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('platform_fee', 'commission')),
  job_no TEXT NOT NULL,
  digest TEXT NOT NULL,
  pdf BLOB,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
