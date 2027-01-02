/**
 * The forms behind a directory's sign-in, such as the company profile.
 *
 * The night preparation (signupPrep.js) is signed out and never sees these. So
 * the form filler extension reads the questions while a person is signed in,
 * asks here, and fills in the answers; the person checks the page and saves it.
 *
 *   extension  POST page-forms/ask  the page's questions, never what was typed
 *   Mac        scripts/signup_prep_worker.mjs answers new questions from the
 *              client's listing details
 *   extension  GET page-forms/:id   until the answers are there
 *
 * Answers are kept per client, site and set of questions, so the same form is
 * answered once. A form seen for one client is prepared overnight for the
 * others that have that directory open.
 *
 * The questions are a stranger's and the answers a model's. An answer counts
 * only if it names the detail it came from, picks from the form's own options,
 * and has no link, email or number the details don't hold. Anything about
 * money needs a price someone typed in; consent is always a person's.
 */

import crypto from 'crypto';
import db from '../../database.js';
import { getMode } from './automationMode.js';
import { listingDetails } from './listingDetails.js';
import { queueDraft } from './listingDrafts.js';
import { mayFillSite, openDirectories } from './siteChecks.js';
import { siteOf } from './siteLogins.js';
import { onlyKnownFacts, digits } from './signupPrep.js';
import { fetchOutside } from './outsideFetch.js';

export const FORMS_PER_NIGHT = 30;
const CLAIM_SIZE = 3;
const MAX_ATTEMPTS = 2;
const STALE_MINUTES = 15; // someone may be waiting at the page
const MAX_FIELDS = 80;
const MAX_OPTIONS = 300;
const MAX_FORMS_PER_SITE = 40;
const MAX_LOGO_BYTES = 3_000_000;
const TYPES = ['text', 'email', 'tel', 'url', 'number', 'textarea', 'rich', 'select', 'one', 'many'];
const PICKS = ['select', 'one', 'many'];
const MONEY = /\b(rates?|budgets?|prices?|pricing|costs?|fees?|revenue|turnover|salary|minimum project|project size)\b|[$₹€£]|\b(usd|inr|eur|gbp)\b/i;
const MONEY_KEYS = ['hourly_rate', 'min_project'];
export const CONSENT = /\b(terms|conditions|privacy|consent|agree|accept|newsletter|subscribe|marketing emails|gdpr)\b/i;

const cut = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const parse = (s) => { try { return JSON.parse(s) || []; } catch { return []; } };
const bad = (error, status = 400) => ({ status, error });

/** The questions as stored: only known kinds of field, and nothing else the page sent. */
export function cleanFields(fields) {
  return (Array.isArray(fields) ? fields : []).slice(0, MAX_FIELDS).flatMap((f) => {
    if (!TYPES.includes(f?.type)) return [];
    const options = PICKS.includes(f.type) ? (Array.isArray(f.options) ? f.options : []).slice(0, MAX_OPTIONS).map((o) => cut(o, 120)).filter(Boolean) : undefined;
    if (options && !options.length) return [];
    return [{ i: Number(f.i), type: f.type, label: cut(f.label, 120) || 'Field', required: f.required === true, max: Number(f.max) > 0 ? Math.floor(Number(f.max)) : null, ...(options ? { options } : {}) }];
  }).filter((f, n, all) => Number.isInteger(f.i) && f.i >= 0 && all.findIndex((x) => x.i === f.i) === n);
}

const shapeOf = (fields) => crypto.createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const isMoney = (f) => MONEY.test(f.label) || (f.options || []).some((o) => /[$₹€£]|\b(usd|inr|eur|gbp)\b/i.test(o));
const isConsent = (f) => CONSENT.test(f.label) || (f.type !== 'select' && (f.options || []).some((o) => CONSENT.test(o)));
const detailsAt = (clientId) => db.prepare('SELECT updated_at FROM listing_details WHERE client_id = ?').get(clientId)?.updated_at;
const isStale = (row) => row.status === 'ready' && (detailsAt(row.client_id) || '') > (row.prepared_at || '');

function view(row) {
  const answers = parse(row.answers);
  const done = new Set(answers.map((a) => a.i));
  return {
    id: row.id, status: row.status, error: row.status === 'failed' ? row.error : null, answers,
    missing: row.status === 'ready' ? parse(row.fields).filter((f) => !done.has(f.i)).map((f) => f.label) : [],
  };
}

