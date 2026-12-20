-- Artist curation runs on Muse-ing (admin.muse-ing.in) and its tables went in
-- migration 130. This removes the three venue clients that were left behind.
--
-- These tables reference a client without ON DELETE CASCADE, so clear them first.
DELETE FROM client_competitors WHERE client_id IN (
  SELECT id FROM crm_clients WHERE client_type = 'artist_curation' AND name IN ('TBC HSR', 'TBC KBH', 'Zaffran')
    AND id NOT IN (SELECT client_id FROM invoices));
DELETE FROM sys_composio_quota_logs WHERE client_id IN (
  SELECT id FROM crm_clients WHERE client_type = 'artist_curation' AND name IN ('TBC HSR', 'TBC KBH', 'Zaffran')
    AND id NOT IN (SELECT client_id FROM invoices));
DELETE FROM kanban_tasks WHERE client_id IN (
  SELECT id FROM crm_clients WHERE client_type = 'artist_curation' AND name IN ('TBC HSR', 'TBC KBH', 'Zaffran')
    AND id NOT IN (SELECT client_id FROM invoices));
DELETE FROM crm_clients
WHERE client_type = 'artist_curation' AND name IN ('TBC HSR', 'TBC KBH', 'Zaffran')
  AND id NOT IN (SELECT client_id FROM invoices);

-- 'marketing' is the only type left. Any other curation client (none live) is
-- kept as a past client rather than deleted; the column's CHECK still allows the
-- old values, because changing it means rebuilding crm_clients.
UPDATE crm_clients SET client_type = 'marketing', is_active = 0 WHERE client_type = 'artist_curation';
UPDATE crm_clients SET client_type = 'marketing' WHERE client_type = 'both';
