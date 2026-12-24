/**
 * Night SEO's admin side, mounted at /api/seo-night: the SEO Monitor's
 * "Last night" section, Deploy / Discard per client, and Fix tonight / Ignore
 * per recommendation. Logic lives in src/services/seoNight.js.
 *
 * Site changes (src/services/siteChanges.js), the three buckets per client:
 *   GET  /site-changes?client_id=10
 *   GET  /site-changes/by-hand        every client's site and blog work for a person
 *   POST /site-changes/:key/done      { note? }   :key a finding or '<bucket>-<client id>'
 *   POST /site-changes/:key/skip      { reason }
 *   POST /site-changes/retry-all      { client_id }  Fix tonight on the whole "Bot can retry" bucket
 */

import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { logAction } from '../services/auditLogger.js';
import { connectorStatus, lastNightConnection } from '../services/macConnector.js';
import { nightReport, requestDeploy, DEPLOY_WINDOW_IST, discardBatch, approveFixTonight, ignoreRecommendation } from '../services/seoNight.js';
import { listSiteChanges, listByHand, closeSiteChange, retryAllTonight } from '../services/siteChanges.js';

const router = Router();
router.use(authenticate);

/** GET /api/seo-night/report — per SEO-on client: last night's runs, fixes, needs-007 and failures. */
router.get('/report', authorize('admin', 'api_readonly'), (req, res) => {
  try {
    res.json({ ...nightReport(), connector: connectorStatus(), last_night: lastNightConnection() });
  } catch (err) {
    console.error('[SEO NIGHT] Report error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/** POST /api/seo-night/batches/:id/deploy — the approval: queues the fixes for the 00:30 IST night deploy. */
router.post('/batches/:id/deploy', authorize('admin'), (req, res) => {
  const r = requestDeploy(parseInt(req.params.id, 10), req.user);
  if (r.status !== 200) return res.status(r.status).json({ error: r.error });
  // No run signal: the deploy waits for the night window (scheduler.js, 00:30 IST).
  logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'seo_fixes_deploy_requested', entityType: 'seo_fix_batch', entityId: r.batch.id, diff: { client_id: r.batch.client_id } });
  res.json({ batch: r.batch, deploy_at: `${DEPLOY_WINDOW_IST.start} IST` });
});

/** POST /api/seo-night/batches/:id/discard */
router.post('/batches/:id/discard', authorize('admin'), (req, res) => {
  const r = discardBatch(parseInt(req.params.id, 10), req.user);
  if (r.status !== 200) return res.status(r.status).json({ error: r.error });
  logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'seo_fixes_discarded', entityType: 'seo_fix_batch', entityId: parseInt(req.params.id, 10) });
  res.json({ success: true });
});

/** POST /api/seo-night/recommendations/:id/fix-tonight — :id is an SEO id, or 'ads-<id>' for an ads finding. */
router.post('/recommendations/:id/fix-tonight', authorize('admin'), (req, res) => {
  const r = approveFixTonight(req.params.id, req.user, { note: req.body?.note ?? null });
  if (r.status !== 200) return res.status(r.status).json({ error: r.error });
  logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'seo_fix_approved', entityType: String(req.params.id).startsWith('ads-') ? 'ads_recommendation' : 'seo_recommendation', entityId: parseInt(String(req.params.id).replace(/^ads-/, ''), 10), diff: r.note ? { note: r.note } : undefined });
  res.json({ success: true });
});

/** POST /api/seo-night/recommendations/:id/ignore */
router.post('/recommendations/:id/ignore', authorize('admin'), (req, res) => {
  const r = ignoreRecommendation(req.params.id);
  if (r.status !== 200) return res.status(r.status).json({ error: r.error });
  res.json({ success: true });
});

// ------------------------------------------------------------ site changes

const clientIdOf = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const logSite = (req, action, entityId, diff) => logAction({ actorId: req.user.id, actorEmail: req.user.email, action, entityType: 'site_change', entityId, diff });

router.get('/site-changes', authorize('admin', 'api_readonly'), (req, res) => {
  const clientId = clientIdOf(req.query.client_id);
  if (!clientId) return res.status(400).json({ error: 'client_id is required' });
  try {
    res.json(listSiteChanges(clientId));
  } catch (err) {
    console.error('[SEO NIGHT] site changes failed:', err.message);
    res.status(500).json({ error: 'Could not load site changes' });
  }
});

router.get('/site-changes/by-hand', authorize('admin', 'api_readonly'), (req, res) => {
  try {
    res.json({ clients: listByHand() });
  } catch (err) {
    console.error('[SEO NIGHT] by-hand list failed:', err.message);
    res.status(500).json({ error: 'Could not load the site changes to do by hand' });
  }
});

// Before /:key routes, so "retry-all" is not read as a key.
router.post('/site-changes/retry-all', authorize('admin'), (req, res) => {
  const clientId = clientIdOf(req.body?.client_id);
  if (!clientId) return res.status(400).json({ error: 'client_id is required' });
  const r = retryAllTonight(clientId, req.user);
  if (r.status !== 200) return res.status(r.status).json({ error: r.error });
  logSite(req, 'site_changes_retry_all', clientId, { queued: r.queued });
  res.json({ success: true, queued: r.queued });
});

for (const how of ['done', 'skip']) {
  router.post(`/site-changes/:key/${how}`, authorize('admin'), (req, res) => {
    const note = how === 'skip' ? req.body?.reason : req.body?.note;
    const r = closeSiteChange(req.params.key, how, { note, user: req.user });
    if (r.status !== 200) return res.status(r.status).json({ error: r.error });
    logSite(req, `site_change_${how}`, req.params.key, { closed: r.closed, reason: how === 'skip' ? note : undefined });
    res.json({ success: true, closed: r.closed ?? 1 });
  });
}

export default router;
