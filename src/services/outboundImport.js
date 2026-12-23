/**
 * Outbound's spreadsheet import: a CSV of contacts (exported from Excel or
 * Google Sheets) plus one sequence template become leads waiting for approval,
 * the same as leads from "Find prospects". The template's {{first_name}},
 * {{name}}, {{company}} and {{city}} are filled in for each contact.
 *
 * Before anything is stored, each email's domain is looked up for a mail
 * server (MX, or an A record as the fallback mail servers use). A domain with
 * none is skipped with the reason; one whose lookup failed (timeout, DNS down)
 * is kept but marked "risky". This catches dead and mistyped domains, not dead
 * mailboxes: those come back as bounces and go on the do-not-contact list.
 *
 * The rest of the checks (do-not-contact list, already a lead, one contact per
 * company, excluded countries) are coldOutbound.insertLeads, shared with the
 * worker runs. Nothing here sends email.
 */

import dns from 'dns';
import db from '../../database.js';
import { getOutboundSettings, insertLeads, normEmail, normDomain } from './coldOutbound.js';
import { parseCsv } from './accounts/statements.js';

export const MAX_IMPORT_ROWS = 1000;
const LOOKUP_TIMEOUT_MS = 5000;
const LOOKUP_CONCURRENCY = 10;

// Each field accepts the header spellings seen in directory exports and hand-made sheets.
const COLUMNS = {
  company: ['company', 'company name', 'organisation', 'organization', 'firm', 'account', 'account name'],
  email: ['email', 'email address', 'e-mail', 'mail', 'work email', 'contact email'],
  name: ['name', 'full name', 'contact', 'contact name', 'person'],
  first_name: ['first name', 'firstname', 'first'],
  last_name: ['last name', 'lastname', 'surname', 'last'],
  title: ['title', 'role', 'designation', 'job title', 'position'],
  phone: ['phone', 'mobile', 'phone number', 'mobile number', 'contact number', 'whatsapp', 'tel'],
  city: ['city', 'location', 'town'],
  country: ['country'],
  linkedin: ['linkedin', 'linkedin url', 'linkedin profile', 'linkedin link'],
  email_status: ['email status', 'apollo status', 'email verification', 'email verification status'],
  website: ['website', 'domain', 'web', 'url', 'company website'],
};

/** The sheet's rows as contacts. Returns { contacts, error, missing }. */
export function parseLeadSheet(text) {
  const rows = parseCsv(String(text ?? ''));
  if (rows.length < 2) return { error: 'The sheet needs a header row and at least one contact' };
  const head = rows[0].map((h) => h.toLowerCase().replace(/[_*]+/g, ' ').replace(/\s+/g, ' ').trim());
  const col = {};
  for (const [field, names] of Object.entries(COLUMNS)) {
    const i = head.findIndex((h) => names.includes(h));
    if (i >= 0) col[field] = i;
  }
  const missing = ['company', 'email'].filter((f) => col[f] === undefined);
  if (missing.length) return { error: `The sheet has no ${missing.join(' or ')} column`, missing };
  if (rows.length - 1 > MAX_IMPORT_ROWS) return { error: `At most ${MAX_IMPORT_ROWS} contacts at a time; this sheet has ${rows.length - 1}` };
  const get = (r, f) => (col[f] === undefined ? '' : (r[col[f]] || '').trim());
  const contacts = rows.slice(1).map((r, i) => {
    const name = get(r, 'name') || [get(r, 'first_name'), get(r, 'last_name')].filter(Boolean).join(' ');
    return {
      row: i + 2,
      company: get(r, 'company'),
      email: get(r, 'email'),
      name,
      first_name: get(r, 'first_name') || name.split(/\s+/)[0] || '',
      title: get(r, 'title'),
      phone: get(r, 'phone'),
      city: get(r, 'city'),
      country: get(r, 'country'),
      linkedin: get(r, 'linkedin'),
      website: get(r, 'website'),
      email_status: get(r, 'email_status'),
    };
  });
  return { contacts };
}

/** Steps of { day, subject, body }, as the lead editor stores them. Empty bodies drop out. */
export function cleanTemplate(seq) {
  return (Array.isArray(seq) ? seq : []).slice(0, 6).map((s) => ({
    day: Math.max(0, Math.min(60, parseInt(s?.day, 10) || 0)),
    subject: String(s?.subject ?? '').slice(0, 150),
    body: String(s?.body ?? '').slice(0, 3000),
  })).filter((s) => s.body.trim());
}

const PLACEHOLDER = /\{\{\s*([a-z_]+)\s*\}\}/gi;

/** The template with this contact's details in. Returns { sequence } or { error } naming the gap. */
export function fillTemplate(template, c) {
  const values = {
    first_name: c.first_name || 'there',
    name: c.name || c.first_name || 'there',
    company: c.company,
    city: c.city,
  };
  const gaps = new Set();
  const fill = (text) => text.replace(PLACEHOLDER, (m, key) => {
    const v = values[key.toLowerCase()];
    if (v === undefined) { gaps.add(`unknown placeholder {{${key}}}`); return m; }
    if (!v) { gaps.add(`no ${key.replace('_', ' ')} for {{${key}}}`); return m; }
    return v;
  });
  const sequence = template.map((s) => ({ day: s.day, subject: fill(s.subject), body: fill(s.body) }));
  return gaps.size ? { error: [...gaps].join(', ') } : { sequence };
}

// ------------------------------------------------------------ mail servers

