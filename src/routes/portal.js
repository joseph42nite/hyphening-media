/**
 * Marketing Ops Center — Client Portal Routes
 * Unique-URL dashboards for clients with content approval workflow.
 */

import { Router } from 'express';
import bcrypt from 'bcryptjs';
import db from '../../database.js';
import { portalLimiter, portalPinLimiter } from '../middleware/rateLimit.js';
import { PIN_SESSION_MS, pinCookieName, pinCookieValue, verifyPinCookie } from '../services/portalPin.js';
import { logAction } from '../services/auditLogger.js';
import { openPortalStream } from '../services/eventStream.js';
import { syncContentToKanbanTask } from '../services/kanbanSync.js';
import { getConnectUrl, getClientConnectedAccounts } from '../services/composioService.js';
import { syncPostComments, replyToComment } from '../services/commentSync.js';
import { countableLeadSql } from '../services/leadFilters.js';
import { attributionFor } from '../services/attribution.js';
import { ONBOARDING_FIELDS, ONBOARDING_JSON_FIELDS, parseJsonArrayInput } from '../services/onboardingFields.js';
import { PREFERENCE_FIELDS, validatePreferenceInput } from '../services/blogPipeline.js';
import { serializeRun, clientApproveBlogRun, rejectBlogRun } from '../services/blogRuns.js';
import { clientReviews, clientApproveProspect, clientRequestChanges } from '../services/outreach.js';
import { markdownToHtml } from '../services/markdown.js';
import { getGoogleAccess, checkGoogleAccess, markGbpInviteSent } from '../services/googleAccess.js';
import { BRAIN_SECTIONS, getBrain, saveBrain } from '../services/clientBrain.js';
import { listInvoices, portalNotice, getInvoice } from '../services/accounts/billing.js';
import { invoiceModel, renderInvoicePdf, invoiceFilename } from '../services/accounts/invoicePdf.js';
import { getOutboundSettings, saveOutboundSettings, listSuppression, addSuppression, MAILBOX_PROVIDERS, SENDING_TOOLS, BOOKING_METHODS, DATA_SOURCES, DEFAULT_EXCLUDED } from '../services/coldOutbound.js';

const router = Router();

// Apply portal rate limiter
router.use(portalLimiter);

/** The open portal this link belongs to, or undefined. */
const findPortal = (token) => db.prepare(
  'SELECT * FROM crm_clients WHERE portal_token = ? AND portal_enabled = 1 AND is_active = 1'
).get(token);

/** False when a PIN is set and this browser has no valid cookie for it. */
const pinEntered = (client, req) =>
  !client.portal_pin || verifyPinCookie(client, req.cookies?.[pinCookieName(client.portal_token)]);

/**
 * Whose task a rejected post was. Read it before syncContentToKanbanTask, which
 * deletes the task. The live stream needs it to tell the right video editor.
 */
const linkedTaskOwner = (contentId) => db.prepare(`
  SELECT k.assigned_to, k.task_type FROM kanban_tasks k
  JOIN marketing_content_tracker t ON t.kanban_task_id = k.id
  WHERE t.id = ?
`).get(contentId);

/**
 * Portal authentication middleware.
 * Validates the token and, if a PIN is set, the signed cookie from verify-pin.
 */
function portalAuth(req, res, next) {
  const { token } = req.params;

  const client = findPortal(token);

  if (!client) {
    return res.status(404).json({ error: 'Not found' });
  }

  // A PIN is only ever entered through verify-pin, which limits wrong guesses.
  if (!pinEntered(client, req)) {
    return res.status(401).json({ error: 'PIN required', requires_pin: true });
  }

  // Update last accessed
  db.prepare('UPDATE crm_clients SET portal_last_accessed_at = ? WHERE id = ?')
    .run(new Date().toISOString(), client.id);

  req.portalClient = client;
  next();
}

/**
 * POST /api/portal/:token/verify-pin
 * Verify PIN for portal access.
 */
router.post('/:token/verify-pin', portalPinLimiter, (req, res) => {
  const { token } = req.params;
  const { pin } = req.body || {};

  const client = db.prepare(
    'SELECT id, name, portal_token, portal_pin, portal_enabled FROM crm_clients WHERE portal_token = ? AND portal_enabled = 1'
  ).get(token);

  if (!client) return res.status(404).json({ error: 'Not found' });

  if (!client.portal_pin) {
    return res.json({ verified: true, client_name: client.name });
  }

  if (!pin) return res.status(400).json({ error: 'PIN is required' });

  const valid = bcrypt.compareSync(String(pin), client.portal_pin);
  if (!valid) return res.status(401).json({ error: 'Invalid PIN' });

  res.cookie(pinCookieName(token), pinCookieValue(client), {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    maxAge: PIN_SESSION_MS,
    sameSite: 'strict',
  });

  res.json({ verified: true, client_name: client.name });
});

/**
 * GET /api/portal/:token/events
 * Live updates for this portal: what kind of thing changed, never its contents.
 */
router.get('/:token/events', portalAuth, (req, res) => {
  const { id, portal_token: token } = req.portalClient;
  openPortalStream(res, id, () => {
    const client = findPortal(token);
    return !!client && pinEntered(client, req);
  });
});

/**
 * GET /api/portal/:token/overview
 * High-level KPIs for the client, with optional ?month=YYYY-MM filtering.
 */