/** A page's questions: its answers if we have them, or a place in the queue. `queued` says to wake the Mac. */
export function askPage(clientId, { domain, fields } = {}, by, who) {
  const site = siteOf(domain);
  if (!site) return bad('Say which site');
  if (!db.prepare('SELECT 1 FROM crm_clients WHERE id = ? AND is_active = 1').get(clientId)) return bad('No such client', 404);
  const may = mayFillSite(clientId, site, who);
  if (may.status !== 200) return may;
  const questions = cleanFields(fields);
  const details = listingDetails(clientId).fields;
  const has_logo = details.some((d) => d.key === 'logo_url');
  if (!questions.length) return { status: 200, details, has_logo, form: null, queued: false };
  return db.transaction(() => {
    const shape = shapeOf(questions);
    const find = () => db.prepare('SELECT * FROM page_forms WHERE client_id = ? AND domain = ? AND shape = ?').get(clientId, site, shape);
    let row = find();
    let queued = false;
    if (!row) {
      // A page that changes its questions on every visit must not fill the table.
      db.prepare(`
        DELETE FROM page_forms WHERE client_id = ? AND domain = ? AND status != 'running' AND id NOT IN
          (SELECT id FROM page_forms WHERE client_id = ? AND domain = ? ORDER BY id DESC LIMIT ?)
      `).run(clientId, site, clientId, site, MAX_FORMS_PER_SITE - 1);
      db.prepare('INSERT INTO page_forms (client_id, domain, shape, fields, requested_by) VALUES (?, ?, ?, ?, ?)').run(clientId, site, shape, JSON.stringify(questions), by);
      queued = true;
    } else if (row.status === 'failed' || isStale(row)) {
      db.prepare("UPDATE page_forms SET status = 'queued', attempts = 0, error = NULL, requested_by = ? WHERE id = ?").run(by, row.id);
      queued = true;
    }
    row = find();
    return { status: 200, details, has_logo, form: view(row), queued: queued || row.status === 'queued' };
  })();
}

export function pageForm(id, clientId) {
  const row = db.prepare('SELECT * FROM page_forms WHERE id = ? AND client_id = ?').get(Number(id) || 0, clientId);
  return row ? { status: 200, form: view(row) } : bad('That form is not there any more', 404);
}

/**
 * Nightly, on Auto only: forms already seen on a directory, for every other
 * client signing up there, and answers older than the details they came from.
 * Also a first draft of the details for clients that never had one.
 */
export function queueKnownForms({ by = 'agent', limit = FORMS_PER_NIGHT } = {}) {
  if (getMode('site_checks') !== 'auto') return { forms: 0, drafts: 0 };
  return db.transaction(() => {
    let forms = 0;
    let drafts = 0;
    const open = openDirectories();
    for (const item of open) {
      const site = siteOf(item.domain);
      if (!site) continue;
      for (const known of db.prepare('SELECT shape, MAX(fields) AS fields FROM page_forms WHERE domain = ? GROUP BY shape').all(site)) {
        if (forms >= limit) break;
        const own = db.prepare('SELECT * FROM page_forms WHERE client_id = ? AND domain = ? AND shape = ?').get(item.client_id, site, known.shape);
        if (!own) db.prepare('INSERT INTO page_forms (client_id, domain, shape, fields, requested_by) VALUES (?, ?, ?, ?, ?)').run(item.client_id, site, known.shape, known.fields, by);
        else if (isStale(own)) db.prepare("UPDATE page_forms SET status = 'queued', attempts = 0, error = NULL WHERE id = ?").run(own.id);
        else continue;
        forms++;
      }
    }
    for (const id of new Set(open.map((i) => i.client_id))) drafts += queueDraft(id, by, { again: false }).queued || 0;
    return { forms, drafts };
  })();
}

/** What the Mac answers: consent, and money nobody gave a price for, never reach it. */
export function claimPages() {
  return db.transaction(() => {
    db.prepare(`
      UPDATE page_forms SET status = CASE WHEN attempts >= ? THEN 'failed' ELSE 'queued' END, error = 'the worker stopped before finishing'
      WHERE status = 'running' AND started_at <= datetime('now', ?)
    `).run(MAX_ATTEMPTS, `-${STALE_MINUTES} minutes`);
    // Newest first: someone may be waiting at that page.
    return db.prepare(`
      SELECT p.*, c.name AS client FROM page_forms p JOIN crm_clients c ON c.id = p.client_id WHERE p.status = 'queued' ORDER BY p.id DESC LIMIT ?
    `).all(CLAIM_SIZE).map((r) => {
      db.prepare("UPDATE page_forms SET status = 'running', attempts = attempts + 1, started_at = datetime('now') WHERE id = ?").run(r.id);
      const details = listingDetails(r.client_id).fields;
      const priced = details.some((d) => MONEY_KEYS.includes(d.key));
      return { id: r.id, domain: r.domain, client: r.client, details, fields: parse(r.fields).filter((f) => !isConsent(f) && (priced || !isMoney(f))) };
    });
  })();
}

