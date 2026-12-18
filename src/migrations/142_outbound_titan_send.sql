-- Outbound: "Titan (automatic)" as a sending tool. The Ops Center sends
-- approved leads' drafted sequences from the client's own Titan mailboxes and
-- reads their inboxes for replies and bounces (src/services/outboundTitan.js).
-- Everything that happens goes through coldOutbound.recordEvent, the same
-- path as POST /api/outbound/events.
--
-- outbound_settings is rebuilt because SQLite cannot widen a CHECK in place:
-- sending_tool gains 'titan', and two switches are added:
--   dry_run  1 = write and log the emails, send nothing (the default)
--   paused   1 = stop every send and poll for this client
-- Same columns otherwise; every row is copied. No other table references it.
PRAGMA foreign_keys = OFF;

CREATE TABLE outbound_settings_new (
  client_id INTEGER PRIMARY KEY REFERENCES crm_clients(id) ON DELETE CASCADE,
  sender_name TEXT,
  sender_title TEXT,
  sending_domains TEXT NOT NULL DEFAULT '[]',     -- JSON ["getf16s.com"]: never the main website domain
  mailbox_provider TEXT CHECK (mailbox_provider IN ('titan', 'google', 'microsoft', 'zoho', 'other')),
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
  dry_run INTEGER NOT NULL DEFAULT 1,             -- Titan sending: 1 = log only, send nothing
  paused INTEGER NOT NULL DEFAULT 0               -- Titan sending: 1 = stop everything
);

INSERT INTO outbound_settings_new (client_id, sender_name, sender_title, sending_domains, mailbox_provider, mailboxes_count,
  daily_cap_per_mailbox, sending_tool, target_countries, excluded_countries, offer, booking_method, booking_url,
  reply_owner_name, reply_owner_email, postal_address, opt_out_text, data_sources, lead_source_notes,
  weekly_new_prospects, events_key, updated_by, updated_at)
SELECT client_id, sender_name, sender_title, sending_domains, mailbox_provider, mailboxes_count,
  daily_cap_per_mailbox, sending_tool, target_countries, excluded_countries, offer, booking_method, booking_url,
  reply_owner_name, reply_owner_email, postal_address, opt_out_text, data_sources, lead_source_notes,
  weekly_new_prospects, events_key, updated_by, updated_at
FROM outbound_settings;

DROP TABLE outbound_settings;
ALTER TABLE outbound_settings_new RENAME TO outbound_settings;

-- The client's Titan mailboxes on its sending domains.
CREATE TABLE IF NOT EXISTS outbound_mailboxes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  from_name TEXT NOT NULL,
  username TEXT,                                  -- login; blank = the address
  password_enc TEXT,                              -- AES-256-GCM (src/services/encryption.js), key OUTBOUND_MAILBOX_KEY
  smtp_host TEXT NOT NULL DEFAULT 'smtp.titan.email',
  smtp_port INTEGER NOT NULL DEFAULT 465,
  imap_host TEXT NOT NULL DEFAULT 'imap.titan.email',
  imap_port INTEGER NOT NULL DEFAULT 993,
  -- Warm-up: cap_start on start_date, + cap_step each Mon-Fri after, never above the client's daily cap.
  start_date TEXT NOT NULL DEFAULT (date('now')),
  cap_start INTEGER NOT NULL DEFAULT 5,
  cap_step INTEGER NOT NULL DEFAULT 2,
  is_active INTEGER NOT NULL DEFAULT 1,
  next_send_at TEXT,                              -- random gap: nothing from this mailbox before this (UTC ISO)
  last_test_at TEXT,
  last_test_result TEXT,
  imap_uidvalidity TEXT,
  imap_last_uid INTEGER,
  last_polled_at TEXT,
  last_poll_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (client_id, email)
);

-- Where each lead is in its drafted sequence when Titan sends it.
ALTER TABLE outbound_leads ADD COLUMN send_step INTEGER NOT NULL DEFAULT 0;   -- last step sent (0 = none)
ALTER TABLE outbound_leads ADD COLUMN next_send_at TEXT;                     -- UTC ISO; NULL with send_step 0 = due now
ALTER TABLE outbound_leads ADD COLUMN mailbox_id INTEGER REFERENCES outbound_mailboxes(id) ON DELETE SET NULL;
ALTER TABLE outbound_leads ADD COLUMN send_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outbound_leads ADD COLUMN send_stopped TEXT;                     -- why sending stopped for this lead

-- Every email the Ops Center wrote, sent or read for a lead: threading,
-- daily caps, dry-run previews and the de-duplication of replies.
CREATE TABLE IF NOT EXISTS outbound_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  lead_id INTEGER REFERENCES outbound_leads(id) ON DELETE SET NULL,
  mailbox_id INTEGER REFERENCES outbound_mailboxes(id) ON DELETE SET NULL,
  step INTEGER,
  direction TEXT NOT NULL CHECK (direction IN ('out', 'in')),
  kind TEXT NOT NULL CHECK (kind IN ('sent', 'dry_run', 'failed', 'reply', 'auto_reply', 'bounce', 'unsubscribe')),
  message_id TEXT,
  subject TEXT,
  body TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_outbound_messages_mailbox ON outbound_messages(mailbox_id, created_at);
CREATE INDEX IF NOT EXISTS idx_outbound_messages_lead ON outbound_messages(lead_id);
CREATE INDEX IF NOT EXISTS idx_outbound_messages_msgid ON outbound_messages(message_id);
