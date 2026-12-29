/**
 * The Client Brain, cold outbound and the shared monitor cards, mounted at
 * /api/clients: /:id/brain..., /:id/outbound/..., /:id/growth/...
 *
 * Reads: admins and social media managers. Changes, runs and lead decisions:
 * admins. The client edits its own Brain and outbound setup from the portal
 * (src/routes/portal.js); sending and booking tools post events to
 * /api/outbound/events (src/routes/outboundEvents.js).
 *
 * Logic: src/services/clientBrain.js, coldOutbound.js, growth.js.
 */

import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { logAction } from '../services/auditLogger.js';
import { pushRunSignal } from '../services/macConnector.js';
import { BRAIN_SECTIONS, getBrain, saveBrain, listBrainVersions, restoreBrainVersion, renderBrainMarkdown } from '../services/clientBrain.js';
import {
  getOutboundSettings, saveOutboundSettings, rotateEventsKey, listSuppression, addSuppression, removeSuppression,
  listLeads, leadStats, updateLead, decideLead, recordEvent, listEvents, exportApprovedCsv,
  MAILBOX_PROVIDERS, SENDING_TOOLS, BOOKING_METHODS, DATA_SOURCES, SUPPRESSION_REASONS, EVENT_TYPES, DEFAULT_EXCLUDED,
} from '../services/coldOutbound.js';
import {
  cardsFor, queueGrowthRun, queueReplyRuns, cancelGrowthRun, getGrowthRun, applyGrowthRun, askGapReply, replyBlock, MONITORS,
} from '../services/growth.js';
import { listGaps, decideGap } from '../services/audienceGaps.js';
import { listReplies, removeReply, replyPace, updateReply } from '../services/gapReplies.js';
import { listRecommendations, closeGrowthTask, reopenGrowthTask, setGrowthTaskKind } from '../services/growthTasks.js';
import { contextFor, listCompetitorSuggestions, approvedCompetitors, decideCompetitor } from '../services/marketingContext.js';
import { titanState, setSendSwitches, saveMailbox, testMailbox } from '../services/outboundTitan.js';
import { askForDraft, holdReply, replySettings, saveReplySettings, sendReply, takeLead, withReplies } from '../services/outboundReplies.js';
import { withMeetingEmails } from '../services/outboundMeetingEmails.js';
import { emailOlderEnquiries, enquiryState, saveEnquirySettings } from '../services/enquiryEmails.js';
import { approveLead, startFollowUp, finishFollowUp } from '../services/outboundFollowUps.js';
import { importLeads } from '../services/outboundImport.js';
import db from '../../database.js';

const router = Router();
router.use(authenticate);

