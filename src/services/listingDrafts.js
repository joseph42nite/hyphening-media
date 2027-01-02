/**
 * Business details found on the client's own website, for a person to accept.
 *
 * The Mac reads the site (scripts/signup_prep_worker.mjs) and sends back what
 * is written there, a description in its words, and its logo. Business details
 * puts them in the empty boxes; nothing is used on a form until someone saves
 * them (listingDetails.js), which also clears the draft.
 */

import db from '../../database.js';
import { LISTING_FIELDS, listingDetails, detailProblem, imageType, saveLogo, MAX_LOGO_BYTES } from './listingDetails.js';

/** Never a price or a contact person: whether those are public is not for a website reader to decide. */
export const DRAFTED = ['description', 'short_description', 'category', 'address', 'city', 'state', 'postcode', 'country', 'phone', 'email', 'hours',
  'instagram', 'youtube', 'linkedin', 'facebook', 'services', 'founded_year', 'team_size', 'languages', 'portfolio'];
const MAX_ATTEMPTS = 2;
const STALE_MINUTES = 60;
const cut = (v, n) => String(v ?? '').trim().slice(0, n);
const parse = (s) => { try { return JSON.parse(s) || []; } catch { return []; } };
const website = (clientId) => listingDetails(clientId).fields.find((f) => f.key === 'website')?.value || null;

/** Ask for a draft. By a click it is made again; at night only for a client that never had one. */
export function queueDraft(clientId, by, { again = true } = {}) {
  if (!/^https?:\/\//i.test(website(clientId) || '')) return { status: 400, error: 'Add the client\'s website first, starting with https://' };
  const row = db.prepare('SELECT status FROM listing_drafts WHERE client_id = ?').get(clientId);
  if (row && (!again || ['queued', 'running'].includes(row.status))) return { status: 200, queued: 0 };
  db.prepare(`
    INSERT INTO listing_drafts (client_id, requested_by) VALUES (?, ?)
    ON CONFLICT(client_id) DO UPDATE SET status = 'queued', attempts = 0, error = NULL, requested_by = excluded.requested_by
  `).run(clientId, by);
  return { status: 200, queued: 1 };
}

export function claimDrafts() {
  return db.transaction(() => {
    db.prepare(`
      UPDATE listing_drafts SET status = CASE WHEN attempts >= ? THEN 'failed' ELSE 'queued' END, error = 'the worker stopped before finishing'
      WHERE status = 'running' AND started_at <= datetime('now', ?)
    `).run(MAX_ATTEMPTS, `-${STALE_MINUTES} minutes`);
    return db.prepare(`
      SELECT d.client_id, c.name AS client FROM listing_drafts d JOIN crm_clients c ON c.id = d.client_id WHERE d.status = 'queued' ORDER BY d.client_id LIMIT 3
    `).all().map((r) => {
      db.prepare("UPDATE listing_drafts SET status = 'running', attempts = attempts + 1, started_at = datetime('now') WHERE client_id = ?").run(r.client_id);
      return { ...r, website: website(r.client_id) };
    });
  })();
}

const running = (id) => db.prepare("SELECT * FROM listing_drafts WHERE client_id = ? AND status = 'running'").get(Number(id) || 0);
const refuse = { success: false, status: 409, message: 'that draft is not being made' };

/** { client_id, found: [{ key, value, page }], logo: base64 } */
export function submitDraft(payload) {
  const row = running(payload?.client_id);
  if (!row) return refuse;
  const found = [];
  for (const f of Array.isArray(payload.found) ? payload.found : []) {
    const field = DRAFTED.includes(f?.key) && !found.some((x) => x.key === f.key) && LISTING_FIELDS.find((x) => x.key === f.key);
    const value = field && cut(f.value, field.max);
    if (value && !detailProblem(field, value)) found.push({ key: field.key, label: field.label, value, page: /^https?:\/\//.test(f.page) ? cut(f.page, 300) : null });
  }
  const picture = typeof payload.logo === 'string' ? Buffer.from(payload.logo, 'base64') : null;
  const logo = picture && picture.length <= MAX_LOGO_BYTES && imageType(picture) ? picture : null;
  db.prepare("UPDATE listing_drafts SET status = 'ready', error = NULL, draft = ?, logo = ?, drafted_at = datetime('now') WHERE client_id = ?").run(JSON.stringify(found), logo, row.client_id);
  return { success: true, summary: `${found.length} detail(s) found on the website`, data: { found: found.length } };
}

export function failDraft({ client_id: id, error } = {}) {
  const row = running(id);
  if (!row) return refuse;
  const status = row.attempts >= MAX_ATTEMPTS ? 'failed' : 'queued';
  db.prepare('UPDATE listing_drafts SET status = ?, error = ? WHERE client_id = ?').run(status, cut(error, 300) || 'unknown error', row.client_id);
  return { success: true, summary: `details draft: ${status}` };
}

/** For Business details: { status, error, at, found, has_logo }, without what is already saved as it is. Null when there is nothing to look at. */
export function draftFor(clientId) {
  const row = db.prepare('SELECT status, error, draft, drafted_at, logo IS NOT NULL AS has_logo FROM listing_drafts WHERE client_id = ?').get(clientId);
  if (!row || (row.status === 'ready' && row.draft === null)) return null;
  const { fields, logo } = listingDetails(clientId);
  const saved = new Map(fields.map((f) => [f.key, f.value]));
  return { status: row.status, error: row.error, at: row.drafted_at, found: parse(row.draft).filter((f) => saved.get(f.key) !== f.value), has_logo: !!row.has_logo && !logo };
}

export function draftLogo(clientId) {
  const data = db.prepare('SELECT logo FROM listing_drafts WHERE client_id = ?').get(clientId)?.logo;
  return data ? { type: imageType(data), data } : null;
}

/** Someone saved the details with this draft in front of them: take its logo if they kept it, and don't offer the rest again. */
export function acceptDraft(clientId, { at, logo }, by) {
  const row = db.prepare("SELECT logo FROM listing_drafts WHERE client_id = ? AND status = 'ready' AND drafted_at = ?").get(clientId, String(at || ''));
  if (!row) return;
  if (logo === true && row.logo) saveLogo(clientId, row.logo, by);
  db.prepare('UPDATE listing_drafts SET draft = NULL, logo = NULL WHERE client_id = ?').run(clientId);
}
