/**
 * Manual tasks tab (src/services/manualTasks.js). A task's :key is an SEO
 * finding id, or 'ads-<id>' for an ads finding, as in the Site changes routes.
 *
 *   GET  /api/manual-tasks?client_id=10   tasks grouped by area, plus the
 *        backlink gap status of each approved competitor
 *   POST /api/manual-tasks/:key/assign    { assigned_to: email | null }
 *   POST /api/manual-tasks/:key/done      { note? }
 *   POST /api/manual-tasks/:key/skip      { reason }
 *
 * The night check of directory and placement sites (src/services/siteChecks.js),
 * each with { client_id }:
 *   POST /api/manual-tasks/site-checks/queue       check this client's next sites now
 *   POST /api/manual-tasks/site-checks/decide      { ids, decision: 'keep' | 'skip' }
 *   POST /api/manual-tasks/site-checks/reopen      { id }
 *   POST /api/manual-tasks/site-checks/auto-close  { on }
 *   POST /api/manual-tasks/site-checks/waiting     { id, waiting_for | null, note? }
 *   POST /api/manual-tasks/site-checks/account     { id, vault }  the vault's name, never a password
 *   GET  /api/manual-tasks/morning                 the sections for all clients
 *   POST /api/manual-tasks/site-checks/prepare     prepare this client's sign-up forms now
 *   POST /api/manual-tasks/site-checks/details     { details, draft?: { at, logo } }  what the forms ask about the client
 *   GET  /api/manual-tasks/preps/:id/shot          the prepared form's screenshot
 *   POST /api/manual-tasks/site-checks/draft-details  find details on the client's own website
 *
 * Business details, on the Clients page and in a directory's task
 * (src/services/listingDetails.js):
 *   GET    /api/manual-tasks/details           what each client still lacks
 *   GET    /api/manual-tasks/details/:id       one client's details and website suggestions
 *   GET    /api/manual-tasks/details/:id/logo  the uploaded logo, or with ?found=1 the one on the website
 *   POST   /api/manual-tasks/details/:id/logo  multipart, file
 *   DELETE /api/manual-tasks/details/:id/logo
 *
 * The nightly Google check (src/services/googleChecks.js), an admin's:
 *   POST /api/manual-tasks/google-checks/run     { client_id }  check this client now
 *   POST /api/manual-tasks/google-checks/reopen  { client_id, id }  a task it closed
 *
 * For the form filler extension, on the pages behind a directory's sign-in
 * (src/services/pageForms.js):
 *   POST /api/manual-tasks/page-forms/ask       { client_id, domain, fields }
 *   GET  /api/manual-tasks/page-forms/logo      ?client_id  the logo picture
 *   GET  /api/manual-tasks/page-forms/:id       ?client_id  the answers so far
 * queue and auto-close are an admin's. A directory lead may do the rest and
 * assign, for directories that cost nothing (siteChecks.js decides).
 *
 * "Fix tonight" on a site change uses the existing
 * POST /api/seo-night/recommendations/:id/fix-tonight.
 */

import { Router } from 'express';
import multer from 'multer';
import { authenticate, authorize } from '../middleware/auth.js';
import { logAction } from '../services/auditLogger.js';
import { listManualTasks, assignManualTask, closeManualTask, assignees } from '../services/manualTasks.js';
import { OUTREACH_ROLES } from '../services/outreach.js';
import { googleChecksFor, checkClient, reopenChecked } from '../services/googleChecks.js';
import { gapStatusByCompetitor } from '../services/backlinkGap.js';
import {
  siteChecksFor, queueSiteChecks, decideSites, reopenSite, setAutoClose, rememberSkip, morningView, setWaiting, setAccount,
  isDirectoryTask, isAdminRole, canLeadDirectories, LEAD_ROLES,
} from '../services/siteChecks.js';
import { queuePreps, withPreps, prepShot } from '../services/signupPrep.js';
import { saveListingDetails, listingDetails, missingDetails, uploadedLogo, saveLogo, removeLogo, MAX_LOGO_BYTES } from '../services/listingDetails.js';
import { queueDraft, draftFor, draftLogo, acceptDraft } from '../services/listingDrafts.js';
import { askPage, pageForm, logoFile } from '../services/pageForms.js';
import { pushRunSignal, connectorStatus } from '../services/macConnector.js';
import db from '../../database.js';

const router = Router();
router.use(authenticate);

// Everyone but the video editor login (same as Outreach).
const STAFF = OUTREACH_ROLES;

