-- Outbound: email the team when a meeting is booked (src/services/outboundAlerts.js),
-- to the same addresses as reply alerts. Same state per event as
-- outbound_messages has per reply (150). Past bookings stay NULL: no alert.
ALTER TABLE outbound_events ADD COLUMN alert_status TEXT;        -- NULL = no alert, 'pending', 'sent'
ALTER TABLE outbound_events ADD COLUMN alert_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outbound_events ADD COLUMN alert_next_at TEXT;       -- UTC ISO: not before this
ALTER TABLE outbound_events ADD COLUMN alert_error TEXT;
CREATE INDEX IF NOT EXISTS idx_outbound_events_alert ON outbound_events(alert_status) WHERE alert_status = 'pending';
