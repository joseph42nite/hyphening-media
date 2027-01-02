/**
 * GET /api/public/invoices/:id/pdf?e=<expiry>&s=<signature>
 *
 * The invoice PDF behind a signed, expiring link (the WhatsApp fallback; see
 * src/services/accounts/links.js). No sign-in: the signature is the key. A
 * wrong, expired or tampered link, a draft and a void invoice all answer 404,
 * so the link says nothing about which invoices exist.
 */

import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import db from '../../database.js';
import { verifyPdfLink } from '../services/accounts/links.js';
import { invoiceFilename } from '../services/accounts/invoicePdf.js';
import { invoicePdf } from '../services/accounts/museing.js';

const router = Router();

router.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests.' } }));

router.get('/:id/pdf', async (req, res) => {
  try {
    const inv = db.prepare(`
      SELECT i.*, c.name AS client_name FROM invoices i JOIN crm_clients c ON c.id = i.client_id
      WHERE i.id = ? AND i.status IN ('sent', 'partially_paid', 'paid')
    `).get(Number(req.params.id));
    if (!inv || !verifyPdfLink(inv, req.query.e, req.query.s)) {
      return res.status(404).type('text/plain').send('This link has expired or is not valid. Please ask us for a new one.');
    }
    const pdf = await invoicePdf(db, inv);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${invoiceFilename(inv, inv.client_name)}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.end(pdf);
  } catch (err) {
    console.error('[PUBLIC INVOICE PDF]', err.message);
    res.status(500).type('text/plain').send('Could not make the PDF.');
  }
});

export default router;
