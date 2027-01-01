-- Backlink outreach emails sent by the Ops Center (src/services/outreachSending.js),
-- from the cold outbound mailboxes. Off for every client until an admin turns it on.
CREATE TABLE IF NOT EXISTS outreach_sending (
  client_id INTEGER PRIMARY KEY REFERENCES crm_clients(id) ON DELETE CASCADE,
  mode TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'test', 'live')),
  mailbox_ids TEXT NOT NULL DEFAULT '[]',   -- outbound_mailboxes this client's outreach may use
  per_mailbox INTEGER NOT NULL DEFAULT 2,   -- a day, inside the mailbox's own daily limit
  since TEXT,                               -- emails approved before this stay with the person they were given to
  updated_by TEXT,
  updated_at TEXT
);

-- Every email out and in. kind: out = sending | sent | dry_run | sample | failed; in = reply | auto_reply | unsubscribe | bounce.
CREATE TABLE IF NOT EXISTS outreach_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  prospect_id INTEGER NOT NULL REFERENCES outreach_prospects(id) ON DELETE CASCADE,
  mailbox_id INTEGER,
  follow_up INTEGER NOT NULL DEFAULT 0,
  direction TEXT NOT NULL CHECK (direction IN ('out', 'in')),
  kind TEXT NOT NULL,
  message_id TEXT,
  from_email TEXT,
  to_email TEXT,
  subject TEXT,
  body TEXT,
  error TEXT,
  sample INTEGER NOT NULL DEFAULT 0,        -- about a sample sent to our own team, not the website
  alert_status TEXT,                        -- pending | sent
  alert_attempts INTEGER NOT NULL DEFAULT 0,
  alert_next_at TEXT,
  alert_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_outreach_messages_prospect ON outreach_messages(prospect_id, id);
CREATE INDEX IF NOT EXISTS idx_outreach_messages_message_id ON outreach_messages(message_id);
CREATE INDEX IF NOT EXISTS idx_outreach_messages_mailbox ON outreach_messages(mailbox_id, created_at);

ALTER TABLE outreach_prospects ADD COLUMN mailbox_id INTEGER;                       -- the mailbox that sent it; a follow-up uses the same one
ALTER TABLE outreach_prospects ADD COLUMN by_hand INTEGER NOT NULL DEFAULT 0;       -- someone chose to send it themselves
ALTER TABLE outreach_prospects ADD COLUMN send_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outreach_prospects ADD COLUMN send_error TEXT;                          -- why it stopped: a person takes over
