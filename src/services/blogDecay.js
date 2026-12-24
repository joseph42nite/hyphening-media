/**
 * Blog pages losing Google traffic, for the Blog Monitor's "Losing traffic"
 * list. Same idea as the blog plugin's blog-decay skill, done on the server
 * with the Search Console access we already have: the last 28 days against the
 * 28 before, and the last 90 against the 90 before.
 *
 * No AI here, and it never touches a post (refreshing one is blogRefresh.js): a flag is a prompt to look, not proof.
 * Season, a Google update or a moved page all look the same from here.
 */

import db from '../../database.js';
import * as gsc from './searchConsoleClient.js';

// The rules. Kept as plain numbers so they are easy to argue with.
export const SPANS = [28, 90];
export const MIN_DROP = 0.2;
export const MIN_CLICKS = 10;       // before the drop; below this a fall means nothing
export const MIN_VIEWS = 200;       // likewise, times shown in Google
const LAG_DAYS = 3;                 // Search Console's final numbers run 2-3 days late
const QUIET_DAYS = 60;              // after "Handled", time for a refresh to show before it can come back

/** The live answer for a page: 200, 301, 404... or null when the site did not answer. */
async function pageStatus(url) {
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
    await res.body?.cancel();
    return res.status;
  } catch { return null; }
}
const defaultSources = { gsc, pageStatus };

const day = (now, back) => new Date(now.getTime() - back * 86400000).toISOString().slice(0, 10);

/** The two date ranges of one span, both the same length and next to each other. */
export function periods(span, now = new Date()) {
  return {
    now: { since: day(now, LAG_DAYS + span - 1), until: day(now, LAG_DAYS) },
    before: { since: day(now, LAG_DAYS + 2 * span - 1), until: day(now, LAG_DAYS + span) },
  };
}

const bareHost = (h) => h.toLowerCase().replace(/^www\./, '');

/**
 * The path of a blog post on the client's own site, or null for anything else
 * (other pages, the blog's own list page, subdomains). http and https, www,
 * a trailing slash and tracking parameters all count as the same page.
 */
export function blogPath(page, blogUrl, folders = []) {
  let url;
  let root;
  try { url = new URL(page); root = new URL(blogUrl); } catch { return null; }
  if (bareHost(url.hostname) !== bareHost(root.hostname)) return null;
  const path = url.pathname.replace(/\/+$/, '');
  const bases = [root.pathname.replace(/\/+$/, ''), ...folders];
  return !bases.includes(path) && bases.some((base) => path.startsWith(`${base}/`)) ? path : null;
}

/**
 * Where the client's posts really live, from the ones we published: F16s's
 * list is at /blogs-and-news but its posts are under /blog/.
 */
function postFolders(clientId) {
  const urls = db.prepare("SELECT published_url FROM blog_agent_runs WHERE client_id = ? AND published_url LIKE 'http%'").pluck().all(clientId);
  const folders = urls.map((u) => { try { return new URL(u).pathname.replace(/\/+$/, '').replace(/\/[^/]*$/, ''); } catch { return ''; } });
  return [...new Set(folders.filter(Boolean))];
}

const fall = (before, now, min) => (before >= min ? (before - now) / before : 0);

/** What fell for one page: { drop, clicksDrop, viewsDrop } across both spans, or null when nothing did. */
export function assess(numbers) {
  let clicksDrop = 0;
  let viewsDrop = 0;
  for (const n of Object.values(numbers)) {
    clicksDrop = Math.max(clicksDrop, fall(...n.clicks, MIN_CLICKS));
    viewsDrop = Math.max(viewsDrop, fall(...n.views, MIN_VIEWS));
  }
  const drop = Math.max(clicksDrop, viewsDrop);
  return drop >= MIN_DROP ? { drop, clicksDrop, viewsDrop } : null;
}

const severityOf = (drop) => (drop >= 0.6 ? 'critical' : drop >= 0.4 ? 'high' : 'warning');

function suggestionFor({ drop, clicksDrop, viewsDrop }, status) {
  if (status === 404 || status === 410) return 'The page is gone. Put it back, or forward it to the closest live post.';
  if (drop >= 0.6) return 'Check Google still lists the page. Then refresh it, or merge it into a stronger post.';
  if (clicksDrop >= MIN_DROP && viewsDrop < MIN_DROP) return 'Still shown, but clicked less. Look at the title and at what ranks above it.';
  if (clicksDrop < MIN_DROP) return 'Shown less often. Update its facts and links if the topic still matters.';
  return 'Refresh it: newer facts, a clearer title, links from newer posts.';
}

const blogClients = () => db.prepare(`
  SELECT id, name, gsc_property, blog_site_url FROM crm_clients
  WHERE is_active = 1 AND client_type = 'marketing' AND blog_enabled = 1 ORDER BY name
`).all();

