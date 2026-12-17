-- Migration: 139_client_discount.sql
-- A standing discount % on each client's account, off the total bill.
--
-- Like tds_bp, it is carried onto every new invoice for the client (drafted by
-- hand or each cycle) and can be changed or cleared on that invoice. It comes
-- off before GST, so GST is charged on the reduced value (lines.js).
-- Invoices made before this keep the discount they have. NULL: no discount.

ALTER TABLE client_billing ADD COLUMN discount_bp INTEGER CHECK (discount_bp IS NULL OR (discount_bp >= 0 AND discount_bp <= 10000));
