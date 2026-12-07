-- Migration: 129_mac_night_checks.sql
--
-- Why the Mac didn't connect at night, as the Mac saw it. mac_connector_sessions
-- (migration 124) only says the connector never dialled in; on 6-7 Dec 2026
-- OpenMausBot was open all night but its Claude sign-in had expired, so every
-- bot turn failed, Q never started the connector, and the SEO Monitor said
-- "usually OpenMausBot wasn't open". scripts/launchd/openmausbot-night.sh
-- checks from 01:15 IST and posts the cause to /api/mac-connector/night-check.
--
-- One row per night (IST date the night's 00:30-03:00 window falls on); a
-- later tick that night replaces the cause. cause: ok | app_closed |
-- claude_signin | bot_failed. login_expires_at is OpenMausBot's Claude sign-in
-- expiry from `claude auth status`, so the dashboard can warn before it lapses.

CREATE TABLE IF NOT EXISTS mac_night_checks (
  night TEXT PRIMARY KEY,
  cause TEXT NOT NULL,
  detail TEXT,
  login_expires_at TEXT,
  checked_at TEXT NOT NULL DEFAULT (datetime('now'))
);
