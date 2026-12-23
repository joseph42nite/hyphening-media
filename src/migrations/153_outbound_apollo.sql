-- Migration: 153_outbound_apollo.sql
--
-- Find prospects through Apollo: named people with verified work emails, a
-- phone number for the ones worth calling, and their follow-ups.
-- Logic: src/services/outboundApollo.js and outboundFollowUps.js.

-- What to search for, and the most credits one run may spend on emails.
ALTER TABLE outbound_settings ADD COLUMN apollo_titles TEXT;      -- JSON list
ALTER TABLE outbound_settings ADD COLUMN apollo_keywords TEXT;    -- JSON list
ALTER TABLE outbound_settings ADD COLUMN apollo_locations TEXT;   -- JSON list; empty: the target countries
ALTER TABLE outbound_settings ADD COLUMN apollo_credit_limit INTEGER NOT NULL DEFAULT 20;
-- On: no info@ or sales@ addresses and no lead without a person's name, from a run or a sheet.
ALTER TABLE outbound_settings ADD COLUMN named_only INTEGER NOT NULL DEFAULT 0;
UPDATE outbound_settings SET named_only = 1
WHERE client_id IN (SELECT id FROM crm_clients WHERE name LIKE 'F16s%' OR name LIKE 'Hyphening Media%');

-- Everyone Apollo was asked about, so nobody is paid for twice. 'ready' people
-- are paid for and not yet a lead: the next run writes to them first.
CREATE TABLE IF NOT EXISTS outbound_apollo_people (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  apollo_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ready', 'used', 'skipped', 'not_fit')),
  reason TEXT,
  company TEXT,
  domain TEXT,
  name TEXT,
  title TEXT,
  email TEXT,
  linkedin_url TEXT,
  city TEXT,
  country TEXT,
  run_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (client_id, apollo_id)
);

ALTER TABLE outbound_leads ADD COLUMN apollo_id TEXT;
-- queued, looking, found, none or failed. phone_request_id collects a number
-- already paid for when the first wait timed out.
ALTER TABLE outbound_leads ADD COLUMN phone_status TEXT;
ALTER TABLE outbound_leads ADD COLUMN phone_requested_at TEXT;
ALTER TABLE outbound_leads ADD COLUMN phone_request_id TEXT;
ALTER TABLE outbound_leads ADD COLUMN phone_note TEXT;
-- open or done: the "To call" list. in_leads: Hyphening's own, followed up in the Leads section.
ALTER TABLE outbound_leads ADD COLUMN follow_up_status TEXT;
ALTER TABLE outbound_leads ADD COLUMN follow_up_date TEXT;

-- The outbound lead a row in Leads came from. Its emails carry on while the row is open.
ALTER TABLE leads ADD COLUMN outbound_lead_id INTEGER REFERENCES outbound_leads(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_outbound_lead ON leads(outbound_lead_id) WHERE outbound_lead_id IS NOT NULL;
