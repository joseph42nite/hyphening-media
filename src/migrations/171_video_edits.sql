-- 169_video_edits.sql
-- Video Monitor (src/services/videoEdits.js): approved scripts cut into reels on
-- the Mac overnight, approved here in the morning.
--
--   video_settings  which brand look (video-brands/<brand>) a client's videos use
--   video_edits     one video per script. Footage and finished masters stay on the
--                   Mac; the website only holds the preview and scene pictures until
--                   approval, then the final files until files_expire_at.
CREATE TABLE IF NOT EXISTS video_settings (
  client_id INTEGER PRIMARY KEY REFERENCES crm_clients(id) ON DELETE CASCADE,
  brand TEXT,
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS video_edits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  script_id INTEGER NOT NULL UNIQUE REFERENCES marketing_scripts(id) ON DELETE CASCADE,
  -- ready: has footage, waits for the night. approved: waits for the final export.
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'queued', 'running', 'review', 'approved', 'exporting', 'done', 'failed')),
  footage_link TEXT,                    -- Google Drive; empty: files put on the Mac by hand
  revision INTEGER NOT NULL DEFAULT 0,  -- cuts made so far
  change_notes TEXT,                    -- JSON array of every change asked for, oldest first
  script_text TEXT,                     -- the script as it was when this cut was made
  result_json TEXT,                     -- { duration, scenes: [{ file, at, text }], warnings, notes }
  files_json TEXT,                      -- final files on the website: [{ name, bytes }]
  files_expire_at TEXT,
  mac_folder TEXT,
  failed_step TEXT,                     -- 'cut' or 'export'
  error TEXT,
  log TEXT,
  worker TEXT,
  requested_by TEXT,
  approved_by TEXT,
  approved_at TEXT,
  queued_at TEXT,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_video_edits_status ON video_edits(status);

INSERT OR IGNORE INTO automation_modes (scope, mode) VALUES ('video', 'manual');
