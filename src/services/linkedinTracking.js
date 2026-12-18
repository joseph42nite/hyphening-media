/**
 * LinkedIn posts in the content tracker (platform = 'linkedin'), for founder-
 * led posting such as F16s's Joseph and Deepanjan. Numbers are typed in once a
 * week from each post's analytics: LinkedIn does not hand personal-profile
 * post analytics to us by API, so metricSyncWorker skips these rows.
 *
 * Score = demo_requests×10 + dms×5 + comments×3 + reposts×2 + reactions×1
 *         + impressions/100
 * Routes: src/routes/linkedin.js. Columns: 121_linkedin_tracking.sql.
 */

import db from '../../database.js';
import { extractLinkedInId } from './linkExtractor.js';
import { syncContentToKanbanTask } from './kanbanSync.js';

export const LINKEDIN_POST_TYPES = ['Text', 'Image', 'Document', 'Video'];
export const METRIC_FIELDS = [
  'impressions', 'members_reached', 'reactions', 'comments', 'reposts',
  'link_clicks', 'profile_views', 'dms', 'demo_requests',
];
const STATUSES = ['Draft', 'Pending', 'Posted'];

export function postScore(p) {
  const n = (v) => Number(v) || 0;
  return Math.round((n(p.demo_requests) * 10 + n(p.dms) * 5 + n(p.comments) * 3 + n(p.reposts) * 2
    + n(p.reactions) + n(p.impressions) / 100) * 10) / 10;
}

const slugify = (s, max = 40) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '')
  .trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, max).replace(/-$/, '');

/** "F16s E-Freight" -> "f16s-linkedin". */
export function campaignFor(clientName) {
  const first = slugify(String(clientName || '').split(/\s+/)[0], 30);
  return `${first || 'client'}-linkedin`;
}

/**
 * The website link to put in (or under) the post, tagged so GA4 shows which
 * post and author brought the visit: utm_content = <author>-<yyyymmdd>-<slug>.
 */
export function utmUrl(client, post) {
  if (!client?.website_url) return null;
  let base;
  try { base = new URL(client.website_url); } catch { return null; }
  const day = String(post.date || '').replace(/-/g, '').slice(0, 8) || 'undated';
  const content = [slugify(post.author, 20) || 'unknown', day, slugify(post.title, 40) || `post-${post.id}`].join('-');
  const url = new URL(base.origin + '/');
  url.searchParams.set('utm_source', 'linkedin');
  url.searchParams.set('utm_medium', 'social');
  url.searchParams.set('utm_campaign', campaignFor(client.name));
  url.searchParams.set('utm_content', content);
  return url.toString();
}

