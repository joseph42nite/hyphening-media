-- How far each person has read each workspace chat, so unread counts survive a
-- page refresh. client_id is the parent (or standalone) client: a chat covers
-- the parent and its brands.
CREATE TABLE IF NOT EXISTS internal_chat_reads (
  user_id INTEGER NOT NULL,
  client_id INTEGER NOT NULL,
  last_read_id INTEGER NOT NULL,
  PRIMARY KEY (user_id, client_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (client_id) REFERENCES crm_clients(id) ON DELETE CASCADE
);

-- Everything sent before this existed counts as read, so nobody starts with old messages as new.
INSERT OR IGNORE INTO internal_chat_reads (user_id, client_id, last_read_id)
SELECT u.id, COALESCE(c.parent_id, c.id), MAX(m.id)
FROM users u, internal_chat_messages m
JOIN crm_clients c ON c.id = m.client_id
GROUP BY u.id, COALESCE(c.parent_id, c.id);
