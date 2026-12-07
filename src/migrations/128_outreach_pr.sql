-- Migration 128: outreach moves from "please add our link" to PR.
-- (vault: Companies/Hyphening/SOPs/Backlink outreach.md)
--
-- Two new kinds, both offering the client's expertise instead of asking a favour:
--   quote_request  a journalist's request (Qwoted, Featured, SourceBottle, Help a
--                  B2B Writer, #journorequest...) that staff paste in; the Mac
--                  drafts the expert answer in the client's voice.
--   article_pitch  a recent article on the client's topic with a named author;
--                  the weekly run drafts a short pitch to that author.
--
-- New statuses:
--   drafting       a pasted request waiting for the Mac to draft the answer
--   client_review  approved by 007, waiting for the client in their portal
--                  (only for clients whose blog_review_required isn't 'none',
--                  e.g. Dr. Divya: the quote goes out under her name)
--
-- The CHECKs change, so the table is rebuilt the way 125 and 127 did.

PRAGMA foreign_keys = OFF;

CREATE TABLE outreach_prospects_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('broken_link', 'competitor_gap', 'mention', 'quote_request', 'article_pitch')),
  status TEXT NOT NULL DEFAULT 'to_approve' CHECK (status IN (
    'drafting', 'to_approve', 'rejected', 'client_review', 'to_send', 'sent', 'follow_up_to_approve', 'follow_up_to_send',
    'replied', 'won', 'lost')),
  site_domain TEXT NOT NULL,
  page_url TEXT NOT NULL,
  page_title TEXT,
  dead_url TEXT,
  competitor_domain TEXT,
  domain_rank INTEGER,
  our_url TEXT,
  blog_topic_id INTEGER,
  reason TEXT,
  contact_name TEXT,
  contact_email TEXT,
  contact_url TEXT,
  email_subject TEXT,
  email_body TEXT,
  email_cc TEXT,
  assigned_to INTEGER REFERENCES users(id),
  approved_by TEXT,
  approved_at TEXT,
  sent_at TEXT,
  follow_up_count INTEGER NOT NULL DEFAULT 0,
  reply_note TEXT,
  live_url TEXT,
  link_verified_at TEXT,
  run_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- quote_request: what the journalist asked, where, and by when.
  request_text TEXT,
  request_source TEXT,             -- qwoted | featured | sourcebottle | hab2bw | journorequest | email | other
  deadline TEXT,                   -- YYYY-MM-DD (IST)
  requested_by TEXT,               -- staff email who pasted it
  draft_error TEXT,                -- the Mac couldn't draft it: why
  draft_claimed_at TEXT,           -- a worker took it; another may retry after 30 minutes
  -- article_pitch: when the article came out.
  published_at TEXT,
  -- client_review: the client's answer in their portal.
  client_reviewed_at TEXT,
  client_note TEXT,
  UNIQUE (client_id, kind, page_url)
);

INSERT INTO outreach_prospects_new (
  id, client_id, kind, status, site_domain, page_url, page_title, dead_url, competitor_domain, domain_rank, our_url,
  blog_topic_id, reason, contact_name, contact_email, contact_url, email_subject, email_body, email_cc, assigned_to,
  approved_by, approved_at, sent_at, follow_up_count, reply_note, live_url, link_verified_at, run_id, created_at, updated_at)
SELECT
  id, client_id, kind, status, site_domain, page_url, page_title, dead_url, competitor_domain, domain_rank, our_url,
  blog_topic_id, reason, contact_name, contact_email, contact_url, email_subject, email_body, email_cc, assigned_to,
  approved_by, approved_at, sent_at, follow_up_count, reply_note, live_url, link_verified_at, run_id, created_at, updated_at
FROM outreach_prospects;

DROP TABLE outreach_prospects;
ALTER TABLE outreach_prospects_new RENAME TO outreach_prospects;
CREATE INDEX idx_outreach_prospects_status ON outreach_prospects(status, client_id);
CREATE INDEX idx_outreach_prospects_assignee ON outreach_prospects(assigned_to, status);

PRAGMA foreign_keys = ON;
