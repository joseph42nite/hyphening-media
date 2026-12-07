/**
 * POST /api/mac-connector/night-check: why the Mac's connector didn't start,
 * from scripts/launchd/openmausbot-night.sh (01:15-05:00 IST ticks). It sends
 * MAC_CONNECTOR_SECRET, the connector's own shared token, as x-connector-secret.
 *
 * Body: { cause, detail?, login_expires_at? }
 *   cause: ok | app_closed | claude_signin | bot_failed
 * The SEO Monitor's "Nothing ran last night" banner names the cause.
 */

import { Router } from 'express';
import { webhookLimiter } from '../middleware/rateLimit.js';
import { recordNightCheck, connectorSecretOk } from '../services/macConnector.js';

const router = Router();
router.use(webhookLimiter);

router.post('/night-check', (req, res) => {
  if (!connectorSecretOk(req.get('x-connector-secret'))) return res.status(401).json({ error: 'Bad connector secret' });
  try {
    const error = recordNightCheck(req.body || {});
    if (error) return res.status(400).json({ error });
    res.json({ ok: true });
  } catch (err) {
    console.error('[MAC CONNECTOR] Night check error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
