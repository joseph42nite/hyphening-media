-- 166_site_checks.sql
-- The night check of directory and paid-placement tasks (src/services/siteChecks.js):
-- is the site real, free and relevant enough to be worth a person's time?
--
-- One row per client and site, not per task, so the answer and 007's decision
-- still hold when the next backlink gap report raises the same site again.
--
--   verdict    what the Mac's worker suggests: keep, skip or unsure
--   clear_cut  the worker is certain of a skip; only these may close by themselves
--   decision   what was decided: by a person, or by 'night check' when automatic
CREATE TABLE IF NOT EXISTS site_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  domain TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('directory', 'news_pr')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  verdict TEXT CHECK (verdict IN ('keep', 'skip', 'unsure')),
  skip_code TEXT,
  clear_cut INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  cost TEXT CHECK (cost IN ('free', 'paid', 'unknown')),
  price_note TEXT,
  submit_url TEXT,
  decision TEXT CHECK (decision IN ('keep', 'skip')),
  decided_by TEXT,
  decided_at TEXT,
  requested_by TEXT,
  started_at TEXT,
  checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (client_id, domain)
);
CREATE INDEX IF NOT EXISTS idx_site_checks_status ON site_checks(status);

-- Off until an admin turns it on in Manual tasks (src/services/automationMode.js).
INSERT OR IGNORE INTO automation_modes (scope, mode) VALUES ('site_checks', 'manual');
