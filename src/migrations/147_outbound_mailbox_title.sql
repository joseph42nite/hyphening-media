-- Each mailbox signs its emails with its own name (from_name) and role.
ALTER TABLE outbound_mailboxes ADD COLUMN from_title TEXT;
