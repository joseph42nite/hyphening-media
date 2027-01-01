-- 167_directory_signups.sql
-- Directory sign-ups after the night check (src/services/siteChecks.js): what a
-- sign-up will ask for, and how far it has got.
--
--   signup         JSON from the check: { captcha, email, phone }, each 'yes' or 'maybe'
--   waiting_for    what a started sign-up is held up by (WAITING_FOR in siteChecks.js)
--   moved_at       when anything last happened; reminders count from here
--   account_vault  the NAME of the password vault holding the login. Never a password.
ALTER TABLE site_checks ADD COLUMN signup TEXT;
ALTER TABLE site_checks ADD COLUMN waiting_for TEXT;
ALTER TABLE site_checks ADD COLUMN waiting_note TEXT;
ALTER TABLE site_checks ADD COLUMN moved_at TEXT;
ALTER TABLE site_checks ADD COLUMN account_vault TEXT;
ALTER TABLE site_checks ADD COLUMN account_by TEXT;
ALTER TABLE site_checks ADD COLUMN account_at TEXT;

-- Omkar leads directory tasks: the open ones nobody has yet become theirs. New
-- ones are assigned as they are created (src/webhooks/seoAudits.js).
UPDATE seo_recommendations SET assigned_to = 'omkar@hypheningmedia.com'
WHERE status = 'open' AND superseded_by_audit_id IS NULL AND assigned_to IS NULL
  AND metric = 'Directory listing' AND manual_group LIKE 'gap:%';
