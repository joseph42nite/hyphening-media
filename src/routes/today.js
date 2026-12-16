/**
 * GET /api/today -> the Today page for whoever is signed in (src/services/today.js).
 * Every role may call it; the sections returned depend on the role.
 */

import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { todayFor } from '../services/today.js';

const router = Router();
router.use(authenticate);

router.get('/', (req, res) => {
  try {
    res.json(todayFor(req.user));
  } catch (err) {
    console.error('[TODAY] failed:', err);
    res.status(500).json({ error: 'Could not load today' });
  }
});

export default router;
