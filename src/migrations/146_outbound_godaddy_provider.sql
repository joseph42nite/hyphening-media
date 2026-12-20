-- Outbound setup: 'godaddy' as a mailbox provider.
-- outbound_settings is rebuilt because SQLite cannot widen a CHECK in place.
-- Same columns otherwise; every row is copied. No other table references it.
PRAGMA foreign_keys = OFF;

CREATE TABLE outbound_settings_new (
  client_id INTEGER PRIMARY KEY REFERENCES crm_clients(id) ON DELETE CASCADE,
  sender_name TEXT,
  sender_title TEXT,
  sending_domains TEXT NOT NULL DEFAULT '[]',     -- JSON ["getf16s.com"]: never the main website domain
  mailbox_provider TEXT CHECK (mailbox_provider IN ('godaddy', 'titan', 'google', 'microsoft', 'zoho', 'other')),
  mailboxes_count INTEGER,
  daily_cap_per_mailbox INTEGER NOT NULL DEFAULT 25,
  sending_tool TEXT NOT NULL DEFAULT 'manual' CHECK (sending_tool IN ('manual', 'titan', 'instantly', 'smartlead', 'other')),
  target_countries TEXT NOT NULL DEFAULT '[]',
  excluded_countries TEXT NOT NULL DEFAULT '["Germany","Austria","Italy"]',
  offer TEXT,                                     -- what we give or ask for in email 1
  booking_method TEXT CHECK (booking_method IN ('own_tool', 'booking_link', 'reply_only')),
  booking_url TEXT,
  reply_owner_name TEXT,
  reply_owner_email TEXT,
  postal_address TEXT,                            -- printed in every email's footer
  opt_out_text TEXT,
  data_sources TEXT NOT NULL DEFAULT '[]',        -- JSON ["directories", "dataforseo", "apollo", "manual"]
  lead_source_notes TEXT,                         -- directories, associations, events to mine
  weekly_new_prospects INTEGER NOT NULL DEFAULT 30,
  events_key TEXT,                                -- shared secret the sending/booking tools send as x-outbound-key
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  dry_run INTEGER NOT NULL DEFAULT 1,             -- Ops Center sending: 1 = log only, send nothing
  paused INTEGER NOT NULL DEFAULT 0,              -- Ops Center sending: 1 = stop everything
  sequence_template TEXT NOT NULL DEFAULT '[]'
);

INSERT INTO outbound_settings_new (
  client_id, sender_name, sender_title, sending_domains, mailbox_provider, mailboxes_count,
  daily_cap_per_mailbox, sending_tool, target_countries, excluded_countries, offer, booking_method,
  booking_url, reply_owner_name, reply_owner_email, postal_address, opt_out_text, data_sources,
  lead_source_notes, weekly_new_prospects, events_key, updated_by, updated_at, dry_run,
  paused, sequence_template)
SELECT
  client_id, sender_name, sender_title, sending_domains, mailbox_provider, mailboxes_count,
  daily_cap_per_mailbox, sending_tool, target_countries, excluded_countries, offer, booking_method,
  booking_url, reply_owner_name, reply_owner_email, postal_address, opt_out_text, data_sources,
  lead_source_notes, weekly_new_prospects, events_key, updated_by, updated_at, dry_run,
  paused, sequence_template
FROM outbound_settings;

DROP TABLE outbound_settings;
ALTER TABLE outbound_settings_new RENAME TO outbound_settings;
