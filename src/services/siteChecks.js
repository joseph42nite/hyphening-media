/**
 * The night check of directory and paid-placement tasks.
 *
 * A backlink gap report turns every directory and news/PR site into a Manual
 * task saying "check the site is real and free first" (backlinkGap.js). This
 * does that check, so a person only sees sites worth their time.
 *
 *   04:00 IST  the server queues up to CHECKS_PER_NIGHT sites (queueSiteChecks),
 *              only while the site_checks switch is on Auto
 *   Mac        scripts/site_check_worker.mjs reads each site and answers
 *              keep, skip or unsure (claimSiteChecks / submitSiteCheck)
 *   day        007 closes the suggested skips in Manual tasks, or keeps them
 *
 * A skip closes by itself only when the client's auto-close switch is on, which
 * needs REVIEWS_BEFORE_AUTO decisions by a person first, and the worker called
 * it clear cut for a reason in AUTO_SKIP_CODES. Everything closed this way can
 * be reopened. Nothing here submits a listing, writes to a site or spends money.
 *
 * The worker reads strangers' pages, so every field it returns is checked here.
 */

import db from '../../database.js';
import { getMode } from './automationMode.js';
import { closeManualTask } from './manualTasks.js';
import { getSetting, setSetting } from './outreach.js';

export const CHECKS_PER_NIGHT = 40;
export const CLAIM_SIZE = 10;
export const REVIEWS_BEFORE_AUTO = 10;
const MAX_ATTEMPTS = 3;
const STALE_MINUTES = 120;
const AUTO_BY = 'night check';
const NOTE_PREFIX = 'Site check: ';

export const SKIP_CODES = ['dead', 'spam', 'irrelevant', 'no_listings', 'already_listed', 'poor_value'];
/** Skips that are plain facts. "Already listed" and "poor value" are judgement, so a person decides. */
const AUTO_SKIP_CODES = ['dead', 'spam', 'irrelevant', 'no_listings'];

const KIND_BY_METRIC = { 'Directory listing': 'directory', 'News or PR placement': 'news_pr' };
const TASKS = `
  FROM seo_recommendations r JOIN crm_clients c ON c.id = r.client_id
  WHERE r.status = 'open' AND r.superseded_by_audit_id IS NULL AND r.fix_triage = 'not_code'
    AND r.manual_group LIKE 'gap:%' AND r.metric IN ('Directory listing', 'News or PR placement')`;

const cut = (v, n) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? s.slice(0, n) : null; };
const autoKey = (clientId) => `site_check_auto_close_${clientId}`;

/** Open tasks as sites, most urgent first: [{ client_id, domain, kind, rec_id }]. */
function openSites(clientId = null) {
  const rows = db.prepare(`
    SELECT r.id, r.client_id, r.manual_group, r.metric ${TASKS} AND c.is_active = 1 ${clientId ? 'AND r.client_id = ?' : ''}
    ORDER BY CASE r.priority WHEN 'Critical' THEN 0 WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END, r.id
  `).all(...(clientId ? [clientId] : []));
  const sites = new Map();
  for (const r of rows) {
    const domain = r.manual_group.slice(4);
    const id = `${r.client_id}:${domain}`;
    if (!sites.has(id)) sites.set(id, { client_id: r.client_id, domain, kind: KIND_BY_METRIC[r.metric], rec_id: r.id });
  }
  return [...sites.values()];
}

const findCheck = (clientId, domain) => db.prepare('SELECT * FROM site_checks WHERE client_id = ? AND domain = ?').get(clientId, domain);

/** Close the site's open task(s) as "Not doing", with the check's reason. */
function closeTasks(check, by, reason = check.reason) {
  const site = openSites(check.client_id).find((s) => s.domain === check.domain);
  if (!site) return false;
  return closeManualTask(String(site.rec_id), 'skip', { note: `${NOTE_PREFIX}${reason || 'not worth a listing'}`, user: { email: by } }).status === 200;
}

function decide(check, decision, by) {
  db.prepare("UPDATE site_checks SET decision = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ?").run(decision, by, check.id);
}

/**
 * Queue sites not checked yet. Nightly: every client, on Auto only. With a
 * clientId (the Check now button): that client, whatever the switch says.
 * A site already decided "skip" that a new report raised again is closed here.
 */
export function queueSiteChecks({ by = 'agent', clientId = null, limit = CHECKS_PER_NIGHT } = {}) {
  if (!clientId && getMode('site_checks') !== 'auto') return { queued: 0, closed: 0, reason: 'site checks are on Manual' };
  return db.transaction(() => {
    let queued = 0;
    let closed = 0;
    const insert = db.prepare('INSERT INTO site_checks (client_id, domain, kind, requested_by) VALUES (?, ?, ?, ?)');
    const retry = db.prepare("UPDATE site_checks SET status = 'queued', attempts = 0, error = NULL, requested_by = ? WHERE id = ?");
    for (const s of openSites(clientId)) {
      const check = findCheck(s.client_id, s.domain);
      if (check?.decision === 'skip') { if (closeTasks(check, AUTO_BY, `already decided by ${check.decided_by}`)) closed++; continue; }
      if (queued >= limit) continue;
      // A failed site is tried again only when a person asks.
      if (!check) { insert.run(s.client_id, s.domain, s.kind, by); queued++; }
      else if (check.status === 'failed' && clientId) { retry.run(by, check.id); queued++; }
    }
    return { queued, closed, reason: queued ? null : 'every open site is already checked or waiting' };
  })();
}