router.get('/:token/overview', portalAuth, (req, res) => {
  try {
    const clientId = req.portalClient.id;
    const { month } = req.query;

    const currentMonth = new Date().toISOString().slice(0, 7);

    // Fetch all available months for the client portal sorted latest month first
    let rawMonths = db.prepare(`
      SELECT DISTINCT SUBSTR(created_at, 1, 7) as month
      FROM campaign_leads
      WHERE client_id = ? AND created_at IS NOT NULL
      UNION
      SELECT DISTINCT COALESCE(NULLIF(month, ''), SUBSTR(created_at, 1, 7)) as month
      FROM marketing_ad_campaigns
      WHERE client_id = ? AND created_at IS NOT NULL
      UNION
      SELECT DISTINCT SUBSTR(COALESCE(NULLIF(date, ''), created_at), 1, 7) as month
      FROM marketing_content_tracker
      WHERE client_id = ? AND (date IS NOT NULL OR created_at IS NOT NULL)
      ORDER BY month DESC
    `).all(clientId, clientId, clientId).map(r => r.month).filter(m => m && m.length === 7);

    if (!rawMonths.includes(currentMonth)) {
      rawMonths.unshift(currentMonth);
    }
    const availableMonths = Array.from(new Set(rawMonths)).sort().reverse();

    // Default to 'all' (all months aggregated) unless a specific month is selected.
    const targetMonth = month ? month : 'all';
    const monthFilter = targetMonth !== 'all' ? targetMonth : null;

    // Leads flagged as tests are excluded from every figure the portal reports.
    let leadWhere = `WHERE client_id = ? AND ${countableLeadSql()}`;
    const leadParams = [clientId];
    if (monthFilter) {
      leadWhere += " AND SUBSTR(created_at, 1, 7) = ?";
      leadParams.push(monthFilter);
    }

    let contentWhere = "WHERE client_id = ? AND is_tracked = 1";
    const contentParams = [clientId];
    if (monthFilter) {
      contentWhere += " AND SUBSTR(COALESCE(NULLIF(date, ''), created_at), 1, 7) = ?";
      contentParams.push(monthFilter);
    }

    // Only figures a platform reports. Totals are sums of those per-post
    // figures; averages are over posts that have the figure. No engagement
    // rates or scores of our own.
    //   views/likes/comments/shares/saves  Instagram
    //   youtube_*                          YouTube Data API + YouTube Analytics
    const contentStats = db.prepare(`
      SELECT
        COUNT(*) as total_posts,
        ROUND(AVG(avg_watch_time_sec), 1) as avg_watch_time,
        ROUND(AVG(skip_rate_pct), 1) as avg_skip_rate,
        COALESCE(SUM(views), 0) as ig_views,
        COALESCE(SUM(ig_reach), 0) as ig_reach,
        COALESCE(SUM(follows), 0) as ig_follows,
        COALESCE(SUM(youtube_views), 0) as yt_views,
        ROUND(COALESCE(SUM(youtube_watch_time), 0), 1) as yt_watch_hours,
        COALESCE(SUM(youtube_subscribers_gained), 0) as yt_subscribers,
        COALESCE(SUM(views), 0) + COALESCE(SUM(youtube_views), 0) as total_views,
        COALESCE(SUM(likes), 0) + COALESCE(SUM(youtube_likes), 0) as total_likes,
        COALESCE(SUM(comments), 0) + COALESCE(SUM(youtube_comments), 0) as total_comments,
        COALESCE(SUM(shares), 0) + COALESCE(SUM(youtube_shares), 0) as total_shares,
        COALESCE(SUM(saves), 0) as total_saves
      FROM marketing_content_tracker
      ${contentWhere}
    `).get(...contentParams);

    const leadStats = db.prepare(`
      SELECT 
        COUNT(*) as total_leads,
        SUM(CASE WHEN 
          LOWER(TRIM(COALESCE(qualification_status, ''))) = 'qualified' 
          OR LOWER(TRIM(COALESCE(lead_status, ''))) IN ('qualified', 'appointment booked', 'hot', 'converted') 
          OR LOWER(TRIM(COALESCE(appointment_status, ''))) IN ('booked', 'confirmed')
        THEN 1 ELSE 0 END) as qualified_leads,
        SUM(CASE WHEN 
          LOWER(TRIM(COALESCE(appointment_status, ''))) IN ('booked', 'confirmed') 
          OR LOWER(TRIM(COALESCE(lead_status, ''))) = 'appointment booked'
        THEN 1 ELSE 0 END) as appointments_booked
      FROM campaign_leads 
      ${leadWhere}
    `).get(...leadParams);

    const pendingApprovals = db.prepare(`
      SELECT COUNT(*) as count 
      FROM marketing_content_tracker 
      WHERE client_id = ? AND status = 'Pending Client Approval'
    `).get(clientId);

    // A reel posted to Instagram and YouTube counts once on each.
    const pb = db.prepare(`
      SELECT
        SUM(CASE WHEN instagram_media_id IS NOT NULL OR LOWER(COALESCE(platform, '')) LIKE '%instagram%' THEN 1 ELSE 0 END) as ig_posts,
        SUM(CASE WHEN youtube_video_id IS NOT NULL OR LOWER(COALESCE(platform, '')) LIKE '%youtube%' THEN 1 ELSE 0 END) as yt_posts,
        SUM(CASE WHEN facebook_post_id IS NOT NULL OR LOWER(COALESCE(platform, '')) LIKE '%facebook%' THEN 1 ELSE 0 END) as fb_posts,
        COALESCE(SUM(views), 0) as ig_views,
        COALESCE(SUM(youtube_views), 0) as yt_views
      FROM marketing_content_tracker
      ${contentWhere}
    `).get(...contentParams);
    const platformBreakdown = [
      { platform: 'instagram', count: pb.ig_posts || 0, views: pb.ig_views },
      { platform: 'youtube', count: pb.yt_posts || 0, views: pb.yt_views },
      { platform: 'facebook', count: pb.fb_posts || 0, views: null },
    ].filter(p => p.count > 0);

    const adsBreakdown = db.prepare(`
      SELECT 
        COALESCE(NULLIF(TRIM(platform), ''), 'Other') as platform,
        COALESCE(NULLIF(TRIM(campaign_name), ''), 'Manual Entry') as campaign_name,
        COUNT(*) as leads,
        SUM(CASE WHEN 
          LOWER(TRIM(COALESCE(qualification_status, ''))) = 'qualified' 
          OR LOWER(TRIM(COALESCE(lead_status, ''))) IN ('qualified', 'appointment booked', 'hot', 'converted') 
          OR LOWER(TRIM(COALESCE(appointment_status, ''))) IN ('booked', 'confirmed')
        THEN 1 ELSE 0 END) as qualified_leads,
        SUM(CASE WHEN 
          LOWER(TRIM(COALESCE(appointment_status, ''))) IN ('booked', 'confirmed') 
          OR LOWER(TRIM(COALESCE(lead_status, ''))) = 'appointment booked'
        THEN 1 ELSE 0 END) as confirmed_bookings
      FROM campaign_leads
      ${leadWhere}
      GROUP BY platform, campaign_name
      ORDER BY leads DESC
    `).all(...leadParams);

    let trendWhere = "WHERE client_id = ? AND is_tracked = 1 AND status IN ('Posted', 'Client Approved')";
    const trendParams = [clientId];
    if (monthFilter) {
      trendWhere += " AND SUBSTR(COALESCE(NULLIF(date, ''), created_at), 1, 7) = ?";
      trendParams.push(monthFilter);
    }

    const viewsTrend = db.prepare(`
      SELECT date, title, (COALESCE(views, 0) + COALESCE(youtube_views, 0)) AS views
      FROM marketing_content_tracker
      ${trendWhere}
      ORDER BY date DESC
      LIMIT 8
    `).all(...trendParams);

    // Reverse array to render chronologically (oldest to newest) from left to right
    viewsTrend.reverse();

    // Get sister companies (all clients in the family hierarchy, excluding the client itself)
    const parentId = req.portalClient.parent_id || clientId;
    const familyClients = db.prepare(`
      SELECT id, name 
      FROM crm_clients 
      WHERE id = ? OR parent_id = ?
    `).all(parentId, parentId);

    const sisterCompanies = familyClients
      .filter(c => c.id !== clientId)
      .map(c => c.name);

    // Planned posts not yet live; once marked Posted they drop off (they live in Reports)
    const upcomingPosts = db.prepare(`
      SELECT id, date, time, platform, post_type, title, status
      FROM marketing_content_tracker
      WHERE client_id = ?
        AND COALESCE(status, 'Pending') NOT IN ('Posted', 'Client Rejected', 'Rejected', 'Draft')
        AND date IS NOT NULL AND date != ''
      ORDER BY date ASC, time ASC
      LIMIT 60
    `).all(clientId);

    res.json({
      client_name: req.portalClient.name,
      client_type: req.portalClient.client_type,
      outbound_enabled: !!req.portalClient.outbound_enabled,
      upcoming_posts: upcomingPosts,
      lead_alerts_enabled: req.portalClient.lead_alerts_enabled,
      content: contentStats,
      ads: leadStats,
      pending_approvals: pendingApprovals.count,
      platform_breakdown: platformBreakdown,
      ads_breakdown: adsBreakdown,
      available_months: availableMonths,
      selected_month: targetMonth,
      sister_companies: sisterCompanies,
      views_trend: viewsTrend
    });
  } catch (err) {
    console.error('[PORTAL] Overview error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/portal/:token/content
 * Past performance content (tracked only).
 */
router.get('/:token/content', portalAuth, (req, res) => {
  try {
    const content = db.prepare(`
      SELECT id, date, platform, post_type, title, status, link, time, caption, boosted,
        instagram_media_id, instagram_link, views, likes, comments, shares, saves, follows,
        ig_reach, ig_profile_visits, avg_watch_time_pct, avg_watch_time_sec, skip_rate_pct,
        youtube_video_id, youtube_link, youtube_views, youtube_likes, youtube_comments, youtube_shares,
        youtube_watch_time, youtube_avg_view_duration, youtube_avg_view_pct, youtube_subscribers_gained
      FROM marketing_content_tracker 
      WHERE client_id = ? AND is_tracked = 1 AND status IN ('Posted', 'Client Approved')
      ORDER BY date DESC
      LIMIT 50
    `).all(req.portalClient.id);

    res.json({ content });
  } catch (err) {
    console.error('[PORTAL] Content error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/portal/:token/leads
 * Get captured leads for client.
 */
router.get('/:token/leads', portalAuth, (req, res) => {
  try {
    const leads = db.prepare(`
      SELECT 
        l.id, l.name, l.email, l.phone, l.platform, l.source, l.campaign_name, l.treatment_type,
        l.lead_status, l.rejection_reason,
        l.call_duration_seconds, l.additional_data, l.created_at,
        l.qualification_status, l.call_outcome, l.appointment_status, l.appointment_date,
        l.follow_up_date,
        -- Without this the checkbox reads undefined on every load, so ticking it
        -- appears to do nothing the moment the list is re-read.
        l.is_test,
        (SELECT COUNT(*) FROM lead_contact_clicks c
          WHERE c.lead_id = l.id AND c.channel = 'call') AS call_clicks,
        (SELECT COUNT(*) FROM lead_contact_clicks c
          WHERE c.lead_id = l.id AND c.channel = 'whatsapp') AS whatsapp_clicks
      FROM campaign_leads l
      WHERE l.client_id = ?
      ORDER BY l.created_at DESC
    `).all(req.portalClient.id);

    // Fetch contact click logs for leads to show day and time
    const leadContactClicks = db.prepare(`
      SELECT lead_id, channel, created_at
      FROM lead_contact_clicks
      WHERE client_id = ?
      ORDER BY created_at DESC
    `).all(req.portalClient.id);

    const clicksByLead = {};
    for (const c of leadContactClicks) {
      if (!clicksByLead[c.lead_id]) clicksByLead[c.lead_id] = [];
      clicksByLead[c.lead_id].push({
        channel: c.channel,
        created_at: c.created_at
      });
    }

    leads.forEach(l => {
      l.contact_history = clicksByLead[l.id] || [];
    });

    // Bucketed by month so the leads tab can filter them with its own month
    // selector without a second request.
    const landingClicks = db.prepare(`
      SELECT
        SUBSTR(created_at, 1, 7) AS month,
        SUM(CASE WHEN channel = 'call' THEN 1 ELSE 0 END) AS call_clicks,
        SUM(CASE WHEN channel = 'whatsapp' THEN 1 ELSE 0 END) AS whatsapp_clicks
      FROM landing_contact_clicks
      WHERE client_id = ?
      GROUP BY month
    `).all(req.portalClient.id);

    const landingClicksLog = db.prepare(`
      SELECT id, channel, campaign_name, page_url, created_at
      FROM landing_contact_clicks
      WHERE client_id = ?
      ORDER BY created_at DESC
      LIMIT 100
    `).all(req.portalClient.id);

    res.json({
      leads,
      landing_clicks: landingClicks,
      landing_clicks_log: landingClicksLog
    });
  } catch (err) {
    console.error('[PORTAL] Get leads error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/portal/:token/leads
 * Add a new lead manually from the Client Portal.
 */
router.post('/:token/leads', portalAuth, (req, res) => {
  try {
    const { 
      name, 
      email, 
      phone, 
      platform, 
      source, 
      campaign_name, 
      treatment_type,
      created_at,
      qualification_status, 
      call_outcome, 
      appointment_status, 
      appointment_date, 
      rejection_reason 
    } = req.body;

    if (!name || !name.trim() || !phone || !phone.trim()) {
      return res.status(400).json({ error: 'Name and Phone are required fields' });
    }

    const cleanName = name.trim();
    const cleanPhone = phone.trim();

    // 15-second duplicate protection: prevent saving the same lead twice on double clicks or network retries
    const existingRecentLead = db.prepare(`
      SELECT * FROM campaign_leads
      WHERE client_id = ? 
        AND (phone = ? OR LOWER(TRIM(name)) = LOWER(TRIM(?)))
        AND created_at >= datetime('now', '-15 seconds')
      ORDER BY id DESC LIMIT 1
    `).get(req.portalClient.id, cleanPhone, cleanName);

    if (existingRecentLead) {
      return res.status(200).json({ success: true, lead: existingRecentLead, deduplicated: true });
    }

    const cleanPlatform = ['YouTube', 'Meta', 'Google', 'Other'].includes(platform) ? platform : 'Other';
    const cleanSource = ['form', 'call'].includes(source) ? source : 'form';
    const cleanQual = ['Pending', 'Qualified', 'Disqualified'].includes(qualification_status) ? qualification_status : 'Pending';
    const cleanCall = ['Pending', 'Picked Up', 'No Answer', 'Other'].includes(call_outcome) ? call_outcome : 'Pending';
    const cleanAppt = ['Follow Up', 'Booked', 'Not Booked'].includes(appointment_status) ? appointment_status : 'Follow Up';
    const cleanTreatment = treatment_type && treatment_type.trim() ? treatment_type.trim() : null;

    let calculatedLeadStatus = 'Pending';
    if (cleanQual === 'Disqualified') {
      calculatedLeadStatus = 'Rejected';
    } else if (cleanAppt === 'Booked') {
      calculatedLeadStatus = 'Appointment Booked';
    } else if (cleanQual === 'Qualified') {
      calculatedLeadStatus = 'Qualified';
    }

    const now = new Date().toISOString();
    const leadCreatedAt = created_at && created_at.trim() 
      ? (created_at.trim().includes(':') ? created_at.trim() : `${created_at.trim()} 12:00:00`)
      : now.replace('T', ' ').slice(0, 19);

    const result = db.prepare(`
      INSERT INTO campaign_leads (
        client_id, name, email, phone, platform, source, campaign_name, treatment_type,
        qualification_status, call_outcome, appointment_status, appointment_date,
        rejection_reason, lead_status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      req.portalClient.id,
      name.trim(),
      email && email.trim() ? email.trim() : null,
      phone.trim(),
      cleanPlatform,
      cleanSource,
      campaign_name && campaign_name.trim() ? campaign_name.trim() : 'Manual Entry',
      cleanTreatment,
      cleanQual,
      cleanCall,
      cleanAppt,
      cleanAppt === 'Booked' ? (appointment_date || null) : null,
      (cleanQual === 'Disqualified' || cleanAppt === 'Not Booked') ? (rejection_reason || null) : null,
      calculatedLeadStatus,
      leadCreatedAt,
      now
    );

    // Telegram lead alerts retired 2026-10-11 (007's decision). lead_alerts_enabled
    // is still a live client-facing toggle (see GET/PATCH below) but currently has
    // no effect on the backend — needs a replacement channel decided if still wanted.

    const newLead = db.prepare('SELECT * FROM campaign_leads WHERE id = ?').get(result.lastInsertRowid);

    res.status(201).json({ success: true, lead: newLead });
  } catch (err) {
    console.error('[PORTAL] Manual lead creation error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/portal/:token/leads/:leadId/status
 * Update progressive qualification, call, and appointment status for a lead.
 */
router.post('/:token/leads/:leadId/status', portalAuth, (req, res) => {
  try {
    const { leadId } = req.params;
    const { 
      qualification_status, 
      call_outcome, 
      appointment_status, 
      appointment_date, 
      rejection_reason,
      treatment_type,
      created_at,
      is_test,
      follow_up_date
    } = req.body;

    const lead = db.prepare('SELECT * FROM campaign_leads WHERE id = ? AND client_id = ?').get(leadId, req.portalClient.id);
    if (!lead) {
      return res.status(404).json({ error: 'Lead not found' });
    }

    // Merge or fallback to existing values
    const newQual = qualification_status !== undefined ? qualification_status : lead.qualification_status;
    const newCall = call_outcome !== undefined ? call_outcome : lead.call_outcome;
    const newApptStatus = appointment_status !== undefined ? appointment_status : lead.appointment_status;
    const newApptDate = appointment_date !== undefined ? appointment_date : lead.appointment_date;
    const newRejection = rejection_reason !== undefined ? rejection_reason : lead.rejection_reason;
    const newTreatment = treatment_type !== undefined ? (treatment_type && treatment_type.trim() ? treatment_type.trim() : null) : lead.treatment_type;
    const newCreatedAt = created_at !== undefined ? (created_at && created_at.trim().includes(':') ? created_at.trim() : `${created_at.trim()} 12:00:00`) : lead.created_at;
    // Orthogonal to call_outcome: a test lead can still record what happened on
    // the call without that putting it back into the totals.
    const newIsTest = is_test !== undefined ? (is_test ? 1 : 0) : (lead.is_test ? 1 : 0);
    const rawFollowUp = follow_up_date !== undefined ? follow_up_date : lead.follow_up_date;
    const newFollowUp = rawFollowUp && String(rawFollowUp).trim() ? String(rawFollowUp).trim().slice(0, 10) : null;

    // Validate inputs
    if (newQual && !['Pending', 'Qualified', 'Disqualified'].includes(newQual)) {
      return res.status(400).json({ error: 'Invalid qualification status' });
    }
    if (newCall && !['Pending', 'Picked Up', 'No Answer', 'Other'].includes(newCall)) {
      return res.status(400).json({ error: 'Invalid call outcome' });
    }
    if (newApptStatus && !['Follow Up', 'Booked', 'Not Booked'].includes(newApptStatus)) {
      return res.status(400).json({ error: 'Invalid appointment status' });
    }
    if (newFollowUp && !/^\d{4}-\d{2}-\d{2}$/.test(newFollowUp)) {
      return res.status(400).json({ error: 'follow_up_date must be YYYY-MM-DD' });
    }

    // Compute lead_status for backward compatibility with dashboard metrics
    let calculatedLeadStatus = 'Pending';
    if (newQual === 'Disqualified') {
      calculatedLeadStatus = 'Rejected';
    } else if (newApptStatus === 'Booked') {
      calculatedLeadStatus = 'Appointment Booked';
    } else if (newQual === 'Qualified') {
      calculatedLeadStatus = 'Qualified';
    }

    db.prepare(`
      UPDATE campaign_leads
      SET 
        qualification_status = ?, 
        call_outcome = ?, 
        appointment_status = ?, 
        appointment_date = ?, 
        rejection_reason = ?,
        treatment_type = ?,
        created_at = ?,
        lead_status = ?,
        is_test = ?,
        follow_up_date = ?,
        updated_at = datetime('now')
      WHERE id = ?
    `).run(
      newQual, 
      newCall, 
      newApptStatus, 
      newApptStatus === 'Booked' ? newApptDate : null, 
      (newQual === 'Disqualified' || newApptStatus === 'Not Booked') ? newRejection : null, 
      newTreatment,
      newCreatedAt,
      calculatedLeadStatus,
      newIsTest,
      // A follow-up date only means anything while the lead is still awaiting
      // one; booking or closing it clears the reminder, as appointment_date
      // already does in the other direction.
      newApptStatus === 'Follow Up' ? newFollowUp : null,
      leadId
    );

    res.json({ 
      success: true, 
      qualification_status: newQual,
      call_outcome: newCall,
      appointment_status: newApptStatus,
      appointment_date: newApptStatus === 'Booked' ? newApptDate : null,
      rejection_reason: (newQual === 'Disqualified' || newApptStatus === 'Not Booked') ? newRejection : null,
      treatment_type: newTreatment,
      created_at: newCreatedAt,
      lead_status: calculatedLeadStatus,
      is_test: newIsTest,
      follow_up_date: newApptStatus === 'Follow Up' ? newFollowUp : null
    });
  } catch (err) {
    console.error('[PORTAL] Update lead status error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/portal/:token/leads/:leadId/contact-click
 * Record that the client opened this lead's phone dialler or WhatsApp thread
 * from the portal. Fired by the buttons on the leads table; the returned counts
 * are summed per month into the cards above it.
 */
router.post('/:token/leads/:leadId/contact-click', portalAuth, (req, res) => {
  try {
    const { leadId } = req.params;
    const { channel } = req.body;

    if (!['call', 'whatsapp'].includes(channel)) {
      return res.status(400).json({ error: 'channel must be call or whatsapp' });
    }

    // Scoped to the caller's own leads so a portal token cannot log clicks
    // against another client's rows.
    const lead = db.prepare('SELECT id FROM campaign_leads WHERE id = ? AND client_id = ?')
      .get(leadId, req.portalClient.id);
    if (!lead) {
      return res.status(404).json({ error: 'Lead not found' });
    }

    db.prepare('INSERT INTO lead_contact_clicks (client_id, lead_id, channel) VALUES (?, ?, ?)')
      .run(req.portalClient.id, lead.id, channel);

    const leadCounts = db.prepare(`
      SELECT
        SUM(CASE WHEN channel = 'call' THEN 1 ELSE 0 END) AS call_clicks,
        SUM(CASE WHEN channel = 'whatsapp' THEN 1 ELSE 0 END) AS whatsapp_clicks
      FROM lead_contact_clicks
      WHERE lead_id = ?
    `).get(lead.id);

    const contactHistory = db.prepare(`
      SELECT channel, created_at
      FROM lead_contact_clicks
      WHERE lead_id = ?
      ORDER BY created_at DESC
    `).all(lead.id);

    res.json({
      success: true,
      lead_id: lead.id,
      call_clicks: leadCounts.call_clicks || 0,
      whatsapp_clicks: leadCounts.whatsapp_clicks || 0,
      contact_history: contactHistory,
    });
  } catch (err) {
    console.error('[PORTAL] Lead contact click error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * DELETE /api/portal/:token/leads/:leadId
 * Remove a lead outright.
 *
 * Marking a lead as a test only stops it counting — the row stays on the table,
 * so a portal filling up with triggered test entries had no way to be cleared.
 *
 * Nothing references a lead: no foreign key points at campaign_leads, and every
 * total is computed from it live rather than cached, so a deleted row leaves
 * neither orphans nor stale figures. It also leaves no undo, which is why the
 * whole row is written to the audit log before it goes, and why the caller is
 * expected to confirm first.
 */
router.delete('/:token/leads/:leadId', portalAuth, (req, res) => {
  try {
    const { leadId } = req.params;

    // Scoped to the calling client's own leads, so a portal token cannot reach
    // another client's rows by guessing an id.
    const lead = db.prepare('SELECT * FROM campaign_leads WHERE id = ? AND client_id = ?')
      .get(leadId, req.portalClient.id);
    if (!lead) {
      return res.status(404).json({ error: 'Lead not found' });
    }

    db.prepare('DELETE FROM campaign_leads WHERE id = ? AND client_id = ?')
      .run(leadId, req.portalClient.id);

    logAction({
      actorId: null,
      actorEmail: req.portalClient.contact_email,
      action: 'client_delete_lead',
      entityType: 'campaign_lead',
      entityId: parseInt(leadId),
      diff: { client: req.portalClient.name, deleted: lead },
    });

    res.json({ success: true, id: parseInt(leadId) });
  } catch (err) {
    console.error('[PORTAL] Delete lead error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/portal/:token/lead-alerts
 * Toggle leads alerts setting (toggles lead_alerts_enabled).
 */
router.post('/:token/lead-alerts', portalAuth, (req, res) => {
  try {
    const { enabled } = req.body;
    const val = enabled ? 1 : 0;

    db.prepare('UPDATE crm_clients SET lead_alerts_enabled = ? WHERE id = ?')
      .run(val, req.portalClient.id);

    res.json({ success: true, lead_alerts_enabled: val === 1 });
  } catch (err) {
    console.error('[PORTAL] Toggle lead alerts error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/portal/:token/contact-click
 * A visitor tapped Call or WhatsApp on the client's landing page.
 *
 * Unauthenticated for the same reason the capture webhook below is: it is
 * called from a public page that holds nothing but the portal token.
 *
 * Use this rather than leads/capture for button taps. A tap is an anonymous
 * visitor showing interest — there is no name, and filing one as a lead put
 * placeholder rows in the leads log that nobody could follow up.
 */
router.post('/:token/contact-click', (req, res) => {
  try {
    const { token } = req.params;
    const { channel, campaign_name, page_url } = req.body || {};

    if (!['call', 'whatsapp'].includes(channel)) {
      return res.status(400).json({ error: 'channel must be call or whatsapp' });
    }

    const client = db.prepare(
      'SELECT id FROM crm_clients WHERE portal_token = ? AND portal_enabled = 1 AND is_active = 1'
    ).get(token);

    if (!client) {
      return res.status(404).json({ error: 'Client not found or portal disabled' });
    }

    const attr = attributionFor(client.id, { pageUrl: page_url, sentCampaignName: campaign_name });
    db.prepare(`
      INSERT INTO landing_contact_clicks
        (client_id, channel, campaign_name, page_url, source_label, external_campaign_id, click_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(client.id, channel, attr.campaign_name, attr.page_url, attr.source_label, attr.external_campaign_id, attr.click_id);

    res.json({ success: true });
  } catch (err) {
    console.error('[PORTAL] Landing contact click error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/portal/:token/leads/capture
 * Webhook-ready lead capture API. No PIN authentication required.
 */
router.post('/:token/leads/capture', async (req, res) => {
  try {
    const { token } = req.params;
    const { name, email, phone, platform, source, campaign_name, treatment_type, service, treatment, call_duration_seconds, additional_data, page_url } = req.body;

    const client = db.prepare(
      'SELECT id, name, lead_alerts_enabled FROM crm_clients WHERE portal_token = ? AND portal_enabled = 1 AND is_active = 1'
    ).get(token);

    if (!client) {
      return res.status(404).json({ error: 'Client not found or portal disabled' });
    }

    if (!name || !phone) {
      return res.status(400).json({ error: 'Name and Phone are required fields' });
    }

    const cleanSource = ['form', 'call'].includes(source) ? source : 'form';
    const cleanTreatment = treatment_type || service || treatment || (additional_data?.treatment) || (additional_data?.service) || null;
    const additionalDataStr = additional_data ? JSON.stringify(additional_data) : null;

    // The page URL may come top-level or inside additional_data; ad parameters
    // the page read itself (utm_*, gclid) may come as fields of either.
    const extra = additional_data && typeof additional_data === 'object' ? additional_data : {};
    const attr = attributionFor(client.id, {
      pageUrl: page_url || extra.page_url || extra.landing_url || null,
      sentCampaignName: campaign_name,
      fields: { ...extra, ...req.body },
    });
    // A resolved campaign knows its platform; otherwise trust what was sent.
    const sentPlatform = ['YouTube', 'Meta', 'Google', 'Other'].includes(platform) ? platform : 'Other';
    const cleanPlatform = attr.platform && sentPlatform === 'Other' ? attr.platform : sentPlatform;

    const result = db.prepare(`
      INSERT INTO campaign_leads (
        client_id, name, email, phone, platform, source, campaign_name, treatment_type, call_duration_seconds, additional_data,
        page_url, source_label, external_campaign_id, click_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      client.id,
      name,
      email || null,
      phone,
      cleanPlatform,
      cleanSource,
      attr.campaign_name,
      cleanTreatment,
      call_duration_seconds || null,
      additionalDataStr,
      attr.page_url,
      attr.source_label,
      attr.external_campaign_id,
      attr.click_id
    );

    // Telegram lead alerts retired 2026-10-11 (007's decision) — see the note on
    // the manual-lead-creation route above for the lead_alerts_enabled toggle status.

    res.json({ success: true, lead_id: result.lastInsertRowid });
  } catch (err) {
    console.error('[PORTAL] Capture lead error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/portal/:token/content-plan
 * Upcoming content pending client approval.
 */
router.get('/:token/content-plan', portalAuth, (req, res) => {
  try {
    const plan = db.prepare(`
      SELECT id, date, platform, post_type, title, script, status, link, time, caption
      FROM marketing_content_tracker 
      WHERE client_id = ? AND status = 'Pending Client Approval'
      ORDER BY date ASC
    `).all(req.portalClient.id);

    res.json({ content_plan: plan });
  } catch (err) {
    console.error('[PORTAL] Content plan error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/portal/:token/scripts
 * Retrieve monthly scripts/reading materials for the client.
 */
router.get('/:token/scripts', portalAuth, (req, res) => {
  try {
    const scripts = db.prepare(`
      SELECT s.id, s.month, s.title, s.script_text, s.format, s.reference_video_link, s.reaction_video_link, s.updated_at,
             t.id AS content_id, COALESCE(t.status, s.status) AS content_status, COALESCE(t.client_comments, s.client_comments) AS client_comments
      FROM marketing_scripts s
      LEFT JOIN marketing_content_script_relation r ON s.id = r.script_id
      LEFT JOIN marketing_content_tracker t ON r.content_id = t.id
      WHERE s.client_id = ?
        -- A Reel Lab draft is staff-only until someone moves it on.
        AND NOT (s.reel_lab_run_id IS NOT NULL AND s.status = 'Draft')
      ORDER BY s.month DESC, s.created_at DESC
    `).all(req.portalClient.id);

    res.json({ scripts });
  } catch (err) {
    console.error('[PORTAL] Scripts error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/portal/:token/seo-reports
 * Retrieve monthly SEO reports for the client.
 */
router.get('/:token/seo-reports', portalAuth, (req, res) => {
  try {
    const reports = db.prepare(`
      SELECT *
      FROM marketing_monthly_report
      WHERE client_id = ? AND status = 'published'
      ORDER BY month DESC
    `).all(req.portalClient.id);

    res.json({ reports });
  } catch (err) {
    console.error('[PORTAL] SEO Reports error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});



/**
 * POST /api/portal/:token/content-plan/script/:scriptId/approve
 * Client approves a script directly (without content calendar entry mandatory).
 */
router.post('/:token/content-plan/script/:scriptId/approve', portalAuth, (req, res) => {
  try {
    const script = db.prepare('SELECT * FROM marketing_scripts WHERE id = ? AND client_id = ?')
      .get(req.params.scriptId, req.portalClient.id);
    if (!script) return res.status(404).json({ error: 'Script not found' });

    const now = new Date().toISOString();

    // 1. Update script itself
    db.prepare(`
      UPDATE marketing_scripts
      SET status = 'Client Approved', client_comments = NULL, has_unseen_changes = 1, last_changed_by = 'client', updated_at = ?
      WHERE id = ?
    `).run(now, req.params.scriptId);

    // 2. Find linked content tracker entry
    const relation = db.prepare(`
      SELECT t.* FROM marketing_content_tracker t
      JOIN marketing_content_script_relation r ON t.id = r.content_id
      WHERE r.script_id = ? AND t.client_id = ?
    `).get(req.params.scriptId, req.portalClient.id);

    if (relation) {
      db.prepare(`
        UPDATE marketing_content_tracker 
        SET client_approved = 1, status = 'Client Approved', client_comments = NULL, updated_at = ?
        WHERE id = ?
      `).run(now, relation.id);

      syncContentToKanbanTask(relation.id, db);
    }

    logAction({
      actorId: null,
      actorEmail: req.portalClient.contact_email,
      action: 'client_approve',
      entityType: 'script',
      entityId: parseInt(req.params.scriptId),
      diff: { client: req.portalClient.name, is_standalone_script: !relation },
    });

    import('../../server.js').then(({ broadcastEvent }) => {
      broadcastEvent('content_approved', { client_id: req.portalClient.id, script_id: req.params.scriptId });
      broadcastEvent('script_updated', { client_id: req.portalClient.id, script_id: parseInt(req.params.scriptId) });
    }).catch(e => console.error('[SSE] Broadcast error:', e));

    res.json({ message: 'Script approved', status: 'Client Approved' });
  } catch (err) {
    console.error('[PORTAL] Approve script error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/portal/:token/content-plan/script/:scriptId/reject
 * Client rejects a script directly (without content calendar entry mandatory).
 */
router.post('/:token/content-plan/script/:scriptId/reject', portalAuth, (req, res) => {
  try {
    const { comment } = req.body;
    if (!comment) return res.status(400).json({ error: 'A comment is required when requesting changes' });

    const script = db.prepare('SELECT * FROM marketing_scripts WHERE id = ? AND client_id = ?')
      .get(req.params.scriptId, req.portalClient.id);
    if (!script) return res.status(404).json({ error: 'Script not found' });

    const now = new Date().toISOString();

    // 1. Update script itself
    db.prepare(`
      UPDATE marketing_scripts
      SET status = 'Client Rejected', client_comments = ?, has_unseen_changes = 1, last_changed_by = 'client', updated_at = ?
      WHERE id = ?
    `).run(comment, now, req.params.scriptId);

    // 2. Find linked content tracker entry
    const relation = db.prepare(`
      SELECT t.* FROM marketing_content_tracker t
      JOIN marketing_content_script_relation r ON t.id = r.content_id
      WHERE r.script_id = ? AND t.client_id = ?
    `).get(req.params.scriptId, req.portalClient.id);

    const taskOwner = relation && linkedTaskOwner(relation.id);
    if (relation) {
      db.prepare(`
        UPDATE marketing_content_tracker 
        SET client_approved = 0, status = 'Client Rejected', client_comments = ?, updated_at = ?
        WHERE id = ?
      `).run(comment, now, relation.id);

      syncContentToKanbanTask(relation.id, db);
    }

    logAction({
      actorId: null,
      actorEmail: req.portalClient.contact_email,
      action: 'client_reject',
      entityType: 'script',
      entityId: parseInt(req.params.scriptId),
      diff: { client: req.portalClient.name, comment, is_standalone_script: !relation },
    });


    import('../../server.js').then(({ broadcastEvent }) => {
      broadcastEvent('client_feedback', { client_id: req.portalClient.id, message: `Revision requested on script "${script.title}": ${comment}` });
      broadcastEvent('task_updated', { ...taskOwner, client_id: req.portalClient.id, title: script.title, status: 'todo' });
      broadcastEvent('script_updated', { client_id: req.portalClient.id, script_id: parseInt(req.params.scriptId) });
    }).catch(e => console.error('[SSE] Broadcast error:', e));

    res.json({ message: 'Changes requested', status: 'Client Rejected' });
  } catch (err) {
    console.error('[PORTAL] Reject script error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/portal/:token/content-plan/:contentId/approve
 * Client approves a content piece.
 */
router.post('/:token/content-plan/:contentId/approve', portalAuth, (req, res) => {
  try {
    const content = db.prepare(
      'SELECT * FROM marketing_content_tracker WHERE id = ? AND client_id = ? AND status = ?'
    ).get(req.params.contentId, req.portalClient.id, 'Pending Client Approval');

    if (!content) return res.status(404).json({ error: 'Content not found or not pending approval' });

    db.prepare(`
      UPDATE marketing_content_tracker 
      SET client_approved = 1, status = 'Client Approved', updated_at = ?
      WHERE id = ?
    `).run(new Date().toISOString(), req.params.contentId);

    syncContentToKanbanTask(req.params.contentId, db);

    logAction({
      actorId: null,
      actorEmail: req.portalClient.contact_email,
      action: 'client_approve',
      entityType: 'content',
      entityId: parseInt(req.params.contentId),
      diff: { client: req.portalClient.name },
    });

    import('../../server.js').then(({ broadcastEvent }) => {
      broadcastEvent('content_approved', { client_id: req.portalClient.id, content_id: req.params.contentId });
    }).catch(e => console.error('[SSE] Broadcast error:', e));

    res.json({ message: 'Content approved', status: 'Client Approved' });
  } catch (err) {
    console.error('[PORTAL] Approve error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/portal/:token/content-plan/:contentId/reject
 * Client rejects a content piece (requires comment).
 */
router.post('/:token/content-plan/:contentId/reject', portalAuth, (req, res) => {
  try {
    const { comment } = req.body;
    if (!comment) return res.status(400).json({ error: 'A comment is required when requesting changes' });

    const content = db.prepare(
      'SELECT * FROM marketing_content_tracker WHERE id = ? AND client_id = ? AND status = ?'
    ).get(req.params.contentId, req.portalClient.id, 'Pending Client Approval');

    if (!content) return res.status(404).json({ error: 'Content not found or not pending approval' });

    const taskOwner = linkedTaskOwner(content.id);
    db.prepare(`
      UPDATE marketing_content_tracker 
      SET client_approved = 0, status = 'Client Rejected', client_comments = ?, updated_at = ?
      WHERE id = ?
    `).run(comment, new Date().toISOString(), req.params.contentId);

    syncContentToKanbanTask(req.params.contentId, db);

    logAction({
      actorId: null,
      actorEmail: req.portalClient.contact_email,
      action: 'client_reject',
      entityType: 'content',
      entityId: parseInt(req.params.contentId),
      diff: { client: req.portalClient.name, comment },
    });

    // Send Telegram alert to Ops Manager

    import('../../server.js').then(({ broadcastEvent }) => {
      broadcastEvent('client_feedback', { client_id: req.portalClient.id, message: `Revision requested on "${content.title}": ${comment}` });
      broadcastEvent('task_updated', { ...taskOwner, client_id: req.portalClient.id, title: content.title, status: 'todo' });
    }).catch(e => console.error('[SSE] Broadcast error:', e));

    res.json({ message: 'Changes requested', status: 'Client Rejected' });
  } catch (err) {
    console.error('[PORTAL] Reject error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/portal/:token/feedback
 * General client feedback/requests.
 */
router.post('/:token/feedback', portalAuth, (req, res) => {
  try {
    const { message } = req.body;
    if (!message) return res.status(400).json({ error: 'Feedback message is required' });

    db.prepare('INSERT INTO client_requests (client_id, message) VALUES (?, ?)')
      .run(req.portalClient.id, message);


    import('../../server.js').then(({ broadcastEvent }) => {
      broadcastEvent('client_feedback', { client_id: req.portalClient.id, message });
    }).catch(e => console.error('[SSE] Broadcast error:', e));

    res.json({ message: 'Feedback submitted. Our team will review it shortly.' });
  } catch (err) {
    console.error('[PORTAL] Feedback error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/portal/:token/integrations/status
 * Fetch social platform connection status for client portal
 */
router.get('/:token/integrations/status', portalAuth, async (req, res) => {
  try {
    const accounts = await getClientConnectedAccounts(req.portalClient.id);
    // Only toolkits Composio actually provides. facebook_ads and google_ads
    // resolve to nothing, so offering them produced a Connect button that could
    // never succeed.
    const platforms = ['instagram', 'youtube', 'linkedin', 'facebook', 'x'];
    const statusMap = {};

    platforms.forEach(p => {
      const match = accounts.find(acc => {
        const name = (acc.appName || acc.toolkit?.slug || '').toLowerCase();
        const isActive = (acc.status || '').toUpperCase() === 'ACTIVE';
        return isActive && name.includes(p);
      });
      const accountHandle = match 
        ? (match.alias || match.data?.username || `@${req.portalClient.name.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`)
        : null;

      statusMap[p] = {
        connected: !!match,
        status: match ? 'Connected' : 'Not Connected',
        accountName: accountHandle
      };
    });

    res.json({ success: true, integrations: statusMap });
  } catch (err) {
    console.error('[PORTAL-INTEGRATIONS] Status error:', err.message);
    res.status(500).json({ error: 'Failed to fetch integration status' });
  }
});

/**
 * POST /api/portal/:token/integrations/connect
 * Initiate Composio OAuth flow for a social platform
 */
router.post('/:token/integrations/connect', portalAuth, async (req, res) => {
  try {
    const { appName, redirectUrl } = req.body;
    if (!appName) {
      return res.status(400).json({ error: 'appName is required' });
    }

    const connectUrl = await getConnectUrl(req.portalClient.id, appName, redirectUrl);
    res.json({ success: true, connectUrl });
  } catch (err) {
    console.error('[PORTAL-INTEGRATIONS] Connect error:', err.message);
    res.status(500).json({ error: err.message || 'Failed to generate connect URL' });
  }
});

/**
 * GET /api/portal/:token/onboarding
 * Read this client's own brand/voice onboarding fields, same columns the
 * admin dashboard reads via GET /api/clients/:id/onboarding.
 */
router.get('/:token/onboarding', portalAuth, (req, res) => {
  try {
    const client = db.prepare(`SELECT id, brand_onboarded_at, ${ONBOARDING_FIELDS.join(', ')} FROM crm_clients WHERE id = ?`).get(req.portalClient.id);
    res.json(client);
  } catch (err) {
    console.error('[PORTAL] Get onboarding error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * PUT /api/portal/:token/onboarding
 * Let the client fill in or update their own brand/voice onboarding —
 * primary entry point now; the admin Onboarding button in ClientsTab.jsx
 * reads/writes the same columns for review and override.
 */
router.put('/:token/onboarding', portalAuth, (req, res) => {
  try {
    const updates = {};
    for (const field of ONBOARDING_FIELDS) {
      if (req.body[field] !== undefined) {
        let val = req.body[field];
        if (ONBOARDING_JSON_FIELDS.includes(field) && val !== null) {
          val = JSON.stringify(Array.isArray(val) ? val : parseJsonArrayInput(val));
        }
        updates[field] = val;
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No valid onboarding fields to update' });
    }

    updates.brand_onboarded_at = new Date().toISOString();
    updates.updated_at = new Date().toISOString();

    const setClauses = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
    const values = [...Object.values(updates), req.portalClient.id];
    db.prepare(`UPDATE crm_clients SET ${setClauses} WHERE id = ?`).run(...values);

    const updated = db.prepare(`SELECT id, ${ONBOARDING_FIELDS.join(', ')}, brand_onboarded_at FROM crm_clients WHERE id = ?`).get(req.portalClient.id);
    res.json({ success: true, ...updated });
  } catch (err) {
    console.error('[PORTAL] Save onboarding error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * The client's Brain (src/services/clientBrain.js): what they sell, to whom,
 * and the claims they can back up. Every marketing run reads it. The client
 * edits sections and claims; learnings are ours, shown read-only.
 */
router.get('/:token/brain', portalAuth, (req, res) => {
  try {
    res.json({ brain: getBrain(req.portalClient.id), sections: BRAIN_SECTIONS });
  } catch (err) {
    console.error('[PORTAL] Get brain error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/:token/brain', portalAuth, (req, res) => {
  try {
    const r = saveBrain(req.portalClient.id, { sections: req.body?.sections, claims: req.body?.claims }, { by: 'client portal' });
    if (r.status !== 200) return res.status(r.status).json({ error: r.error });
    if (!r.unchanged) logAction({ action: 'client_brain_save', entityType: 'client_brain', entityId: req.portalClient.id, diff: { version: r.brain.version, by: 'client portal' }, ip: req.ip });
    res.json({ success: true, brain: r.brain });
  } catch (err) {
    console.error('[PORTAL] Save brain error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * Outbound setup (src/services/coldOutbound.js), only while outbound is
 * switched on for this client: who the emails come from, the sending
 * domains, the offer, how prospects book, who answers replies, and the
 * existing customers we must never email.
 */
const outboundOn = (req, res) => {
  if (req.portalClient.outbound_enabled) return true;
  res.status(404).json({ error: 'Outbound is not switched on for this account' });
  return false;
};

router.get('/:token/outbound-setup', portalAuth, (req, res) => {
  try {
    if (!outboundOn(req, res)) return;
    const entries = listSuppression(req.portalClient.id);
    res.json({
      settings: getOutboundSettings(req.portalClient.id), website_url: req.portalClient.website_url,
      do_not_contact: { count: entries.length, customers: entries.filter((e) => e.reason === 'customer').length },
      options: { mailbox_providers: MAILBOX_PROVIDERS, sending_tools: SENDING_TOOLS, booking_methods: BOOKING_METHODS, data_sources: DATA_SOURCES.filter((d) => d !== 'apollo'), default_excluded: DEFAULT_EXCLUDED },
    });
  } catch (err) {
    console.error('[PORTAL] Get outbound setup error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/:token/outbound-setup', portalAuth, (req, res) => {
  try {
    if (!outboundOn(req, res)) return;
    // Apollo spends the agency's credits, so the client's form can't switch it on or off or change its search.
    const { apollo_titles: _t, apollo_keywords: _k, apollo_locations: _l, apollo_credit_limit: _c, named_only: _n, ...input } = req.body || {};
    if (input.data_sources !== undefined) {
      const keep = getOutboundSettings(req.portalClient.id).data_sources.includes('apollo') ? ['apollo'] : [];
      input.data_sources = [...[].concat(input.data_sources).filter((d) => d !== 'apollo'), ...keep];
    }
    const r = saveOutboundSettings(req.portalClient.id, input, 'client portal');
    if (r.status !== 200) return res.status(r.status).json({ error: r.error });
    logAction({ action: 'outbound_settings_save', entityType: 'outbound_settings', entityId: req.portalClient.id, diff: { keys: Object.keys(req.body || {}), by: 'client portal' }, ip: req.ip });
    res.json({ success: true, settings: r.settings });
  } catch (err) {
    console.error('[PORTAL] Save outbound setup error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/** Existing customers' emails or domains, so they never get a cold email. */
router.post('/:token/outbound-setup/customers', portalAuth, (req, res) => {
  try {
    if (!outboundOn(req, res)) return;
    const r = addSuppression(req.portalClient.id, req.body?.entries, { reason: 'customer', source: 'client portal' });
    if (r.status !== 200) return res.status(r.status).json({ error: r.error });
    if (r.added) logAction({ action: 'outbound_suppression_add', entityType: 'outbound_suppression', entityId: req.portalClient.id, diff: { added: r.added, by: 'client portal' }, ip: req.ip });
    res.json({ success: true, added: r.added, rejected: r.rejected });
  } catch (err) {
    console.error('[PORTAL] Add customers error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * Google access step of onboarding (src/services/googleAccess.js): what to
 * share with us, a check button, and the Business Profile invite.
 */
router.get('/:token/google-access', portalAuth, (req, res) => {
  try {
    res.json(getGoogleAccess(req.portalClient.id));
  } catch (err) {
    console.error('[PORTAL] Google access error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/:token/google-access/check', portalAuth, async (req, res) => {
  try {
    const result = await checkGoogleAccess(req.portalClient.id, { ga4_property_id: req.body?.ga4_property_id });
    logAction({ action: 'check', entityType: 'google_access', entityId: req.portalClient.id, diff: { search_console: result.search_console.ok, ga4: result.ga4.ok, by: 'client portal' }, ip: req.ip });
    res.json(result);
  } catch (err) {
    console.error('[PORTAL] Google access check error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/:token/google-access/gbp-invite', portalAuth, (req, res) => {
  try {
    res.json(markGbpInviteSent(req.portalClient.id));
  } catch (err) {
    console.error('[PORTAL] GBP invite error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/portal/:token/blog-preferences
 * The client's own blog requests (reviewer, topics to avoid, wishes like
 * audio or another language). Requests only: what the pipeline actually
 * includes is set by Hyphening in the admin Onboarding modal.
 */
router.get('/:token/blog-preferences', portalAuth, (req, res) => {
  try {
    const client = db.prepare(`SELECT ${PREFERENCE_FIELDS.join(', ')}, blog_prefs_updated_at FROM crm_clients WHERE id = ?`).get(req.portalClient.id);
    res.json(client);
  } catch (err) {
    console.error('[PORTAL] Get blog preferences error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/** PUT /api/portal/:token/blog-preferences — save the client's blog requests. */
router.put('/:token/blog-preferences', portalAuth, (req, res) => {
  try {
    const { updates } = validatePreferenceInput(req.body);
    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No valid blog preference fields to update' });
    }

    updates.blog_prefs_updated_at = new Date().toISOString();
    updates.updated_at = new Date().toISOString();
    const setClauses = Object.keys(updates).map((k) => `${k} = ?`).join(', ');
    db.prepare(`UPDATE crm_clients SET ${setClauses} WHERE id = ?`).run(...Object.values(updates), req.portalClient.id);

    const updated = db.prepare(`SELECT ${PREFERENCE_FIELDS.join(', ')}, blog_prefs_updated_at FROM crm_clients WHERE id = ?`).get(req.portalClient.id);
    res.json({ success: true, ...updated });
  } catch (err) {
    console.error('[PORTAL] Save blog preferences error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/portal/:token/blog-reviews
 * Posts waiting for this client's (or their clinician's) review, when the
 * client's pipeline says review is required. Approving sends a post on to
 * Hyphening for final approval; it doesn't publish anything by itself.
 */
router.get('/:token/blog-reviews', portalAuth, (req, res) => {
  try {
    const rows = db.prepare("SELECT * FROM blog_agent_runs WHERE client_id = ? AND status = 'client_review' ORDER BY id").all(req.portalClient.id);
    res.json({
      // Escaped HTML, not the raw draft: it's model output.
      posts: rows.map(serializeRun).map(({ id, title, excerpt, content, cover_image_url, cover_alt, meta_description, finished_at }) => (
        { id, title, excerpt, html: markdownToHtml(content), cover_image_url, cover_alt, meta_description, finished_at }
      )),
    });
  } catch (err) {
    console.error('[PORTAL] Get blog reviews error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/** POST /api/portal/:token/blog-reviews/:id/approve — { note? } */
router.post('/:token/blog-reviews/:id/approve', portalAuth, (req, res) => {
  const r = clientApproveBlogRun(parseInt(req.params.id, 10), req.portalClient.id, req.body?.note);
  res.status(r.status).json(r.status === 200 ? { success: true } : { error: r.error });
});

/** POST /api/portal/:token/blog-reviews/:id/changes — { note }: send it back to be redrafted. */
router.post('/:token/blog-reviews/:id/changes', portalAuth, (req, res) => {
  const run = db.prepare('SELECT client_id, status FROM blog_agent_runs WHERE id = ?').get(req.params.id);
  if (!run || run.client_id !== req.portalClient.id) return res.status(404).json({ error: 'Post not found' });
  if (run.status !== 'client_review') return res.status(409).json({ error: 'This post is not waiting for your review' });
  const r = rejectBlogRun(parseInt(req.params.id, 10), req.body?.note, null, { by: 'client' });
  res.status(r.status).json(r.status === 200 ? { success: true } : { error: r.error });
});

/**
 * GET /api/portal/:token/outreach-reviews
 * Expert quotes and pitches written in the client's name, approved by
 * Hyphening and waiting for the client's OK before anyone sends them.
 */
router.get('/:token/outreach-reviews', portalAuth, (req, res) => {
  try {
    res.json({ items: clientReviews(req.portalClient.id) });
  } catch (err) {
    console.error('[PORTAL] Get outreach reviews error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/** POST /api/portal/:token/outreach-reviews/:id/approve — { email_body?, note? }: the client may reword it. */
router.post('/:token/outreach-reviews/:id/approve', portalAuth, (req, res) => {
  const r = clientApproveProspect(parseInt(req.params.id, 10), req.portalClient.id, req.body || {});
  if (r.status === 200) logAction({ actorId: null, actorEmail: req.portalClient.contact_email, action: 'client_approve_outreach', entityType: 'outreach_prospect', entityId: parseInt(req.params.id, 10), diff: { client: req.portalClient.name } });
  res.status(r.status).json(r.status === 200 ? { success: true } : { error: r.error });
});

/** POST /api/portal/:token/outreach-reviews/:id/changes — { note }: back to Hyphening with the note. */
router.post('/:token/outreach-reviews/:id/changes', portalAuth, (req, res) => {
  const r = clientRequestChanges(parseInt(req.params.id, 10), req.portalClient.id, req.body?.note);
  res.status(r.status).json(r.status === 200 ? { success: true } : { error: r.error });
});

/**
 * POST /api/portal/:token/comments/sync
 * Trigger a manual comment sync for this client's posted content
 */
router.post('/:token/comments/sync', portalAuth, async (req, res) => {
  try {
    const recentPosts = db.prepare(`
      SELECT t.*
      FROM marketing_content_tracker t
      WHERE t.client_id = ?
        AND t.status = 'Posted'
        AND (t.link IS NOT NULL OR t.platform_post_id IS NOT NULL OR t.instagram_media_id IS NOT NULL OR t.youtube_video_id IS NOT NULL)
    `).all(req.portalClient.id);

    let synced = 0, removed = 0;
    for (const post of recentPosts) {
      try {
        const r = await syncPostComments(req.portalClient.id, post);
        synced += r.added;
        removed += r.removed;
      } catch (err) {
        console.error(`[PORTAL-COMMENTS] Sync failed for post #${post.id}:`, err.message);
      }
    }

    res.json({ success: true, synced, removed, postsChecked: recentPosts.length });
  } catch (err) {
    console.error('[PORTAL-COMMENTS] Manual sync error:', err.message);
    res.status(500).json({ error: 'Failed to sync comments' });
  }
});

/**
 * GET /api/portal/:token/comments
 * Fetch cached social comments for client inbox
 */
router.get('/:token/comments', portalAuth, (req, res) => {
  try {
    // Answered comments leave the inbox; ?replied=1 lists them instead.
    const replied = req.query.replied === '1';
    const comments = db.prepare(`
      SELECT sc.*, ct.title AS post_title,
             ct.link AS post_link, ct.instagram_link AS post_instagram_link, ct.youtube_link AS post_youtube_link
      FROM social_comments sc
      LEFT JOIN marketing_content_tracker ct ON sc.content_id = ct.id
      WHERE sc.client_id = ? AND sc.replied_at IS ${replied ? 'NOT NULL' : 'NULL'}
      ORDER BY ${replied ? 'sc.replied_at' : 'sc.created_at'} DESC
      LIMIT 50
    `).all(req.portalClient.id);

    res.json({ success: true, comments });
  } catch (err) {
    console.error('[PORTAL-COMMENTS] Fetch error:', err.message);
    res.status(500).json({ error: 'Failed to fetch comments' });
  }
});

/**
 * POST /api/portal/:token/comments/reply
 * Reply to a social comment via Composio
 */
router.post('/:token/comments/reply', portalAuth, async (req, res) => {
  try {
    const { commentId, replyText, platform = 'instagram' } = req.body;
    if (!commentId || !replyText) {
      return res.status(400).json({ error: 'commentId and replyText are required' });
    }

    let result = null;
    if (process.env.COMPOSIO_API_KEY) {
      result = await replyToComment(req.portalClient.id, platform, commentId, replyText);
    } else {
      console.log(`[PORTAL-COMMENTS] [MOCK] Dry-run reply to comment ${commentId}: "${replyText}"`);
      result = { success: true, mock: true };
    }

    db.prepare(`UPDATE social_comments SET replied_at = CURRENT_TIMESTAMP, reply_text = ?
                WHERE comment_id = ? AND client_id = ?`).run(replyText, String(commentId), req.portalClient.id);

    res.json({ success: true, result });
  } catch (err) {
    console.error('[PORTAL-COMMENTS] Reply error:', err.message);
    res.status(500).json({ error: err.message || 'Failed to reply to comment' });
  }
});

/**
 * GET /api/portal/:token/invoices
 * This client's own invoices from Hyphening (never drafts), and a short note
 * when one is due or overdue. Staff side: src/routes/accounts.js.
 */
router.get('/:token/invoices', portalAuth, (req, res) => {
  try {
    const clientId = req.portalClient.id;
    const invoices = listInvoices(db, { clientId })
      .filter(i => i.status !== 'draft')
      .map(i => ({
        id: i.id, invoice_no: i.invoice_no, status: i.status, description: i.description, issued_on: i.issued_on,
        due_on: i.due_on, total_text: i.total_text, balance_text: i.balance_text, balance_paise: i.balance_paise,
        overdue: i.overdue, days_overdue: i.days_overdue, paid_at: i.paid_at,
      }));
    res.json({ invoices, notice: portalNotice(db, clientId) });
  } catch (err) {
    console.error('[PORTAL] invoices failed:', err.message);
    res.status(500).json({ error: 'Could not load invoices' });
  }
});

/** GET /api/portal/:token/invoices/:id/pdf: one of this client's own invoices only. */
router.get('/:token/invoices/:id/pdf', portalAuth, async (req, res) => {
  try {
    let inv;
    try { inv = getInvoice(db, Number(req.params.id)); } catch { inv = null; }
    if (!inv || inv.client_id !== req.portalClient.id || inv.status === 'draft') return res.status(404).json({ error: 'Not found' });
    const pdf = await renderInvoicePdf(invoiceModel(db, inv));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${invoiceFilename(inv, inv.client_name)}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(pdf);
  } catch (err) {
    console.error('[PORTAL] invoice pdf failed:', err.message);
    res.status(500).json({ error: 'Could not make the PDF' });
  }
});

export default router;
