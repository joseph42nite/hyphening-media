-- Migration: 161_overdue_invoice_alerts.sql
--
-- The Indian day the team was last emailed that this invoice is overdue
-- (src/services/accounts/overdueAlerts.js). NULL = never.
ALTER TABLE invoices ADD COLUMN overdue_alert_on TEXT;
