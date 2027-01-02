/**
 * Google follow-ups and the nightly recheck of Search Console and GA4 tasks.
 *
 *   05:00 IST  only while the google_checks switch is on Auto (off by default),
 *              or any time an admin presses Check now for one client
 *   1. access  can we read the client's Search Console and GA4, is the property
 *              the site's own address, and are visits arriving
 *   2. tasks   open findings the night worker tied to one of CHECKS: closed when
 *              the check passes and covers the whole task, otherwise given a note
 *   3. pages   pages changed by a live night fix or a published post: three days
 *              later, has Google visited and indexed them? The ones it hasn't
 *              become one Manual task per client ('google-<client id>')
 *
 * Plain read-only Google API calls, no AI. An error or an unclear answer never
 * closes anything. Security, spam and review work is never closed here, and
 * every closed task can be reopened; a reopened one is not closed again.
 */

import db from '../../database.js';
import { getMode } from './automationMode.js';
import { sameSite } from './googleAccess.js';
import { listSites, inspectUrl } from './searchConsoleClient.js';
import { getDailySessions } from './ga4Client.js';

const defaultSources = { listSites, inspectUrl, getDailySessions };

export const CHECKS = ['gsc_access', 'ga4_access', 'ga4_visits', 'pages_indexed'];
export const CHECKED_BY = 'Google check';
export const WAIT_DAYS = 3;
export const ASK_AGAIN_DAYS = 14;
const LOOK_BACK_DAYS = 30;
const PAGES_PER_RUN = 50;
const TASK_PAGES = 10;
const AT_ONCE = 5;
const REOPEN_DAYS = 14;
/** Work no check may close, whatever the night worker said. */
const NEVER_CLOSE = /\b(security|malware|hack\w*|spam\w*|disavow|manual actions?|compromised|reviews?)\b/i;

