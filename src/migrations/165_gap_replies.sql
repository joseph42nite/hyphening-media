-- 165_gap_replies.sql

-- Replies to the public posts behind a gap (src/services/gapReplies.js).
-- Drafted by the gap_replies run; a person posts each one by hand.
CREATE TABLE IF NOT EXISTS gap_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  gap_id INTEGER NOT NULL REFERENCES audience_gaps(id) ON DELETE CASCADE,
  run_id INTEGER REFERENCES growth_runs(id) ON DELETE SET NULL,
  url TEXT NOT NULL,                       -- the post to reply to
  pasted_text TEXT,                        -- the post as someone pasted it, for sites that refuse robots
  post_title TEXT,
  post_excerpt TEXT,                       -- the part of the post the reply answers
  post_date TEXT,                          -- YYYY, YYYY-MM or YYYY-MM-DD
  takes_replies TEXT NOT NULL DEFAULT 'unknown' CHECK (takes_replies IN ('yes', 'no', 'unknown')),
  body TEXT,
  note TEXT,                               -- what to check before posting, or why there is no draft
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'drafting', 'draft', 'needs_post', 'failed', 'posted')),
  posted_url TEXT,
  posted_by TEXT,
  posted_at TEXT,
  requested_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (gap_id, url)
);
CREATE INDEX IF NOT EXISTS idx_gap_replies_client ON gap_replies(client_id, status);
