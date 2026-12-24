/**
 * Server-rendered body content for the public SPA routes (rec 1968).
 *
 * The React app ships an empty <div id="root">, so crawlers that don't run JS
 * (GPTBot, ClaudeBot, PerplexityBot, most link unfurlers) saw no article body,
 * capability copy or case-study text. This builds the same content as plain
 * HTML for server.js to put inside #root in place of the shell's homepage
 * <main> — the same pattern the homepage uses. createRoot() replaces it once
 * the app mounts, and the raw HTML keeps exactly one <h1>: this page's.
 *
 * Rendered per request from the DB rather than at build time: blog posts and
 * case studies are published straight to the DB without a frontend rebuild,
 * so a build-time snapshot would go stale on the first new post. It's string
 * templating over a couple of indexed SELECTs, so no headless browser and no
 * extra memory.
 */

import db from '../../database.js';
import { PILLARS_LIST, PILLARS_BY_SLUG } from '../../frontend/src/data/pillarsData.js';
import { tableHtml } from '../../frontend/src/lib/markdownTable.js';
import { articleBody } from '../../frontend/src/lib/articleBody.js';
import { siteTitle } from '../../frontend/src/lib/siteTitle.js';
import { CAPABILITIES_UPDATED } from '../../frontend/src/data/capabilityContent.js';
import { articleSchema, authorByline, caseStudyByline, caseStudySchema, wasUpdated } from '../../frontend/src/data/blogAuthors.js';

const escapeHtml = (str) => String(str ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

// Only http(s), mailto, tel and site-relative links survive; anything else
// (javascript:, data:) is dropped to its text.
const safeHref = (url) => (/^(https?:\/\/|mailto:|tel:|\/)/i.test(url) ? url : null);

function inline(text) {
  return text
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, src) => (safeHref(src) ? `<img src="${src}" alt="${alt}" loading="lazy">` : ''))
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, href) => (safeHref(href) ? `<a href="${href}">${label}</a>` : label))
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

/**
 * Minimal Markdown → HTML for crawler output. Escapes first, so DB content
 * can't inject markup; covers what the posts actually use (headings, lists,
 * tables, quotes, links, emphasis, paragraphs). A content "#" becomes <h2> because the
 * page title is the only <h1>.
 */
