/**
 * Site changes waiting on a person, per client, in three buckets for the Site
 * changes page (SEO and ads findings together, since both change the same site):
 *
 *   needs_ok   the night worker won't make it without your OK (needs_007).
 *   retry      a night fix failed in a way the bot can get past: the site's
 *              checks broke after the edit, a review rule caught a slip (a
 *              title or description too long, a claim word), the review gave
 *              no clear answer, or the deploy failed or was rolled back. Fix
 *              tonight (with a note) sends it back to the night worker.
 *   by_hand    every other failed fix: the file it needs is off-limits to the
 *              bot, it needs facts that aren't in the code (hours, map pin,
 *              case studies), the reviewer wants a person to confirm what it
 *              says, or it is unclear. A person does it. Website changes the
 *              Brain and Outbound runs recommend are here too (growthTasks.js,
 *              key 'growth-<id>'); the night worker never takes those.
 *
 * The split reads fix_error: the worker writes the first two kinds with fixed
 * wording (scripts/seo_fix_worker.mjs). These are not Manual tasks, which keep
 * only work outside the site. Findings a newer audit replaced are left out.
 */

import db from '../../database.js';
import { recKey, parseRecKey, approveFixTonight } from './seoNight.js';
import { blogDecayList } from './blogDecay.js';
import { openGrowthTasks, parseGrowthKey, closeGrowthTask } from './growthTasks.js';

export const BUCKETS = [
  { key: 'needs_ok', label: 'Needs your OK' },
  { key: 'retry', label: 'Bot can retry' },
  { key: 'by_hand', label: 'You do by hand' },
];
const TABLES = { seo: 'seo_recommendations', ads: 'ads_recommendations' };
const PRIORITY_RANK = { Critical: 0, High: 1, Medium: 2, Low: 3 };

const HELD = 'Held by the night review: ';
/**
 * What scripts/lib/fixReview.mjs ruleProblems writes (joined with '; '): slips
 * the bot can fix on a retry. Anything else after HELD is the reviewer's own
 * reason, which asks a person to confirm the change: a retry goes through the
 * same review and is held again, so that goes to by_hand.
 */
const RULE_PROBLEM = [
  /^\S+: the title is \d+ characters \(keep it to \d+\)/,
  /^\S+: the title names ".+" twice/,
  /^\S+: the meta description is \d+ characters \(keep it to \d+\)/,
  /^adds ".+": a claim the night fixes may not make/,
];
const NO_CLEAR_ANSWER = 'the review gave no clear answer';

/** Which bucket a failed fix goes in, from the worker's error text. */
export function failedBucket(fixError) {
  const e = String(fixError || '');
  if (e.startsWith(HELD)) {
    const why = e.slice(HELD.length);
    if (why.startsWith(NO_CLEAR_ANSWER)) return 'retry';
    return why.split('; ').every((p) => RULE_PROBLEM.some((re) => re.test(p))) ? 'retry' : 'by_hand';
  }
  if (/^"[^"]+" failed:/.test(e)) return 'retry';
  if (/^Deploy (failed|rolled back)/.test(e)) return 'retry';
  return 'by_hand';
}

export function bucketOf(rec) {
  if (rec.fleet === 'growth') return 'by_hand';
  if (rec.status === 'needs_007') return 'needs_ok';
  if (rec.status === 'fix_failed') return failedBucket(rec.fix_error);
  return null;
}

function rows(clientId) {
  const where = clientId ? 'AND r.client_id = ?' : '';
  const args = clientId ? [clientId] : [];
  const out = [];
  for (const [fleet, table] of Object.entries(TABLES)) {
    const card = fleet === 'ads' ? "'ads ' || a.agent_type" : 'a.audit_type';
    const audits = fleet === 'ads' ? 'ads_audits' : 'seo_audits';
    const extra = fleet === 'ads' ? ', r.campaign_name, r.platform' : '';
    out.push(...db.prepare(`
      SELECT r.id, r.client_id, r.priority, r.metric, r.issue, r.action_required, r.page_url, r.status,
        r.fix_reason, r.fix_error, r.created_at, ${card} AS card ${extra}
      FROM ${table} r JOIN ${audits} a ON a.id = r.audit_id
      WHERE r.superseded_by_audit_id IS NULL AND r.status IN ('needs_007', 'fix_failed') ${where}
    `).all(...args).map((r) => ({ ...r, fleet })));
  }
  out.push(...openGrowthTasks(['site_change'], clientId));
  return out;
}

const byUrgency = (a, b) => (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) || b.created_at.localeCompare(a.created_at);

/** One client's buckets: { buckets: [{ key, label, items }], total }. */
export function listSiteChanges(clientId) {
  const items = rows(clientId).sort(byUrgency).map((r) => ({
    key: r.key || String(recKey(r.fleet, r.id)),
    fleet: r.fleet,
    bucket: bucketOf(r),
    card: r.card,
    priority: r.priority,
    metric: r.metric,
    issue: r.issue,
    steps: r.action_required,
    // Why it is here: the failure (often the file it needs), or why it needs your OK.
    why: r.status === 'fix_failed' ? (r.fix_error || r.fix_reason) : r.fix_reason,
    page_url: r.page_url || null,
    campaign: r.campaign_name || null,
    status: r.status,
    created_at: r.created_at,
  }));
  return {
    buckets: BUCKETS.map((b) => ({ ...b, items: items.filter((i) => i.bucket === b.key) })),
    total: items.length,
  };
}

