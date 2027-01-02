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
 * Who decides: the social media manager login (Omkar) leads directory tasks:
 * skips, keeps, sign-ups, progress and who does them. Anything that costs money
 * (paid listings, news and PR placements) and both automatic switches stay with
 * an admin. The morning sections (morningView) and reminders are built here too.
 *
 * Passwords never come here: a sign-up records only which vault holds its login.
 *
 * The worker reads strangers' pages, so every field it returns is checked here.
 */

import db from '../../database.js';
import { getMode } from './automationMode.js';
import { listingDetails } from './listingDetails.js';
import { draftFor } from './listingDrafts.js';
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

/** Logins that lead directory tasks, besides admins. By role: assignee emails are not login emails. */
export const LEAD_ROLES = ['ops_social_media_manager'];
const ADMIN_ROLES = ['admin', 'super_admin'];
export const isAdminRole = (role) => ADMIN_ROLES.includes(role);
export const canLeadDirectories = (role) => isAdminRole(role) || LEAD_ROLES.includes(role);

/** What a started sign-up can wait on, and after how many quiet days it is brought up again. */
export const WAITING_FOR = {
  email_confirmation: { label: 'Email confirmation', days: 3 },
  phone_code: { label: 'Phone code', days: 3 },
  directory_approval: { label: 'Directory approval', days: 7 },
  client_approval: { label: 'Client approval', days: 3 },
  payment: { label: 'Payment decision', days: 3 },
};
export const REMIND_AFTER_DAYS = 3;

const cut = (v, n) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? s.slice(0, n) : null; };
const autoKey = (clientId) => `site_check_auto_close_${clientId}`;

