/**
 * Refreshing a live post that lost traffic: the blog worker rewrites it, 007
 * compares before and after and approves, and only then does the site change.
 * Same runs, same screen and same approval as a new post (blogRuns.js); the
 * run carries refresh_url and the post as it was (refresh_json).
 *
 * The address never changes. Where the site doesn't let us change the post,
 * the run is `by_hand`: the new text is written, a person pastes it in. F16s's
 * site refuses changes to posts written in its own admin, so there only posts
 * we published can be updated by us.
 */

import db from '../../database.js';
import { getMode } from './automationMode.js';

const NIGHT_GAP_DAYS = 60; // a post refreshed (or tried) this recently is left alone at night
const slugOf = (path) => { try { return decodeURIComponent(String(path).replace(/\/+$/, '').split('/').pop()); } catch { return String(path).split('/').pop(); } };

export const refreshOf = (run) => { try { return run?.refresh_url ? JSON.parse(run.refresh_json || '{}') : null; } catch { return {}; } };

/** The post as we hold it and whether we can change it on the site. { error } when it can't be refreshed at all. */
function planFor(page) {
  const client = db.prepare('SELECT id, name, is_active, blog_enabled, blog_publish_target FROM crm_clients WHERE id = ?').get(page.client_id);
  if (!client?.is_active || !client.blog_enabled) return { error: 'Blog is switched off for this client' };
  const slug = slugOf(page.path);
  const base = { path: page.path, slug, by_hand: false, numbers: JSON.parse(page.numbers_json || '{}'), suggestion: page.suggestion };
  if (client.blog_publish_target === 'hyphening_webhook') {
    const post = db.prepare("SELECT id, title, content, cover_image_url FROM blog_posts WHERE slug = ? AND status = 'published'").get(slug);
    if (!post) return { error: 'This post is not in the Blogs tab any more, so there is nothing to refresh' };
    return { ...base, post_id: post.id, title: post.title, content: post.content, cover_image_url: post.cover_image_url };
  }
  if (client.blog_publish_target === 'repo_file') return base; // the worker reads it from the site's repo
  const signed = db.prepare('SELECT kind FROM client_publish_credentials WHERE client_id = ?').get(client.id)?.kind === 'signed';
  // Content of a post published before drafts were kept is read from the page instead.
  const ours = signed && client.blog_publish_target === 'cms_api' && db.prepare(`
    SELECT * FROM blog_agent_runs WHERE client_id = ? AND status = 'published' AND published_url LIKE 'http%' AND cover_image_url LIKE '/blog-covers/%' ORDER BY id DESC
  `).all(client.id).find((r) => { try { return slugOf(new URL(r.published_url).pathname) === slug; } catch { return false; } });
  if (!ours) return { ...base, by_hand: true };
  return { ...base, title: ours.title, content: ours.content, cover_image_url: ours.cover_image_url, cover_alt: ours.cover_alt };
}

const LIVE = "('queued', 'running', 'client_review', 'ready', 'approved')";

function insertRun(clientId, url, plan, by) {
  return Number(db.prepare("INSERT INTO blog_agent_runs (client_id, status, requested_by, title, slug, refresh_url, refresh_json) VALUES (?, 'queued', ?, ?, ?, ?, ?)")
    .run(clientId, by, `Refresh: ${plan.title || plan.slug.replace(/-/g, ' ')}`, plan.slug, url, JSON.stringify(plan)).lastInsertRowid);
}

/** One page from "Losing traffic". `tonight` holds it for the 01:00 IST blog run (releaseTonight) instead of starting now. */
export function queueRefresh(pageId, by, { tonight = false } = {}) {
  const page = db.prepare('SELECT * FROM blog_decay_pages WHERE id = ?').get(pageId);
  if (!page) return { status: 404, error: 'Page not found' };
  const live = db.prepare(`SELECT status FROM blog_agent_runs WHERE client_id = ? AND refresh_url = ? AND status IN ${LIVE}`).get(page.client_id, page.url);
  if (live) return { status: 409, error: 'A refresh of this post is already under way in the Blog Monitor' };
  const plan = planFor(page);
  if (plan.error) return { status: 409, error: plan.error };
  return { status: 200, run_id: insertRun(page.client_id, page.url, tonight ? { ...plan, tonight: 1 } : plan, by), by_hand: plan.by_hand };
}

/** The same refresh again: sent back with a note, or a failed run retried. */
export function requeueRefresh(run, by) {
  const page = db.prepare('SELECT id FROM blog_decay_pages WHERE client_id = ? AND url = ?').get(run.client_id, run.refresh_url);
  return page ? queueRefresh(page.id, by) : { status: 404, error: 'This post is no longer on the losing-traffic list' };
}

/** "Do tonight": let the worker have the held refreshes, whatever the Blog fleet's mode, since a person asked for each. */
export function releaseTonight() {
  return db.prepare(`
    UPDATE blog_agent_runs SET refresh_json = json_remove(refresh_json, '$.tonight')
    WHERE status = 'queued' AND refresh_url IS NOT NULL AND json_extract(refresh_json, '$.tonight') = 1
    RETURNING id AS run_id, client_id, (SELECT name FROM crm_clients c WHERE c.id = client_id) || ' (refresh)' AS client_name
  `).all();
}

/** With the Blog fleet on Auto: one refresh per client a night, the biggest fall first, only posts we can update. */
export function queueNightRefreshes(by = 'schedule') {
  if (getMode('blog') !== 'auto') return [];
  const queued = [];
  const pages = db.prepare(`
    SELECT p.*, c.name AS client_name FROM blog_decay_pages p JOIN crm_clients c ON c.id = p.client_id
    WHERE p.status = 'open' AND NOT EXISTS (
      SELECT 1 FROM blog_agent_runs r WHERE r.client_id = p.client_id AND r.refresh_url = p.url AND r.created_at > datetime('now', '-${NIGHT_GAP_DAYS} days'))
    ORDER BY p.drop_pct DESC, p.id
  `).all();
  const busy = new Set(db.prepare(`SELECT DISTINCT client_id FROM blog_agent_runs WHERE refresh_url IS NOT NULL AND status IN ${LIVE}`).pluck().all());
  for (const p of pages) {
    if (busy.has(p.client_id)) continue;
    const plan = planFor(p);
    if (plan.error || plan.by_hand) continue;
    busy.add(p.client_id);
    queued.push({ run_id: insertRun(p.client_id, p.url, plan, by), client_id: p.client_id, client_name: `${p.client_name} (refresh)` });
  }
  return queued;
}

/** What the worker needs, or null for a new post. */
export function refreshJob(run) {
  const plan = refreshOf(run);
  return plan && { url: run.refresh_url, ...plan };
}

/** The refreshed post is on the site: take the page off the list (it stays quiet while the change settles). */
export function refreshDone(run, by) {
  if (!run.refresh_url) return;
  db.prepare("UPDATE blog_decay_pages SET status = 'handled', handled_by = ?, handled_at = datetime('now') WHERE client_id = ? AND url = ?").run(by || 'refresh', run.client_id, run.refresh_url);
}
