/**
 * What directory sign-up forms ask about a client. Staff fill in what the
 * client record doesn't hold (address, public phone, hours, logo); the rest
 * falls back to the record. Used by the morning sections (siteChecks.js) and
 * the form preparation (signupPrep.js). A gap is named, never guessed.
 */

import db from '../../database.js';

/** key, label, longest value, client column it falls back to, and whether a listing is thin without it. */
export const LISTING_FIELDS = [
  { key: 'business_name', label: 'Business name', max: 120, from: 'name', needed: true },
  { key: 'website', label: 'Website', max: 200, from: 'website_url', needed: true },
  { key: 'description', label: 'What they do', max: 1500, from: 'brand_positioning', needed: true },
  { key: 'short_description', label: 'One-line description', max: 160 },
  { key: 'category', label: 'Category', max: 120 },
  { key: 'address', label: 'Address', max: 300, needed: true },
  { key: 'city', label: 'City', max: 80 },
  { key: 'state', label: 'State', max: 80 },
  { key: 'postcode', label: 'PIN code', max: 20 },
  { key: 'country', label: 'Country', max: 80 },
  { key: 'phone', label: 'Public phone number', max: 40, needed: true },
  { key: 'email', label: 'Email for listings', max: 120, needed: true },
  { key: 'contact_name', label: 'Contact name', max: 120 },
  { key: 'hours', label: 'Opening hours', max: 300, needed: true },
  { key: 'logo_url', label: 'Logo link', max: 300, needed: true },
  { key: 'instagram', label: 'Instagram', max: 200, from: 'instagram_url' },
  { key: 'youtube', label: 'YouTube', max: 200, from: 'youtube_url' },
  { key: 'linkedin', label: 'LinkedIn', max: 200 },
  { key: 'facebook', label: 'Facebook', max: 200 },
  // Asked behind the sign-in, on the company profile (pageForms.js).
  { key: 'services', label: 'Services', max: 1000, needed: true },
  { key: 'founded_year', label: 'Year founded', max: 4 },
  { key: 'team_size', label: 'Team size', max: 40 },
  { key: 'languages', label: 'Languages', max: 200 },
  { key: 'portfolio', label: 'Portfolio links', max: 1000 },
  // Never drafted or guessed: a form's price questions stay empty without these.
  { key: 'hourly_rate', label: 'Hourly rate (only if it may be public)', max: 60 },
  { key: 'min_project', label: 'Smallest project (only if it may be public)', max: 60 },
];

const parse = (s) => { try { return JSON.parse(s) || {}; } catch { return {}; } };
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** { fields: [{ key, label, value }], missing: [label], form: [{ key, label, value, max }], updated_at } */
export function listingDetails(clientId) {
  const client = db.prepare('SELECT * FROM crm_clients WHERE id = ?').get(clientId) || {};
  const row = db.prepare('SELECT details, updated_at FROM listing_details WHERE client_id = ?').get(clientId);
  const saved = parse(row?.details);
  const form = LISTING_FIELDS.map((f) => ({ key: f.key, label: f.label, max: f.max, value: saved[f.key] || clean(f.from && client[f.from], f.max) }));
  return {
    form,
    fields: form.filter((f) => f.value).map(({ key, label, value }) => ({ key, label, value })),
    missing: LISTING_FIELDS.filter((f, i) => f.needed && !form[i].value).map((f) => f.label),
    updated_at: row?.updated_at || null,
  };
}

/** Save the details a person typed. One left empty, or the same as the client record, keeps following the record. */
export function saveListingDetails(clientId, details, by) {
  const client = db.prepare('SELECT * FROM crm_clients WHERE id = ?').get(clientId);
  if (!client) return { status: 404, error: 'No such client' };
  const keep = {};
  for (const f of LISTING_FIELDS) {
    const value = clean(details?.[f.key], f.max);
    if (!value || (f.from && value === clean(client[f.from], f.max))) continue;
    if (['website', 'logo_url'].includes(f.key) && !/^https?:\/\/\S+$/i.test(value)) return { status: 400, error: `${f.label} must start with https://` };
    if (f.key === 'founded_year' && !/^(19|20)\d\d$/.test(value)) return { status: 400, error: 'The year founded must be a year, such as 2019' };
    if (f.key === 'email' && !/^\S+@\S+\.\S+$/.test(value)) return { status: 400, error: 'That email does not look right' };
    keep[f.key] = value;
  }
  db.prepare(`
    INSERT INTO listing_details (client_id, details, updated_by, updated_at) VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(client_id) DO UPDATE SET details = excluded.details, updated_by = excluded.updated_by, updated_at = excluded.updated_at
  `).run(clientId, JSON.stringify(keep), by);
  return { status: 200 };
}
