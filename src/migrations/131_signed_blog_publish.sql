-- Signed publishing to a client site that runs Hyphening's own endpoint
-- (F16s: POST https://f16sefreight.com/api/hyphening/blog). The request body
-- is signed with HMAC-SHA256 under a shared secret, stored like every other
-- publishing key (encrypted, write-only) under the new kind 'signed'.
-- Approving a post sends it live.
PRAGMA foreign_keys = OFF;

CREATE TABLE client_publish_credentials_new (
  client_id INTEGER PRIMARY KEY REFERENCES crm_clients(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('wordpress', 'custom', 'signed')),
  endpoint_url TEXT NOT NULL,
  username TEXT,
  secret_enc TEXT NOT NULL,
  last4 TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by TEXT
);
INSERT INTO client_publish_credentials_new SELECT client_id, kind, endpoint_url, username, secret_enc, last4, updated_at, updated_by FROM client_publish_credentials;
DROP TABLE client_publish_credentials;
ALTER TABLE client_publish_credentials_new RENAME TO client_publish_credentials;

PRAGMA foreign_keys = ON;
