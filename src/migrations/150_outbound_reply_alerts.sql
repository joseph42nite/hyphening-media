-- Outbound: email the team when a prospect replies (src/services/outboundAlerts.js).
-- The addresses are per client and empty by default, so nobody is emailed
-- until an admin adds them. Each reply keeps its own alert state, so a failed
-- alert is retried and shown on the Outbound tab.
ALTER TABLE outbound_settings ADD COLUMN reply_alert_emails TEXT NOT NULL DEFAULT '[]';  -- JSON ["a@agency.com"]
ALTER TABLE outbound_messages ADD COLUMN alert_status TEXT;      -- NULL = no alert, 'pending', 'sent'
ALTER TABLE outbound_messages ADD COLUMN alert_from TEXT;        -- who wrote the reply (may not be the lead's own address)
ALTER TABLE outbound_messages ADD COLUMN alert_text TEXT;        -- their message, without the quoted thread
ALTER TABLE outbound_messages ADD COLUMN alert_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outbound_messages ADD COLUMN alert_next_at TEXT;     -- UTC ISO: not before this
ALTER TABLE outbound_messages ADD COLUMN alert_error TEXT;
CREATE INDEX IF NOT EXISTS idx_outbound_messages_alert ON outbound_messages(alert_status) WHERE alert_status = 'pending';
