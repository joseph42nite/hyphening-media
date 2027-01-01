-- 169_site_logins.sql
-- Directory logins kept in the portal (src/services/siteLogins.js), and the
-- email code that unlocks them on a laptop (src/services/loginAccess.js).
--
--   site_logins         one login per client and site. `secret` is AES-256-GCM
--                       under SITE_LOGINS_KEY, which is never in this database.
--                       previous_secret is the one before the last change.
--   site_login_history  who saved, used, copied or changed a login, and when.
--                       Kept when the login is removed. Never a password.
--   login_access        staff an admin let use the logins; admins always can
--   login_codes         emailed codes, as keyed hashes
--   login_devices       laptops that entered a code, as keyed hashes of their cookie
--   login_backup_codes  one-time codes on paper, as keyed hashes
CREATE TABLE IF NOT EXISTS site_logins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
  domain TEXT NOT NULL,
  username TEXT NOT NULL,
  secret TEXT NOT NULL,
  previous_secret TEXT,
  login_url TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  changed_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_by TEXT,
  last_used_at TEXT,
  UNIQUE (client_id, domain)
);

CREATE TABLE IF NOT EXISTS site_login_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL,
  domain TEXT NOT NULL,
  user_email TEXT NOT NULL,
  action TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_site_login_history ON site_login_history(client_id, domain, id);

CREATE TABLE IF NOT EXISTS login_access (
  user_id INTEGER PRIMARY KEY,
  granted_by TEXT,
  granted_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS login_codes (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_login_codes_user ON login_codes(user_id, created_at);

CREATE TABLE IF NOT EXISTS login_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_backup_codes (
  code_hash TEXT PRIMARY KEY,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  used_by TEXT,
  used_at TEXT
);
