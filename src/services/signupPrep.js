/**
 * Sign-up forms prepared for the directories worth doing (siteChecks.js).
 *
 *   04:30 IST  the server queues the directories in "Ready to sign up" that have
 *              no prepared form yet, only while the site_checks switch is on Auto
 *   Mac        scripts/signup_prep_worker.mjs opens each sign-up page, reads its
 *              form and answers it from the client's listing details
 *   day        a person presses Fill form (extensions/form-filler), makes the
 *              password in the vault, does the CAPTCHA and submits
 *
 * Nothing here or in the worker submits a form or makes an account. The pages
 * are strangers' and the answers are a model's, so an answer is kept only if it
 * names the listing detail it came from, and any email, link or long number in
 * it is one the details hold.
 */

import db from '../../database.js';
import { getMode } from './automationMode.js';
import { listingDetails } from './listingDetails.js';
import { readyDirectories, ownUrl } from './siteChecks.js';

export const PREPS_PER_NIGHT = 30;
const CLAIM_SIZE = 5;
const MAX_ATTEMPTS = 2;
const STALE_MINUTES = 60;
const MAX_SHOT_BYTES = 1_500_000;
const TYPES = ['text', 'email', 'tel', 'url', 'number', 'textarea', 'select'];

const cut = (v, n) => String(v ?? '').trim().slice(0, n);
const list = (v, n, len) => (Array.isArray(v) ? v : []).slice(0, n).map((x) => cut(x, len)).filter(Boolean);
const parse = (s) => { try { return JSON.parse(s) || []; } catch { return []; } };
/** Saved details changed after the form was prepared, so its answers may be old. */
const isStale = (prep) => {
  const at = prep.prepared_at && db.prepare('SELECT l.updated_at FROM listing_details l JOIN site_checks s ON s.client_id = l.client_id WHERE s.id = ?').get(prep.site_check_id)?.updated_at;
  return !!at && at > prep.prepared_at;
};

/** Queue forms to prepare. Nightly: every client, on Auto only. By a click: that client, and failed ones again. */
export function queuePreps({ by = 'agent', clientId = null, limit = PREPS_PER_NIGHT } = {}) {
  if (!clientId && getMode('site_checks') !== 'auto') return { queued: 0, reason: 'site checks are on Manual' };
  return db.transaction(() => {
    const ready = readyDirectories();
    // A site that was listed, skipped or is waiting no longer needs its form or screenshot.
    const keep = new Set(ready.map((i) => i.id));
    for (const p of db.prepare("SELECT id, site_check_id FROM signup_preps WHERE status != 'running'").all()) {
      if (!keep.has(p.site_check_id)) db.prepare('DELETE FROM signup_preps WHERE id = ?').run(p.id);
    }
    let queued = 0;
    for (const item of ready) {
      if (queued >= limit) break;
      if (clientId && item.client_id !== clientId) continue;
      const prep = db.prepare('SELECT * FROM signup_preps WHERE site_check_id = ?').get(item.id);
      if (!prep) db.prepare('INSERT INTO signup_preps (site_check_id, requested_by) VALUES (?, ?)').run(item.id, by);
      else if ((prep.status === 'ready' && isStale(prep)) || (prep.status === 'failed' && clientId)) {
        db.prepare("UPDATE signup_preps SET status = 'queued', attempts = 0, error = NULL, requested_by = ? WHERE id = ?").run(by, prep.id);
      } else continue;
      queued++;
    }
    return { queued, reason: queued ? null : 'every ready directory already has its form' };
  })();
}

export function claimPreps() {
  return db.transaction(() => {
    db.prepare(`
      UPDATE signup_preps SET status = CASE WHEN attempts >= ? THEN 'failed' ELSE 'queued' END, error = 'the worker stopped before finishing'
      WHERE status = 'running' AND started_at <= datetime('now', ?)
    `).run(MAX_ATTEMPTS, `-${STALE_MINUTES} minutes`);
    const rows = db.prepare(`
      SELECT p.id, s.domain, s.submit_url, s.client_id, c.name FROM signup_preps p
      JOIN site_checks s ON s.id = p.site_check_id JOIN crm_clients c ON c.id = s.client_id
      WHERE p.status = 'queued' ORDER BY p.id LIMIT ?
    `).all(CLAIM_SIZE);
    return rows.map((r) => {
      db.prepare("UPDATE signup_preps SET status = 'running', attempts = attempts + 1, started_at = datetime('now') WHERE id = ?").run(r.id);
      return { id: r.id, domain: r.domain, submit_url: r.submit_url, client: r.name, details: listingDetails(r.client_id).fields };
    });
  })();
}

