/**
 * LinkedIn post tracking, mounted at /api/linkedin: plan posts per author,
 * type each post's weekly numbers, and read the scorecard.
 * Logic: src/services/linkedinTracking.js.
 */

import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import * as li from '../services/linkedinTracking.js';

const router = Router();
router.use(authenticate);

const STAFF = ['admin', 'super_admin', 'ops_social_media_manager'];
const cid = (req) => parseInt(req.params.clientId, 10);
const send = (res, r) => (r.status === 200 ? res.json(r) : res.status(r.status).json({ error: r.error }));
const wrap = (fn) => (req, res) => {
  try { fn(req, res); } catch (err) {
    console.error('[LINKEDIN]', err);
    res.status(500).json({ error: 'Internal server error' });
  }
};

router.get('/:clientId/posts', authorize(...STAFF), wrap((req, res) => {
  const posts = li.listPosts(cid(req));
  if (!posts) return res.status(404).json({ error: 'Client not found' });
  res.json({ posts, post_types: li.LINKEDIN_POST_TYPES, metric_fields: li.METRIC_FIELDS });
}));

router.post('/:clientId/posts', authorize(...STAFF), wrap((req, res) => send(res, li.createPost(cid(req), req.body))));

router.put('/:clientId/posts/:postId', authorize(...STAFF), wrap((req, res) => {
  send(res, li.updatePost(cid(req), parseInt(req.params.postId, 10), req.body));
}));

router.put('/:clientId/posts/:postId/metrics', authorize(...STAFF), wrap((req, res) => {
  send(res, li.saveMetrics(cid(req), parseInt(req.params.postId, 10), req.body));
}));

router.get('/:clientId/scorecard', authorize(...STAFF), wrap((req, res) => {
  const card = li.scorecard(cid(req));
  if (!card) return res.status(404).json({ error: 'Client not found' });
  res.json(card);
}));

export default router;