/** The worker takes the next few sites, with what it needs to judge them. */
export function claimSiteChecks(worker = 'mac') {
  return db.transaction(() => {
    // A worker that died mid-run leaves its sites running: give them back.
    db.prepare(`
      UPDATE site_checks SET status = CASE WHEN attempts >= ? THEN 'failed' ELSE 'queued' END, error = 'the worker stopped before finishing'
      WHERE status = 'running' AND started_at <= datetime('now', ?)
    `).run(MAX_ATTEMPTS, `-${STALE_MINUTES} minutes`);
    const open = new Set(openSites().map((s) => `${s.client_id}:${s.domain}`));
    const jobs = [];
    for (const c of db.prepare("SELECT * FROM site_checks WHERE status = 'queued' ORDER BY id").all()) {
      if (jobs.length >= CLAIM_SIZE) break;
      // Closed by hand since it was queued: nothing left to check.
      if (!open.has(`${c.client_id}:${c.domain}`)) { db.prepare('DELETE FROM site_checks WHERE id = ?').run(c.id); continue; }
      db.prepare("UPDATE site_checks SET status = 'running', attempts = attempts + 1, started_at = datetime('now'), error = ? WHERE id = ?").run(`claimed by ${worker}`, c.id);
      const client = db.prepare('SELECT name, website_url, brand_positioning, brand_audience_primary, blog_compliance_profile FROM crm_clients WHERE id = ?').get(c.client_id);
      jobs.push({
        id: c.id, domain: c.domain, kind: c.kind,
        client: {
          name: client.name, website_url: client.website_url, positioning: cut(client.brand_positioning, 600),
          audience: cut(client.brand_audience_primary, 400), healthcare: client.blog_compliance_profile === 'healthcare',
        },
      });
    }
    return jobs;
  })();
}

/** A link on the checked site itself, or null: the page may have suggested any address. */
function ownUrl(url, domain) {
  try {
    const u = new URL(String(url));
    const host = u.hostname.toLowerCase();
    return ['http:', 'https:'].includes(u.protocol) && !u.username && (host === domain || host.endsWith(`.${domain}`)) ? u.href.slice(0, 500) : null;
  } catch { return null; }
}

const running = (id) => db.prepare("SELECT * FROM site_checks WHERE id = ? AND status = 'running'").get(Number(id) || 0);

/** One site's answer: { id, verdict, skip_code, clear_cut, reason, cost, price_note, submit_url }. */
export function submitSiteCheck(payload) {
  const check = running(payload?.id);
  if (!check) return { success: false, summary: 'No running site check with that id' };
  const reason = cut(payload.reason, 300);
  if (!['keep', 'skip', 'unsure'].includes(payload.verdict) || !reason) return failSiteCheck({ id: check.id, error: 'the answer had no verdict or reason' });
  const code = payload.verdict === 'skip' && SKIP_CODES.includes(payload.skip_code) ? payload.skip_code : null;
  return db.transaction(() => {
    db.prepare(`
      UPDATE site_checks SET status = 'done', error = NULL, verdict = ?, skip_code = ?, clear_cut = ?, reason = ?, cost = ?, price_note = ?,
        submit_url = ?, checked_at = datetime('now') WHERE id = ?
    `).run(payload.verdict, code, code && payload.clear_cut === true ? 1 : 0, reason,
      ['free', 'paid'].includes(payload.cost) ? payload.cost : 'unknown', cut(payload.price_note, 200), ownUrl(payload.submit_url, check.domain), check.id);
    const done = findCheck(check.client_id, check.domain);
    let closed = false;
    // A person's earlier decision stands, whatever a later check says.
    if (!done.decision && done.clear_cut && AUTO_SKIP_CODES.includes(code) && autoCloseOn(check.client_id) && closeTasks(done, AUTO_BY)) {
      decide(done, 'skip', AUTO_BY);
      closed = true;
    }
    return { success: true, summary: `${check.domain}: ${payload.verdict}${closed ? ' (closed)' : ''}`, data: { closed } };
  })();
}

export function failSiteCheck(payload) {
  const check = running(payload?.id);
  if (!check) return { success: false, summary: 'No running site check with that id' };
  const status = check.attempts >= MAX_ATTEMPTS ? 'failed' : 'queued';
  db.prepare('UPDATE site_checks SET status = ?, error = ? WHERE id = ?').run(status, cut(payload.error, 300) || 'unknown error', check.id);
  return { success: true, summary: `${check.domain}: ${status === 'failed' ? 'could not be checked' : 'will be tried again'}` };
}