const READ = ['admin', 'ops_social_media_manager'];
const who = (req) => req.user?.email || req.user?.name || 'admin';
const id = (req) => parseInt(req.params.id, 10);
const send = (res, r, pick) => (r.status === 200 ? res.json({ success: true, ...(pick ? pick(r) : r) }) : res.status(r.status).json({ error: r.error, ...(r.missing ? { missing: r.missing } : {}) }));
const audit = (req, action, entityType, diff) => logAction({ actorId: req.user.id, actorEmail: req.user.email, action, entityType, entityId: id(req), diff, ip: req.ip });
const exists = (clientId) => !!db.prepare('SELECT 1 FROM crm_clients WHERE id = ?').get(clientId);
const guard = (fn) => (req, res) => {
  try {
    if (!exists(id(req))) return res.status(404).json({ error: 'Client not found' });
    return fn(req, res);
  } catch (err) {
    console.error(`[GROWTH] ${req.method} ${req.originalUrl}:`, err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

// ------------------------------------------------------------ Brain

router.get('/:id/brain', authorize(...READ), guard((req, res) => {
  res.json({ brain: getBrain(id(req)), sections: BRAIN_SECTIONS, versions: listBrainVersions(id(req), 10) });
}));

router.put('/:id/brain', authorize('admin'), guard((req, res) => {
  const { sections, claims, learnings } = req.body || {};
  const r = saveBrain(id(req), { sections, claims, learnings }, { by: who(req), note: req.body?.note });
  if (r.status === 200 && !r.unchanged) audit(req, 'client_brain_save', 'client_brain', { version: r.brain.version });
  send(res, r, (x) => ({ brain: x.brain, unchanged: !!x.unchanged }));
}));

router.post('/:id/brain/restore/:version', authorize('admin'), guard((req, res) => {
  const r = restoreBrainVersion(id(req), parseInt(req.params.version, 10), who(req));
  if (r.status === 200) audit(req, 'client_brain_restore', 'client_brain', { from_version: req.params.version, version: r.brain.version });
  send(res, r, (x) => ({ brain: x.brain }));
}));

/** The doc a marketing-skills run reads, as plain text. */
router.get('/:id/brain/markdown', authorize(...READ), guard((req, res) => {
  res.type('text/markdown').send(renderBrainMarkdown(id(req)));
}));

// ------------------------------------------------------------ outbound setup

router.get('/:id/outbound/settings', authorize(...READ), guard((req, res) => {
  const c = db.prepare('SELECT outbound_enabled, client_group, website_url FROM crm_clients WHERE id = ?').get(id(req));
  res.json({
    settings: getOutboundSettings(id(req)), outbound_enabled: !!c.outbound_enabled, client_group: c.client_group, website_url: c.website_url,
    options: { mailbox_providers: MAILBOX_PROVIDERS, sending_tools: SENDING_TOOLS, booking_methods: BOOKING_METHODS, data_sources: DATA_SOURCES, suppression_reasons: SUPPRESSION_REASONS, default_excluded: DEFAULT_EXCLUDED },
  });
}));

router.put('/:id/outbound/settings', authorize('admin'), guard((req, res) => {
  const r = saveOutboundSettings(id(req), req.body || {}, who(req));
  if (r.status === 200) audit(req, 'outbound_settings_save', 'outbound_settings', { keys: Object.keys(req.body || {}) });
  send(res, r, (x) => ({ settings: x.settings }));
}));

/** A new key for the sending and booking tools. Shown once; the old one stops working. */
router.post('/:id/outbound/events-key', authorize('admin'), guard((req, res) => {
  const r = rotateEventsKey(id(req));
  if (r.status === 200) audit(req, 'outbound_events_key_rotate', 'outbound_settings', {});
  send(res, r, (x) => ({ events_key: x.events_key }));
}));

router.get('/:id/outbound/suppression', authorize(...READ), guard((req, res) => res.json({ entries: listSuppression(id(req)) })));

router.post('/:id/outbound/suppression', authorize('admin'), guard((req, res) => {
  const r = addSuppression(id(req), req.body?.entries, { reason: req.body?.reason || 'do_not_contact', source: who(req) });
  if (r.status === 200 && r.added) audit(req, 'outbound_suppression_add', 'outbound_suppression', { added: r.added, reason: req.body?.reason });
  send(res, r);
}));

router.delete('/:id/outbound/suppression/:entryId', authorize('admin'), guard((req, res) => {
  const r = removeSuppression(id(req), parseInt(req.params.entryId, 10));
  if (r.status === 200) audit(req, 'outbound_suppression_remove', 'outbound_suppression', { entry: req.params.entryId });
  send(res, r);
}));

// ------------------------------------------------------------ leads

router.get('/:id/outbound/leads', authorize(...READ), guard((req, res) => {
  res.json({ leads: withMeetingEmails(id(req), withReplies(id(req), listLeads(id(req), { status: req.query.status }))), stats: leadStats(id(req)) });
}));

router.patch('/:id/outbound/leads/:leadId', authorize('admin'), guard((req, res) => {
  send(res, updateLead(id(req), parseInt(req.params.leadId, 10), req.body || {}), (x) => ({ lead: x.lead }));
}));

router.post('/:id/outbound/leads/:leadId/decide', authorize('admin'), guard((req, res) => {
  const leadId = parseInt(req.params.leadId, 10);
  const followUp = req.body?.follow_up === true;
  const r = req.body?.decision === 'approve' ? approveLead(id(req), leadId, who(req), { followUp }) : decideLead(id(req), leadId, req.body?.decision, who(req));
  if (r.status === 200) audit(req, `outbound_lead_${req.body?.decision}`, 'outbound_lead', { lead: req.params.leadId, follow_up: followUp, phone: !!r.phone_queued });
  if (r.phone_queued) pushRunSignal('growth');
  send(res, r, (x) => ({ lead: x.lead, phone_queued: !!x.phone_queued, warning: x.warning }));
}));

/** Follow a lead up by phone: { done: true } ticks the call off; otherwise adds it and looks the number up if there is none. */
router.post('/:id/outbound/leads/:leadId/follow-up', authorize('admin'), guard((req, res) => {
  const leadId = parseInt(req.params.leadId, 10);
  const done = req.body?.done === true;
  const r = done ? finishFollowUp(id(req), leadId) : startFollowUp(id(req), leadId, who(req));
  if (r.status === 200) audit(req, done ? 'outbound_follow_up_done' : 'outbound_follow_up', 'outbound_lead', { lead: req.params.leadId, phone: !!r.phone_queued });
  if (r.phone_queued) pushRunSignal('growth');
  send(res, r, (x) => ({ lead: x.lead, phone_queued: !!x.phone_queued }));
}));

// ------------------------------------------------------------ answers to replies (outboundReplies.js)

/** { on?, auto?, hours? }: whether Claude drafts when a reply arrives, whether it may send without approval, and when meetings can be. */
router.put('/:id/outbound/reply-assist', authorize('admin'), guard((req, res) => {
  const r = saveReplySettings(id(req), { on: req.body?.on, auto: req.body?.auto, hours: req.body?.hours }, who(req));
  if (r.status === 200) audit(req, 'outbound_reply_assist', 'outbound_settings', { on: r.replies.on, auto: r.replies.auto });
  send(res, r);
}));

/** { note? }: have Claude write a new draft, with what a person wants said. */
router.post('/:id/outbound/leads/:leadId/draft', authorize('admin'), guard((req, res) => {
  const r = askForDraft(id(req), parseInt(req.params.leadId, 10), req.body?.note);
  if (r.status !== 200) return send(res, r);
  audit(req, 'outbound_reply_ask', 'outbound_lead', { lead: req.params.leadId });
  queueReplyRuns();
  return res.json({ success: true, starts: pushRunSignal('growth') ? 'now' : 'when the Mac connects' });
}));

/** { take }: a person answers this lead themselves, or hands it back. */
router.post('/:id/outbound/leads/:leadId/take', authorize('admin'), guard((req, res) => {
  const r = takeLead(id(req), parseInt(req.params.leadId, 10), req.body?.take !== false, who(req));
  if (r.status === 200) audit(req, 'outbound_reply_take', 'outbound_lead', { lead: req.params.leadId, take: req.body?.take !== false });
  send(res, r);
}));

/** Stop an answer that is about to go out on its own; it then waits for approval. */
router.post('/:id/outbound/replies/:replyId/hold', authorize('admin'), guard((req, res) => {
  const r = holdReply(id(req), parseInt(req.params.replyId, 10));
  if (r.status === 200) audit(req, 'outbound_reply_hold', 'outbound_reply', { reply: req.params.replyId });
  send(res, r);
}));

/** The approval: { body } is the draft as the person left it. Emails the prospect. */
router.post('/:id/outbound/replies/:replyId/send', authorize('admin'), guard((req, res) => {
  sendReply(id(req), parseInt(req.params.replyId, 10), { body: req.body?.body }, who(req))
    .then((r) => {
      if (r.status === 200) audit(req, 'outbound_reply_send', 'outbound_reply', { reply: req.params.replyId, booked: r.booked });
      send(res, r);
    })
    .catch((err) => { console.error('[GROWTH] reply send:', err); res.status(500).json({ error: 'Internal server error' }); });
}));

/** Staff record what happened (a reply by phone, a meeting, won or lost). */
router.post('/:id/outbound/leads/:leadId/event', authorize('admin'), guard((req, res) => {
  const r = recordEvent(id(req), { lead_id: parseInt(req.params.leadId, 10), type: req.body?.type, detail: req.body?.detail, source: 'staff', meeting: req.body?.meeting, notify: req.body?.notify });
  send(res, r, (x) => ({ lead: x.lead }));
}));

router.get('/:id/outbound/events', authorize(...READ), guard((req, res) => res.json({ events: listEvents(id(req), req.query.limit), types: EVENT_TYPES })));

/**
 * A spreadsheet of contacts (CSV text) and one sequence template → leads to approve.
 * { csv, sequence: [{ day, subject, body }], preview } ; preview stores nothing.
 */
router.post('/:id/outbound/import', authorize('admin'), guard((req, res) => {
  const preview = req.body?.preview === true;
  importLeads(id(req), { csv: req.body?.csv, sequence: req.body?.sequence, preview })
    .then((r) => {
      if (r.status === 200 && !preview) audit(req, 'outbound_import', 'outbound_lead', { added: r.added, skipped: r.skipped.length });
      send(res, r);
    })
    .catch((err) => { console.error('[GROWTH] outbound import:', err); res.status(500).json({ error: 'Internal server error' }); });
}));

/** Approved leads as CSV for the sending tool. ?mark=1 also marks them in sequence. */
router.get('/:id/outbound/export.csv', authorize('admin'), guard((req, res) => {
  const mark = req.query.mark === '1';
  const { csv, count } = exportApprovedCsv(id(req), { markInSequence: mark, by: who(req) });
  audit(req, 'outbound_export', 'outbound_lead', { count, marked: mark });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="outbound-client-${id(req)}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
}));

// ------------------------------------------------------------ Titan sending (outboundTitan.js)

/** Dry run and pause, the client's mailboxes with today's sends and cap, what is still missing, the latest emails. */
router.get('/:id/outbound/titan', authorize(...READ), guard((req, res) => res.json({ ...titanState(id(req)), reply_assist: replySettings(id(req)), enquiries: enquiryState(id(req)) })));

/** { ids, subject, body }: one late email to people who wrote before those were turned on. Emails real people. */
router.post('/:id/outbound/enquiries/older', authorize('admin'), guard((req, res) => {
  const r = emailOlderEnquiries(id(req), req.body || {});
  if (r.status === 200) audit(req, 'outbound_enquiry_older', 'outbound_settings', { started: r.started, leads: req.body?.ids });
  send(res, r);
}));

/** { on?, emails?, mailbox? }: automatic emails to people who send an enquiry on our website (enquiryEmails.js). */
router.put('/:id/outbound/enquiries', authorize('admin'), guard((req, res) => {
  const r = saveEnquirySettings(id(req), { on: req.body?.on, emails: req.body?.emails, mailbox: req.body?.mailbox }, who(req));
  if (r.status === 200) audit(req, 'outbound_enquiry_emails', 'outbound_settings', { on: r.enquiries.on, wording_changed: !!req.body?.emails, mailbox: req.body?.mailbox?.email, password_changed: !!req.body?.mailbox?.password });
  send(res, r);
}));

/** { dry_run?, paused?, reply_alert_emails?, meeting_alert_emails? }: only an admin turns dry run off, pauses, or sets who gets alerts. */
router.put('/:id/outbound/titan', authorize('admin'), guard((req, res) => {
  const r = setSendSwitches(id(req), { dry_run: req.body?.dry_run, paused: req.body?.paused, reply_alert_emails: req.body?.reply_alert_emails, meeting_alert_emails: req.body?.meeting_alert_emails }, who(req));
  if (r.status === 200) audit(req, 'outbound_titan_switches', 'outbound_settings', { dry_run: req.body?.dry_run, paused: req.body?.paused, reply_alert_emails: req.body?.reply_alert_emails, meeting_alert_emails: req.body?.meeting_alert_emails });
  send(res, r, (x) => ({ state: x.state }));
}));

router.post('/:id/outbound/mailboxes', authorize('admin'), guard((req, res) => {
  const r = saveMailbox(id(req), req.body || {});
  if (r.status === 200) audit(req, 'outbound_mailbox_add', 'outbound_mailbox', { email: r.mailbox.email });
  send(res, r, (x) => ({ mailbox: x.mailbox }));
}));

router.put('/:id/outbound/mailboxes/:mailboxId', authorize('admin'), guard((req, res) => {
  const r = saveMailbox(id(req), req.body || {}, parseInt(req.params.mailboxId, 10));
  if (r.status === 200) audit(req, 'outbound_mailbox_edit', 'outbound_mailbox', { email: r.mailbox.email, password_changed: !!req.body?.password });
  send(res, r, (x) => ({ mailbox: x.mailbox }));
}));

/** Logs in to SMTP and IMAP and out again. Sends nothing. */
router.post('/:id/outbound/mailboxes/:mailboxId/test', authorize('admin'), guard((req, res) => {
  testMailbox(id(req), parseInt(req.params.mailboxId, 10))
    .then((r) => send(res, r))
    .catch((err) => { console.error('[GROWTH] mailbox test:', err); res.status(500).json({ error: 'Internal server error' }); });
}));

// ------------------------------------------------------------ cards and runs

router.get('/:id/growth/cards', authorize(...READ), guard((req, res) => {
  const monitor = MONITORS.includes(req.query.monitor) ? req.query.monitor : null;
  res.json({ cards: cardsFor(id(req), monitor) });
}));

router.post('/:id/growth/run/:card', authorize('admin'), guard((req, res) => {
  const r = queueGrowthRun(id(req), req.params.card, who(req));
  if (r.status !== 200) return send(res, r);
  audit(req, 'growth_run_queue', 'growth_run', { card: req.params.card, run: r.run.id });
  // The deliverability card needs no AI but still runs on the Mac with the others.
  const online = pushRunSignal('growth');
  return res.json({ success: true, run: r.run, starts: online ? 'now' : 'when the Mac connects' });
}));

router.post('/:id/growth/runs/:runId/cancel', authorize('admin'), guard((req, res) => send(res, cancelGrowthRun(id(req), parseInt(req.params.runId, 10)))));

router.get('/:id/growth/runs/:runId', authorize(...READ), guard((req, res) => {
  const run = getGrowthRun(id(req), parseInt(req.params.runId, 10));
  return run ? res.json({ run }) : res.status(404).json({ error: 'Run not found' });
}));

/** Put a run's Brain proposal into the Brain: { keys, claims } to choose (default: empty sections, every sourced claim). */
router.post('/:id/growth/runs/:runId/apply', authorize('admin'), guard((req, res) => {
  const r = applyGrowthRun(id(req), parseInt(req.params.runId, 10), { keys: req.body?.keys, claims: req.body?.claims }, who(req));
  if (r.status === 200) audit(req, 'growth_run_apply', 'client_brain', { run: req.params.runId, ...r.applied });
  send(res, r, (x) => ({ brain: x.brain, applied: x.applied }));
}));

router.get('/:id/growth/recommendations', authorize(...READ), guard((req, res) => {
  res.json({ recommendations: listRecommendations(id(req), { monitor: req.query.monitor, status: req.query.status ?? 'open' }) });
}));

/** { status: done | dismissed | open, note } closes or reopens it; { kind } moves it to another list. */
router.patch('/:id/growth/recommendations/:recId', authorize('admin'), guard((req, res) => {
  const rec = parseInt(req.params.recId, 10);
  const { status, note, kind } = req.body || {};
  const opts = { clientId: id(req), user: req.user, note };
  let r;
  if (kind !== undefined) r = setGrowthTaskKind(rec, kind, opts);
  else if (status === 'done') r = closeGrowthTask(rec, 'done', opts);
  else if (status === 'dismissed') r = closeGrowthTask(rec, 'skip', opts);
  else if (status === 'open') r = reopenGrowthTask(rec, opts);
  else r = { status: 400, error: 'status must be done, dismissed or open' };
  if (r.status === 200) audit(req, 'growth_recommendation_update', 'growth_recommendation', { rec, status, kind });
  send(res, r);
}));

// ------------------------------------------------------------ Gaps page (audienceGaps.js)

router.get('/:id/gaps', authorize('admin'), guard((req, res) => {
  const c = db.prepare('SELECT blog_enabled FROM crm_clients WHERE id = ?').get(id(req));
  res.json({ gaps: listGaps(id(req)), card: cardsFor(id(req), 'gaps')[0], blog_enabled: !!c.blog_enabled,
    replies: listReplies(id(req)), reply_setup: { ...replyBlock(id(req)), ...replyPace(id(req)) } });
}));

/** { status: post | saved | dismissed | open } */
router.patch('/:id/gaps/:gapId', authorize('admin'), guard((req, res) => {
  const r = decideGap(id(req), parseInt(req.params.gapId, 10), req.body?.status, who(req));
  if (r.status === 200) audit(req, 'audience_gap_decide', 'audience_gap', { gap: req.params.gapId, status: req.body?.status });
  send(res, r, (x) => ({ gap: x.gap }));
}));

/** { url, post_text }: draft a reply to one post. Nothing is posted by us. */
router.post('/:id/gaps/:gapId/replies', authorize('admin'), guard((req, res) => {
  const r = askGapReply(id(req), parseInt(req.params.gapId, 10), req.body || {}, who(req));
  if (r.status !== 200) return send(res, r);
  audit(req, 'gap_reply_ask', 'gap_reply', { reply: r.reply.id, url: r.reply.url });
  const online = pushRunSignal('growth');
  return res.json({ success: true, reply: r.reply, starts: online ? 'now' : 'when the Mac connects' });
}));

/** { body } | { posted, posted_url } */
router.patch('/:id/gap-replies/:replyId', authorize('admin'), guard((req, res) => {
  const r = updateReply(id(req), parseInt(req.params.replyId, 10), req.body || {}, who(req));
  if (r.status === 200 && req.body?.posted !== undefined) audit(req, req.body.posted ? 'gap_reply_posted' : 'gap_reply_unposted', 'gap_reply', { reply: r.reply.id, url: r.reply.posted_url });
  send(res, r, (x) => ({ reply: x.reply }));
}));

router.delete('/:id/gap-replies/:replyId', authorize('admin'), guard((req, res) => {
  const r = removeReply(id(req), parseInt(req.params.replyId, 10));
  if (r.status === 200) audit(req, 'gap_reply_remove', 'gap_reply', { reply: req.params.replyId });
  send(res, r);
}));

// ------------------------------------------------------------ in sync with the other pages

/** What a run would read from the other pages right now, and the competitor suggestions waiting. */
router.get('/:id/growth/context', authorize(...READ), guard((req, res) => {
  res.json({ ...contextFor(id(req)), suggestions: listCompetitorSuggestions(id(req)), competitors: approvedCompetitors(id(req)) });
}));

/** { decision: add | replace | reject, replaces: domain }. Changes the one list SEO, Ads, link outreach and Outbound share. */
router.post('/:id/growth/competitors/:competitorId/decide', authorize('admin'), guard((req, res) => {
  const r = decideCompetitor(id(req), parseInt(req.params.competitorId, 10), req.body?.decision, { replaces: req.body?.replaces });
  if (r.status === 200) audit(req, `competitor_${req.body.decision}`, 'client_competitor', { domain: r.domain, replaced: r.replaced });
  send(res, r, (x) => ({ domain: x.domain, replaced: x.replaced }));
}));

export default router;