router.get('/', authorize(...STAFF, 'api_readonly'), (req, res) => {
  const clientId = Number(req.query.client_id);
  if (!Number.isInteger(clientId) || clientId <= 0) return res.status(400).json({ error: 'client_id is required' });
  try {
    const gap = gapStatusByCompetitor(clientId);
    const backlinkGap = db.prepare("SELECT domain, label FROM client_competitors WHERE client_id = ? AND status = 'approved' ORDER BY domain")
      .all(clientId).map((c) => ({ ...c, gap: gap[c.domain] || null }));
    res.json({ ...listManualTasks(clientId), backlink_gap: backlinkGap, site_checks: siteChecksFor(clientId), google: googleChecksFor(clientId), can_lead: canLeadDirectories(req.user.role) });
  } catch (err) {
    console.error('[MANUAL TASKS] list failed:', err.message);
    res.status(500).json({ error: 'Could not load manual tasks' });
  }
});

router.get('/morning', authorize(...STAFF, 'api_readonly'), (req, res) => {
  try {
    res.json({ ...withPreps(morningView()), assignees: assignees(), can_lead: canLeadDirectories(req.user.role), is_admin: isAdminRole(req.user.role) });
  } catch (err) {
    console.error('[MANUAL TASKS] morning failed:', err.message);
    res.status(500).json({ error: 'Could not load the directory sections' });
  }
});

router.get('/preps/:id/shot', authorize(...STAFF), (req, res) => {
  const shot = prepShot(req.params.id);
  if (!shot) return res.status(404).json({ error: 'No screenshot' });
  res.set('Cache-Control', 'private, no-store').type('image/jpeg').send(shot);
});

const clientOf = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

const LEADS = authorize('admin', ...LEAD_ROLES);
const logoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_LOGO_BYTES, files: 1 } }).single('file');

router.get('/details', LEADS, (req, res) => res.json({ missing: missingDetails() }));

router.get('/details/:id', LEADS, (req, res) => {
  const clientId = clientOf(req.params.id);
  if (!clientId || !db.prepare('SELECT 1 FROM crm_clients WHERE id = ?').get(clientId)) return res.status(404).json({ error: 'No such client' });
  res.json({ ...listingDetails(clientId), draft: draftFor(clientId), mac_online: connectorStatus().online });
});

router.get('/details/:id/logo', LEADS, (req, res) => {
  const logo = (req.query.found ? draftLogo : uploadedLogo)(clientOf(req.params.id));
  if (!logo) return res.status(404).json({ error: 'No logo uploaded' });
  res.set('Cache-Control', 'private, no-store').type(logo.type).send(logo.data);
});

const logLogo = (req, action) => logAction({ actorId: req.user.id, actorEmail: req.user.email, action, entityType: 'client', entityId: clientOf(req.params.id) });

router.post('/details/:id/logo', LEADS, (req, res) => logoUpload(req, res, (err) => {
  if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'The logo must be under 3 MB' : 'The logo could not be read' });
  const result = saveLogo(clientOf(req.params.id), req.file?.buffer, req.user.email);
  if (result.status === 200) logLogo(req, 'client_logo_save');
  send(res, result);
}));

router.delete('/details/:id/logo', LEADS, (req, res) => {
  const result = removeLogo(clientOf(req.params.id));
  logLogo(req, 'client_logo_remove');
  send(res, result);
});

router.post('/page-forms/ask', authorize('admin', ...LEAD_ROLES), (req, res) => {
  const clientId = clientOf(req.body?.client_id);
  if (!clientId) return res.status(400).json({ error: 'client_id is required' });
  try {
    const { status, error, queued, ...data } = askPage(clientId, req.body, req.user.email, { lead: !isAdminRole(req.user.role) });
    if (status !== 200) return res.status(status).json({ error });
    if (queued) pushRunSignal('signup_prep');
    logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'page_form_ask', entityType: 'client', entityId: clientId, diff: { domain: String(req.body.domain).slice(0, 120), form: data.form?.id || null } });
    res.json({ ...data, mac_online: connectorStatus().online });
  } catch (err) {
    console.error('[MANUAL TASKS] page form ask failed:', err.message);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

router.get('/page-forms/logo', authorize('admin', ...LEAD_ROLES), async (req, res) => {
  const clientId = clientOf(req.query.client_id);
  if (!clientId) return res.status(400).json({ error: 'client_id is required' });
  const logo = await logoFile(clientId);
  if (logo.status !== 200) return res.status(logo.status).json({ error: logo.error });
  res.set('Cache-Control', 'private, no-store').type(logo.type).send(logo.data);
});

router.get('/page-forms/:id', authorize('admin', ...LEAD_ROLES), (req, res) => {
  const { status, error, form } = pageForm(req.params.id, clientOf(req.query.client_id));
  if (status !== 200) return res.status(status).json({ error });
  res.json({ form, mac_online: connectorStatus().online });
});

/** The nightly Google check, for one client now. Read-only at Google; runs whatever the switch says. */
router.post('/google-checks/run', authorize('admin'), async (req, res) => {
  const clientId = clientOf(req.body?.client_id);
  if (!clientId || !db.prepare('SELECT 1 FROM crm_clients WHERE id = ?').get(clientId)) return res.status(404).json({ error: 'No such client' });
  try {
    const result = await checkClient(clientId);
    if (!result) return res.status(409).json({ error: 'This client is being checked already' });
    logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'google_checks_run', entityType: 'client', entityId: clientId, diff: result });
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error('[MANUAL TASKS] google check failed:', err.message);
    res.status(500).json({ error: 'The check could not finish' });
  }
});

