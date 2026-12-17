-- Migration: 138_bank_details_fedcorp.sql
-- Our bank accounts carry the full details a client needs to pay, and one of
-- them is printed on every invoice. Before this, an account kept only its last
-- four digits (for matching statements) and the invoice printed whatever was
-- typed in a separate free-text box; that box stays as "other payment notes".
--
-- Each account can also hold the keys for Federal Bank's FedCorp API (a bank
-- feed). Secrets are stored encrypted with CLIENT_CREDENTIALS_KEY and never
-- sent back to the browser. Nothing pulls from the bank yet.
--
-- A client billed with a single "price per cycle" gets that price as one
-- service line instead, so every client is billed by its services.

ALTER TABLE our_bank_accounts ADD COLUMN account_name TEXT;
ALTER TABLE our_bank_accounts ADD COLUMN account_number TEXT;
ALTER TABLE our_bank_accounts ADD COLUMN branch TEXT;
ALTER TABLE our_bank_accounts ADD COLUMN upi_id TEXT;
ALTER TABLE our_bank_accounts ADD COLUMN on_invoice INTEGER NOT NULL DEFAULT 0;

ALTER TABLE our_bank_accounts ADD COLUMN fedcorp_env TEXT CHECK (fedcorp_env IS NULL OR fedcorp_env IN ('uat', 'production'));
ALTER TABLE our_bank_accounts ADD COLUMN fedcorp_corporate_id TEXT;
ALTER TABLE our_bank_accounts ADD COLUMN fedcorp_client_id TEXT;
ALTER TABLE our_bank_accounts ADD COLUMN fedcorp_secret_enc TEXT;
ALTER TABLE our_bank_accounts ADD COLUMN fedcorp_secret_last4 TEXT;
ALTER TABLE our_bank_accounts ADD COLUMN fedcorp_api_key_enc TEXT;
ALTER TABLE our_bank_accounts ADD COLUMN fedcorp_api_key_last4 TEXT;
ALTER TABLE our_bank_accounts ADD COLUMN fedcorp_saved_at TEXT;

-- The price becomes a line, at the usual GST rate (as the invoice used to work it out).
INSERT INTO client_billing_lines (client_id, position, service_id, name, description, sac_code, qty_x100, rate_paise, gst_bp)
SELECT b.client_id, 0, NULL, 'Hyphening Media services', NULL, NULL, 100, b.price_paise,
  COALESCE((SELECT tax_percent_bp FROM billing_settings WHERE id = 1), 0)
FROM client_billing b
WHERE b.price_paise > 0
  AND NOT EXISTS (SELECT 1 FROM client_billing_lines l WHERE l.client_id = b.client_id);
UPDATE client_billing SET price_paise = NULL
WHERE EXISTS (SELECT 1 FROM client_billing_lines l WHERE l.client_id = client_billing.client_id);
