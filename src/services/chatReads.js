/** Unread workspace chat messages, per person. A chat is a parent client and its brands. */

import db from '../../database.js';

/**
 * { [parent client id]: unread } for the chats this person can open. Their own
 * messages never count. With no mark yet, only messages since their login was
 * created count.
 */
export function unreadChats({ id, role }) {
  const editor = role === 'ops_video_editor';
  const rows = db.prepare(`
    SELECT COALESCE(c.parent_id, c.id) AS chat, COUNT(*) AS unread
    FROM internal_chat_messages m
    JOIN crm_clients c ON c.id = m.client_id
    JOIN users u ON u.id = ?
    LEFT JOIN internal_chat_reads r ON r.user_id = u.id AND r.client_id = COALESCE(c.parent_id, c.id)
    WHERE m.sender_id <> u.id
      AND CASE WHEN r.last_read_id IS NULL THEN m.created_at >= u.created_at ELSE m.id > r.last_read_id END
      ${editor ? `AND COALESCE(c.parent_id, c.id) IN (
        SELECT COALESCE(f.parent_id, f.id) FROM kanban_tasks t JOIN crm_clients f ON f.id = t.client_id
        WHERE t.assigned_to = ? AND t.task_type = 'video')` : ''}
    GROUP BY chat
  `).all(...(editor ? [id, id] : [id]));
  return Object.fromEntries(rows.map((r) => [r.chat, r.unread]));
}

/** Read up to this message. A mark never moves back, and never past what the chat holds. */
export function markChatRead(userId, chatId, messageId) {
  db.prepare(`
    INSERT INTO internal_chat_reads (user_id, client_id, last_read_id)
    SELECT ?, ?, MAX(m.id) FROM internal_chat_messages m JOIN crm_clients c ON c.id = m.client_id
    WHERE m.id <= ? AND COALESCE(c.parent_id, c.id) = ?
    HAVING MAX(m.id) IS NOT NULL
    ON CONFLICT(user_id, client_id) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id)
  `).run(userId, chatId, messageId, chatId);
}
