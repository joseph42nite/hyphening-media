/**
 * Live updates (Server-Sent Events).
 *
 * Two streams share one list of open connections:
 *   GET /api/events                 staff, signed in, limited by role
 *   GET /api/portal/:token/events   one client's portal, behind portalAuth
 * Each connection has a filter that decides what it may see, so nothing is sent
 * unless a rule here allows it. Access is checked again every 15 seconds,
 * because a connection outlives the request that opened it.
 */

import db from '../../database.js';
import { authenticate } from '../middleware/auth.js';

const RECHECK_MS = 15_000;
const connections = new Set(); // { res, filter, stillAllowed }

/**
 * filter(type, data): the payload this connection may see, or null for nothing.
 * stillAllowed(): false once the person has lost access.
 */
function openStream(res, { filter, stillAllowed }) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform', // no-transform keeps compression from buffering it
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('data: {"type":"connected"}\n\n');

  const connection = { res, filter, stillAllowed };
  connections.add(connection);
  res.on('close', () => connections.delete(connection));
}

/** Run fn for every connection; one that fails is dropped, the rest carry on. */
function eachConnection(fn) {
  for (const connection of connections) {
    try {
      fn(connection);
    } catch (err) {
      console.error('[SSE] Dropping a connection:', err.message);
      connections.delete(connection);
      connection.res.end();
    }
  }
}

/**
 * Send an event to every connection allowed to see it.
 * @param {string} eventType - e.g. 'task_updated', 'content_approved'
 * @param {Object} data - The event payload
 */
export function broadcastEvent(eventType, data) {
  eachConnection(({ res, filter }) => {
    const visible = filter(eventType, data);
    if (visible) res.write(`event: ${eventType}\ndata: ${JSON.stringify(visible)}\n\n`);
  });
}

/** Close connections that lost access; ping the rest so proxies keep them open. */
export function recheckConnections() {
  eachConnection((connection) => {
    if (connection.stillAllowed()) {
      connection.res.write(': keep-alive ping\n\n');
    } else {
      connections.delete(connection);
      connection.res.end(); // the browser reconnects and gets the 401
    }
  });
}
setInterval(recheckConnections, RECHECK_MS).unref();

// ── Staff ───────────────────────────────────────────────────

/** The same rule as GET /api/clients/:id/chats. */
function editorWorksOnClient(userId, clientId) {
  return !!db.prepare(`
    SELECT 1 FROM kanban_tasks t
    JOIN crm_clients family ON family.id = t.client_id
    JOIN crm_clients c ON c.id = ?
    WHERE COALESCE(c.parent_id, c.id) IN (family.id, family.parent_id)
      AND t.assigned_to = ? AND t.task_type = 'video'
    LIMIT 1
  `).get(clientId, userId);
}

function staffMaySee({ id, role }, type, data) {
  switch (role) {
    case 'super_admin':
    case 'admin':
    case 'ops_social_media_manager':
      return true;
    case 'ops_video_editor':
      if (type === 'task_updated') return data.assigned_to === id && data.task_type === 'video';
      if (type === 'chat_message') return editorWorksOnClient(id, data.client_id);
      return true;
    case 'cinematographer':
      return type === 'script_updated';
    default:
      return false;
  }
}

/** GET /api/events. authenticate turns api_readonly away. */
export const staffEvents = [authenticate, (req, res) => {
  const { id, role } = req.user;
  openStream(res, {
    filter: (type, data) => (staffMaySee({ id, role }, type, data) ? data : null),
    // A changed role closes it too: the browser reconnects under the new one.
    stillAllowed: () => db.prepare('SELECT 1 FROM users WHERE id = ? AND role = ? AND is_active = 1').get(id, role) !== undefined,
  });
}];

// ── Client portal ───────────────────────────────────────────

const PORTAL_EVENTS = new Set(['task_updated', 'content_approved', 'client_feedback', 'script_updated']);

/** The portal only refetches on an event, so it is told that something changed and never what. */
export function openPortalStream(res, clientId, stillAllowed) {
  openStream(res, {
    filter: (type, data) => (PORTAL_EVENTS.has(type) && Number(data?.client_id) === clientId ? {} : null),
    stillAllowed,
  });
}