export function markdownToHtml(md) {
  if (!md) return '';
  const blocks = escapeHtml(md).replace(/\r/g, '').split(/\n{2,}/);
  return blocks.map((block) => {
    const b = block.trim();
    if (!b || b === '---') return '';
    const heading = b.match(/^(#{1,4}) (.+)$/);
    if (heading && !b.includes('\n')) {
      const level = Math.max(heading[1].length, 2);
      return `<h${level}>${inline(heading[2])}</h${level}>`;
    }
    const table = tableHtml(b);
    if (table) return inline(table);
    const lines = b.split('\n');
    if (lines.every((l) => /^[-*] /.test(l))) {
      return `<ul>${lines.map((l) => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>`;
    }
    if (lines.every((l) => /^\d+\. /.test(l))) {
      return `<ol>${lines.map((l) => `<li>${inline(l.replace(/^\d+\. /, ''))}</li>`).join('')}</ol>`;
    }
    if (lines.every((l) => l.startsWith('&gt; '))) {
      return `<blockquote>${inline(lines.map((l) => l.slice(5)).join(' '))}</blockquote>`;
    }
    return `<p>${inline(lines.join('<br>'))}</p>`;
  }).filter(Boolean).join('\n');
}

const wrap = (inner) => `<main>\n${inner}\n</main>`;
const isoDate = (d) => (d ? String(d).slice(0, 10) : '');

function safeQuery(fn, label) {
  try {
    return fn();
  } catch (e) {
    console.error(`[prerender] ${label} query failed:`, e.message);
    return undefined;
  }
}

function blogIndex() {
  const posts = safeQuery(() => db.prepare(
    `SELECT slug, title, excerpt, published_at FROM blog_posts WHERE status = 'published' ORDER BY published_at DESC`
  ).all(), 'blog index') || [];
  const items = posts.map((p) => `<li><a href="/blog/${encodeURIComponent(p.slug)}">${escapeHtml(p.title)}</a>`
    + `${p.published_at ? ` <time datetime="${isoDate(p.published_at)}">${isoDate(p.published_at)}</time>` : ''}`
    + `${p.excerpt ? `<p>${escapeHtml(p.excerpt)}</p>` : ''}</li>`).join('\n');
  return wrap(`<h1>Hyphening Media Blog</h1>
<p>Insights on content strategy, video production, social media operations, healthcare marketing and brand growth from Hyphening Media.</p>
<ul>\n${items}\n</ul>`);
}

function blogPost(slug) {
  const p = safeQuery(() => db.prepare(
    `SELECT title, excerpt, content, author, category, published_at, updated_at FROM blog_posts WHERE slug = ? AND status = 'published'`
  ).get(slug), 'blog post');
  if (!p) return null;
  const published = isoDate(p.published_at);
  const updated = isoDate(articleSchema(p).dateModified);
  return wrap(`<article>
<h1>${escapeHtml(p.title)}</h1>
<p>By ${escapeHtml(authorByline(p.author).name)}${p.category ? ` · ${escapeHtml(p.category)}` : ''}`
    + `${published ? ` · Published <time datetime="${published}">${published}</time>` : ''}`
    + `${wasUpdated(p) ? ` · Updated <time datetime="${updated}">${updated}</time>` : ''}</p>
${p.excerpt ? `<p><strong>${escapeHtml(p.excerpt)}</strong></p>\n` : ''}${markdownToHtml(articleBody(p.content, p.title))}
</article>
<p><a href="/blog">More articles from Hyphening Media</a></p>`);
}

function caseStudiesIndex() {
  const rows = safeQuery(() => db.prepare(
    `SELECT slug, title, client_name, summary, published_at FROM case_studies WHERE status = 'published' ORDER BY published_at DESC`
  ).all(), 'case studies index') || [];
  const items = rows.map((c) => `<li><a href="/case-studies/${encodeURIComponent(c.slug)}">${escapeHtml(c.title)}</a>`
    + `${c.client_name ? ` (${escapeHtml(c.client_name)})` : ''}`
    + `${c.published_at ? ` <time datetime="${isoDate(c.published_at)}">${isoDate(c.published_at)}</time>` : ''}`
    + `${c.summary ? `<p>${escapeHtml(c.summary)}</p>` : ''}</li>`).join('\n');
  return wrap(`<h1>Hyphening Media Case Studies</h1>
<p>Client work from Hyphening Media across D2C, F&amp;B, B2B and healthcare brands.</p>
<ul>\n${items}\n</ul>`);
}

function caseStudy(slug) {
  const c = safeQuery(() => db.prepare(
    `SELECT slug, title, client_name, summary, content, written_by, published_at, updated_at FROM case_studies WHERE slug = ? AND status = 'published'`
  ).get(slug), 'case study');
  if (!c) return null;
  const published = isoDate(c.published_at);
  const updated = isoDate(caseStudySchema(c).dateModified);
  return wrap(`<article>
<h1>${escapeHtml(c.title)}</h1>
<p>By ${escapeHtml(caseStudyByline(c.written_by).name)}`
    + `${published ? ` · Published <time datetime="${published}">${published}</time>` : ''}`
    + `${wasUpdated(c) ? ` · Updated <time datetime="${updated}">${updated}</time>` : ''}</p>
${c.client_name ? `<p>Client: ${escapeHtml(c.client_name)}</p>\n` : ''}${c.summary ? `<p><strong>${escapeHtml(c.summary)}</strong></p>\n` : ''}${markdownToHtml(articleBody(c.content, c.title))}
</article>
<p><a href="/case-studies">All case studies</a></p>`);
}

function capabilitiesIndex() {
  const items = PILLARS_LIST.map((p) => `<li><a href="/capabilities/${p.slug}">${escapeHtml(p.title)}</a>`
    + `<p>${escapeHtml(p.summary)}</p></li>`).join('\n');
  return wrap(`<h1>Hyphening Media Capabilities</h1>\n<ul>\n${items}\n</ul>`);
}

function capability(slug) {
  const p = PILLARS_BY_SLUG[slug];
  if (!p) return null;
  const c = p.content;
  const h2 = (text, id) => `<h2${id ? ` id="${id}"` : ''}>${escapeHtml(text)}</h2>`;
  const para = (text) => `<p>${escapeHtml(text)}</p>`;
  const links = (rows) => `<ul>\n${rows.map(([label, href]) => `<li><a href="${href}">${escapeHtml(label)}</a></li>`).join('\n')}\n</ul>`;
  return wrap(`<article>
<h1>${escapeHtml(p.seo.h1)}</h1>
<p>${escapeHtml(p.tagline)}</p>
<p>${escapeHtml(p.summary)}</p>
${h2(c.question)}
${para(c.answer)}
<h2>What do you get?</h2>
<table>
<thead><tr><th>Deliverable</th><th>What it covers</th><th>What it's for</th></tr></thead>
<tbody>
${p.deliverables.map((d, i) => `<tr><th scope="row">${escapeHtml(d.title)}</th><td>${escapeHtml(d.desc)}</td><td>${escapeHtml(c.uses[i])}</td></tr>`).join('\n')}
</tbody>
</table>
${c.section ? `${h2(c.section.title, c.section.id)}\n${c.section.paragraphs.map(para).join('\n')}\n${links(c.section.links)}\n` : ''}<h2>How does it work?</h2>
<ol>\n${p.methodology.map((m) => `<li><strong>${escapeHtml(m.title)}.</strong> ${escapeHtml(m.desc)}</li>`).join('\n')}\n</ol>
${markdownToHtml(p.editorial)}
<h2>Who is it for?</h2>
${para(c.who)}
${c.caseStudy ? `<h2>Where have we done this?</h2>\n${para(c.caseStudy.text)}\n${links([[`Read the ${c.caseStudy.label}`, c.caseStudy.href]])}\n` : ''}<h2>Frequently asked questions</h2>
${c.faqs.map(([q, a]) => `<h3>${escapeHtml(q)}</h3>\n${para(a)}`).join('\n')}
<h2>Related reading</h2>
${links(c.related)}
<p>Last updated: <time datetime="${CAPABILITIES_UPDATED}">${CAPABILITIES_UPDATED}</time></p>
</article>
<p><a href="/capabilities">All capabilities</a> · <a href="/">Hyphening Media home</a></p>`);
}

const SLUG_EXISTS_SQL = {
  blog: `SELECT 1 FROM blog_posts WHERE slug = ? AND status = 'published'`,
  'case-studies': `SELECT 1 FROM case_studies WHERE slug = ? AND status = 'published'`,
};

/**
 * Whether a path is a real page the SPA can render (rec 1972). Everything
 * else used to fall through to index.html with a 200, so any typo URL — and
 * /llms.txt — answered as a duplicate of the homepage. A DB error counts as
 * known, so an outage never 404s real posts.
 */
export function isKnownPath(pathname) {
  if (/^\/(blog|case-studies|capabilities|login|dashboard|privacy-policy|terms)?$/.test(pathname)) return true;
  if (/^\/portal\/[^/]+$/.test(pathname)) return true;
  const m = pathname.match(/^\/(blog|case-studies|capabilities)\/([^/]+)$/);
  if (!m) return false;
  let slug;
  try {
    slug = decodeURIComponent(m[2]);
  } catch {
    return false;
  }
  if (m[1] === 'capabilities') return Boolean(PILLARS_BY_SLUG[slug]);
  try {
    return Boolean(db.prepare(SLUG_EXISTS_SQL[m[1]]).get(slug));
  } catch (e) {
    console.error(`[prerender] ${m[1]} slug check failed:`, e.message);
    return true;
  }
}

/**
 * Article JSON-LD for a published post or case study, as a <script> tag for
 * <head>, or '' when there's no such page. JSON-LD inside <noscript> isn't read, so this
 * goes in <head>; the React view sees the id and skips its own copy.
 */
export function articleJsonLd(pathname) {
  const m = pathname.match(/^\/(blog|case-studies)\/([^/]+)$/);
  if (!m) return '';
  let slug;
  try {
    slug = decodeURIComponent(m[2]);
  } catch {
    return '';
  }
  const isBlog = m[1] === 'blog';
  const p = safeQuery(() => db.prepare(isBlog
    ? `SELECT slug, title, excerpt, author, meta_title, meta_description, cover_image_url, published_at, updated_at FROM blog_posts WHERE slug = ? AND status = 'published'`
    : `SELECT slug, title, client_name, summary, written_by, cover_image_url, published_at, updated_at FROM case_studies WHERE slug = ? AND status = 'published'`
  ).get(slug), 'article json-ld');
  if (!p) return '';
  // Escape "<" so post text can't close the script tag.
  const json = JSON.stringify(isBlog ? articleSchema(p) : caseStudySchema(p)).replace(/</g, '\\u003c');
  return `<script type="application/ld+json" id="article-jsonld" data-slug="${escapeHtml(p.slug)}">${json}</script>`;
}

// Details VideoObject markup needs that a bare YouTube link doesn't carry. Add an
// entry here when a case study gets a new video; one without an entry still
// plays on the page, just without the markup.
const VIDEO_META = {
  xlSKyNNsRM8: {
    name: 'DentAlchemy dental clinic, Hennur',
    description: 'A short video of the DentAlchemy dental clinic in Hennur, Bengaluru, from the DentAlchemy case study by Hyphening Media.',
    uploadDate: '2026-10-08T00:32:11-07:00',
    duration: 'PT29S',
  },
};

/**
 * VideoObject JSON-LD for the video a page shows: the first case-study video on
 * the homepage (the same pick as dynamic-sections.js) or a case study's own.
 */
export function videoJsonLd(pathname) {
  const m = pathname.match(/^\/case-studies\/([^/]+)$/);
  if (pathname !== '/' && !m) return '';
  let slug = null;
  try {
    slug = m && decodeURIComponent(m[1]);
  } catch {
    return '';
  }
  const rows = safeQuery(() => (slug
    ? db.prepare(`SELECT video_embed_urls FROM case_studies WHERE slug = ? AND status = 'published'`).all(slug)
    : db.prepare(`SELECT video_embed_urls FROM case_studies WHERE status = 'published' ORDER BY published_at DESC, created_at DESC`).all()
  ), 'video json-ld') || [];
  for (const row of rows) {
    let url;
    try {
      [url] = JSON.parse(row.video_embed_urls || '[]');
    } catch {
      continue;
    }
    if (!url) continue;
    const id = String(url).match(/(?:youtu\.be\/|\/(?:shorts|embed|live)\/|[?&]v=)([\w-]{11})/)?.[1];
    const video = id && Object.hasOwn(VIDEO_META, id) && VIDEO_META[id];
    if (!video) return '';
    return `<script type="application/ld+json" id="video-jsonld">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'VideoObject',
      ...video,
      thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
    }).replace(/</g, '\\u003c')}</script>`;
  }
  return '';
}

const SITE_URL = 'https://hypheningmedia.com';
const absoluteUrl = (url) => {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  return url.startsWith('/') ? `${SITE_URL}${url}` : '';
};

// Listing pages: the same title/description the React views pass to SEOHead.
const INDEX_META = {
  '/blog': {
    title: 'Journal & Insights | Hyphening Media',
    description: 'Expert insights on social media marketing, content strategy, video production, and high-performance brand growth from Hyphening Media.',
  },
  '/case-studies': {
    title: 'Case Studies and Client Results | Hyphening Media',
    description: 'Real client results from Hyphening Media: brand growth, content engines, and measurable performance gains.',
  },
  '/privacy-policy': {
    title: 'Privacy Policy | Hyphening Media',
    description: 'How Hyphening Media (Hyphening Marketing LLP) collects, uses and protects personal data on hypheningmedia.com.',
  },
  '/terms': {
    title: 'Terms and Conditions | Hyphening Media',
    description: 'The terms for using hypheningmedia.com, the website of Hyphening Media (Hyphening Marketing LLP).',
  },
  '/capabilities': {
    title: 'Nine Pillars of Growth | Hyphening Media Capabilities',
    description: 'Nine services for D2C, B2B, F&B and healthcare brands: content, video, social media, web, apps, analytics, campaigns, branding and PR, from one Bengaluru team.',
  },
};

function pageMeta(pathname) {
  if (INDEX_META[pathname]) return { ...INDEX_META[pathname], type: 'website' };
  const m = pathname.match(/^\/(blog|case-studies|capabilities)\/([^/]+)$/);
  if (!m) return null;
  let slug;
  try {
    slug = decodeURIComponent(m[2]);
  } catch {
    return null;
  }
  // Same title/description/image the React views pass to SEOHead.
  if (m[1] === 'capabilities') {
    const p = PILLARS_BY_SLUG[slug];
    return p && { title: p.seo?.title || siteTitle(p.title, ' Capabilities'), description: p.seo?.description || p.summary, image: p.image, type: 'article' };
  }
  if (m[1] === 'blog') {
    const p = safeQuery(() => db.prepare(
      `SELECT title, excerpt, meta_title, meta_description, cover_image_url FROM blog_posts WHERE slug = ? AND status = 'published'`
    ).get(slug), 'blog post meta');
    return p && {
      title: siteTitle(p.meta_title || p.title),
      description: p.meta_description || p.excerpt,
      image: p.cover_image_url,
      type: 'article',
    };
  }
  const c = safeQuery(() => db.prepare(
    `SELECT title, summary, cover_image_url FROM case_studies WHERE slug = ? AND status = 'published'`
  ).get(slug), 'case study meta');
  return c && { title: siteTitle(c.title, ' Case Study'), description: c.summary, image: c.cover_image_url, type: 'article' };
}

/**
 * Rewrites index.html's <title>, meta description and Open Graph / Twitter
 * tags for the blog, case study and capability pages (lists and detail).
 * Crawlers and link unfurlers (WhatsApp, LinkedIn, Slack, X) read the served
 * HTML, so without this every one of these URLs carried the homepage's title
 * and description even though SEOHead swaps them once React runs.
 */
export function injectSocialMeta(html, pathname, canonicalUrl) {
  const meta = pageMeta(pathname);
  if (!meta) return html;
  const set = (attr, key, value) => {
    if (!value) return;
    const re = new RegExp(`(<meta ${attr}="${key}" content=")[^"]*"`);
    html = html.replace(re, (m, head) => `${head}${escapeHtml(value)}"`);
  };
  html = html.replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(meta.title)}</title>`);
  set('name', 'description', meta.description);
  const image = absoluteUrl(meta.image);
  set('property', 'og:type', meta.type);
  set('property', 'og:url', canonicalUrl);
  set('property', 'og:title', meta.title);
  set('property', 'og:description', meta.description);
  set('name', 'twitter:url', canonicalUrl);
  set('name', 'twitter:title', meta.title);
  set('name', 'twitter:description', meta.description);
  if (image) {
    set('property', 'og:image', image);
    set('property', 'og:image:alt', meta.title);
    set('name', 'twitter:image', image);
    set('name', 'twitter:image:alt', meta.title);
    // The type and 1200x630 size describe the default card, not covers.
    html = html.replace(/\s*<meta property="og:image:(type|width|height)" content="[^"]*" \/>/g, '');
  }
  return html;
}

/**
 * Plain HTML body for a true 404. Not the SPA shell: the app's catch-all
 * route would just bounce the visitor to "/", which reads to a crawler as a
 * soft 404 again.
 */
export const NOT_FOUND_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Page not found | Hyphening Media</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0a0a;color:#eee;font:16px/1.6 system-ui,sans-serif;text-align:center;padding:24px}a{color:#e0231c}</style>
</head>
<body>
<main>
<h1>Page not found</h1>
<p>This page doesn't exist on hypheningmedia.com.</p>
<p><a href="/">Home</a> · <a href="/blog">Blog</a> · <a href="/capabilities">Capabilities</a> · <a href="/case-studies">Case studies</a></p>
</main>
</body>
</html>
`;

/**
 * Crawler HTML for a public path, or null when the path has no server-rendered
 * content (unknown slug, or a route not covered here). "/" is handled by
 * server.js's own homepage block.
 */
export function prerenderPath(pathname) {
  if (pathname === '/blog') return blogIndex();
  if (pathname === '/case-studies') return caseStudiesIndex();
  if (pathname === '/capabilities') return capabilitiesIndex();
  const m = pathname.match(/^\/(blog|case-studies|capabilities)\/([^/]+)$/);
  if (!m) return null;
  let slug;
  try {
    slug = decodeURIComponent(m[2]);
  } catch {
    return null;
  }
  if (m[1] === 'blog') return blogPost(slug);
  if (m[1] === 'case-studies') return caseStudy(slug);
  return capability(slug);
}