// ------------------------------------------------------------ Manual tasks tab

const reviewedCount = (clientId) => db.prepare('SELECT COUNT(*) n FROM site_checks WHERE client_id = ? AND decision IS NOT NULL AND decided_by != ?').get(clientId, AUTO_BY).n;
export const autoCloseOn = (clientId) => getSetting(autoKey(clientId)) === '1';

export function setAutoClose(clientId, on, by) {
  if (on && reviewedCount(clientId) < REVIEWS_BEFORE_AUTO) {
    return { status: 400, error: `Review at least ${REVIEWS_BEFORE_AUTO} suggestions for this client first` };
  }
  setSetting(autoKey(clientId), on ? '1' : '0', by);
  return { status: 200 };
}

/** What the tab shows: the answer for each open site, and the skips already closed. */
export function siteChecksFor(clientId) {
  const open = openSites(clientId);
  const checks = new Map(db.prepare(`
    SELECT id, domain, kind, status, error, verdict, skip_code, clear_cut, reason, cost, price_note, submit_url, decision, decided_by, decided_at, checked_at
    FROM site_checks WHERE client_id = ?
  `).all(clientId).map((c) => [c.domain, c]));
  const sites = {};
  for (const s of open) sites[s.domain] = checks.get(s.domain) || null;
  const closed = [...checks.values()].filter((c) => c.decision === 'skip' && !(c.domain in sites) && reopenable(clientId, c.domain).length)
    .sort((a, b) => String(b.decided_at).localeCompare(String(a.decided_at)));
  return {
    sites, closed, mode: getMode('site_checks'), auto_close: autoCloseOn(clientId),
    reviewed: reviewedCount(clientId), reviews_needed: REVIEWS_BEFORE_AUTO, per_run: CHECKS_PER_NIGHT,
  };
}

/** Skip or keep the sites 007 ticked. Skip closes their tasks; only a suggested skip can be closed this way. */
export function decideSites(clientId, ids, decision, by) {
  if (!['keep', 'skip'].includes(decision)) return { status: 400, error: 'decision must be keep or skip' };
  if (!Array.isArray(ids) || !ids.length || ids.length > 500) return { status: 400, error: 'Pick at least one site' };
  return db.transaction(() => {
    let changed = 0;
    for (const id of new Set(ids.map(Number))) {
      const check = db.prepare("SELECT * FROM site_checks WHERE id = ? AND client_id = ? AND status = 'done'").get(id || 0, clientId);
      if (!check || (decision === 'skip' && (check.verdict !== 'skip' || check.decision === 'keep'))) continue;
      if (decision === 'skip' && !closeTasks(check, by)) continue;
      decide(check, decision, by);
      changed++;
    }
    return { status: 200, changed };
  })();
}

/** "Not doing" pressed on a checked site's own task: remember it for the next report. */
export function rememberSkip(key, by) {
  const rec = /^\d+$/.test(String(key)) && db.prepare('SELECT client_id, manual_group FROM seo_recommendations WHERE id = ?').get(Number(key));
  if (!rec?.manual_group?.startsWith('gap:')) return;
  const check = findCheck(rec.client_id, rec.manual_group.slice(4));
  if (check) decide(check, 'skip', by);
}

const reopenable = (clientId, domain) => db.prepare(`
  SELECT id FROM seo_recommendations WHERE client_id = ? AND manual_group = ? AND status = 'ignored' AND superseded_by_audit_id IS NULL AND manual_note LIKE ?
`).all(clientId, `gap:${domain}`, `${NOTE_PREFIX}%`);

/** Undo a skip: the task comes back, and the site is kept from now on. */
export function reopenSite(clientId, id, by) {
  const check = db.prepare("SELECT * FROM site_checks WHERE id = ? AND client_id = ? AND decision = 'skip'").get(Number(id) || 0, clientId);
  const recs = check ? reopenable(clientId, check.domain) : [];
  if (!recs.length) return { status: 404, error: 'Nothing to reopen for that site' };
  db.transaction(() => {
    const open = db.prepare("UPDATE seo_recommendations SET status = 'open', manual_note = NULL, manual_by = NULL, manual_at = NULL WHERE id = ?");
    for (const r of recs) open.run(r.id);
    decide(check, 'keep', by);
  })();
  return { status: 200 };
}

/** For the morning brief: suggestions waiting for 007, one line per client. */
export function siteCheckSummaryLines() {
  return db.prepare('SELECT id, name FROM crm_clients WHERE is_active = 1 ORDER BY id').all().map((c) => {
    const waiting = Object.values(siteChecksFor(c.id).sites).filter((s) => s?.verdict === 'skip' && !s.decision).length;
    return waiting ? `- ${c.name}: ${waiting} suggested skip(s) to review` : null;
  }).filter(Boolean);
}