let resolver = {
  mx: (d) => dns.promises.resolveMx(d),
  a: (d) => dns.promises.resolve4(d),
};
/** Tests swap the DNS lookups. */
export function _setResolver(r) { resolver = r || { mx: (d) => dns.promises.resolveMx(d), a: (d) => dns.promises.resolve4(d) }; }

const NO_RECORD = new Set(['ENOTFOUND', 'ENODATA']);
const withTimeout = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), LOOKUP_TIMEOUT_MS))]);

/** 'ok' (has MX, or no MX but an A record), 'none' (the domain takes no mail), 'unknown' (the lookup failed). */
export async function mailServerOf(domain) {
  try {
    const mx = await withTimeout(resolver.mx(domain));
    // RFC 7505 "null MX" (a single record with an empty exchange) means the domain takes no mail.
    if (Array.isArray(mx) && mx.some((r) => r?.exchange && r.exchange !== '.')) return 'ok';
    if (Array.isArray(mx) && mx.length) return 'none';
  } catch (err) {
    if (!NO_RECORD.has(err?.code)) return 'unknown';
    if (err.code === 'ENOTFOUND') return 'none';
  }
  try {
    const a = await withTimeout(resolver.a(domain));
    return Array.isArray(a) && a.length ? 'ok' : 'none';
  } catch (err) {
    return NO_RECORD.has(err?.code) ? 'none' : 'unknown';
  }
}

async function checkDomains(domains) {
  const out = new Map();
  const list = [...new Set(domains)];
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const d = list[next++];
      out.set(d, await mailServerOf(d));
    }
  };
  await Promise.all(Array.from({ length: Math.min(LOOKUP_CONCURRENCY, list.length) }, worker));
  return out;
}

// ------------------------------------------------------------ the import

/**
 * { csv, sequence, preview } → { status, added, ready, skipped, risky, template }.
 * preview checks everything and stores nothing. A real import also saves the
 * template as the client's next starting point.
 */
export async function importLeads(clientId, { csv, sequence, preview = false } = {}) {
  const template = cleanTemplate(sequence);
  if (!template.length) return { status: 400, error: 'Write at least the first email of the sequence' };
  if (template[0].day !== 0) template[0].day = 0;
  if (!template[0].subject.trim()) return { status: 400, error: 'The first email needs a subject' };
  const sheet = parseLeadSheet(csv);
  if (sheet.error) return { status: 400, error: sheet.error };

  const skipped = [];
  const ready = [];
  const seenEmails = new Set();
  for (const c of sheet.contacts) {
    const label = `Row ${c.row}: ${c.company || c.email || '(empty)'}`;
    const email = normEmail(c.email);
    if (!c.company) { skipped.push({ lead: label, reason: 'no company' }); continue; }
    if (!email) { skipped.push({ lead: label, reason: c.email ? `not an email address (${c.email})` : 'no email' }); continue; }
    // Only when the sheet has the column: Apollo marks guessed and unavailable addresses there.
    if (c.email_status && !/^(verified|valid)$/i.test(c.email_status)) { skipped.push({ lead: label, reason: `email not verified (${c.email_status.slice(0, 40)})` }); continue; }
    if (seenEmails.has(email)) { skipped.push({ lead: label, reason: 'same email twice in the sheet' }); continue; }
    seenEmails.add(email);
    const filled = fillTemplate(template, c);
    if (filled.error) { skipped.push({ lead: label, reason: filled.error }); continue; }
    ready.push({ c, email, mailDomain: email.split('@')[1], sequence: filled.sequence });
  }

  const servers = await checkDomains(ready.map((r) => r.mailDomain));
  const leads = [];
  let risky = 0;
  for (const r of ready) {
    const server = servers.get(r.mailDomain);
    if (server === 'none') { skipped.push({ lead: `Row ${r.c.row}: ${r.c.company}`, reason: `no mail server for ${r.mailDomain}` }); continue; }
    if (server === 'unknown') risky++;
    leads.push({
      company: r.c.company,
      domain: normDomain(r.c.website) || r.mailDomain,
      contact_email: r.email,
      contact_name: r.c.name,
      contact_title: r.c.title,
      email_status: server === 'unknown' ? 'risky' : r.c.email_status ? 'valid' : 'unverified',
      linkedin_url: r.c.linkedin,
      country: r.c.country,
      city: r.c.city,
      phone: r.c.phone,
      why_prospect: 'From the imported sheet',
      sequence: r.sequence,
    });
  }

  if (preview) {
    // The same insert, rolled back, so the preview also shows the do-not-contact and already-a-lead skips.
    const ROLLBACK = new Error('preview');
    let res;
    try { db.transaction(() => { res = insertLeads(clientId, leads, { runId: null, max: MAX_IMPORT_ROWS }); throw ROLLBACK; })(); } catch (err) { if (err !== ROLLBACK) throw err; }
    return { status: 200, preview: true, contacts: sheet.contacts.length, ready: res.added, risky, skipped: [...skipped, ...res.skipped], sample: leads[0] || null };
  }

  db.prepare("UPDATE outbound_settings SET sequence_template = ?, updated_at = datetime('now') WHERE client_id = ?")
    .run(JSON.stringify(template), clientId);
  const res = insertLeads(clientId, leads, { runId: null, max: MAX_IMPORT_ROWS });
  return { status: 200, contacts: sheet.contacts.length, added: res.added, risky, skipped: [...skipped, ...res.skipped], template: getOutboundSettings(clientId).sequence_template };
}
