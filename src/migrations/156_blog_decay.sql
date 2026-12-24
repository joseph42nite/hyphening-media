-- 156_blog_decay.sql
-- Blog Monitor, "Losing traffic": published blog pages whose Google Search
-- numbers fell, checked monthly (src/services/blogDecay.js). A list to look
-- at only: nothing here edits or removes a post.

-- The latest check per client, so an empty list can say when it was checked.
CREATE TABLE IF NOT EXISTS blog_decay_checks (
  client_id INTEGER PRIMARY KEY REFERENCES crm_clients(id) ON DELETE CASCADE,
  checked_at TEXT NOT NULL,
  totals_json TEXT,                        -- { "28": { pages, clicks: [before, now], views: [before, now] }, "90": ... }
  error TEXT
);

-- One row per page that fell, until it recovers or someone handles it.
CREATE TABLE IF NOT EXISTS blog_decay_pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  url TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('warning', 'high', 'critical')),
  drop_pct INTEGER NOT NULL,
  numbers_json TEXT NOT NULL,              -- { "28": { clicks: [before, now], views: [before, now] }, "90": ... }
  suggestion TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'handled')),
  handled_by TEXT,
  handled_at TEXT,
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  checked_at TEXT NOT NULL,
  UNIQUE (client_id, path)
);
