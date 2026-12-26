-- Migration: 160_enquiry_emails.sql
--
-- Automatic emails to people who fill in a form on our own website, from a
-- mailbox kept apart from the cold ones. An enquiry becomes an outbound lead
-- with origin 'enquiry', so replies, answers and bookings work the same way.
-- Logic: src/services/enquiryEmails.js.

-- 'outbound' = someone we found; 'enquiry' = they wrote to us first. Cold sending skips enquiries.
ALTER TABLE outbound_leads ADD COLUMN origin TEXT NOT NULL DEFAULT 'outbound';
-- 'enquiry' = only answers website enquiries. It may be on the main domain; cold mailboxes may not.
ALTER TABLE outbound_mailboxes ADD COLUMN purpose TEXT NOT NULL DEFAULT 'cold';
-- JSON [UTC ISO]: the call times an automatic email offered, so accepting one can be booked.
ALTER TABLE outbound_messages ADD COLUMN slots TEXT;
-- NULL = off. Only enquiries that arrive after this moment are emailed.
ALTER TABLE outbound_settings ADD COLUMN enquiry_since TEXT;
-- JSON [{ day, subject, body }]; NULL = the standard wording.
ALTER TABLE outbound_settings ADD COLUMN enquiry_emails TEXT;
-- JSON { source, medium, campaign, content, click, page }: the ad or link that brought them.
ALTER TABLE leads ADD COLUMN came_from TEXT;
-- After a failed team alert, when to try again. notified_at / notify_error are from migration 093.
ALTER TABLE leads ADD COLUMN notify_next_at TEXT;
