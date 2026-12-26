/**
 * Marketing Ops Center — Public Website Lead Intake
 * No auth. Every website enquiry form posts here.
 *
 *   GET  /api/public/leads/token  → signed load-time token for the form
 *   POST /api/public/leads        → validate, bot-check, save
 *
 * Leads land in the dashboard's Leads tab. The team alert and the automatic
 * emails, when turned on, are sent by services/enquiryEmails.js. Bot-flagged submissions get the same success response as real
 * ones so a bot can't learn which check caught it.
 */

import { Router } from 'express';
import db from '../../database.js';
import { leadFormLimiter } from '../middleware/rateLimit.js';
import {
  HONEYPOT_FIELD,
  issueFormToken,
  checkFormToken,
  validateLeadInput,
  detectSpamContent,
  checkDomainAge,
} from '../services/leadSpam.js';
import { cleanCameFrom } from '../services/enquiryEmails.js';
import { lookupDomainCreated } from '../services/domainAge.js';
import { PILLARS_BY_SLUG } from '../../frontend/src/data/pillarsData.js';

const router = Router();

// Forms allowed to post here. Anything else is saved as 'website:unknown'.
// Capability pages post 'capability:<slug>', static landing pages 'landing:<slug>';
// the Leads tab labels each one (WEBSITE_FORM_LABELS in LeadsTab.jsx).
export const LANDING_PAGE_SLUGS = [
  'digital-marketing-agency-bengaluru',
  'd2c-marketing-agency-bengaluru',
  'dental-marketing-agency-bengaluru',
  'physiotherapy-marketing-agency-bengaluru',
  'dermatology-marketing-agency-bengaluru',
  'fertility-clinic-marketing-agency-bengaluru',
  'eye-clinic-marketing-agency-bengaluru',
];
export const SOURCES = new Set([
  'footer',
  'kage',
  ...Object.keys(PILLARS_BY_SLUG).map(slug => `capability:${slug}`),
  ...LANDING_PAGE_SLUGS.map(slug => `landing:${slug}`),
]);

/** The leads.source value saved for a form's posted source. */
export function leadSource(raw) {
  return `website:${SOURCES.has(raw) ? raw : 'unknown'}`;
}

router.use(leadFormLimiter);

router.get('/token', (req, res) => {
  res.json({ token: issueFormToken() });
});

router.post('/', async (req, res) => {
  const body = req.body || {};

  // 1. Honeypot — a filled hidden field is a bot. Pretend success, store nothing.
  if (typeof body[HONEYPOT_FIELD] === 'string' && body[HONEYPOT_FIELD].trim()) {
    console.warn(`[PUBLIC LEADS] Honeypot hit from ${req.ip}`);
    return res.json({ ok: true });
  }

  // 2. Validation — real mistakes get a real error message.
  const { error, data } = validateLeadInput(body);
  if (error) return res.status(400).json({ error });

  const source = leadSource(body.source);

  try {
    // 3. Duplicate — same person, same message within 10 minutes (double clicks, retries).
    const dup = db.prepare(`
      SELECT id FROM leads
      WHERE LOWER(email) = ? AND COALESCE(notes, '') = ? AND created_at >= datetime('now', '-10 minutes')
      LIMIT 1
    `).get(data.email, data.message);
    if (dup) return res.json({ ok: true });

    // 4. Timing token + content heuristics. Flagged leads are kept as 'Spam'.
    const spamReason = checkFormToken(body.token) || detectSpamContent(data);

    const info = db.prepare(`
      INSERT INTO leads (
        client_name, company_name, email, phone, notes, industry, status, source, spam_reason, came_from, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    `).run(
      data.name,
      data.company || null,
      data.email,
      data.phone,
      data.message || null,
      data.focus || null,
      spamReason ? 'Spam' : 'New',
      source,
      spamReason,
      cleanCameFrom(body.came_from)
    );
    const lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(info.lastInsertRowid);

    if (spamReason) {
      console.warn(`[PUBLIC LEADS] Lead #${lead.id} flagged as spam: ${spamReason}`);
      return res.json({ ok: true });
    }

    res.json({ ok: true });

    // 5. Email domain age, after replying so the visitor never waits on WHOIS.
    // A brand-new domain is the tell of brand-impersonation scams; the lead
    // stays New with the warning shown in the Leads tab.
    await flagNewDomain(lead.id, data.email);
  } catch (err) {
    console.error('[PUBLIC LEADS] Save error:', err);
    res.status(500).json({ error: 'Something went wrong. Please email deepanjan@hypheningmedia.com directly.' });
  }
});

export async function flagNewDomain(leadId, email, lookup = lookupDomainCreated) {
  try {
    const warning = checkDomainAge(await lookup(email));
    if (!warning) return null;
    db.prepare(`UPDATE leads SET spam_reason = ?, updated_at = datetime('now') WHERE id = ? AND spam_reason IS NULL`)
      .run(warning, leadId);
    console.warn(`[PUBLIC LEADS] Lead #${leadId} needs a check: ${warning}`);
    return warning;
  } catch (err) {
    console.error(`[PUBLIC LEADS] Domain age check failed for lead #${leadId}:`, err.message);
    return null;
  }
}

export default router;
