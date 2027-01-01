/**
 * Backlink outreach, mounted at /api/outreach: the SEO Monitor's Outreach
 * section. 007 approves, rejects and assigns; the social media manager can
 * reword an email while it waits for approval; the assigned staff member marks
 * an email sent and records the outcome. Clients with sending on have it sent
 * by src/services/outreachSending.js.
 * Logic lives in src/services/outreach.js.
 */

import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { logAction } from '../services/auditLogger.js';
import { pushRunSignal } from '../services/macConnector.js';
import {
  outreachReport, editProspect, approveProspect, rejectProspect, markSent, markOutcome, queueOutreachRuns, setSetting, outreachCc,
  addQuoteRequest, deadUrlOf, OUTREACH_ROLES, OUTREACH_EDIT_ROLES,
} from '../services/outreach.js';
import { deadLinkState } from '../services/deadLink.js';
import { saveSending, sendSample, takeByHand } from '../services/outreachSending.js';

const router = Router();
router.use(authenticate);

// Everyone but the video editor login.
const STAFF = OUTREACH_ROLES;
const reply = (res, r, body = {}) => (r.status === 200 ? res.json({ success: true, ...body, ...(r.prospect ? { prospect: r.prospect } : {}) }) : res.status(r.status).json({ error: r.error }));

/** GET /api/outreach — admins see everything; staff see what is assigned to them. */
router.get('/', authorize(...STAFF), (req, res) => {
  try {
    res.json(outreachReport(req.user));
  } catch (err) {
    console.error('[OUTREACH] Report error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/** POST /api/outreach/run — { client_id? } find prospects now, without waiting for the weekly run. */
router.post('/run', authorize('admin'), (req, res) => {
  const { queued, skipped } = queueOutreachRuns({ by: req.user.email, clientId: parseInt(req.body?.client_id, 10) || null });
  if (!queued.length) return res.status(409).json({ error: skipped.map((s) => `${s.client_name}: ${s.reason}`).join('; ') || 'No client has SEO on' });
  const online = pushRunSignal('outreach');
  res.json({ queued, connector_online: online });
});

/**
 * POST /api/outreach/quote-requests — { client_id, request_text, source, url?, outlet?,
 * contact_name?, contact_email?, deadline? }: a journalist's request; the Mac drafts the answer.
 */
router.post('/quote-requests', authorize(...STAFF), (req, res) => {
  const r = addQuoteRequest(req.body || {}, req.user);
  if (r.status !== 200) return reply(res, r);
  logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'outreach_quote_request', entityType: 'outreach_prospect', entityId: r.prospect.id });
  const online = pushRunSignal('quotes');
  reply(res, r, { connector_online: online });
});

/** PUT /api/outreach/cc — { emails: "a@x.com, b@x.com" } internal staff CC'd on every outreach email. */
router.put('/cc', authorize('admin'), (req, res) => {
  setSetting('outreach_cc', String(req.body?.emails || '').slice(0, 1000), req.user.email);
  res.json({ cc: outreachCc() });
});

/** PUT /api/outreach/sending/:clientId — { mode: off|test|live, mailbox_ids, per_mailbox } */
router.put('/sending/:clientId', authorize('admin'), (req, res) => {
  const clientId = parseInt(req.params.clientId, 10);
  const r = saveSending(clientId, req.body || {}, req.user.email);
  if (r.status === 200) logAction({ actorId: req.user.id, actorEmail: req.user.email, action: `outreach_sending_${r.state.mode}`, entityType: 'client', entityId: clientId });
  reply(res, r, { state: r.state });
});

/** POST /api/outreach/:id/sample — { to }: one real email to a colleague on the staff list. */
router.post('/:id/sample', authorize('admin'), async (req, res) => {
  try {
    const r = await sendSample(parseInt(req.params.id, 10), req.body?.to);
    if (r.status === 200) logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'outreach_sample', entityType: 'outreach_prospect', entityId: parseInt(req.params.id, 10) });
    reply(res, r, { from: r.from });
  } catch (err) {
    console.error('[OUTREACH] Sample error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/** POST /api/outreach/:id/by-hand — a person sends this one. */
router.post('/:id/by-hand', authorize(...STAFF), (req, res) => reply(res, takeByHand(parseInt(req.params.id, 10))));

/** PATCH /api/outreach/:id — { email_subject, email_body, contact_email, seen_at }: reword it, without approving. */
router.patch('/:id', authorize(...OUTREACH_EDIT_ROLES), (req, res) => {
  const r = editProspect(parseInt(req.params.id, 10), req.body || {}, req.user);
  if (r.status === 200) logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'outreach_edited', entityType: 'outreach_prospect', entityId: r.prospect.id });
  reply(res, r);
});

/** Answers { confirm } instead, unless link_checked is set, when the link the email calls dead works now. */
router.post('/:id/approve', authorize('admin'), async (req, res) => {
  try {
    const deadUrl = req.body?.link_checked ? null : deadUrlOf(parseInt(req.params.id, 10));
    if (deadUrl && await deadLinkState(deadUrl) === 'works') {
      return res.json({ confirm: `This email says a link is dead, but it opens now:\n\n${deadUrl}\n\nApprove it anyway?` });
    }
    const r = approveProspect(parseInt(req.params.id, 10), req.body || {}, req.user);
    if (r.status === 200) logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'outreach_approved', entityType: 'outreach_prospect', entityId: r.prospect.id });
    reply(res, r);
  } catch (err) {
    console.error('[OUTREACH] Approve error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/:id/reject', authorize('admin'), (req, res) => reply(res, rejectProspect(parseInt(req.params.id, 10))));

router.post('/:id/sent', authorize(...STAFF), (req, res) => reply(res, markSent(parseInt(req.params.id, 10), req.user)));

/** POST /api/outreach/:id/outcome — { outcome: replied|won|lost, live_url?, note? } */
router.post('/:id/outcome', authorize(...STAFF), (req, res) => reply(res, markOutcome(parseInt(req.params.id, 10), req.body || {}, req.user)));

export default router;
