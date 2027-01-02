/**
 * What directory sign-up forms ask about a client, edited on the Clients page
 * and in a directory's task. Staff fill in what the client record doesn't hold
 * (address, public phone, hours, logo); the rest falls back to the record. Used by the morning sections (siteChecks.js) and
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
  const logo = db.prepare('SELECT updated_at FROM listing_logos WHERE client_id = ?').get(clientId) || null;
  const saved = parse(row?.details);
  const form = LISTING_FIELDS.map((f) => ({ key: f.key, label: f.label, max: f.max, value: saved[f.key] || clean(f.from && client[f.from], f.max) }));
  return {
    form,
    fields: form.filter((f) => f.value).map(({ key, label, value }) => ({ key, label, value })),
    missing: LISTING_FIELDS.filter((f, i) => f.needed && !form[i].value && !(f.key === 'logo_url' && logo)).map((f) => (f.key === 'logo_url' ? 'Logo' : f.label)),
    logo,
    updated_at: row?.updated_at || null,
  };
}

export function detailProblem(f, value) {
  if (['website', 'logo_url'].includes(f.key) && !/^https?:\/\/\S+$/i.test(value)) return `${f.label} must start with https://`;
  if (f.key === 'founded_year' && !/^(19|20)\d\d$/.test(value)) return 'The year founded must be a year, such as 2019';
  if (f.key === 'email' && !/^\S+@\S+\.\S+$/.test(value)) return 'That email does not look right';
  return null;
}

/** Save the details a person typed. One left empty, or the same as the client record, keeps following the record. */
export function saveListingDetails(clientId, details, by) {
  const client = db.prepare('SELECT * FROM crm_clients WHERE id = ?').get(clientId);
  if (!client) return { status: 404, error: 'No such client' };
  const keep = {};
  for (const f of LISTING_FIELDS) {
    const value = clean(details?.[f.key], f.max);
    if (!value || (f.from && value === clean(client[f.from], f.max))) continue;
    const problem = detailProblem(f, value);
    if (problem) return { status: 400, error: problem };
    keep[f.key] = value;
  }
  db.prepare(`
    INSERT INTO listing_details (client_id, details, updated_by, updated_at) VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(client_id) DO UPDATE SET details = excluded.details, updated_by = excluded.updated_by, updated_at = excluded.updated_at
  `).run(clientId, JSON.stringify(keep), by);
  return { status: 200 };
}

export const MAX_LOGO_BYTES = 3_000_000;
const IMAGES = [
  ['png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['webp', (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'],
];
/** "image/png" from the file's own first bytes, whatever it is called; null for anything but a picture forms take. */
export const imageType = (data) => { const kind = IMAGES.find(([, is]) => is(data))?.[0]; return kind ? `image/${kind}` : null; };

export const uploadedLogo = (clientId) => db.prepare('SELECT type, data FROM listing_logos WHERE client_id = ?').get(clientId) || null;

export function saveLogo(clientId, data, by) {
  if (!db.prepare('SELECT 1 FROM crm_clients WHERE id = ?').get(clientId)) return { status: 404, error: 'No such client' };
  const type = Buffer.isBuffer(data) && imageType(data);
  if (!type) return { status: 400, error: 'The logo must be a PNG, JPG or WebP picture' };
  if (data.length > MAX_LOGO_BYTES) return { status: 400, error: 'The logo must be under 3 MB' };
  db.prepare(`
    INSERT INTO listing_logos (client_id, type, data, updated_by) VALUES (?, ?, ?, ?)
    ON CONFLICT(client_id) DO UPDATE SET type = excluded.type, data = excluded.data, updated_by = excluded.updated_by, updated_at = datetime('now')
  `).run(clientId, type, data, by);
  return { status: 200 };
}

export const removeLogo = (clientId) => { db.prepare('DELETE FROM listing_logos WHERE client_id = ?').run(clientId); return { status: 200 }; };

/** What each current client still lacks: { [client_id]: [label] }. */
export const missingDetails = () => Object.fromEntries(db.prepare('SELECT id FROM crm_clients WHERE is_active = 1').all().map(({ id }) => [id, listingDetails(id).missing]));
