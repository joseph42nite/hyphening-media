-- Migration: 164_meeting_emails.sql
--
-- After a call booked by email: "that's confirmed" when the prospect accepts
-- the calendar invite, and a reminder on the morning of the call.
-- Logic: src/services/outboundMeetingEmails.js.
--
-- One row per email. The UNIQUE key is what stops a second one for the same
-- time, however often they press Yes; a call moved to a new time gets its own.
CREATE TABLE IF NOT EXISTS outbound_meeting_emails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  lead_id INTEGER NOT NULL REFERENCES outbound_leads(id) ON DELETE CASCADE,
  reply_id INTEGER NOT NULL REFERENCES outbound_replies(id) ON DELETE CASCADE,  -- the answer that booked it
  meeting_at TEXT NOT NULL,                       -- UTC ISO
  kind TEXT NOT NULL CHECK (kind IN ('confirmation', 'reminder')),  -- a confirmation row also means they accepted
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'skipped', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at TEXT,                                   -- UTC ISO: after a failure, not before this
  reason TEXT,                                    -- why it was skipped or failed
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (lead_id, meeting_at, kind)
);
CREATE INDEX IF NOT EXISTS idx_outbound_meeting_emails_pending ON outbound_meeting_emails(status) WHERE status IN ('pending', 'sending');
