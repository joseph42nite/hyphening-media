-- 143: Outbound spreadsheet import
-- The spreadsheet import (outboundImport.js): city and phone for the manual
-- call and WhatsApp steps and the {{city}} placeholder, and the last sequence
-- template used, so the next import starts from it.
ALTER TABLE outbound_leads ADD COLUMN city TEXT;
ALTER TABLE outbound_leads ADD COLUMN phone TEXT;
ALTER TABLE outbound_settings ADD COLUMN sequence_template TEXT NOT NULL DEFAULT '[]';
