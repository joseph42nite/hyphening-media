-- Migration: 140_invoice_numbering_import.sql
-- Invoice numbers in our own format, a fixed-amount discount, and invoices
-- brought in from the system we billed with before (Zoho Invoice).
--
-- * Number format: prefix, separator, which year, and how many digits. The
--   defaults give what the portal has always given (HYP-2627-0001). Hyphening
--   numbered its Zoho invoices -ING/2026/035: the calendar year, '/' and three
--   digits. The counter runs per year: invoice_counters.fy holds '2627' for a
--   financial year and 'Y2026' for a calendar year, so the two never mix.
-- * A fixed discount in paise, as well as the existing %, on a client's account
--   and on an invoice. Only one of the two is ever set. It comes off before GST.
-- * invoices.source: NULL for an invoice made here; 'zoho' for one imported.
--   An imported invoice keeps its own number and figures and is never emailed.

ALTER TABLE billing_settings ADD COLUMN invoice_number_sep TEXT NOT NULL DEFAULT '-' CHECK (invoice_number_sep IN ('-', '/'));
ALTER TABLE billing_settings ADD COLUMN invoice_number_year TEXT NOT NULL DEFAULT 'fy' CHECK (invoice_number_year IN ('fy', 'calendar'));
ALTER TABLE billing_settings ADD COLUMN invoice_number_digits INTEGER NOT NULL DEFAULT 4 CHECK (invoice_number_digits >= 1 AND invoice_number_digits <= 6);

ALTER TABLE client_billing ADD COLUMN discount_fixed_paise INTEGER CHECK (discount_fixed_paise IS NULL OR discount_fixed_paise > 0);
ALTER TABLE invoices ADD COLUMN discount_fixed_paise INTEGER CHECK (discount_fixed_paise IS NULL OR discount_fixed_paise > 0);

ALTER TABLE invoices ADD COLUMN source TEXT CHECK (source IS NULL OR source IN ('zoho'));