export const digits = (s) => String(s).replace(/\D/g, '');

/** Every email, link and long number in an answer is one the details hold. */
export function onlyKnownFacts(value, details) {
  const known = details.map((d) => d.value).join(' \n ').toLowerCase();
  const text = String(value).toLowerCase();
  const bare = (u) => u.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/.,;)]+$/, '');
  const emails = text.match(/[^\s@,;<>()]+@[^\s@,;<>()]+/g) || [];
  const links = text.match(/(https?:\/\/|www\.)[^\s,;<>()]+/g) || [];
  const numbers = (text.match(/\+?\d[\d\s().-]{5,}\d/g) || []).map(digits).filter((n) => n.length >= 6);
  return emails.every((e) => known.includes(e.replace(/\.$/, ''))) && links.every((l) => known.includes(bare(l)))
    && numbers.every((n) => digits(known).includes(n.slice(-10)));
}

const running = (id) => db.prepare(`
  SELECT p.*, s.domain, s.client_id FROM signup_preps p JOIN site_checks s ON s.id = p.site_check_id WHERE p.id = ? AND p.status = 'running'
`).get(Number(id) || 0);
const refuse = (message) => ({ success: false, status: 409, message });

/** The worker's prepared form: { id, form_url, answers, missing, by_hand, shot }. */
export function submitPrep(payload) {
  const prep = running(payload?.id);
  if (!prep) return refuse('that form is not being prepared');
  const formUrl = ownUrl(payload.form_url, prep.domain);
  if (!formUrl) return refuse('the form is not on the directory\'s own site');
  const details = listingDetails(prep.client_id).fields;
  const keys = new Set(details.map((d) => d.key));
  const answers = [];
  const missing = list(payload.missing, 30, 120);
  for (const a of (Array.isArray(payload.answers) ? payload.answers : []).slice(0, 60)) {
    const label = cut(a?.label, 120) || 'Field';
    const value = cut(a?.value, 2000);
    const from = (Array.isArray(a?.from) ? a.from : []).filter((k) => keys.has(k));
    if (!value || !a.sel || !TYPES.includes(a.type)) continue;
    if (!from.length || !onlyKnownFacts(value, details)) { missing.push(label); continue; }
    answers.push({ sel: cut(a.sel, 400), label, type: a.type, value });
  }
  const shot = typeof payload.shot === 'string' ? Buffer.from(payload.shot, 'base64') : null;
  const jpeg = shot && shot.length <= MAX_SHOT_BYTES && shot[0] === 0xff && shot[1] === 0xd8 ? shot : null;
  db.prepare(`
    UPDATE signup_preps SET status = 'ready', error = NULL, form_url = ?, answers = ?, missing = ?, by_hand = ?, shot = ?, prepared_at = datetime('now') WHERE id = ?
  `).run(formUrl, JSON.stringify(answers), JSON.stringify([...new Set(missing)]), JSON.stringify(list(payload.by_hand, 20, 120)), jpeg, prep.id);
  return { success: true, summary: `Prepared ${prep.domain}: ${answers.length} answer(s)`, data: { answers: answers.length } };
}

/** A page with no usable form is `final`: trying again tonight won't help. */
export function failPrep({ id, error, final } = {}) {
  const prep = running(id);
  if (!prep) return refuse('that form is not being prepared');
  const status = final || prep.attempts >= MAX_ATTEMPTS ? 'failed' : 'queued';
  db.prepare('UPDATE signup_preps SET status = ?, error = ? WHERE id = ?').run(status, cut(error, 300) || 'unknown error', prep.id);
  return { success: true, summary: `${prep.domain}: ${status}` };
}

/** The morning view with each ready directory's form, and the details to edit. */
export function withPreps(view) {
  const preps = new Map(db.prepare('SELECT id, site_check_id, status, error, form_url, answers, missing, by_hand, prepared_at, shot IS NOT NULL AS has_shot FROM signup_preps').all().map((p) => [p.site_check_id, p]));
  const ready = view.ready.map((item) => {
    const p = preps.get(item.id);
    return !p ? item : { ...item, prep: { ...p, answers: parse(p.answers), missing: parse(p.missing), by_hand: parse(p.by_hand), has_shot: !!p.has_shot, stale: isStale(p) } };
  });
  return { ...view, ready };
}

export const prepShot = (id) => db.prepare('SELECT shot FROM signup_preps WHERE id = ?').get(Number(id) || 0)?.shot || null;
