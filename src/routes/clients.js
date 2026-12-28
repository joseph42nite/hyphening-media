/**
 * Marketing Ops Center — Client Routes
 * CRUD for CRM clients with RBAC, audit logging, and CSV export.
 */

import { Router } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import db from '../../database.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { logAction } from '../services/auditLogger.js';
import { ONBOARDING_FIELDS, ONBOARDING_JSON_FIELDS, parseJsonArrayInput } from '../services/onboardingFields.js';
import {
  PIPELINE_FIELDS, PREFERENCE_FIELDS, validatePipelineInput, validateCredentialInput,
  saveCredential, getCredentialStatus, testCredential, buildBlogConfig, KeyMissingError,
} from '../services/blogPipeline.js';
import { countryOptions } from '../../scripts/lib/countries.mjs';
import { unreadChats, markChatRead } from '../services/chatReads.js';
import { getGoogleAccess, checkGoogleAccess, markGbpInviteSent } from '../services/googleAccess.js';

const CLIENT_GROUPS = ['healthcare', 'b2b_saas', 'b2b_services', 'consumer_local', 'ecommerce'];

const router = Router();

// Apply auth to all client routes
router.use(authenticate);

/**
 * GET /api/clients
 * List all clients. Admins and super_admins only.
 */
router.get('/', authorize('admin', 'ops_social_media_manager', 'ops_video_editor', 'api_readonly'), (req, res) => {
  try {
    const { client_type, is_active } = req.query;
    let query;
    const params = [];

    if (req.user.role === 'ops_video_editor') {
      query = `
        SELECT DISTINCT c.*, p.name AS parent_name
        FROM crm_clients c
        JOIN kanban_tasks t ON t.client_id = c.id
        LEFT JOIN crm_clients p ON c.parent_id = p.id
        WHERE t.assigned_to = ? AND t.task_type = 'video'
      `;
      params.push(req.user.id);

      if (client_type) {
        query += ' AND c.client_type = ?';
        params.push(client_type);
      }
      if (is_active !== undefined) {
        query += ' AND c.is_active = ?';
        params.push(parseInt(is_active));
      }

      query += ' ORDER BY c.created_at DESC';
    } else {
      query = `
        SELECT c.*, p.name AS parent_name
        FROM crm_clients c
        LEFT JOIN crm_clients p ON c.parent_id = p.id
        WHERE 1=1
      `;

      if (client_type) {
        query += ' AND c.client_type = ?';
        params.push(client_type);
      }
      if (is_active !== undefined) {
        query += ' AND c.is_active = ?';
        params.push(parseInt(is_active));
      }

      query += ' ORDER BY c.created_at DESC';
    }
    const clients = db.prepare(query).all(...params);

    // Strip encrypted fields from response
    const sanitized = clients.map(c => {
      const { instagram_access_token_enc, youtube_api_key_enc, portal_pin, ...safe } = c;
      return {
        ...safe,
        has_portal_pin: !!portal_pin,
      };
    });

    res.json({ clients: sanitized });
  } catch (err) {
    console.error('[CLIENTS] List error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/clients/:id
 * Get single client details.
 */
router.get('/:id', authorize('admin', 'ops_social_media_manager', 'ops_video_editor', 'api_readonly'), (req, res) => {
  try {
    const client = db.prepare(`
      SELECT c.*, p.name AS parent_name
      FROM crm_clients c
      LEFT JOIN crm_clients p ON c.parent_id = p.id
      WHERE c.id = ?
    `).get(req.params.id);
    if (!client) return res.status(404).json({ error: 'Client not found' });

    if (req.user.role === 'ops_video_editor') {
      const hasTask = db.prepare("SELECT 1 FROM kanban_tasks WHERE client_id = ? AND assigned_to = ? AND task_type = 'video' LIMIT 1").get(req.params.id, req.user.id);
      if (!hasTask) {
        return res.status(403).json({ error: 'Access denied: you have no video assignments for this client' });
      }
    }

    const { instagram_access_token_enc, youtube_api_key_enc, portal_pin, ...safe } = client;
    res.json({
      ...safe,
      has_portal_pin: !!portal_pin,
    });
  } catch (err) {
    console.error('[CLIENTS] Get error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/clients
 * Create a new client.
 */
router.post('/', authorize('admin'), (req, res) => {
  try {
    const {
      name, client_type, contact_person, contact_email, contact_phone,
      parent_id, website_url, instagram_url, youtube_url,
      gsc_property, ga4_property_id,
      google_ads_customer_id, google_ads_login_customer_id, meta_ads_account_id, ads_name_prefix, is_ecommerce
    } = req.body;

    if (!name) {
      return res.status(400).json({ error: 'Client name is required' });
    }
    if (client_type && client_type !== 'marketing') {
      return res.status(400).json({ error: 'Every client here is a marketing client' });
    }

    const result = db.prepare(`
      INSERT INTO crm_clients (
        name, client_type, contact_person, contact_email, contact_phone,
        parent_id, website_url, instagram_url, youtube_url,
        gsc_property, ga4_property_id,
        google_ads_customer_id, google_ads_login_customer_id, meta_ads_account_id, ads_name_prefix, is_ecommerce
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      name,
      'marketing',
      contact_person || null,
      contact_email || null,
      contact_phone || null,
      parent_id && !isNaN(parseInt(parent_id)) ? parseInt(parent_id) : null,
      website_url || null,
      instagram_url || null,
      youtube_url || null,
      gsc_property || null,
      ga4_property_id || null,
      google_ads_customer_id || null,
      google_ads_login_customer_id || null,
      meta_ads_account_id || null,
      String(ads_name_prefix || '').trim() || null,
      is_ecommerce ? 1 : 0
    );

    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'create',
      entityType: 'client',
      entityId: result.lastInsertRowid,
      diff: { name, parent_id },
      ip: req.ip,
    });

    const newClient = db.prepare(`
      SELECT c.*, p.name AS parent_name
      FROM crm_clients c
      LEFT JOIN crm_clients p ON c.parent_id = p.id
      WHERE c.id = ?
    `).get(result.lastInsertRowid);
    const { instagram_access_token_enc, youtube_api_key_enc, portal_pin, ...safe } = newClient;

    res.status(201).json(safe);
  } catch (err) {
    console.error('[CLIENTS] Create error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PATCH /api/clients/:id
 * Update client fields.
 */
router.patch('/:id', authorize('admin'), (req, res) => {
  try {
    const client = db.prepare('SELECT * FROM crm_clients WHERE id = ?').get(req.params.id);
    if (!client) return res.status(404).json({ error: 'Client not found' });

    const allowedFields = [
      'name', 'contact_person', 'contact_email', 'contact_phone',
      'is_active', 'portal_enabled', 'parent_id',
      'website_url', 'instagram_url', 'youtube_url',
      // Per-client, never a shared default: a global Search Console property
      // would return one client's search data during another client's audit,
      // attributed to the wrong client with nothing in the report to show it.
      'gsc_property', 'ga4_property_id',
      'google_ads_customer_id', 'google_ads_login_customer_id', 'meta_ads_account_id', 'ads_name_prefix',
      // Sells online: unlocks the SEO Monitor's e-commerce skill (seo.js unavailableReason).
      'is_ecommerce',
      // Which marketing cards fit (src/services/growth.js): healthcare never gets cold outbound.
      'client_group'
      // Pipeline kill switches (blog_enabled/seo_enabled/ads_enabled) are
      // deliberately NOT in this generic allow-list — they go only through
      // PATCH /:id/flags below, so every toggle hits one audited code path.
    ];

    const updates = {};
    const diff = {};

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        let val = req.body[field];
        if (field === 'parent_id') {
          val = val && !isNaN(parseInt(val)) ? parseInt(val) : null;
        }
        if (field === 'is_active') val = val ? 1 : 0;
        if (field === 'is_ecommerce') val = val ? 1 : 0;
        if (field === 'client_group') {
          if (val === '' || val == null) val = null;
          else if (!CLIENT_GROUPS.includes(val)) return res.status(400).json({ error: `client_group must be one of ${CLIENT_GROUPS.join(', ')}` });
        }
        updates[field] = val;
        diff[field] = { from: client[field], to: val };
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No valid fields to update' });
    }

    updates.updated_at = new Date().toISOString();

    const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    const values = [...Object.values(updates), req.params.id];

    db.prepare(`UPDATE crm_clients SET ${setClauses} WHERE id = ?`).run(...values);

    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'update',
      entityType: 'client',
      entityId: parseInt(req.params.id),
      diff,
      ip: req.ip,
    });

    const updated = db.prepare(`
      SELECT c.*, p.name AS parent_name
      FROM crm_clients c
      LEFT JOIN crm_clients p ON c.parent_id = p.id
      WHERE c.id = ?
    `).get(req.params.id);
    const { instagram_access_token_enc, youtube_api_key_enc, portal_pin, ...safe } = updated;
    res.json(safe);
  } catch (err) {
    console.error('[CLIENTS] Update error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/** GET /api/clients/chats/unread: { unread: { [client id]: count } } for the chats you can open. */
router.get('/chats/unread', (req, res) => {
  try {
    res.json({ unread: unreadChats(req.user) });
  } catch (err) {
    console.error('[CLIENTS] Unread chats error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/** POST /api/clients/:id/chats/read { last_id }: you have read this chat up to that message. */
router.post('/:id/chats/read', (req, res) => {
  try {
    const lastId = req.body?.last_id;
    if (!Number.isSafeInteger(lastId) || lastId < 1) return res.status(400).json({ error: 'last_id must be a message id' });
    const client = db.prepare('SELECT id, parent_id FROM crm_clients WHERE id = ?').get(req.params.id);
    if (!client) return res.status(404).json({ error: 'Client not found' });
    // It only moves your own mark, and the counts returned cover only chats you can open.
    markChatRead(req.user.id, client.parent_id || client.id, lastId);
    res.json({ unread: unreadChats(req.user) });
  } catch (err) {
    console.error('[CLIENTS] Mark chat read error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/clients/:id/chats
 * Retrieve chat messages for a specific client (including parent/child family), oldest first.
 *   ?limit=50   only the newest 50
 *   &before=ID  only messages older than this one
 *   ?from=ID    everything from this message on, whatever the limit
 * has_more says whether older messages exist. Without a limit it sends them all.
 */
router.get('/:id/chats', (req, res) => {
  try {
    const client = db.prepare('SELECT id, parent_id FROM crm_clients WHERE id = ?').get(req.params.id);
    if (!client) return res.status(404).json({ error: 'Client not found' });

    // Identify parent and child family client IDs
    const parentId = client.parent_id || client.id;
    const allFamily = db.prepare('SELECT id FROM crm_clients WHERE id = ? OR parent_id = ?').all(parentId, parentId);
    const clientIds = allFamily.map(c => c.id);

    if (req.user.role === 'ops_video_editor') {
      // Check if video editor is assigned to any task of the client family
      const placeholders = clientIds.map(() => '?').join(', ');
      const hasTask = db.prepare(`SELECT 1 FROM kanban_tasks WHERE client_id IN (${placeholders}) AND assigned_to = ? AND task_type = 'video' LIMIT 1`).get(...clientIds, req.user.id);
      if (!hasTask) {
        return res.status(403).json({ error: 'Access denied: you have no video assignments for this client' });
      }
    }

    const { limit, before, from } = req.query;
    if ([limit, before, from].some(v => v !== undefined && !/^[1-9]\d{0,14}$/.test(v))) {
      return res.status(400).json({ error: 'limit, before and from must be whole numbers' });
    }

    const placeholders = clientIds.map(() => '?').join(', ');
    // The self-join carries the quoted message along with the reply, so the UI can
    // render the quote without a second round trip per message.
    const chats = db.prepare(
      `SELECT m.*, r.sender_name AS reply_to_sender_name, r.message AS reply_to_message
       FROM internal_chat_messages m
       LEFT JOIN internal_chat_messages r ON r.id = m.reply_to_id
       WHERE m.client_id IN (${placeholders}) AND m.id < ? AND m.id >= ?
       ORDER BY m.id DESC LIMIT ?`
    ).all(
      ...clientIds,
      before ? Number(before) : Number.MAX_SAFE_INTEGER,
      from ? Number(from) : 0,
      limit && !from ? Math.min(Number(limit), 200) : -1, // -1: no limit
    ).reverse();
    const hasMore = chats.length > 0 && !!db.prepare(
      `SELECT 1 FROM internal_chat_messages WHERE client_id IN (${placeholders}) AND id < ? LIMIT 1`
    ).get(...clientIds, chats[0].id);
    res.json({ chats, has_more: hasMore });
  } catch (err) {
    console.error('[CLIENTS] Get chats error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/clients/:id/chats
 * Send a chat message for a specific client.
 */
router.post('/:id/chats', (req, res) => {
  try {
    if (req.user.role === 'ops_video_editor') {
      const hasTask = db.prepare("SELECT 1 FROM kanban_tasks WHERE client_id = ? AND assigned_to = ? AND task_type = 'video' LIMIT 1").get(req.params.id, req.user.id);
      if (!hasTask) {
        return res.status(403).json({ error: 'Access denied: you have no video assignments for this client' });
      }
    }

    const { message, reply_to_id } = req.body;
    if (!message || !message.trim()) {
      return res.status(400).json({ error: 'Message is required' });
    }

    // A reply may only quote a message from the same parent/child client family,
    // which is exactly the set the chat thread shows.
    let replyToId = null;
    if (reply_to_id !== undefined && reply_to_id !== null && reply_to_id !== '') {
      const client = db.prepare('SELECT id, parent_id FROM crm_clients WHERE id = ?').get(req.params.id);
      if (!client) return res.status(404).json({ error: 'Client not found' });
      const parentId = client.parent_id || client.id;
      const family = db.prepare('SELECT id FROM crm_clients WHERE id = ? OR parent_id = ?').all(parentId, parentId);
      const familyIds = family.map(c => c.id);
      const placeholders = familyIds.map(() => '?').join(', ');
      const target = db.prepare(
        `SELECT id FROM internal_chat_messages WHERE id = ? AND client_id IN (${placeholders})`
      ).get(parseInt(reply_to_id), ...familyIds);
      if (!target) {
        return res.status(400).json({ error: 'Cannot reply to a message outside this chat' });
      }
      replyToId = target.id;
    }

    const result = db.prepare(
      'INSERT INTO internal_chat_messages (client_id, sender_id, sender_name, message, reply_to_id) VALUES (?, ?, ?, ?, ?)'
    ).run(req.params.id, req.user.id, req.user.name, message, replyToId);

    const newMessage = db.prepare(
      `SELECT m.*, r.sender_name AS reply_to_sender_name, r.message AS reply_to_message
       FROM internal_chat_messages m
       LEFT JOIN internal_chat_messages r ON r.id = m.reply_to_id
       WHERE m.id = ?`
    ).get(result.lastInsertRowid);

    // Broadcast message via SSE
    import('../../server.js').then(({ broadcastEvent }) => {
      broadcastEvent('chat_message', { client_id: parseInt(req.params.id), message: newMessage });
    }).catch(err => console.error('SSE broadcast failed:', err));

    res.status(201).json({ message: newMessage });
  } catch (err) {
    console.error('[CLIENTS] Send chat error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PATCH /api/clients/:id/portal
 * Enable or disable portal access for a client.
 */
router.patch('/:id/portal', authorize('admin'), (req, res) => {
  try {
    const { portal_enabled } = req.body;
    if (portal_enabled === undefined) {
      return res.status(400).json({ error: 'portal_enabled is required' });
    }

    db.prepare('UPDATE crm_clients SET portal_enabled = ?, updated_at = ? WHERE id = ?')
      .run(portal_enabled ? 1 : 0, new Date().toISOString(), req.params.id);

    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'client_portal_toggle',
      entityType: 'client',
      entityId: parseInt(req.params.id),
      diff: { portal_enabled },
      ip: req.ip,
    });

    res.json({ success: true, portal_enabled: !!portal_enabled });
  } catch (err) {
    console.error('[CLIENTS] Toggle portal error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PATCH /api/clients/:id/flags
 * Set per-client publishing control flags (blog_enabled, seo_enabled,
 * ads_enabled). Admin role only — these replace ad-hoc "pause/stop"
 * instructions relayed through chat; no draft or monitor signal is
 * sufficient to publish on its own, the relevant flag must also be on.
 */
router.patch('/:id/flags', authorize('admin'), (req, res) => {
  try {
    const client = db.prepare('SELECT id, blog_enabled, seo_enabled, ads_enabled, outbound_enabled FROM crm_clients WHERE id = ?').get(req.params.id);
    if (!client) return res.status(404).json({ error: 'Client not found' });

    // outbound_enabled: the Outbound monitor (src/services/growth.js) and the
    // Outbound setup step of onboarding.
    const flagFields = ['blog_enabled', 'seo_enabled', 'ads_enabled', 'outbound_enabled'];
    const updates = {};
    const diff = {};

    for (const field of flagFields) {
      if (req.body[field] !== undefined) {
        const val = req.body[field] ? 1 : 0;
        updates[field] = val;
        diff[field] = { from: client[field], to: val };
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No valid flags to update' });
    }

    updates.updated_at = new Date().toISOString();
    const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    const values = [...Object.values(updates), req.params.id];
    db.prepare(`UPDATE crm_clients SET ${setClauses} WHERE id = ?`).run(...values);

    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'client_flags_toggle',
      entityType: 'client',
      entityId: parseInt(req.params.id),
      diff,
      ip: req.ip,
    });

    const updated = db.prepare('SELECT id, blog_enabled, seo_enabled, ads_enabled, outbound_enabled FROM crm_clients WHERE id = ?').get(req.params.id);
    res.json({ success: true, ...updated });
  } catch (err) {
    console.error('[CLIENTS] Toggle flags error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/clients/:id/onboarding
 * Read a client's stored brand/voice/strategy onboarding fields. Admin-side
 * review/override — the client fills these in themselves via the portal's
 * own GET/PUT .../onboarding routes (src/routes/portal.js); this is for
 * 007 to check or correct what they entered.
 */
router.get('/:id/onboarding', authorize('admin'), (req, res) => {
  try {
    const client = db.prepare(`SELECT id, name, website_url, brand_onboarded_at, ${ONBOARDING_FIELDS.join(', ')} FROM crm_clients WHERE id = ?`).get(req.params.id);
    if (!client) return res.status(404).json({ error: 'Client not found' });
    res.json(client);
  } catch (err) {
    console.error('[CLIENTS] Get onboarding error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PUT /api/clients/:id/onboarding
 * Save a client's onboarding intake. Stores the raw fields only — nothing
 * is rendered to a file; GET /:id/onboarding reads these same columns back
 * live whenever a blog skill run needs them.
 */
router.put('/:id/onboarding', authorize('admin'), (req, res) => {
  try {
    const client = db.prepare('SELECT id FROM crm_clients WHERE id = ?').get(req.params.id);
    if (!client) return res.status(404).json({ error: 'Client not found' });

    const updates = {};
    const diff = {};
    for (const field of ONBOARDING_FIELDS) {
      if (req.body[field] !== undefined) {
        let val = req.body[field];
        if (ONBOARDING_JSON_FIELDS.includes(field) && val !== null) {
          val = JSON.stringify(Array.isArray(val) ? val : parseJsonArrayInput(val));
        }
        updates[field] = val;
        diff[field] = val;
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No valid onboarding fields to update' });
    }

    updates.brand_onboarded_at = new Date().toISOString();
    updates.updated_at = new Date().toISOString();

    const setClauses = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
    const values = [...Object.values(updates), req.params.id];
    db.prepare(`UPDATE crm_clients SET ${setClauses} WHERE id = ?`).run(...values);

    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'client_onboarding_save',
      entityType: 'client',
      entityId: parseInt(req.params.id),
      diff,
      ip: req.ip,
    });

    const updated = db.prepare(`SELECT id, ${ONBOARDING_FIELDS.join(', ')}, brand_onboarded_at FROM crm_clients WHERE id = ?`).get(req.params.id);
    res.json({ success: true, ...updated });
  } catch (err) {
    console.error('[CLIENTS] Save onboarding error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * Google access, the same step the client sees in their portal
 * (src/services/googleAccess.js), for 007 to check or finish on their behalf.
 */
router.get('/:id/google-access', authorize('admin'), (req, res) => {
  try {
    res.json(getGoogleAccess(Number(req.params.id)));
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

router.post('/:id/google-access/check', authorize('admin'), async (req, res) => {
  try {
    const result = await checkGoogleAccess(Number(req.params.id), { ga4_property_id: req.body?.ga4_property_id });
    logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'check', entityType: 'google_access', entityId: req.params.id, diff: { search_console: result.search_console.ok, ga4: result.ga4.ok }, ip: req.ip });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/:id/google-access/gbp-invite', authorize('admin'), (req, res) => {
  try {
    res.json(markGbpInviteSent(Number(req.params.id)));
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

/**
 * GET /api/clients/:id/blog-config
 * Everything a blog/SEO worker or bot needs about one client in one read:
 * flags, automation modes, onboarding, pipeline settings, the client's
 * requests and the publishing key's status (never the key). Admins and the
 * api_readonly agent account (allow-listed in auth middleware).
 */
router.get('/:id/blog-config', authorize('admin', 'api_readonly'), (req, res) => {
  try {
    const config = buildBlogConfig(req.params.id);
    if (!config) return res.status(404).json({ error: 'Client not found' });
    res.json(config);
  } catch (err) {
    console.error('[CLIENTS] Get blog-config error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/clients/:id/blog-pipeline
 * The admin-only pipeline settings (migration 094) plus the client's own
 * requests, for the Onboarding modal.
 */
router.get('/:id/blog-pipeline', authorize('admin'), (req, res) => {
  try {
    const client = db.prepare(`SELECT id, ${PIPELINE_FIELDS.join(', ')}, ${PREFERENCE_FIELDS.join(', ')}, blog_prefs_updated_at FROM crm_clients WHERE id = ?`).get(req.params.id);
    if (!client) return res.status(404).json({ error: 'Client not found' });
    res.json({ ...client, country_options: countryOptions(), publish_credential: getCredentialStatus(client.id) });
  } catch (err) {
    console.error('[CLIENTS] Get blog-pipeline error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PUT /api/clients/:id/blog-pipeline
 * Save what the client's blog pipeline includes. Admin only: it's what was
 * sold and what gets approved, so the client portal can't change it.
 */
router.put('/:id/blog-pipeline', authorize('admin'), (req, res) => {
  try {
    const client = db.prepare('SELECT id FROM crm_clients WHERE id = ?').get(req.params.id);
    if (!client) return res.status(404).json({ error: 'Client not found' });

    const { updates, error } = validatePipelineInput(req.body);
    if (error) return res.status(400).json({ error });
    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No valid blog pipeline fields to update' });
    }

    const diff = { ...updates };
    updates.updated_at = new Date().toISOString();
    const setClauses = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
    db.prepare(`UPDATE crm_clients SET ${setClauses} WHERE id = ?`).run(...Object.values(updates), req.params.id);

    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'client_blog_pipeline_save',
      entityType: 'client',
      entityId: parseInt(req.params.id),
      diff,
      ip: req.ip,
    });

    const updated = db.prepare(`SELECT id, ${PIPELINE_FIELDS.join(', ')} FROM crm_clients WHERE id = ?`).get(req.params.id);
    res.json({ success: true, ...updated });
  } catch (err) {
    console.error('[CLIENTS] Save blog-pipeline error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PUT /api/clients/:id/publish-credential
 * Save or replace the client's CMS publishing key, encrypted. Write-only:
 * the response and every later read carry kind/endpoint/last4 only, and the
 * audit log never sees the secret.
 */
router.put('/:id/publish-credential', authorize('admin'), (req, res) => {
  try {
    const client = db.prepare('SELECT id FROM crm_clients WHERE id = ?').get(req.params.id);
    if (!client) return res.status(404).json({ error: 'Client not found' });

    const { value, error } = validateCredentialInput(req.body);
    if (error) return res.status(400).json({ error });

    const status = saveCredential(client.id, value, req.user.email);
    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'client_publish_credential_save',
      entityType: 'client',
      entityId: client.id,
      diff: { kind: status.kind, endpoint_url: status.endpoint_url, last4: status.last4 },
      ip: req.ip,
    });
    res.json({ success: true, publish_credential: status });
  } catch (err) {
    if (err instanceof KeyMissingError) {
      return res.status(503).json({ error: 'Publishing keys can\'t be stored yet: CLIENT_CREDENTIALS_KEY is not set on the server.' });
    }
    console.error('[CLIENTS] Save publish-credential error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/** DELETE /api/clients/:id/publish-credential — remove the client's publishing key. */
router.delete('/:id/publish-credential', authorize('admin'), (req, res) => {
  try {
    const result = db.prepare('DELETE FROM client_publish_credentials WHERE client_id = ?').run(req.params.id);
    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'client_publish_credential_remove',
      entityType: 'client',
      entityId: parseInt(req.params.id),
      diff: { removed: result.changes === 1 },
      ip: req.ip,
    });
    res.json({ success: true, publish_credential: { set: false } });
  } catch (err) {
    console.error('[CLIENTS] Remove publish-credential error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/clients/:id/publish-credential/test
 * One authenticated read against the client's CMS. Reports the HTTP status,
 * never the response.
 */
router.post('/:id/publish-credential/test', authorize('admin'), async (req, res) => {
  try {
    const result = await testCredential(req.params.id);
    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'client_publish_credential_test',
      entityType: 'client',
      entityId: parseInt(req.params.id),
      diff: result,
      ip: req.ip,
    });
    res.json(result);
  } catch (err) {
    if (err instanceof KeyMissingError) {
      return res.status(503).json({ error: 'CLIENT_CREDENTIALS_KEY is not set on the server.' });
    }
    console.error('[CLIENTS] Test publish-credential error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/clients/:id/blog/publish-check
 * Gate for pushing blog content live on a client's own site/repo.
 * Each client site is its own separate codebase, pushed/deployed manually
 * (007's own CLI workflow) — there is no central CMS or auto-deploy here.
 * This endpoint is the one code-level checkpoint, consistent with the
 * seo_enabled/ads_enabled gates: it answers whether blog_enabled is on
 * for the client, nothing more. Callers (manual step today, a per-client
 * build script later) are expected to check this before publishing.
 */
router.post('/:id/blog/publish-check', authorize('admin'), (req, res) => {
  try {
    const client = db.prepare('SELECT id, name, blog_enabled FROM crm_clients WHERE id = ?').get(req.params.id);
    if (!client) return res.status(404).json({ error: 'Client not found' });
    if (!client.blog_enabled) {
      return res.status(403).json({ error: 'blog_disabled', message: 'Blog publishing is turned off for this client. Enable it in the client portal first.' });
    }
    res.json({ allowed: true });
  } catch (err) {
    console.error('[CLIENTS] Blog publish-check error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/clients/:id/portal/token
 * Generate a fresh secure UUID token for the client portal.
 */
router.post('/:id/portal/token', authorize('admin'), (req, res) => {
  try {
    const token = crypto.randomUUID();
    db.prepare('UPDATE crm_clients SET portal_token = ?, updated_at = ? WHERE id = ?')
      .run(token, new Date().toISOString(), req.params.id);

    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'client_portal_token_generate',
      entityType: 'client',
      entityId: parseInt(req.params.id),
      diff: { portal_token: token },
      ip: req.ip,
    });

    res.json({ portal_token: token });
  } catch (err) {
    console.error('[CLIENTS] Generate portal token error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/clients/:id/portal/pin
 * Secure client portal with a 4-digit PIN (or delete if null/empty).
 */
router.post('/:id/portal/pin', authorize('admin'), (req, res) => {
  try {
    const { pin } = req.body;
    const hash = pin ? bcrypt.hashSync(String(pin), 10) : null;

    db.prepare('UPDATE crm_clients SET portal_pin = ?, updated_at = ? WHERE id = ?')
      .run(hash, new Date().toISOString(), req.params.id);

    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'client_portal_pin_update',
      entityType: 'client',
      entityId: parseInt(req.params.id),
      diff: { has_pin: !!pin },
      ip: req.ip,
    });

    res.json({ success: true, has_pin: !!pin });
  } catch (err) {
    console.error('[CLIENTS] Update portal PIN error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * DELETE /api/clients/:id
 * Permanently delete a client and all associated resources. Admins only.
 * A client with invoices is refused: they are billing and GST records, so it can
 * only become a past client (is_active = 0).
 */
router.delete('/:id', authorize('admin'), (req, res) => {
  try {
    const client = db.prepare('SELECT id, name, client_type FROM crm_clients WHERE id = ?').get(req.params.id);
    if (!client) {
      return res.status(404).json({ error: 'Client not found' });
    }

    const clientId = client.id;

    const invoices = db.prepare('SELECT COUNT(*) AS n FROM invoices WHERE client_id = ?').get(clientId).n;
    if (invoices > 0) {
      return res.status(409).json({
        error: `"${client.name}" has ${invoices} invoice${invoices === 1 ? '' : 's'} in Accounts, which must be kept for your billing and GST records, so it can't be deleted.`,
        code: 'HAS_INVOICES',
        invoice_count: invoices,
      });
    }

    const deleteTransaction = db.transaction(() => {
      // 1. Unlink any child clients referencing this client as parent
      db.prepare('UPDATE crm_clients SET parent_id = NULL WHERE parent_id = ?').run(clientId);

      // 2. Remove references without cascading FKs
      db.prepare('DELETE FROM client_competitors WHERE client_id = ?').run(clientId);
      db.prepare('DELETE FROM sys_composio_quota_logs WHERE client_id = ?').run(clientId);
      db.prepare('DELETE FROM kanban_tasks WHERE client_id = ?').run(clientId);

      // 3. Delete the client itself (all ON DELETE CASCADE tables will automatically be deleted)
      db.prepare('DELETE FROM crm_clients WHERE id = ?').run(clientId);
    });

    deleteTransaction();

    logAction({
      actorId: req.user.id,
      actorEmail: req.user.email,
      action: 'delete',
      entityType: 'client',
      entityId: clientId,
      diff: { name: client.name, client_type: client.client_type },
      ip: req.ip,
    });

    res.json({ success: true, message: `Client "${client.name}" successfully deleted`, id: clientId });
  } catch (err) {
    console.error('[CLIENTS] Delete client error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
