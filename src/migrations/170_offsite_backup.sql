-- The nightly copy of the portal's data on the external drive
-- (scripts/offsite_backup_worker.mjs). One row: the last good copy and the last
-- failure, so the Today page can say when no good copy has arrived for 2 days.
CREATE TABLE IF NOT EXISTS offsite_backup (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  ok_at TEXT,
  file TEXT,
  bytes INTEGER,
  copies INTEGER,
  failed_at TEXT,
  error TEXT
);
INSERT OR IGNORE INTO offsite_backup (id) VALUES (1);
