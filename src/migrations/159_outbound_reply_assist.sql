-- Migration: 159_outbound_reply_assist.sql
--
-- Claude drafts the answer when a prospect replies. The Ops Center sends it once
-- a person approves it, or on its own for clients with automatic sending on,
-- books the meeting and invites the prospect.
-- Logic: src/services/outboundReplies.js.

-- NULL = off. Only replies that arrive after this moment are drafted on their own.
ALTER TABLE outbound_settings ADD COLUMN reply_assist_since TEXT;
-- 1 = send the answers Claude is sure of without approval. Off until an admin turns it on.
ALTER TABLE outbound_settings ADD COLUMN reply_auto INTEGER NOT NULL DEFAULT 0;
-- JSON { days, from, to, minutes, notice_hours, how, place, days_off }, in India time.
ALTER TABLE outbound_settings ADD COLUMN meeting_hours TEXT;

-- "I'll take this one": a person is answering, so Claude leaves the lead alone.
ALTER TABLE outbound_leads ADD COLUMN reply_taken_by TEXT;

-- One row per answer. 'queued' rows are the worker's to-do list.
CREATE TABLE IF NOT EXISTS outbound_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  lead_id INTEGER NOT NULL REFERENCES outbound_leads(id) ON DELETE CASCADE,
  in_message_id INTEGER REFERENCES outbound_messages(id) ON DELETE SET NULL,  -- the reply it answers
  kind TEXT NOT NULL DEFAULT 'answer' CHECK (kind IN ('answer', 'nudge', 'asked')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued',      -- waiting for Claude
    'waiting',     -- drafted, waiting for a person to approve
    'person',      -- Claude left it to a person; reason says why
    'no_reply',    -- nothing to send (not interested, opted out)
    'sending', 'sent',
    'failed',      -- could not be drafted, or may not have been sent
    'dismissed')), -- a person declined it, or a newer reply replaced it
  staff_note TEXT,                                -- 'asked': what a person wants said
  category TEXT,
  body TEXT,
  reason TEXT,
  slots TEXT NOT NULL DEFAULT '[]',               -- JSON [UTC ISO]: the times it offers
  book_at TEXT,                                   -- UTC ISO: the time it confirms; sending it books the meeting
  auto_send_at TEXT,                              -- UTC ISO: goes out on its own after this; NULL = needs approval
  attempts INTEGER NOT NULL DEFAULT 0,
  run_id INTEGER,
  approved_by TEXT,
  sent_at TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_outbound_replies_lead ON outbound_replies(lead_id, id);
CREATE INDEX IF NOT EXISTS idx_outbound_replies_message ON outbound_replies(in_message_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_outbound_replies_live ON outbound_replies(lead_id) WHERE status IN ('queued', 'waiting', 'sending');