/** { needs_ok, retry, by_hand } counts for one client. */
export function countSiteChanges(clientId) {
  const n = { needs_ok: 0, retry: 0, by_hand: 0 };
  for (const r of rows(clientId)) n[bucketOf(r)]++;
  return n;
}

const siteClients = () => db.prepare(`
  SELECT id, name FROM crm_clients
  WHERE is_active = 1 AND (seo_enabled = 1 OR ads_enabled = 1 OR outbound_enabled = 1 OR blog_enabled = 1) ORDER BY id
`).all();

/**
 * The Do by hand → Site changes page: per client, all three buckets plus the
 * Blog Monitor's own hand work (posts losing traffic, approved posts someone
 * sends to the client). `total` counts the hand work only, which is the menu
 * badge; `waiting` adds what needs an OK or a retry.
 */
export function listByHand() {
  const losing = new Map(blogDecayList().map((c) => [c.client_id, c.pages.filter((p) => p.status === 'open')]));
  const toSend = db.prepare(`
    SELECT r.id, r.title, r.refresh_url FROM blog_agent_runs r JOIN crm_clients c ON c.id = r.client_id
    WHERE r.client_id = ? AND r.status = 'approved'
      AND (json_extract(r.refresh_json, '$.by_hand') = 1 OR (c.blog_publish_target = 'handoff' AND r.refresh_url IS NULL)) ORDER BY r.id
  `);
  return siteClients().map((c) => {
    const { buckets } = listSiteChanges(c.id);
    const items = Object.fromEntries(buckets.map((b) => [b.key, b.items]));
    const out = { buckets, posts_losing_traffic: losing.get(c.id) || [], posts_to_send: toSend.all(c.id) };
    return {
      client_id: c.id, client_name: c.name, ...out,
      total: items.by_hand.length + out.posts_losing_traffic.length + out.posts_to_send.length,
      waiting: items.needs_ok.length + items.retry.length,
    };
  });
}

/** Everything on that page, for the menu badge. */
export const countByHand = () => listByHand().reduce((n, c) => n + c.total, 0);

function load(key) {
  const k = parseRecKey(key);
  const rec = k && db.prepare(`SELECT * FROM ${k.table} WHERE id = ?`).get(k.id);
  return rec ? { k, rec } : null;
}

/** The open items of one bucket, as { k, rec }. */
function bucketItems(clientId, bucket) {
  return listSiteChanges(clientId).buckets.find((b) => b.key === bucket)?.items.map((i) => load(i.key)).filter(Boolean) || [];
}

const BUCKET_KEY = /^(needs_ok|retry|by_hand)-(\d+)$/;

/**
 * done: changed on the site by hand (completed). skip: not doing it, reason
 * required (ignored). key is a finding ('123', 'ads-45') or a whole bucket
 * ('by_hand-<client id>').
 */
export function closeSiteChange(key, how, { note = '', user } = {}) {
  const text = String(note || '').trim().slice(0, 500);
  if (how === 'skip' && !text) return { status: 400, error: 'Say why it is not being done' };
  const status = how === 'done' ? 'completed' : 'ignored';
  const close = (table, id) => db.prepare(`
    UPDATE ${table} SET status = ?, manual_note = ?, manual_by = ?, manual_at = datetime('now'), fix_approved = 0,
      fixed_at = CASE WHEN ? = 'completed' THEN datetime('now') ELSE fixed_at END
    WHERE id = ? AND status IN ('needs_007', 'fix_failed')
  `).run(status, text || null, user?.email || 'admin', status, id);

  const m = BUCKET_KEY.exec(String(key));
  if (m) {
    const items = bucketItems(Number(m[2]), m[1]);
    const growth = m[1] === 'by_hand' ? openGrowthTasks(['site_change'], Number(m[2])) : [];
    if (!items.length && !growth.length) return { status: 409, error: 'Nothing left in this bucket' };
    db.transaction(() => {
      for (const { k, rec } of items) close(k.table, rec.id);
      for (const g of growth) closeGrowthTask(g.id, how, { note: text, user });
    })();
    return { status: 200, closed: items.length + growth.length };
  }
  const growthId = parseGrowthKey(key);
  if (growthId) return closeGrowthTask(growthId, how, { note: text, user });
  const found = load(key);
  if (!found) return { status: 404, error: 'Site change not found' };
  if (!['needs_007', 'fix_failed'].includes(found.rec.status)) return { status: 409, error: `This is already ${found.rec.status}` };
  close(found.k.table, found.rec.id);
  return { status: 200 };
}

/** "Retry all tonight": Fix tonight on every item the bot can retry. */
export function retryAllTonight(clientId, user) {
  const items = bucketItems(clientId, 'retry');
  if (!items.length) return { status: 409, error: 'Nothing for the bot to retry' };
  let n = 0;
  db.transaction(() => {
    for (const { k, rec } of items) if (approveFixTonight(recKey(k.fleet, rec.id), user).status === 200) n++;
  })();
  return { status: 200, queued: n };
}

/** One line per client for the morning brief. */
export function siteChangeSummaryLines() {
  const clients = db.prepare('SELECT id, name FROM crm_clients WHERE is_active = 1 AND (seo_enabled = 1 OR ads_enabled = 1 OR outbound_enabled = 1) ORDER BY id').all();
  return clients.map((c) => {
    const n = countSiteChanges(c.id);
    const parts = [
      n.by_hand && `${n.by_hand} to do by hand`,
      n.retry && `${n.retry} the bot can retry`,
      n.needs_ok && `${n.needs_ok} need your OK`,
    ].filter(Boolean);
    return parts.length ? `- ${c.name}: ${parts.join(', ')}` : null;
  }).filter(Boolean);
}
