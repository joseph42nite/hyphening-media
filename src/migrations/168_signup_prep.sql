-- 168_signup_prep.sql
-- Directory sign-up forms prepared overnight (src/services/signupPrep.js) and
-- filled in by a person with the Fill form button.
--
--   listing_details  what sign-up forms ask about a client, as JSON; anything
--                    not here falls back to the client record (listingDetails.js)
--   signup_preps     one prepared form per checked site: its fields, the answers,
--                    what is missing and a screenshot. Never a password.
CREATE TABLE IF NOT EXISTS listing_details (
  client_id INTEGER PRIMARY KEY REFERENCES crm_clients(id) ON DELETE CASCADE,
  details TEXT NOT NULL DEFAULT '{}',
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS signup_preps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_check_id INTEGER NOT NULL UNIQUE REFERENCES site_checks(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  form_url TEXT,
  answers TEXT,
  missing TEXT,
  by_hand TEXT,
  shot BLOB,
  requested_by TEXT,
  started_at TEXT,
  prepared_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_signup_preps_status ON signup_preps(status);