/** Monday (YYYY-MM-DD) of the week a date falls in. */
export function weekOf(date) {
  const d = new Date(`${String(date).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 86400000).toISOString().slice(0, 10);
}

function decorate(client, p) {
  const needsNumbers = p.status === 'Posted' && !p.metrics_entered_at;
  return {
    ...p,
    week: p.date ? weekOf(p.date) : null,
    utm_url: utmUrl(client, p),
    score: p.metrics_entered_at ? postScore(p) : null,
    needs_numbers: needsNumbers,
  };
}

const getClient = (clientId) => db.prepare('SELECT id, name, website_url FROM crm_clients WHERE id = ?').get(clientId);

export function listPosts(clientId) {
  const client = getClient(clientId);
  if (!client) return null;
  return db.prepare(`
    SELECT id, client_id, date, time, post_type, title, caption, status, author, link, linkedin_link, linkedin_post_id,
           impressions, members_reached, reactions, comments, reposts, link_clicks, profile_views, dms, demo_requests,
           metrics_entered_at, created_at
    FROM marketing_content_tracker
    WHERE client_id = ? AND platform = 'linkedin'
    ORDER BY COALESCE(date, created_at) DESC, id DESC
  `).all(clientId).map(p => decorate(client, p));
}

function postFields(body, current = {}) {
  const pick = (k) => (body[k] !== undefined ? body[k] : current[k]);
  const author = String(pick('author') || '').trim().slice(0, 60);
  const postType = pick('post_type') || 'Text';
  const status = pick('status') || 'Draft';
  const date = pick('date') || null;
  if (!author) return { error: 'Who is posting it? (author)' };
  if (!LINKEDIN_POST_TYPES.includes(postType)) return { error: `Post type must be one of ${LINKEDIN_POST_TYPES.join(', ')}` };
  if (!STATUSES.includes(status)) return { error: `Status must be one of ${STATUSES.join(', ')}` };
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'Date must be YYYY-MM-DD' };
  const link = String(pick('link') || '').trim() || null;
  return {
    author, post_type: postType, status, date,
    time: pick('time') || null,
    title: String(pick('title') || '').trim().slice(0, 200) || `LinkedIn post ${date || ''}`.trim(),
    caption: pick('caption') ?? null,
    link, linkedin_link: link, linkedin_post_id: extractLinkedInId(link) || current.linkedin_post_id || null,
  };
}

export function createPost(clientId, body) {
  if (!getClient(clientId)) return { status: 404, error: 'Client not found' };
  const f = postFields(body || {});
  if (f.error) return { status: 400, error: f.error };
  const id = db.prepare(`
    INSERT INTO marketing_content_tracker (client_id, platform, post_type, author, date, time, title, caption, status, link, linkedin_link, linkedin_post_id, source)
    VALUES (?, 'linkedin', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual')
  `).run(clientId, f.post_type, f.author, f.date, f.time, f.title, f.caption, f.status, f.link, f.linkedin_link, f.linkedin_post_id).lastInsertRowid;
  syncContentToKanbanTask(id, db);
  return { status: 200, post: listPosts(clientId).find(p => p.id === id) };
}

export function updatePost(clientId, postId, body) {
  const cur = db.prepare("SELECT * FROM marketing_content_tracker WHERE id = ? AND client_id = ? AND platform = 'linkedin'").get(postId, clientId);
  if (!cur) return { status: 404, error: 'LinkedIn post not found' };
  const f = postFields(body || {}, cur);
  if (f.error) return { status: 400, error: f.error };
  db.prepare(`
    UPDATE marketing_content_tracker SET post_type = ?, author = ?, date = ?, time = ?, title = ?, caption = ?, status = ?,
      link = ?, linkedin_link = ?, linkedin_post_id = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(f.post_type, f.author, f.date, f.time, f.title, f.caption, f.status, f.link, f.linkedin_link, f.linkedin_post_id, postId);
  syncContentToKanbanTask(postId, db);
  return { status: 200, post: listPosts(clientId).find(p => p.id === postId) };
}

/** The weekly numbers, typed from the post's analytics. Blank fields stay as they were. */
export function saveMetrics(clientId, postId, body) {
  const cur = db.prepare("SELECT id FROM marketing_content_tracker WHERE id = ? AND client_id = ? AND platform = 'linkedin'").get(postId, clientId);
  if (!cur) return { status: 404, error: 'LinkedIn post not found' };
  const updates = {};
  for (const k of METRIC_FIELDS) {
    const v = body?.[k];
    if (v === undefined || v === null || v === '') continue;
    const n = parseInt(v, 10);
    if (!Number.isFinite(n) || n < 0) return { status: 400, error: `${k.replace(/_/g, ' ')} must be a whole number, 0 or more` };
    updates[k] = n;
  }
  if (!Object.keys(updates).length) return { status: 400, error: 'Type at least one number' };
  const sets = Object.keys(updates).map(k => `${k} = ?`).join(', ');
  db.prepare(`
    UPDATE marketing_content_tracker SET ${sets}, status = 'Posted', metrics_entered_at = datetime('now'), updated_at = datetime('now') WHERE id = ?
  `).run(...Object.values(updates), postId);
  syncContentToKanbanTask(postId, db);
  return { status: 200, post: listPosts(clientId).find(p => p.id === postId) };
}

/**
 * By author and week, best first, so next week's posts copy what worked.
 * Posted rows without numbers are listed apart: "add numbers before review".
 */
export function scorecard(clientId) {
  const posts = listPosts(clientId);
  if (!posts) return null;
  const scored = posts.filter(p => p.metrics_entered_at);
  const groups = new Map();
  for (const p of scored) {
    const key = `${p.author}|${p.week || 'undated'}`;
    if (!groups.has(key)) {
      groups.set(key, { author: p.author, week: p.week, posts: 0, score: 0, impressions: 0, reactions: 0, comments: 0, reposts: 0, dms: 0, demo_requests: 0, link_clicks: 0, best_post: null });
    }
    const g = groups.get(key);
    g.posts++;
    g.score = Math.round((g.score + p.score) * 10) / 10;
    for (const k of ['impressions', 'reactions', 'comments', 'reposts', 'dms', 'demo_requests', 'link_clicks']) g[k] += Number(p[k]) || 0;
    if (!g.best_post || p.score > g.best_post.score) g.best_post = { id: p.id, title: p.title, post_type: p.post_type, score: p.score };
  }
  const rows = [...groups.values()].sort((a, b) => b.score - a.score);
  return {
    formula: 'demo_requests×10 + dms×5 + comments×3 + reposts×2 + reactions×1 + impressions/100',
    rows,
    top_posts: [...scored].sort((a, b) => b.score - a.score).slice(0, 10)
      .map(p => ({ id: p.id, author: p.author, week: p.week, date: p.date, title: p.title, post_type: p.post_type, score: p.score })),
    needs_numbers: posts.filter(p => p.needs_numbers)
      .map(p => ({ id: p.id, author: p.author, date: p.date, title: p.title, note: 'add numbers before review' })),
  };
}
