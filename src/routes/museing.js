/**
 * POST /api/integrations/museing/invoices  { invoices: [...] }
 *
 * Muse-ing's server registers the invoices it raised for Hyphening
 * (src/services/accounts/museing.js). Server to server: the key is
 * MUSEING_LEADS_KEY, the one the two servers already share for leads.
 */

import crypto from 'crypto';
import { Router } from 'express';
import db from '../../database.js';
import { AccountsError } from '../services/accounts/util.js';
import { registerMuseing } from '../services/accounts/museing.js';

const router = Router();

const digest = (s) => crypto.createHash('sha256').update(s).digest();

router.post('/invoices', (req, res) => {
  const key = (process.env.MUSEING_LEADS_KEY || '').trim();
  if (key.length < 32) return res.status(503).json({ error: 'MUSEING_LEADS_KEY is not set on Hyphening\'s server.' });
  if (!crypto.timingSafeEqual(digest(`Bearer ${key}`), digest(req.headers.authorization || ''))) return res.status(401).json({ error: 'Wrong key.' });
  try {
    const invoices = registerMuseing(db, req.body?.invoices);
    const changed = invoices.filter(i => i.result !== 'unchanged');
    if (changed.length) console.log(`[MUSE-ING INVOICES] ${changed.map(i => `${i.invoice_no} ${i.result}`).join(', ')}`);
    res.json({ ok: true, invoices });
  } catch (err) {
    if (err instanceof AccountsError) return res.status(err.status).json({ error: err.message });
    console.error('[MUSE-ING INVOICES]', err);
    res.status(500).json({ error: 'Something went wrong. Nothing was saved.' });
  }
});

export default router;
