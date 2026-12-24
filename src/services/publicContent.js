/**
 * The data behind a public blog post or case study page.
 *
 * Shared by the /api routes and by server.js, which embeds the same payload in
 * the page HTML. The React views read the embedded copy, so showing an article
 * never depends on a second request: when that request failed, the views used
 * to redirect to the listing page, and Google indexed the articles as
 * "Page with redirect".
 */

import db from '../../database.js';

/**
 * Estimate read time from content (words / 200 wpm).
 */
export function estimateReadTime(content) {
  if (!content) return 1;
  const words = content.replace(/[#*_\[\]()>-]/g, '').split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 200));
}

function fromBlogUrl(url) {
  const m = url.match(/\/blog\/([^/?#]+)/);
  return m ? m[1] : '';
}

/**
 * Slugs of the blog posts a post links to. Posts written in the admin editor
 * store plain slugs; the night pipeline stores {url, anchor} objects, where
 * only /blog/<slug> URLs are other posts.
 */
export function linkedSlugs(internalLinks) {
  if (!Array.isArray(internalLinks)) return [];
  const slugs = internalLinks.map(link => {
    if (typeof link === 'string') return link.includes('/') ? fromBlogUrl(link) : link.trim();
    return fromBlogUrl(String(link?.url || ''));
  });
  return [...new Set(slugs.filter(Boolean))];
}

/** A published post with its related and linked posts, or null. */
export function blogPostPayload(slug) {
  const post = db.prepare(
    "SELECT * FROM blog_posts WHERE slug = ? AND status = 'published'"
  ).get(slug);
  if (!post) return null;

  post.read_time = estimateReadTime(post.content);

  // Same category, excluding the current post
  const related = db.prepare(
    "SELECT id, title, slug, excerpt, cover_image_url, category, published_at FROM blog_posts WHERE status = 'published' AND category = ? AND id != ? ORDER BY published_at DESC LIMIT 3"
  ).all(post.category, post.id);

  let internalLinks = [];
  try {
    internalLinks = JSON.parse(post.internal_links || '[]');
  } catch (e) {
    internalLinks = [];
  }

  const slugs = linkedSlugs(internalLinks);
  let linkedPosts = [];
  if (slugs.length > 0) {
    const placeholders = slugs.map(() => '?').join(',');
    linkedPosts = db.prepare(
      `SELECT id, title, slug, excerpt, cover_image_url, category FROM blog_posts WHERE slug IN (${placeholders}) AND status = 'published'`
    ).all(...slugs);
  }

  return { post, related, linked_posts: linkedPosts };
}

/** A published case study, or null. */
export function caseStudyPayload(slug) {
  const post = db.prepare(
    "SELECT * FROM case_studies WHERE slug = ? AND status = 'published'"
  ).get(slug);
  return post ? { case_study: post } : null;
}

/**
 * The payload for an article path as a JSON data block (never executed, so the
 * CSP's script-src doesn't apply), or '' for any other path. Read on the client
 * by frontend/src/lib/pageData.js.
 */
export function pageDataScript(pathname) {
  const m = pathname.match(/^\/(blog|case-studies)\/([^/]+)$/);
  if (!m) return '';
  try {
    const slug = decodeURIComponent(m[2]);
    const payload = m[1] === 'blog' ? blogPostPayload(slug) : caseStudyPayload(slug);
    if (!payload) return '';
    // Escape "<" so article text can't close the script tag.
    const json = JSON.stringify({ key: `${m[1]}/${slug}`, payload }).replace(/</g, '\\u003c');
    return `<script type="application/json" id="page-data">${json}</script>`;
  } catch (e) {
    // The view falls back to fetching from the API.
    console.error('[page data] failed:', e.message);
    return '';
  }
}