/** Open tasks as sites, most urgent first: [{ client_id, domain, kind, rec_id, assigned_to }]. */
function openSites(clientId = null) {
  const rows = db.prepare(`
    SELECT r.id, r.client_id, r.manual_group, r.metric, r.assigned_to ${TASKS} AND c.is_active = 1 ${clientId ? 'AND r.client_id = ?' : ''}
    ORDER BY CASE r.priority WHEN 'Critical' THEN 0 WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END, r.id
  `).all(...(clientId ? [clientId] : []));
  const sites = new Map();
  for (const r of rows) {
    const domain = r.manual_group.slice(4);
    const id = `${r.client_id}:${domain}`;
    const seen = sites.get(id);
    if (seen) seen.assigned_to ||= r.assigned_to;
    else sites.set(id, { client_id: r.client_id, domain, kind: KIND_BY_METRIC[r.metric], rec_id: r.id, assigned_to: r.assigned_to });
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
  db.prepare("UPDATE site_checks SET decision = ?, decided_by = ?, decided_at = datetime('now'), moved_at = datetime('now') WHERE id = ?").run(decision, decision && by, check.id);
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
export function ownUrl(url, domain) {
  try {
    const u = new URL(String(url));
    const host = u.hostname.toLowerCase();
    return ['http:', 'https:'].includes(u.protocol) && !u.username && (host === domain || host.endsWith(`.${domain}`)) ? u.href.slice(0, 500) : null;
  } catch { return null; }
}

/** Never "no": some checks (a CAPTCHA above all) only appear once the form is sent. */
function signupOf(s) {
  const one = (v) => (v === 'yes' ? 'yes' : 'maybe');
  return { captcha: one(s?.captcha), email: one(s?.email), phone: one(s?.phone) };
}

const running = (id) => db.prepare("SELECT * FROM site_checks WHERE id = ? AND status = 'running'").get(Number(id) || 0);

/** One site's answer: { id, verdict, skip_code, clear_cut, reason, cost, price_note, submit_url, signup }. */
export function submitSiteCheck(payload) {
  const check = running(payload?.id);
  if (!check) return { success: false, summary: 'No running site check with that id' };
  const reason = cut(payload.reason, 300);
  if (!['keep', 'skip', 'unsure'].includes(payload.verdict) || !reason) return failSiteCheck({ id: check.id, error: 'the answer had no verdict or reason' });
  const code = payload.verdict === 'skip' && SKIP_CODES.includes(payload.skip_code) ? payload.skip_code : null;
  return db.transaction(() => {
    db.prepare(`
      UPDATE site_checks SET status = 'done', error = NULL, verdict = ?, skip_code = ?, clear_cut = ?, reason = ?, cost = ?, price_note = ?,
        submit_url = ?, signup = ?, checked_at = datetime('now'), moved_at = datetime('now') WHERE id = ?
    `).run(payload.verdict, code, code && payload.clear_cut === true ? 1 : 0, reason,
      ['free', 'paid'].includes(payload.cost) ? payload.cost : 'unknown', cut(payload.price_note, 200), ownUrl(payload.submit_url, check.domain), JSON.stringify(signupOf(payload.signup)), check.id);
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
    SELECT id, domain, kind, status, error, verdict, skip_code, clear_cut, reason, cost, price_note, submit_url, decision, decided_by, decided_at, checked_at, waiting_for
    FROM site_checks WHERE client_id = ?
  `).all(clientId).map((c) => [c.domain, c]));
  const sites = {};
  const kinds = {};
  for (const s of open) { sites[s.domain] = checks.get(s.domain) || null; kinds[s.domain] = s.kind; }
  const closed = [...checks.values()].filter((c) => c.decision === 'skip' && !(c.domain in sites) && reopenable(clientId, c.domain).length)
    .sort((a, b) => String(b.decided_at).localeCompare(String(a.decided_at)));
  return {
    sites, kinds, closed, mode: getMode('site_checks'), auto_close: autoCloseOn(clientId),
    reviewed: reviewedCount(clientId), reviews_needed: REVIEWS_BEFORE_AUTO, per_run: CHECKS_PER_NIGHT,
  };
}

const costsMoney = (check) => check.kind === 'news_pr' || check.cost === 'paid' || check.waiting_for === 'payment';
const ADMIN_ONLY = { status: 403, error: 'Paid listings and placements are an admin\'s decision' };

/**
 * Skip or keep the sites ticked. Skip closes their tasks; only a suggested skip
 * can be closed this way. `lead`: a directory lead, not an admin. They may skip
 * any directory but keep only ones that are not known to cost money.
 */
export function decideSites(clientId, ids, decision, by, { lead = false } = {}) {
  if (!['keep', 'skip'].includes(decision)) return { status: 400, error: 'decision must be keep or skip' };
  if (!Array.isArray(ids) || !ids.length || ids.length > 500) return { status: 400, error: 'Pick at least one site' };
  return db.transaction(() => {
    let changed = 0;
    let refused = 0;
    for (const id of new Set(ids.map(Number))) {
      const check = db.prepare("SELECT * FROM site_checks WHERE id = ? AND client_id = ? AND status = 'done'").get(id || 0, clientId);
      if (!check || (decision === 'skip' && (check.verdict !== 'skip' || check.decision === 'keep'))) continue;
      if (lead && (decision === 'keep' ? costsMoney(check) : check.kind !== 'directory')) { refused++; continue; }
      if (decision === 'skip' && !closeTasks(check, by)) continue;
      decide(check, decision, by);
      // Keeping one that waited on a payment decision is the yes to pay: it is ready again.
      if (check.waiting_for === 'payment') db.prepare('UPDATE site_checks SET waiting_for = NULL, waiting_note = NULL WHERE id = ?').run(check.id);
      changed++;
    }
    return refused && !changed ? ADMIN_ONLY : { status: 200, changed };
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
export function reopenSite(clientId, id, by, { lead = false } = {}) {
  const check = db.prepare("SELECT * FROM site_checks WHERE id = ? AND client_id = ? AND decision = 'skip'").get(Number(id) || 0, clientId);
  const recs = check ? reopenable(clientId, check.domain) : [];
  if (!recs.length) return { status: 404, error: 'Nothing to reopen for that site' };
  if (lead && check.kind !== 'directory') return ADMIN_ONLY;
  db.transaction(() => {
    const open = db.prepare("UPDATE seo_recommendations SET status = 'open', manual_note = NULL, manual_by = NULL, manual_at = NULL WHERE id = ?");
    for (const r of recs) open.run(r.id);
    // Reopening a paid one is not a yes to pay: its decision is asked again.
    decide(check, costsMoney(check) ? null : 'keep', by);
  })();
  return { status: 200 };
}

// ------------------------------------------------------------ sign-ups

/** Whether an open manual task is a directory listing: the tasks a lead may hand to someone else. */
export const isDirectoryTask = (key) => /^\d+$/.test(String(key))
  && !!db.prepare("SELECT 1 FROM seo_recommendations WHERE id = ? AND status = 'open' AND metric = 'Directory listing' AND manual_group LIKE 'gap:%'").get(Number(key));

/** A checked site whose task is still open, for the sign-up actions. */
function signupSite(clientId, id) {
  const check = db.prepare("SELECT * FROM site_checks WHERE id = ? AND client_id = ? AND status = 'done'").get(Number(id) || 0, clientId);
  return check && openSites(clientId).some((s) => s.domain === check.domain) ? check : null;
}

/** The sign-up is started and waits on something, or (null) is back to ready. */
export function setWaiting(clientId, id, waitingFor, note, { lead = false } = {}) {
  const check = signupSite(clientId, id);
  if (!check) return { status: 404, error: 'That site has no open task' };
  if (waitingFor && !Object.hasOwn(WAITING_FOR, waitingFor)) return { status: 400, error: 'Pick what it is waiting for' };
  if (lead && (check.kind !== 'directory' || check.waiting_for === 'payment' || (check.cost === 'paid' && check.decision !== 'keep'))) return ADMIN_ONLY;
  db.prepare("UPDATE site_checks SET waiting_for = ?, waiting_note = ?, moved_at = datetime('now') WHERE id = ?").run(waitingFor || null, waitingFor ? cut(note, 200) : null, check.id);
  return { status: 200 };
}

/** Record that an account exists and which vault holds its login. */
export function setAccount(clientId, id, vault, by, { lead = false } = {}) {
  const check = signupSite(clientId, id);
  if (!check) return { status: 404, error: 'That site has no open task' };
  if (lead && check.kind !== 'directory') return ADMIN_ONLY;
  const name = cut(vault, 60);
  db.prepare("UPDATE site_checks SET account_vault = ?, account_by = ?, account_at = datetime('now') WHERE id = ?").run(name, name ? by : null, check.id);
  return { status: 200 };
}

/** Where a checked site stands: ready, waiting, decision or skip; null until it is checked. */
function stageOf(check) {
  if (check?.status === 'failed') return 'decision';
  if (check?.status !== 'done') return null;
  if (check.waiting_for === 'payment') return 'decision';
  if (check.waiting_for) return 'waiting';
  if (check.decision === 'keep') return 'ready';
  if (check.verdict === 'skip') return 'skip';
  return check.verdict === 'unsure' || costsMoney(check) ? 'decision' : 'ready';
}

const jsonObject = (s) => { try { return JSON.parse(s) || null; } catch { return null; } };

/** Every open, checked site of every active client, with its stage and how long nothing has happened. */
function boardItems() {
  const checks = new Map(db.prepare(`
    SELECT s.*, c.name AS client_name, (c.blog_compliance_profile = 'healthcare' OR c.blog_review_required = 1) AS client_approves,
      CAST(julianday('now') - julianday(COALESCE(s.moved_at, s.checked_at, s.created_at)) AS INTEGER) AS quiet_days
    FROM site_checks s JOIN crm_clients c ON c.id = s.client_id
  `).all().map((c) => [`${c.client_id}:${c.domain}`, c]));
  const items = [];
  for (const site of openSites()) {
    const c = checks.get(`${site.client_id}:${site.domain}`);
    const stage = stageOf(c);
    if (!stage) continue;
    const paid = costsMoney(c) && c.decision !== 'keep';
    items.push({
      id: c.id, key: String(site.rec_id), client_id: c.client_id, client: c.client_name, domain: c.domain, kind: c.kind, stage,
      verdict: c.verdict, reason: c.reason || c.error, cost: c.cost, price_note: c.price_note, submit_url: c.submit_url, signup: jsonObject(c.signup),
      client_approves: !!c.client_approves, admin_only: c.kind === 'news_pr' || (stage === 'decision' && paid), assigned_to: site.assigned_to,
      waiting_for: c.waiting_for, waiting_note: c.waiting_note, account_vault: c.account_vault, checked_at: c.checked_at, quiet_days: c.quiet_days,
      // Reminders are for the directories a lead can move, not for what an admin has to decide.
      late: c.kind === 'directory' && !(stage === 'decision' && paid) && c.quiet_days >= (WAITING_FOR[c.waiting_for]?.days ?? REMIND_AFTER_DAYS),
    });
  }
  return items;
}

/** Directories in "Ready to sign up", for the form preparation (signupPrep.js). */
export const readyDirectories = () => boardItems().filter((i) => i.stage === 'ready' && i.kind === 'directory');

/** Directories being signed up for, started or not: their inner forms can be prepared (pageForms.js). */
export const openDirectories = () => boardItems().filter((i) => ['ready', 'waiting'].includes(i.stage) && i.kind === 'directory');

/**
 * Whether this person may fill in this client's profile on a directory. It must
 * be one we checked and didn't skip, or one with a saved login. A lead needs an
 * admin's yes first when it costs money, as everywhere else.
 */
export function mayFillSite(clientId, domain, { lead = false } = {}) {
  const check = findCheck(clientId, domain) || findCheck(clientId, `www.${domain}`);
  if (check?.decision === 'skip') return { status: 403, error: 'That directory was skipped for this client' };
  if (check && lead && (check.kind !== 'directory' || (costsMoney(check) && check.decision !== 'keep'))) return ADMIN_ONLY;
  if (!check && !db.prepare('SELECT 1 FROM site_logins WHERE client_id = ? AND domain = ?').get(clientId, domain)) return { status: 404, error: 'That directory is not one of this client\'s' };
  return { status: 200 };
}

/** The morning sections, for all clients: { ready, waiting, decision, overnight, details, ... }. */
export function morningView() {
  const items = boardItems();
  const day = db.prepare("SELECT datetime('now', '-1 day') t").get().t;
  // Checked in the last day, plus every suggested skip nobody has answered yet.
  const closed = db.prepare(`
    SELECT s.id, s.client_id, c.name AS client, s.domain, s.kind, s.verdict, s.reason, s.cost, s.price_note, s.checked_at, s.decided_by
    FROM site_checks s JOIN crm_clients c ON c.id = s.client_id
    WHERE c.is_active = 1 AND s.decision = 'skip' AND s.decided_by = ? AND s.decided_at >= ? ORDER BY s.id
  `).all(AUTO_BY, day).map((c) => ({ ...c, stage: 'closed' }));
  const overnight = [...items.filter((i) => i.stage === 'skip' || (i.checked_at && i.checked_at >= day)), ...closed];
  const order = { skip: 0, closed: 1, decision: 2, ready: 3, waiting: 4 };
  const lateFirst = (a, b) => b.late - a.late || b.quiet_days - a.quiet_days;
  const pick = (stage) => items.filter((i) => i.stage === stage).sort(lateFirst);
  const ready = pick('ready');
  const waiting = pick('waiting');
  return {
    ready, waiting, decision: pick('decision'),
    overnight: overnight.sort((a, b) => order[a.stage] - order[b.stage]),
    details: Object.fromEntries([...new Set([...ready, ...waiting].map((i) => i.client_id))].map((id) => [id, { ...listingDetails(id), draft: draftFor(id) }])),
    clients: db.prepare('SELECT id, name FROM crm_clients WHERE is_active = 1 ORDER BY name').all(),
    waiting_options: Object.entries(WAITING_FOR).map(([key, w]) => ({ key, label: w.label })),
  };
}

/** Directory tasks nothing has happened on for too long: the Today page's reminder. */
export const lateDirectoryTasks = () => boardItems().filter((i) => i.late).sort((a, b) => b.quiet_days - a.quiet_days);

/** For the morning brief: suggestions waiting for 007, one line per client. */
export function siteCheckSummaryLines() {
  return db.prepare('SELECT id, name FROM crm_clients WHERE is_active = 1 ORDER BY id').all().map((c) => {
    const waiting = Object.values(siteChecksFor(c.id).sites).filter((s) => s?.verdict === 'skip' && !s.decision).length;
    return waiting ? `- ${c.name}: ${waiting} suggested skip(s) to review` : null;
  }).filter(Boolean);
}
