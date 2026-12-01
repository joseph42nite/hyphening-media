-- Migration 127: track the vendored Instagram agent skills
-- (Jakeschincariol/instagram-agent-skill, plugins/instagram-agent) next to the
-- Claude Code plugins, so an upstream change gets noticed, reviewed by Q and
-- tested like the SEO, ads and outreach plugins.
--
-- It is a copy inside our repo, not a Claude Code install, and upstream does
-- not tag releases, so it is tracked by commit: installed_sha is the commit in
-- plugins/instagram-agent/UPSTREAM.json, latest_sha upstream's newest commit.
-- Update & test never changes the live copy. The Mac re-copies upstream on a
-- local branch, checks and tests it, and the job ends 'branch_ready' with the
-- branch name; pushing and merging stay a person's call.
--
-- Both tables have CHECKs that change, so both are rebuilt the way 125 did.

PRAGMA foreign_keys = OFF;

CREATE TABLE plugin_status_new (
  plugin TEXT PRIMARY KEY CHECK (plugin IN ('claude-seo', 'claude-blog', 'claude-ads', 'marketing-skills', 'instagram-agent')),
  repo TEXT NOT NULL,                   -- AgriciDaniel/claude-seo
  installed_version TEXT,
  installed_sha TEXT,
  latest_version TEXT,
  latest_sha TEXT,
  latest_published_at TEXT,
  status_reported_at TEXT,              -- last time the Mac reported installed/latest
  -- Q's weekly review of the latest release.
  reviewed_version TEXT,
  reviewed_sha TEXT,
  review_verdict TEXT CHECK (review_verdict IN ('safe', 'test_first', 'wait', 'breaks')),
  review_summary TEXT,
  review_impact TEXT,
  new_skills TEXT,                      -- JSON array of skill names new in the reviewed release
  reviewed_by TEXT,
  reviewed_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO plugin_status_new SELECT
  plugin, repo, installed_version, installed_sha, latest_version, latest_sha, latest_published_at,
  status_reported_at, reviewed_version, reviewed_sha, review_verdict, review_summary, review_impact,
  new_skills, reviewed_by, reviewed_at, updated_at
FROM plugin_status;

DROP TABLE plugin_status;
ALTER TABLE plugin_status_new RENAME TO plugin_status;

-- Copied at d03c56b (13 Sep 2026), still upstream's newest commit on 30 Nov.
INSERT OR IGNORE INTO plugin_status (plugin, repo, installed_version, installed_sha)
VALUES ('instagram-agent', 'Jakeschincariol/instagram-agent-skill', '1.0.0', 'd03c56bb598be770c60b201f94237e5d1a4268a6');

CREATE TABLE plugin_updates_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plugin TEXT NOT NULL REFERENCES plugin_status(plugin),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'updated', 'branch_ready', 'failed', 'rolled_back', 'cancelled')),
  from_version TEXT,
  target_version TEXT,
  to_version TEXT,
  branch TEXT,                          -- vendored plugins: the local branch with the tested copy
  requested_by TEXT,
  log TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  started_at TEXT,
  finished_at TEXT
);

INSERT INTO plugin_updates_new (id, plugin, status, from_version, target_version, to_version, requested_by, log, error, created_at, started_at, finished_at)
SELECT id, plugin, status, from_version, target_version, to_version, requested_by, log, error, created_at, started_at, finished_at
FROM plugin_updates;

DROP TABLE plugin_updates;
ALTER TABLE plugin_updates_new RENAME TO plugin_updates;

CREATE INDEX IF NOT EXISTS idx_plugin_updates_plugin ON plugin_updates(plugin, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_updates_live ON plugin_updates(plugin) WHERE status IN ('queued', 'running');

PRAGMA foreign_keys = ON;
