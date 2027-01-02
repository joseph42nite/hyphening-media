-- 175_page_forms.sql
-- The forms behind a directory's sign-in, read by the form filler extension
-- while a person is signed in (src/services/pageForms.js).
--
--   page_forms      one form per client, site and set of questions: its questions
--                   (never what was typed in them) and the answers from the Mac
--   listing_drafts  details found on the client's own website, waiting for a
--                   person to accept them into listing_details
--   listing_logos   the client's logo, uploaded on the Clients page
CREATE TABLE IF NOT EXISTS page_forms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  domain TEXT NOT NULL,
  shape TEXT NOT NULL,
  fields TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  answers TEXT,
  requested_by TEXT,
  started_at TEXT,
  prepared_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (client_id, domain, shape)
);
CREATE INDEX IF NOT EXISTS idx_page_forms_status ON page_forms(status);
CREATE INDEX IF NOT EXISTS idx_page_forms_domain ON page_forms(domain);

CREATE TABLE IF NOT EXISTS listing_drafts (
  client_id INTEGER PRIMARY KEY REFERENCES crm_clients(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  draft TEXT,
  logo BLOB,
  requested_by TEXT,
  started_at TEXT,
  drafted_at TEXT
);

CREATE TABLE IF NOT EXISTS listing_logos (
  client_id INTEGER PRIMARY KEY REFERENCES crm_clients(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  data BLOB NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