const sqlTime = (d) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');
const daysBefore = (now, n) => new Date(now.getTime() - n * 86400000);
const niceDate = (s) => new Date(`${String(s).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const short = (v, n = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const parseUrl = (u) => { try { const x = new URL(u); x.hash = ''; return /^https?:$/.test(x.protocol) ? x : null; } catch { return null; } };
const hostOf = (u) => parseUrl(/^[a-z]+:\/\//i.test(u || '') ? u : `https://${u}`)?.hostname.replace(/^www\./, '') || null;

/** Whether a Search Console property includes this address. https://site/ does not include https://www.site/. */
export function covers(property, url) {
  const u = parseUrl(url);
  if (!u || !property) return false;
  if (property.startsWith('sc-domain:')) {
    const d = property.slice('sc-domain:'.length).toLowerCase();
    return u.hostname === d || u.hostname.endsWith(`.${d}`);
  }
  const p = parseUrl(property);
  return !!p && u.origin === p.origin && u.pathname.startsWith(p.pathname);
}

/** An address on the client's own website or blog, tidied; null for anything else. */
function ownPage(client, url) {
  const u = parseUrl(url);
  if (!u) return null;
  const mine = [client.website_url, client.blog_site_url].map(hostOf).filter(Boolean);
  return mine.some((h) => sameSite(u.hostname.replace(/^www\./, ''), h)) ? u.href : null;
}

const CLIENT = 'SELECT id, name, website_url, blog_site_url, gsc_property, ga4_property_id FROM crm_clients';
const getClient = (id) => db.prepare(`${CLIENT} WHERE id = ?`).get(id);

// ------------------------------------------------------- the night worker's sort

/** Save which check covers a finding. Ignores anything not on the list, and pages that aren't the client's. */
export function setTaskCheck(recId, { check, covers_all: whole, pages } = {}) {
  if (!CHECKS.includes(check)) return false;
  const rec = db.prepare('SELECT id, client_id, issue, action_required FROM seo_recommendations WHERE id = ?').get(recId);
  const client = rec && getClient(rec.client_id);
  if (!client) return false;
  const given = Array.isArray(pages) ? pages : [];
  const urls = [...new Set(given.map((p) => ownPage(client, p)).filter(Boolean))].slice(0, TASK_PAGES);
  if (check === 'pages_indexed' && !urls.length) return false;
  // A page we had to leave out means the check no longer covers everything.
  const all = whole === true && (check !== 'pages_indexed' || urls.length === new Set(given).size) && !NEVER_CLOSE.test(`${rec.issue} ${rec.action_required}`);
  return db.prepare('UPDATE seo_recommendations SET google_check = ?, google_check_whole = ?, google_check_pages = ? WHERE id = ? AND google_check IS NULL')
    .run(check, all ? 1 : 0, check === 'pages_indexed' ? JSON.stringify(urls) : null, rec.id).changes > 0;
}

/** Open Search Console and GA4 tasks sorted before checks existed, for the night worker to label. */
export const unlabelledTasks = (clientId) => db.prepare(`
  SELECT id, issue, action_required, page_url FROM seo_recommendations
  WHERE client_id = ? AND status = 'open' AND fix_triage = 'not_code' AND manual_area = 'google' AND superseded_by_audit_id IS NULL AND google_check IS NULL
  ORDER BY id DESC LIMIT 20
`).all(clientId);

/** The worker found no check for it: remembered, so it isn't asked about every night. */
export function setNoCheck(recId) {
  db.prepare("UPDATE seo_recommendations SET google_check = 'none' WHERE id = ? AND google_check IS NULL").run(recId);
}

// ---------------------------------------------------------------- 1. access

async function checkSearchConsole(client, sources) {
  const property = client.gsc_property;
  if (!property) return { state: 'missing', note: 'Search Console is not connected.' };
  let sites;
  try { sites = (await sources.listSites()).filter((s) => s.permissionLevel !== 'siteUnverifiedUser').map((s) => s.siteUrl); } catch (err) {
    return { state: 'error', note: `Search Console could not be checked: ${short(err.message, 200)}` };
  }
  if (!sites.includes(property)) return { state: 'no_access', note: `We no longer have access to ${property}.` };
  const site = /^[a-z]+:\/\//i.test(client.website_url || '') ? client.website_url : client.website_url && `https://${client.website_url}`;
  if (site && !covers(property, site)) {
    const better = sites.some((s) => covers(s, site));
    return {
      state: 'wrong_address',
      note: `Connected to ${property}, but the website is ${site}. ${better ? 'Press Check under Clients → Google access to switch to the right one.' : 'Add the website\'s exact address, or the whole domain, to Search Console and give us access.'}`,
    };
  }
  return { state: 'ok', note: `Connected: ${property}` };
}

async function checkGa4(client, sources, now) {
  if (!client.ga4_property_id) return { state: 'missing', note: 'GA4 is not connected.' };
  const site = hostOf(client.website_url);
  let rows;
  try {
    rows = await sources.getDailySessions(client.ga4_property_id, { since: sqlTime(daysBefore(now, 28)).slice(0, 10), until: sqlTime(daysBefore(now, 1)).slice(0, 10) });
  } catch (err) {
    return /\b403\b/.test(err.message)
      ? { state: 'no_access', note: `We can't read GA4 property ${client.ga4_property_id}.` }
      : { state: 'error', note: `GA4 could not be checked: ${short(err.message, 200)}` };
  }
  // The website itself only: our own portal or an admin subdomain is not a visitor.
  const days = new Map();
  for (const r of rows) if (r.sessions > 0 && String(r.host).replace(/^www\./, '').toLowerCase() === site) days.set(r.date, (days.get(r.date) || 0) + r.sessions);
  const last = [...days.keys()].sort().pop();
  if (!last) return { state: 'quiet', note: 'GA4 recorded no visits to the website in the last 28 days.' };
  const weekAgo = sqlTime(daysBefore(now, 7)).slice(0, 10);
  const recent = [...days].filter(([d]) => d >= weekAgo);
  const visits = recent.reduce((n, [, s]) => n + s, 0);
  // One stray visit is not a working tag: three different days in the last week is.
  return recent.length >= 3
    ? { state: 'ok', note: `GA4 is receiving visits: ${visits} in the last 7 days, the latest on ${niceDate(last)}.` }
    : { state: 'quiet', note: `GA4 shows very few visits: ${visits} in the last 7 days, the latest on ${niceDate(last)}.` };
}

// ------------------------------------------------------- inspecting one page

/** { clear, ok, reason, link }. `clear` is false when Google gave no usable answer. */
function readInspection(r, since) {
  const clear = ['PASS', 'PARTIAL', 'FAIL', 'NEUTRAL'].includes(r?.verdict);
  const crawledAt = r?.lastCrawlTime && !Number.isNaN(Date.parse(r.lastCrawlTime)) ? sqlTime(r.lastCrawlTime) : null;
  const visited = !!crawledAt && crawledAt >= since;
  const state = short(r?.coverageState, 120);
  const reason = !crawledAt ? (state || 'Google has not visited it yet')
    : !visited ? `Google last visited on ${niceDate(crawledAt)}, before the change`
      : `Google visited on ${niceDate(crawledAt)}: ${state || 'not indexed'}`;
  // Indexed but with no visit date: we can't tell which version Google has.
  return { clear: clear && !(r.verdict === 'PASS' && !crawledAt), ok: r?.verdict === 'PASS' && visited, reason, link: r?.link || null };
}

/** One inspection per address per run, and the first refusal by Google stops the rest for this client. */
function inspector(client, sources) {
  const seen = new Map();
  let stopped = null;
  return (url) => {
    if (!covers(client.gsc_property, url)) return Promise.resolve({ error: `${client.gsc_property || 'Search Console'} does not include this address` });
    if (stopped) return Promise.resolve({ error: stopped });
    if (!seen.has(url)) {
      seen.set(url, sources.inspectUrl(client.gsc_property, url).then((result) => ({ result }), (err) => {
        const error = short(err.message, 200);
        if (/\b(403|429)\b/.test(error)) stopped = error;
        return { error };
      }));
    }
    return seen.get(url);
  };
}

async function inBatches(items, fn) {
  for (let i = 0; i < items.length; i += AT_ONCE) await Promise.all(items.slice(i, i + AT_ONCE).map(fn));
}

// ----------------------------------------------------------------- 2. tasks

/** { pass: true | false | null, note }: null when there was no clear answer. */
async function answer(rec, access, inspect) {
  const { gsc, ga4 } = access;
  const said = (r, good) => ({ pass: r.state === 'error' ? null : good.includes(r.state), note: r.note });
  if (rec.google_check === 'gsc_access') return said(gsc, ['ok']);
  if (rec.google_check === 'ga4_access') return said(ga4, ['ok', 'quiet']);
  if (rec.google_check === 'ga4_visits') return said(ga4, ['ok']);
  let urls = [];
  try { urls = JSON.parse(rec.google_check_pages) || []; } catch { /* nothing to check */ }
  if (!urls.length) return { pass: null, note: 'No page to check.' };
  const found = await Promise.all(urls.map(async (url) => ({ url, ...(await inspect(url)) })));
  const failed = found.find((f) => f.error);
  if (failed) return { pass: null, note: `Could not check ${failed.url}: ${failed.error}` };
  const read = found.map((f) => ({ url: f.url, ...readInspection(f.result, rec.created_at) }));
  const unclear = read.find((r) => !r.clear);
  if (unclear) return { pass: null, note: `Google gave no clear answer for ${unclear.url}.` };
  const left = read.filter((r) => !r.ok);
  return left.length
    ? { pass: false, note: `${read.length - left.length} of ${read.length} page(s) visited and indexed since. ${left.map((r) => `${r.url}: ${r.reason}`).join('. ')}` }
    : { pass: true, note: `Google has visited and indexed ${read.length === 1 ? 'the page' : `all ${read.length} pages`}.` };
}

async function checkTasks(client, access, inspect, now) {
  const recs = db.prepare(`
    SELECT id, issue, action_required, created_at, google_check, google_check_whole, google_check_pages FROM seo_recommendations
    WHERE client_id = ? AND status = 'open' AND fix_triage = 'not_code' AND superseded_by_audit_id IS NULL AND google_check IN (${CHECKS.map(() => '?').join(',')})
  `).all(client.id, ...CHECKS);
  let closed = 0;
  for (const rec of recs) {
    const { pass, note } = await answer(rec, access, inspect);
    const text = short(note, 1000);
    const at = sqlTime(now);
    if (pass && rec.google_check_whole && !NEVER_CLOSE.test(`${rec.issue} ${rec.action_required}`)) {
      closed += db.prepare(`
        UPDATE seo_recommendations SET status = 'completed', fixed_at = ?, fix_approved = 0, manual_note = ?, manual_by = ?, manual_at = ?, google_check_note = ?, google_checked_at = ?
        WHERE id = ? AND status = 'open' AND google_check_whole = 1
      `).run(at, text, CHECKED_BY, at, text, at, rec.id).changes;
    } else {
      db.prepare("UPDATE seo_recommendations SET google_check_note = ?, google_checked_at = ? WHERE id = ? AND status = 'open'").run(text, at, rec.id);
    }
  }
  return { checked: recs.length, closed };
}

/** Put back a task the check closed. It stays with a person from now on. */
export function reopenChecked(clientId, id) {
  const done = db.prepare(`
    UPDATE seo_recommendations SET status = 'open', fixed_at = NULL, manual_note = NULL, manual_by = NULL, manual_at = NULL, google_check_whole = 0
    WHERE id = ? AND client_id = ? AND status = 'completed' AND manual_by = ?
  `).run(Number(id) || 0, clientId, CHECKED_BY).changes;
  return done ? { status: 200 } : { status: 404, error: 'Nothing to reopen' };
}

// ----------------------------------------------------------------- 3. pages

/** Note the pages that live night fixes and published posts changed. A newer change starts the wait again. */
export function notePages(client, now = new Date()) {
  const since = sqlTime(daysBefore(now, LOOK_BACK_DAYS));
  const fixes = ['seo', 'ads'].flatMap((f) => db.prepare(`
    SELECT r.page_url AS url, b.deploy_finished_at AS changed_at, 'fix' AS source
    FROM ${f}_recommendations r JOIN seo_fix_batches b ON b.id = r.fix_batch_id
    WHERE r.client_id = ? AND r.status = 'completed' AND r.fix_commit IS NOT NULL AND r.page_url IS NOT NULL AND b.status = 'live' AND b.deploy_finished_at >= ?
  `).all(client.id, since));
  const posts = db.prepare(`
    SELECT published_url AS url, published_at AS changed_at, 'blog' AS source FROM blog_agent_runs
    WHERE client_id = ? AND status = 'published' AND published_url LIKE 'http%' AND published_at >= ?
  `).all(client.id, since);
  const save = db.prepare(`
    INSERT INTO google_pages (client_id, url, source, changed_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (client_id, url) DO UPDATE SET source = excluded.source, changed_at = excluded.changed_at, status = 'waiting',
      reason = NULL, error = NULL, note = NULL, moved_by = NULL, moved_at = NULL
    WHERE excluded.changed_at > google_pages.changed_at
  `);
  let n = 0;
  for (const p of [...fixes, ...posts]) {
    const url = ownPage(client, p.url);
    if (!url) continue;
    // An audit files findings with no page of their own under the address it
    // audited, the home page: that doesn't say which page the fix changed.
    if (p.source === 'fix' && new URL(url).pathname === '/') continue;
    n += save.run(client.id, url, p.source, p.changed_at).changes;
  }
  return n;
}

async function checkPages(client, inspect, now) {
  notePages(client, now);
  const due = db.prepare(`
    SELECT * FROM google_pages WHERE client_id = ? AND status IN ('waiting', 'ask', 'asked') AND changed_at <= ?
    ORDER BY checked_at IS NOT NULL, checked_at, id LIMIT ?
  `).all(client.id, sqlTime(daysBefore(now, WAIT_DAYS)), PAGES_PER_RUN);
  const at = sqlTime(now);
  const unclear = db.prepare('UPDATE google_pages SET error = ?, checked_at = ? WHERE id = ?');
  // Only if nobody moved it, and no newer change came in, while Google was asked.
  const move = db.prepare(`
    UPDATE google_pages SET status = ?, reason = ?, link = ?, error = NULL, checked_at = ?, moved_at = CASE WHEN status <> ? THEN ? ELSE moved_at END
    WHERE id = ? AND status = ? AND changed_at = ?
  `);
  const count = { checked: 0, indexed: 0, ask: 0 };
  await inBatches(due, async (p) => {
    const { result, error } = await inspect(p.url);
    const r = result && readInspection(result, p.changed_at);
    if (!r?.clear) { unclear.run(error || 'Google gave no clear answer', at, p.id); return; }
    const resting = p.status === 'asked' && p.moved_at > sqlTime(daysBefore(now, ASK_AGAIN_DAYS));
    const status = r.ok ? 'done' : resting ? 'asked' : 'ask';
    move.run(status, r.reason, r.link, at, status, at, p.id, p.status, p.changed_at);
    count.checked++;
    if (r.ok) count.indexed++;
    if (status === 'ask') count.ask++;
  });
  return count;
}

const FOLLOW_UP = /^google-(\d+)$/;
export const isFollowUpKey = (key) => FOLLOW_UP.test(String(key));

/** Pages to ask Google about, as one Manual task per client, in the shape the findings have. */
export function openFollowUps(clientId = null) {
  const byClient = new Map();
  for (const p of db.prepare("SELECT * FROM google_pages WHERE status = 'ask' AND (? IS NULL OR client_id = ?) ORDER BY id").all(clientId, clientId)) {
    byClient.set(p.client_id, [...(byClient.get(p.client_id) || []), p]);
  }
  return [...byClient].map(([id, pages]) => ({
    key: `google-${id}`, id, client_id: id, fleet: 'google', card: 'changed pages', manual_area: 'google', manual_group: null,
    priority: 'Medium', status: 'open', page_url: null,
    issue: `Ask Google to index ${pages.length} page${pages.length === 1 ? '' : 's'}`,
    action_required: `These pages changed and Google has not picked the change up. Open each one in Search Console and press Request indexing, then press Done here. Any that Google still has not indexed after ${ASK_AGAIN_DAYS} days come back.`,
    assigned_to: pages.find((p) => p.assigned_to)?.assigned_to || null,
    created_at: pages.map((p) => p.moved_at || p.created_at).sort()[0],
    pages: pages.map((p) => ({ url: p.url, reason: p.reason, link: p.link })),
  }));
}

const followUpClient = (key) => Number(FOLLOW_UP.exec(String(key))?.[1]);

export function assignFollowUp(key, to) {
  const n = db.prepare("UPDATE google_pages SET assigned_to = ? WHERE client_id = ? AND status = 'ask'").run(to, followUpClient(key)).changes;
  return n ? { status: 200 } : { status: 404, error: 'Task not found' };
}

/** done: indexing was requested for these pages. skip: leave them, until they change again. */
export function closeFollowUp(key, how, { note, user } = {}) {
  const text = short(note, 500);
  if (how === 'skip' && !text) return { status: 400, error: 'Say why it is not being done' };
  const n = db.prepare("UPDATE google_pages SET status = ?, note = ?, moved_by = ?, moved_at = datetime('now') WHERE client_id = ? AND status = 'ask'")
    .run(how === 'done' ? 'asked' : 'dropped', text || null, user?.email || 'admin', followUpClient(key)).changes;
  return n ? { status: 200 } : { status: 409, error: 'This task is already closed' };
}

// --------------------------------------------------------------------- runs

const running = new Set();

/** Everything for one client. Returns what happened, or null when it is already being checked. */
export async function checkClient(clientId, { sources = defaultSources, now = new Date() } = {}) {
  const client = getClient(clientId);
  if (!client) throw new Error('Client not found');
  if (running.has(clientId)) return null;
  running.add(clientId);
  try {
    const [gsc, ga4] = await Promise.all([checkSearchConsole(client, sources), checkGa4(client, sources, now)]);
    db.prepare(`
      INSERT INTO google_status (client_id, gsc, gsc_note, ga4, ga4_note, checked_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (client_id) DO UPDATE SET gsc = excluded.gsc, gsc_note = excluded.gsc_note, ga4 = excluded.ga4, ga4_note = excluded.ga4_note, checked_at = excluded.checked_at
    `).run(client.id, gsc.state, gsc.note, ga4.state, ga4.note, sqlTime(now));
    const inspect = inspector(client, sources);
    const tasks = await checkTasks(client, { gsc, ga4 }, inspect, now);
    const pages = await checkPages(client, inspect, now);
    return { client_name: client.name, tasks_checked: tasks.checked, tasks_closed: tasks.closed, pages_checked: pages.checked, pages_indexed: pages.indexed, pages_to_ask: pages.ask };
  } finally {
    running.delete(clientId);
  }
}

/** The night run: every SEO-on client, one after the other, on Auto only. */
export async function runGoogleChecks(options = {}) {
  if (getMode('google_checks') !== 'auto') return { skipped: 'Google checks are off', results: [] };
  const results = [];
  for (const { id, name } of db.prepare('SELECT id, name FROM crm_clients WHERE is_active = 1 AND seo_enabled = 1 ORDER BY id').all()) {
    try { const r = await checkClient(id, options); if (r) results.push(r); } catch (err) { results.push({ client_name: name, error: err.message }); }
  }
  return { results };
}

/** What Manual tasks shows above the Search Console and GA4 tasks. */
export function googleChecksFor(clientId) {
  return {
    mode: getMode('google_checks'),
    status: db.prepare('SELECT gsc, gsc_note, ga4, ga4_note, checked_at FROM google_status WHERE client_id = ?').get(clientId) || null,
    asked: db.prepare("SELECT COUNT(*) n FROM google_pages WHERE client_id = ? AND status = 'asked'").get(clientId).n,
    closed: db.prepare(`
      SELECT id, issue, manual_note AS note, manual_at AS closed_at FROM seo_recommendations
      WHERE client_id = ? AND status = 'completed' AND manual_by = ? AND superseded_by_audit_id IS NULL AND manual_at >= datetime('now', ?) ORDER BY manual_at DESC, id DESC
    `).all(clientId, CHECKED_BY, `-${REOPEN_DAYS} days`),
  };
}
