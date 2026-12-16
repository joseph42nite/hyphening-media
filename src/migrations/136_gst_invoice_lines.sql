-- Migration: 136_gst_invoice_lines.sql
-- GST tax invoices with line items.
--
-- * billing_services: what Hyphening sells, typed once in Setup and picked from
--   a dropdown on every invoice (name, description, HSN/SAC, price, GST rate).
-- * client_billing_lines: each client's monthly services. Every cycle's
--   invoice copies them, so next month repeats this month.
-- * invoice_lines: the lines of one invoice, with the GST worked out per line
--   (CGST + SGST inside a state, IGST across states).
-- * invoices: discount % (comes off before tax), TDS % (the client deducts it
--   from what they pay; the GST invoice total does not change), place of supply.
-- * client_billing: the client's state (place of supply) and "send automatically".
--
-- Money stays whole paise; rates stay basis points (1800 = 18%). Quantity is
-- hundredths (150 = 1.5) so a half-day or 2.5 hours is exact too.
-- Invoices made before this have no lines and print as they did.

CREATE TABLE IF NOT EXISTS billing_services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  sac_code TEXT,
  -- NULL: no usual price, typed on each invoice.
  rate_paise INTEGER CHECK (rate_paise IS NULL OR rate_paise >= 0),
  gst_bp INTEGER NOT NULL CHECK (gst_bp >= 0 AND gst_bp <= 10000),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS client_billing_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  service_id INTEGER REFERENCES billing_services(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT,
  sac_code TEXT,
  qty_x100 INTEGER NOT NULL DEFAULT 100 CHECK (qty_x100 > 0),
  rate_paise INTEGER NOT NULL CHECK (rate_paise >= 0),
  gst_bp INTEGER NOT NULL CHECK (gst_bp >= 0 AND gst_bp <= 10000)
);
CREATE INDEX IF NOT EXISTS idx_client_billing_lines_client ON client_billing_lines(client_id, position);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  service_id INTEGER REFERENCES billing_services(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT,
  sac_code TEXT,
  qty_x100 INTEGER NOT NULL CHECK (qty_x100 > 0),
  rate_paise INTEGER NOT NULL CHECK (rate_paise >= 0),
  gst_bp INTEGER NOT NULL CHECK (gst_bp >= 0 AND gst_bp <= 10000),
  -- qty × rate, then the invoice's discount off it, then GST on what is left.
  gross_paise INTEGER NOT NULL,
  discount_paise INTEGER NOT NULL DEFAULT 0,
  taxable_paise INTEGER NOT NULL,
  cgst_paise INTEGER NOT NULL DEFAULT 0,
  sgst_paise INTEGER NOT NULL DEFAULT 0,
  igst_paise INTEGER NOT NULL DEFAULT 0,
  total_paise INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invoice_lines_invoice ON invoice_lines(invoice_id, position);

ALTER TABLE invoices ADD COLUMN kind TEXT NOT NULL DEFAULT 'recurring' CHECK (kind IN ('recurring', 'one_off'));
ALTER TABLE invoices ADD COLUMN gross_paise INTEGER;
ALTER TABLE invoices ADD COLUMN discount_bp INTEGER CHECK (discount_bp IS NULL OR (discount_bp >= 0 AND discount_bp <= 10000));
ALTER TABLE invoices ADD COLUMN discount_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN tds_bp INTEGER CHECK (tds_bp IS NULL OR (tds_bp >= 0 AND tds_bp <= 10000));
ALTER TABLE invoices ADD COLUMN tds_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN cgst_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN sgst_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN igst_paise INTEGER NOT NULL DEFAULT 0;
-- Two-digit GST state code of the client (place of supply).
ALTER TABLE invoices ADD COLUMN place_of_supply TEXT;

-- The tax split of invoices made before lines existed, so the GST summary counts them.
UPDATE invoices SET
  cgst_paise = CASE WHEN tax_kind = 'cgst_sgst' THEN tax_paise / 2 ELSE 0 END,
  sgst_paise = CASE WHEN tax_kind = 'cgst_sgst' THEN tax_paise - tax_paise / 2 ELSE 0 END,
  igst_paise = CASE WHEN tax_kind = 'igst' THEN tax_paise ELSE 0 END,
  gross_paise = subtotal_paise;

ALTER TABLE client_billing ADD COLUMN state_code TEXT;
-- Approve and email each cycle's invoice on its own. Off unless staff switch it on.
ALTER TABLE client_billing ADD COLUMN auto_send INTEGER NOT NULL DEFAULT 0;
-- TDS the client usually deducts, carried onto their invoices. NULL: none.
ALTER TABLE client_billing ADD COLUMN tds_bp INTEGER CHECK (tds_bp IS NULL OR (tds_bp >= 0 AND tds_bp <= 10000));