/** Checks one client and saves the result. Returns { checked, flagged } or throws. */
export async function checkBlogDecay(clientId, { sources = defaultSources, now = new Date() } = {}) {
  const client = db.prepare('SELECT id, name, gsc_property, blog_site_url FROM crm_clients WHERE id = ?').get(clientId);
  if (!client) throw new Error(`Client ${clientId} not found`);
  const at = now.toISOString().slice(0, 19).replace('T', ' ');
  const saveCheck = (totals, error) => db.prepare(`
    INSERT INTO blog_decay_checks (client_id, checked_at, totals_json, error) VALUES (?, ?, ?, ?)
    ON CONFLICT (client_id) DO UPDATE SET checked_at = excluded.checked_at, error = excluded.error,
      totals_json = COALESCE(excluded.totals_json, totals_json)
  `).run(clientId, at, totals ? JSON.stringify(totals) : null, error);

  try {
    if (!client.gsc_property) throw new Error('Search Console is not connected for this client.');
    if (!client.blog_site_url) throw new Error('No blog address is saved for this client.');

    const folders = postFolders(clientId);
    const pages = new Map(); // path -> { url, numbers }
    const totals = {};
    for (const span of SPANS) {
      const range = periods(span, now);
      const [before, current] = await Promise.all([
        sources.gsc.getPages(client.gsc_property, range.before),
        sources.gsc.getPages(client.gsc_property, range.now),
      ]);
      [before, current].forEach((rows, i) => {
        for (const row of rows) {
          const path = blogPath(row.page, client.blog_site_url, folders);
          if (!path) continue;
          if (!pages.has(path)) pages.set(path, { url: new URL(path, client.blog_site_url).href, numbers: {} });
          const n = pages.get(path).numbers;
          n[span] ??= { clicks: [0, 0], views: [0, 0] };
          n[span].clicks[i] += row.clicks;
          n[span].views[i] += row.impressions;
        }
      });
      const all = [...pages.values()].map((p) => p.numbers[span]).filter(Boolean);
      const sum = (key, i) => all.reduce((t, n) => t + n[key][i], 0);
      totals[span] = { pages: all.length, clicks: [sum('clicks', 0), sum('clicks', 1)], views: [sum('views', 0), sum('views', 1)] };
    }

    const flags = [];
    for (const [path, { url, numbers }] of pages) {
      const found = assess(numbers);
      if (!found) continue;
      const status = await sources.pageStatus(url);
      // Forwarded on purpose: its traffic moved to the other page.
      if (status >= 300 && status < 400) continue;
      flags.push({ path, url, severity: severityOf(found.drop), drop: Math.round(found.drop * 100), numbers: JSON.stringify(numbers), suggestion: suggestionFor(found, status) });
    }

    db.transaction(() => {
      // Pages no longer flagged have recovered.
      const keep = new Set(flags.map((f) => f.path));
      for (const row of db.prepare("SELECT id, path FROM blog_decay_pages WHERE client_id = ? AND status = 'open'").all(clientId)) {
        if (!keep.has(row.path)) db.prepare('DELETE FROM blog_decay_pages WHERE id = ?').run(row.id);
      }
      const save = db.prepare(`
        INSERT INTO blog_decay_pages (client_id, path, url, severity, drop_pct, numbers_json, suggestion, first_seen_at, checked_at)
        VALUES (@clientId, @path, @url, @severity, @drop, @numbers, @suggestion, @at, @at)
        ON CONFLICT (client_id, path) DO UPDATE SET url = excluded.url, severity = excluded.severity, drop_pct = excluded.drop_pct,
          numbers_json = excluded.numbers_json, suggestion = excluded.suggestion, checked_at = excluded.checked_at,
          status = CASE WHEN status = 'handled' AND handled_at > datetime(@at, '-${QUIET_DAYS} days') THEN 'handled' ELSE 'open' END
      `);
      for (const f of flags) save.run({ ...f, clientId, at });
      saveCheck(totals, null);
    })();
    return { client_id: clientId, checked: Math.max(...SPANS.map((s) => totals[s].pages)), flagged: flags.length };
  } catch (err) {
    saveCheck(null, err.message.slice(0, 500));
    throw err;
  }
}

/** Every client with Blog on, one after another; one client's failure does not stop the rest. */
export async function runBlogDecay(options = {}) {
  const results = [];
  for (const c of blogClients()) {
    try {
      results.push({ client_name: c.name, ...await checkBlogDecay(c.id, options) });
    } catch (err) {
      results.push({ client_name: c.name, client_id: c.id, error: err.message });
    }
  }
  return results;
}

const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** The list for the screen: each Blog-on client's last check and its pages, worst first. */
export function blogDecayList() {
  return blogClients().map((c) => {
    const check = db.prepare('SELECT checked_at, totals_json, error FROM blog_decay_checks WHERE client_id = ?').get(c.id);
    const refresh = db.prepare("SELECT id, status, json_extract(refresh_json, '$.tonight') AS tonight FROM blog_agent_runs WHERE client_id = ? AND refresh_url = ? AND status IN ('queued', 'running', 'client_review', 'ready', 'approved') ORDER BY id DESC");
    const pages = db.prepare('SELECT * FROM blog_decay_pages WHERE client_id = ? ORDER BY drop_pct DESC, id').all(c.id)
      .map(({ numbers_json: numbers, ...p }) => ({ ...p, numbers: parse(numbers) || {}, refresh: refresh.get(c.id, p.url) || null }));
    return { client_id: c.id, client_name: c.name, checked_at: check?.checked_at || null, totals: parse(check?.totals_json), error: check?.error || null, pages };
  });
}

export function setDecayHandled(id, handled, by) {
  const n = db.prepare(`
    UPDATE blog_decay_pages SET status = ?, handled_by = ?, handled_at = ${handled ? "datetime('now')" : 'NULL'} WHERE id = ?
  `).run(handled ? 'handled' : 'open', handled ? by : null, id).changes;
  if (!n) throw new Error('Page not found');
}
