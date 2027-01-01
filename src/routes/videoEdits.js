/**
 * Video Monitor, mounted at /api/video-edits. Logic: src/services/videoEdits.js;
 * the editing happens on the Mac (scripts/video_worker.mjs).
 *
 * Admins and the social media manager attach footage, run and send back; only an
 * admin approves. Video editors see their own clients' videos and download files.
 */

import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { logAction } from '../services/auditLogger.js';
import { pushRunSignal, connectorStatus } from '../services/macConnector.js';
import * as videos from '../services/videoEdits.js';

const router = Router();
router.use(authenticate);

const STAFF = ['admin', 'ops_social_media_manager'];
const VIEWERS = [...STAFF, 'ops_video_editor'];

const handle = (fn) => (req, res) => {
  try {
    fn(req, res);
  } catch (err) {
    console.error('[VIDEO] Error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
};
const audit = (req, action, id, diff) => logAction({ actorId: req.user.id, actorEmail: req.user.email, action, entityType: 'video_edit', entityId: id, diff, ip: req.ip });

/** GET /api/video-edits — every approved reel script with its video. */
router.get('/', authorize(...VIEWERS), handle((req, res) => {
  res.json({ videos: videos.listVideos(req.user), brands: videos.listBrands(), connector: connectorStatus(), keep_days: videos.KEEP_DAYS });
}));

/** PUT /api/video-edits/brand { client_id, brand } — the look a client's videos use. */
router.put('/brand', authorize('admin'), handle((req, res) => {
  const { client_id, brand } = req.body || {};
  const r = videos.setBrand(Number(client_id), brand, req.user.email);
  if (r.error) return res.status(r.status).json({ error: r.error });
  audit(req, 'video_brand_set', null, { client_id, brand });
  res.json({ success: true });
}));

/** PUT /api/video-edits/footage { script_id, link } — empty link: the files are on the Mac. */
router.put('/footage', authorize(...STAFF), handle((req, res) => {
  const { script_id, link } = req.body || {};
  const r = videos.setFootage({ scriptId: Number(script_id), link, by: req.user.email });
  if (r.error) return res.status(r.status).json({ error: r.error });
  audit(req, 'video_footage_set', r.id, { script_id, link: link || null });
  res.json({ video: videos.getVideo(r.id) });
}));

/** POST /api/video-edits/:id/run — don't wait for the night. */
router.post('/:id/run', authorize(...STAFF), handle((req, res) => {
  const id = Number(req.params.id);
  const r = videos.queueVideo(id);
  if (r.error) return res.status(r.status).json({ error: r.error });
  audit(req, 'video_queued', id, { step: r.queued });
  res.json({ video: videos.getVideo(id), connector_online: pushRunSignal('video') });
}));

/** POST /api/video-edits/:id/changes { note } */
router.post('/:id/changes', authorize(...STAFF), handle((req, res) => {
  const id = Number(req.params.id);
  const r = videos.requestChanges(id, req.body?.note, req.user.email);
  if (r.error) return res.status(r.status).json({ error: r.error });
  audit(req, 'video_changes_requested', id, { note: req.body.note });
  res.json({ video: videos.getVideo(id), connector_online: pushRunSignal('video') });
}));

/** POST /api/video-edits/:id/approve { revision } — deletes the preview and pictures, queues the export. */
router.post('/:id/approve', authorize('admin'), handle((req, res) => {
  const id = Number(req.params.id);
  const r = videos.approveVideo(id, { revision: req.body?.revision, by: req.user.email });
  if (r.error) return res.status(r.status).json({ error: r.error });
  audit(req, 'video_approved', id, { revision: req.body.revision });
  res.json({ video: videos.getVideo(id), connector_online: pushRunSignal('video') });
}));

/** GET /api/video-edits/:id/files/:name — preview, scene picture or final file (?download=1). */
router.get('/:id/files/:name', authorize(...VIEWERS), handle((req, res) => {
  const row = videos.getVideoRow(Number(req.params.id));
  const only = videos.clientsFor(req.user);
  const file = row && (!only || only.includes(row.client_id)) ? videos.filePath(row.id, req.params.name) : null;
  if (!file) return res.status(404).json({ error: 'File not found' });
  if (req.query.download) return res.download(file, { dotfiles: 'allow' });
  res.sendFile(file, { dotfiles: 'allow' });
}));

export default router;
