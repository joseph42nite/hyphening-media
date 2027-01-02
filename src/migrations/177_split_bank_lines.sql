-- Migration: 177_split_bank_lines.sql
-- One bank payment divided into parts: one transfer that pays two invoices, or
-- rent and a deposit paid together. The bank's own line keeps the first part
-- and each other part is a line of its own, so the lines still add up to what
-- the bank shows and every figure reads them as before.
--
-- * split_total_paise: what the bank shows for the whole payment, on every
--   part. NULL: not split.
-- * split_from: on the other parts, the bank's own line.

ALTER TABLE bank_lines ADD COLUMN split_total_paise INTEGER;
ALTER TABLE bank_lines ADD COLUMN split_from INTEGER REFERENCES bank_lines(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_bank_lines_split ON bank_lines(split_from);
