/**
 * Shoot plans, mounted at /api/shoot-plans: the Script Tracker's "Shoot plan"
 * button. Logic lives in src/services/shootPlan.js; the writing happens on the
 * Mac (scripts/ig_worker.mjs). Suggestions only.
 */

import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { logAction } from '../services/auditLogger.js';
import { pushRunSignal, connectorStatus } from '../services/macConnector.js';
import { queueShootPlan, listShootPlans, getShootPlanRow, serializeShootPlan, setIdeaStatus } from '../services/shootPlan.js';

const router = Router();
router.use(authenticate);
const STAFF = ['admin', 'ops_social_media_manager'];

const guard = (label, fn) => (req, res) => {
  try { fn(req, res); } catch (err) {
    console.error(`[SHOOT-PLAN] ${label} error:`, err);
    res.status(500).json({ error: 'Internal server error' });
  }
};

router.get('/', authorize(...STAFF), guard('List', (req, res) => {
  const clientId = parseInt(req.query.client_id, 10);
  if (!clientId) return res.status(400).json({ error: 'client_id is required' });
  res.json({ plans: listShootPlans(clientId, req.query.limit), connector: connectorStatus() });
}));

router.post('/', authorize(...STAFF), guard('Queue', (req, res) => {
  const { client_id, month, notes } = req.body || {};
  const r = queueShootPlan({ clientId: parseInt(client_id, 10), month, notes, requestedBy: req.user.email || String(req.user.id) });
  if (r.error) return res.status(r.status).json({ error: r.error });
  logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'create', entityType: 'shoot_plan', entityId: r.plan.id, diff: { client_id: r.plan.client_id, month }, ip: req.ip });
  // The same worker writes both; it drains shoot plans after Reel Lab runs.
  res.status(201).json({ plan: r.plan, connector_online: pushRunSignal('ig') });
}));

router.patch('/ideas/:id', authorize(...STAFF), guard('Idea', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const r = setIdeaStatus(id, req.body?.status);
  if (r.error) return res.status(r.status).json({ error: r.error });
  logAction({ actorId: req.user.id, actorEmail: req.user.email, action: 'update', entityType: 'shoot_plan_idea', entityId: id, diff: { status: req.body.status }, ip: req.ip });
  res.json({ plan: serializeShootPlan(getShootPlanRow(r.plan_id)) });
}));

router.get('/:id', authorize(...STAFF), guard('Get', (req, res) => {
  const row = getShootPlanRow(parseInt(req.params.id, 10));
  if (!row) return res.status(404).json({ error: 'Shoot plan not found' });
  res.json({ plan: serializeShootPlan(row), connector: connectorStatus() });
}));

export default router;
