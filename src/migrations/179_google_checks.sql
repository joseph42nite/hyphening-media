-- 179_google_checks.sql
-- Google follow-ups and the nightly recheck (src/services/googleChecks.js).
--
--   google_pages     pages a live night fix or a published post changed, and
--                    whether Google has visited and indexed them since.
--                    waiting: too soon, or no clear answer yet
--                    ask:     a person should request indexing (one Manual task per client)
--                    asked:   requested; comes back to ask after 14 days if it did not help
--                    done:    visited and indexed.  dropped: marked "Not doing"
--   google_status    what the last check found about the client's Search Console and GA4
--   google_check*    which check covers a Search Console or GA4 task, whether it
--                    covers the whole task (1) or part of it (0), and its last answer
CREATE TABLE IF NOT EXISTS google_pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('fix', 'blog')),
  changed_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'ask', 'asked', 'done', 'dropped')),
  reason TEXT,
  link TEXT,
  error TEXT,
  assigned_to TEXT,
  note TEXT,
  moved_by TEXT,
  moved_at TEXT,
  checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (client_id, url)
);
CREATE INDEX IF NOT EXISTS idx_google_pages_status ON google_pages(status, client_id);

CREATE TABLE IF NOT EXISTS google_status (
  client_id INTEGER PRIMARY KEY REFERENCES crm_clients(id) ON DELETE CASCADE,
  gsc TEXT NOT NULL,
  gsc_note TEXT,
  ga4 TEXT NOT NULL,
  ga4_note TEXT,
  checked_at TEXT NOT NULL DEFAULT (datetime('now'))
);

ALTER TABLE seo_recommendations ADD COLUMN google_check TEXT;
ALTER TABLE seo_recommendations ADD COLUMN google_check_whole INTEGER NOT NULL DEFAULT 0;
ALTER TABLE seo_recommendations ADD COLUMN google_check_pages TEXT;
ALTER TABLE seo_recommendations ADD COLUMN google_check_note TEXT;
ALTER TABLE seo_recommendations ADD COLUMN google_checked_at TEXT;

-- Off until an admin turns it on in Manual tasks.
INSERT OR IGNORE INTO automation_modes (scope, mode) VALUES ('google_checks', 'manual');