/** Every number in it, however short, is in the details: no invented year or head count. */
function onlyKnownNumbers(value, details) {
  const known = new Set(details.flatMap((d) => d.value.match(/\d+/g) || []));
  const long = digits(details.map((d) => d.value).join(' '));
  return (value.match(/\d+/g) || []).every((n) => known.has(n) || (n.length >= 6 && long.includes(n.slice(-10))));
}

/** The answer as it will be filled in, or null when it can't be trusted. */
export function checkAnswer(field, answer, details) {
  const keys = new Set(details.map((d) => d.key));
  const from = (Array.isArray(answer?.from) ? answer.from : []).filter((k) => keys.has(k));
  if (!from.length || isConsent(field) || (isMoney(field) && !from.some((k) => MONEY_KEYS.includes(k)))) return null;
  if (field.type === 'many') {
    const values = [...new Set((Array.isArray(answer.values) ? answer.values : []).map((v) => cut(v, 120)))].filter((v) => field.options.includes(v));
    return values.length ? { i: field.i, values } : null;
  }
  const value = field.type === 'textarea' || field.type === 'rich' ? String(answer.value ?? '').trim().slice(0, 3000) : cut(answer.value, 2000);
  if (!value) return null;
  if (field.options) return field.options.includes(value) ? { i: field.i, value } : null;
  if (field.max && value.length > field.max) return null;
  if (field.type === 'number' && !/^\d+$/.test(value)) return null;
  return onlyKnownFacts(value, details) && onlyKnownNumbers(value, details) ? { i: field.i, value } : null;
}

const running = (id) => db.prepare("SELECT * FROM page_forms WHERE id = ? AND status = 'running'").get(Number(id) || 0);
const refuse = { success: false, status: 409, message: 'that form is not being answered' };

/** { id, answers: [{ i, value | values, from }] } */
export function submitPage(payload) {
  const row = running(payload?.id);
  if (!row) return refuse;
  const details = listingDetails(row.client_id).fields;
  const given = Array.isArray(payload.answers) ? payload.answers : [];
  const answers = parse(row.fields).map((f) => checkAnswer(f, given.find((a) => a?.i === f.i), details)).filter(Boolean);
  db.prepare("UPDATE page_forms SET status = 'ready', error = NULL, answers = ?, prepared_at = datetime('now') WHERE id = ?").run(JSON.stringify(answers), row.id);
  return { success: true, summary: `${row.domain}: ${answers.length} answer(s)`, data: { answers: answers.length } };
}

export function failPage({ id, error } = {}) {
  const row = running(id);
  if (!row) return refuse;
  const status = row.attempts >= MAX_ATTEMPTS ? 'failed' : 'queued';
  db.prepare('UPDATE page_forms SET status = ?, error = ? WHERE id = ?').run(status, cut(error, 300) || 'unknown error', row.id);
  return { success: true, summary: `${row.domain}: ${status}` };
}

const IMAGES = [
  ['png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['webp', (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'],
];

/** The client's logo from its Logo link, for a form's upload box: { type, data }. */
export async function logoFile(clientId) {
  const url = listingDetails(clientId).fields.find((f) => f.key === 'logo_url')?.value;
  if (!url) return bad('Add the Logo link under Business details', 404);
  try {
    const res = await fetchOutside(url, { timeoutMs: 15000, userAgent: 'Mozilla/5.0 (compatible; HyphenListing/1.0)' });
    if (!res?.ok || Number(res.headers.get('content-length')) > MAX_LOGO_BYTES) {
      await res?.body?.cancel?.().catch(() => {});
      return bad('The Logo link did not open, or the picture is over 3 MB', 502);
    }
    const parts = [];
    let size = 0;
    for await (const part of res.body) {
      size += part.length;
      if (size > MAX_LOGO_BYTES) return bad('The logo is over 3 MB', 502);
      parts.push(part);
    }
    const data = Buffer.concat(parts);
    const kind = IMAGES.find(([, is]) => is(data))?.[0];
    return kind ? { status: 200, type: `image/${kind}`, data } : bad('The Logo link must open a PNG, JPG or WebP picture', 502);
  } catch {
    return bad('The Logo link did not open', 502);
  }
}