router.post('/google-checks/reopen', authorize('admin'), (req, res) => {
  const clientId = clientOf(req.body?.client_id);
  const result = reopenChecked(clientId, req.body?.id);
  if (result.status === 200) logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'google_check_reopen', entityType: 'manual_task', entityId: req.body.id, diff: { client_id: clientId } });
  send(res, result);
});

const log = (req, action, diff) => logAction({ actorId: req.user.id, actorEmail: req.user.email, action, entityType: 'manual_task', entityId: req.params.key, diff });

function send(res, result) {
  return result.status === 200 ? res.json({ ok: true }) : res.status(result.status).json({ error: result.error });
}

router.post('/:key/assign', authorize('admin', ...LEAD_ROLES), (req, res) => {
  if (!isAdminRole(req.user.role) && !isDirectoryTask(req.params.key)) return res.status(403).json({ error: 'You can only assign directory tasks' });
  const result = assignManualTask(req.params.key, req.body?.assigned_to || null);
  if (result.status === 200) log(req, 'manual_task_assign', { to: req.body?.assigned_to || null });
  send(res, result);
});

router.post('/:key/done', authorize(...STAFF), (req, res) => {
  const result = closeManualTask(req.params.key, 'done', { note: req.body?.note, user: req.user });
  if (result.status === 200) log(req, 'manual_task_done');
  send(res, result);
});

router.post('/:key/skip', authorize(...STAFF), (req, res) => {
  const result = closeManualTask(req.params.key, 'skip', { note: req.body?.reason, user: req.user });
  if (result.status === 200) {
    rememberSkip(req.params.key, req.user.email);
    log(req, 'manual_task_skip', { reason: req.body?.reason });
  }
  send(res, result);
});

/** One site-check action for the client in the body, logged when it worked. */
function siteAction(name, roles, act) {
  router.post(`/site-checks/${name}`, authorize(...roles), (req, res) => {
    const clientId = Number(req.body?.client_id);
    if (!Number.isInteger(clientId) || clientId <= 0) return res.status(400).json({ error: 'client_id is required' });
    try {
      const { status, error, ...data } = act(clientId, req.body, req.user.email, { lead: !isAdminRole(req.user.role) });
      if (status !== 200) return res.status(status).json({ error });
      const { client_id, ...diff } = req.body;
      logAction({ actorId: req.user.id, actorEmail: req.user.email, action: `site_checks_${name}`, entityType: 'client', entityId: clientId, diff });
      res.json({ ok: true, ...data });
    } catch (err) {
      console.error(`[MANUAL TASKS] site-checks ${name} failed:`, err.message);
      res.status(500).json({ error: 'Something went wrong' });
    }
  });
}

siteAction('queue', ['admin'], (clientId, _body, by) => {
  const result = queueSiteChecks({ by, clientId });
  if (result.queued) pushRunSignal('site_check');
  return { status: 200, ...result };
});
siteAction('decide', LEAD_ROLES, (clientId, body, by, who) => decideSites(clientId, body.ids, body.decision, by, who));
siteAction('reopen', LEAD_ROLES, (clientId, body, by, who) => reopenSite(clientId, body.id, by, who));
siteAction('waiting', LEAD_ROLES, (clientId, body, _by, who) => setWaiting(clientId, body.id, body.waiting_for, body.note, who));
siteAction('account', LEAD_ROLES, (clientId, body, by, who) => setAccount(clientId, body.id, body.vault, by, who));
siteAction('prepare', LEAD_ROLES, (clientId, _body, by) => {
  const result = queuePreps({ by, clientId });
  if (result.queued) pushRunSignal('signup_prep');
  return { status: 200, ...result };
});
siteAction('details', LEAD_ROLES, (clientId, body, by) => {
  const result = saveListingDetails(clientId, body.details, by);
  if (result.status === 200 && body.draft) acceptDraft(clientId, body.draft, by);
  return result;
});
siteAction('draft-details', LEAD_ROLES, (clientId, _body, by) => {
  const result = queueDraft(clientId, by);
  if (result.queued) pushRunSignal('signup_prep');
  return result;
});
siteAction('auto-close', ['admin'], (clientId, body, by) => setAutoClose(clientId, body.on === true, by));

export default router;
