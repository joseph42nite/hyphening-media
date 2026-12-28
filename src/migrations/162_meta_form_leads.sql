-- Migration: 162_meta_form_leads.sql
--
-- Leads from Meta's own ad forms (src/services/metaLeads.js). They stay at Meta
-- until we read them, so each client gets a switch to check every 10 minutes.
-- Off by default: nothing in the Ads Monitor runs unless someone turns it on.
ALTER TABLE crm_clients ADD COLUMN meta_leads_auto INTEGER NOT NULL DEFAULT 0;
ALTER TABLE crm_clients ADD COLUMN meta_leads_checked_at TEXT;
ALTER TABLE crm_clients ADD COLUMN meta_leads_error TEXT;

-- One row per Meta lead, kept after its CRM lead is deleted so it never comes
-- back. muse_status: 'pending' until Muse-ing has it too, 'none' for a client
-- whose leads don't go there, 'refused' when Muse-ing said no for good.
CREATE TABLE IF NOT EXISTS meta_form_leads (
  meta_lead_id TEXT PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  campaign_lead_id INTEGER REFERENCES campaign_leads(id) ON DELETE SET NULL,
  muse_status TEXT NOT NULL DEFAULT 'none' CHECK (muse_status IN ('none', 'pending', 'sent', 'refused')),
  muse_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_meta_form_leads_waiting ON meta_form_leads(client_id, muse_status);
