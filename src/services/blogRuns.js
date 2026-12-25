/**
 * The night blog pipeline (migration 096): queue tonight's posts, hand them
 * to the Mac's blog worker, store what it wrote, and publish what 007
 * approves. Vault: Group/Master Plan - Automation, Phase 5.
 *
 * The worker only ever writes drafts. Publishing happens here, on the
 * server, when 007 presses Approve, so the bots and the Mac never hold a
 * client's publishing key.
 */

import fs from 'fs';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import db from '../../database.js';
import { decrypt } from './encryption.js';
import { getMode } from './automationMode.js';
import { buildBlogConfig, QUALITY_BAR } from './blogPipeline.js';
import { markdownToHtml } from './markdown.js';
import { logAction } from './auditLogger.js';
import { pushRunSignal } from './macConnector.js';
import { clientCountries, countryName, isCountry } from '../../scripts/lib/countries.mjs';
import { refreshOf, refreshJob, refreshDone, requeueRefresh } from './blogRefresh.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SITE_URL = (process.env.PUBLIC_SITE_URL || 'https://hypheningmedia.com').replace(/\/$/, '');

// Statuses that count against a client's posts-per-month and block a second
// run the same night. Failed and rejected runs don't count.
const LIVE_STATUSES = ['queued', 'running', 'client_review', 'ready', 'approved', 'published'];
// "Today" and "this month" are IST days: at the 01:00 IST run it is still
// yesterday in UTC, so a UTC day would count yesterday evening's draft.
const IST = "'+330 minutes'";
const CREATED_TODAY_IST = `datetime(created_at, ${IST}) >= date('now', ${IST})`;
const CREATED_THIS_MONTH_IST = `datetime(created_at, ${IST}) >= date('now', ${IST}, 'start of month')`;
const JSON_FIELDS = ['tags', 'internal_links', 'blockers', 'evidence'];

const now = () => new Date().toISOString();

export function getRunRow(id) {
  return db.prepare('SELECT * FROM blog_agent_runs WHERE id = ?').get(id);
}

/** The country a topic's post is for, by name; null when the client has only one. */
function topicCountryName(topic, setting) {
  const list = clientCountries(setting);
  return topic && list.length > 1 ? countryName(topic.country || list[0]) : null;
}

/** A run as the API returns it: JSON columns parsed, client name attached. */
export function serializeRun(run) {
  if (!run) return null;
  const out = { ...run };
  for (const f of JSON_FIELDS) {
    try { out[f] = run[f] ? JSON.parse(run[f]) : (f === 'evidence' ? {} : []); } catch { out[f] = []; }
  }
  try { out.schema_json = run.schema_json ? JSON.parse(run.schema_json) : null; } catch { /* keep the string */ }
  const client = db.prepare('SELECT name, blog_publish_target, blog_publish_mode, blog_review_required, blog_audio_enabled, blog_countries FROM crm_clients WHERE id = ?').get(run.client_id);
  delete out.refresh_json;
  out.refresh = refreshOf(run);
  out.client_name = client?.name;
  out.country_name = topicCountryName(run.topic_id ? db.prepare('SELECT country FROM blog_topics WHERE id = ?').get(run.topic_id) : null, client?.blog_countries);
  out.audio_expected = !!client?.blog_audio_enabled;
  out.publish_target = client?.blog_publish_target;
  out.publish_mode = client?.blog_publish_mode;
  out.passes_bar = run.quality_score != null && run.quality_bar != null && run.quality_score >= run.quality_bar;
  return out;
}

/**
 * "Coming up" in the Blog Monitor: every client with Blog on, its next
 * planned topic, and whether tonight's start would draft it (same checks as
 * queueBlogRuns, read-only) or why not.
 */
export function blogOutlook() {
  const placeholders = LIVE_STATUSES.map(() => '?').join(',');
  const clients = db.prepare(`
    SELECT id, name, blog_posts_per_month, blog_audio_enabled, blog_countries FROM crm_clients
    WHERE is_active = 1 AND blog_enabled = 1 ORDER BY name
  `).all();
  const auto = getMode('blog') === 'auto';
  return clients.map((c) => {
    const used = db.prepare(`
      SELECT COUNT(*) AS n FROM blog_agent_runs
      WHERE client_id = ? AND refresh_url IS NULL AND status IN (${placeholders}) AND ${CREATED_THIS_MONTH_IST}
    `).get(c.id, ...LIVE_STATUSES).n;
    const inFlight = db.prepare(`
      SELECT COUNT(*) AS n FROM blog_agent_runs
      WHERE refresh_url IS NULL AND ((client_id = ? AND status IN ('queued', 'running'))
         OR (client_id = ? AND status IN (${placeholders}) AND ${CREATED_TODAY_IST}))
    `).get(c.id, c.id, ...LIVE_STATUSES).n;
    const planned = db.prepare(`
      SELECT id, topic, target_keyword, planned_for, country FROM blog_topics WHERE client_id = ? AND status = 'planned'
      ORDER BY planned_for IS NULL, planned_for, id
    `).all(c.id);
    let blocked = null;
    if (c.blog_posts_per_month <= 0) blocked = 'Posts per month is 0';
    else if (used >= c.blog_posts_per_month) blocked = `Month used up (${used}/${c.blog_posts_per_month})`;
    else if (inFlight > 0) blocked = 'Already drafted today';
    else if (planned.length === 0) blocked = 'No planned topic';
    else if (!auto) blocked = 'Blog is on Manual';
    return {
      client_id: c.id, client_name: c.name, posts_per_month: c.blog_posts_per_month, used_this_month: used,
      audio: !!c.blog_audio_enabled, next_topic: planned[0] ? { ...planned[0], country_name: topicCountryName(planned[0], c.blog_countries) } : null, planned_count: planned.length,
      tonight: blocked === null, blocked,
    };
  });
}

/**
 * Queue at most one post per client: the next planned topic, for every
 * active client with blog on, posts left this month, and nothing already in
 * flight today. `force` (a manual "Draft now" from the Blog tab) skips the
 * automation-mode check but none of the others.
 */
export function queueBlogRuns({ clientId = null, requestedBy = 'schedule', force = false, topicId = null } = {}) {
  if (!force && getMode('blog') !== 'auto') return [];

  const clients = db.prepare(`
    SELECT id, name, blog_posts_per_month FROM crm_clients
    WHERE is_active = 1 AND blog_enabled = 1 AND blog_posts_per_month > 0 ${clientId ? 'AND id = ?' : ''}
    ORDER BY id
  `).all(...(clientId ? [clientId] : []));

  const queued = [];
  const queueOne = db.transaction((client) => {
    const placeholders = LIVE_STATUSES.map(() => '?').join(',');
    const thisMonth = db.prepare(`
      SELECT COUNT(*) AS n FROM blog_agent_runs
      WHERE client_id = ? AND refresh_url IS NULL AND status IN (${placeholders}) AND ${CREATED_THIS_MONTH_IST}
    `).get(client.id, ...LIVE_STATUSES).n;
    if (thisMonth >= client.blog_posts_per_month) return null;

    const today = db.prepare(`
      SELECT COUNT(*) AS n FROM blog_agent_runs
      WHERE refresh_url IS NULL AND ((client_id = ? AND status IN ('queued', 'running'))
         OR (client_id = ? AND status IN (${placeholders}) AND ${CREATED_TODAY_IST}))
    `).get(client.id, client.id, ...LIVE_STATUSES).n;
    if (today > 0) return null;

    const topic = topicId
      ? db.prepare("SELECT id FROM blog_topics WHERE id = ? AND client_id = ? AND status = 'planned'").get(topicId, client.id)
      : db.prepare(`
          SELECT id FROM blog_topics WHERE client_id = ? AND status = 'planned'
          ORDER BY planned_for IS NULL, planned_for, id LIMIT 1
        `).get(client.id);
    if (!topic) return null;

    const res = db.prepare(`
      INSERT INTO blog_agent_runs (client_id, topic_id, status, requested_by, quality_bar)
      VALUES (?, ?, 'queued', ?, ?)
    `).run(client.id, topic.id, requestedBy, null);
    db.prepare("UPDATE blog_topics SET status = 'queued', updated_at = datetime('now') WHERE id = ?").run(topic.id);
    return { run_id: res.lastInsertRowid, client_id: client.id, client_name: client.name, topic_id: topic.id };
  });

  for (const client of clients) {
    const q = queueOne(client);
    if (q) queued.push(q);
  }
  return queued;
}

/** Hand up to `limit` queued runs to a worker, with everything it needs. */
export function claimBlogRuns(worker = 'local', limit = 1) {
  const claim = db.transaction(() => {
    const rows = db.prepare("SELECT id FROM blog_agent_runs WHERE status = 'queued' AND COALESCE(json_extract(refresh_json, '$.tonight'), 0) = 0 ORDER BY id LIMIT ?").all(limit);
    const mark = db.prepare("UPDATE blog_agent_runs SET status = 'running', worker = ?, started_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status = 'queued'");
    return rows.filter((r) => mark.run(worker, r.id).changes === 1).map((r) => r.id);
  });

  return claim().map((id) => {
    const run = getRunRow(id);
    const topic = run.topic_id ? db.prepare('SELECT * FROM blog_topics WHERE id = ?').get(run.topic_id) : null;
    // Earlier rejections of the same topic, so a redraft knows what to fix.
    const previousRejections = run.topic_id ? db.prepare(`
      SELECT reject_reason FROM blog_agent_runs
      WHERE topic_id = ? AND status = 'rejected' AND reject_reason IS NOT NULL ORDER BY id
    `).all(run.topic_id).map((r) => r.reject_reason) : db.prepare(`
      SELECT reject_reason FROM blog_agent_runs
      WHERE client_id = ? AND refresh_url = ? AND status = 'rejected' AND reject_reason IS NOT NULL AND created_at > datetime('now', '-60 days') ORDER BY id
    `).all(run.client_id, run.refresh_url).map((r) => r.reject_reason);
    return { run_id: id, topic, refresh: refreshJob(run), previous_rejections: previousRejections, config: buildBlogConfig(run.client_id) };
  });
}

/** Store the worker's draft. Ready for 007, or for the client's review first. */
export function submitBlogDraft(payload) {
  const run = getRunRow(payload?.run_id);
  if (!run) return { success: false, summary: `Blog run #${payload?.run_id} not found` };
  if (run.status !== 'running') return { success: false, summary: `Blog run #${run.id} is ${run.status}, not running` };
  if (!payload.title || !payload.content) return { success: false, summary: 'title and content are required' };
  // A refresh keeps the post's address, cover and category; the worker adds the text it read when we don't hold it.
  const refresh = refreshOf(run);
  if (refresh) {
    if (!refresh.content && payload.refresh_before?.content) {
      Object.assign(refresh, { title: String(payload.refresh_before.title || refresh.slug).slice(0, 300), content: String(payload.refresh_before.content).slice(0, 300000) });
      db.prepare('UPDATE blog_agent_runs SET refresh_json = ? WHERE id = ?').run(JSON.stringify(refresh), run.id);
    }
    payload = { ...payload, slug: refresh.slug, category: null, cover_image_url: refresh.cover_image_url || null, cover_alt: refresh.cover_alt || null };
  }

  const client = db.prepare('SELECT blog_review_required, blog_compliance_profile FROM crm_clients WHERE id = ?').get(run.client_id);
  const bar = QUALITY_BAR[client?.blog_compliance_profile] ?? QUALITY_BAR.general;
  const status = client?.blog_review_required && client.blog_review_required !== 'none' ? 'client_review' : 'ready';
  const asJson = (v) => (v == null ? null : JSON.stringify(v));

  db.prepare(`
    UPDATE blog_agent_runs SET
      status = ?, model = ?, finished_at = datetime('now'), updated_at = datetime('now'),
      title = ?, slug = ?, excerpt = ?, content = ?, category = ?, tags = ?,
      meta_title = ?, meta_description = ?, meta_keywords = ?, internal_links = ?,
      cover_image_url = ?, cover_alt = ?, schema_json = ?,
      quality_score = ?, quality_bar = ?, blockers = ?, evidence = ?, error = NULL
    WHERE id = ?
  `).run(
    status, payload.model || null,
    String(payload.title).slice(0, 300), payload.slug || null, payload.excerpt || null, payload.content,
    payload.category || null, asJson(payload.tags || []),
    payload.meta_title || null, payload.meta_description || null, payload.meta_keywords || null, asJson(payload.internal_links || []),
    payload.cover_image_url || null, payload.cover_alt || null, asJson(payload.schema_json || null),
    Number.isFinite(payload.quality_score) ? Math.round(payload.quality_score) : null, bar,
    asJson(payload.blockers || []), asJson(payload.evidence || {}), run.id,
  );
  if (run.topic_id) db.prepare("UPDATE blog_topics SET status = 'drafted', updated_at = datetime('now') WHERE id = ?").run(run.topic_id);
  return { success: true, summary: `Blog run #${run.id} stored as ${status}` };
}

/** The worker gave up (error, health check blocked). The topic goes back in the queue. */
export function failBlogRun(payload) {
  const run = getRunRow(payload?.run_id);
  if (!run) return { success: false, summary: `Blog run #${payload?.run_id} not found` };
  if (!['queued', 'running'].includes(run.status)) return { success: false, summary: `Blog run #${run.id} is already ${run.status}` };
  db.prepare("UPDATE blog_agent_runs SET status = 'failed', error = ?, finished_at = datetime('now'), updated_at = datetime('now') WHERE id = ?")
    .run(String(payload.error || 'unknown error').slice(0, 2000), run.id);
  if (run.topic_id) db.prepare("UPDATE blog_topics SET status = 'planned', updated_at = datetime('now') WHERE id = ?").run(run.topic_id);
  return { success: true, summary: `Blog run #${run.id} marked failed` };
}

/**
 * Store the night's narration mp3 where /audio serves it (AUDIO_DIR, else
 * public/audio) and point the draft at it.
 */
export function attachBlogAudio(payload) {
  const run = getRunRow(payload?.run_id);
  if (!run) return { success: false, summary: `Blog run #${payload?.run_id} not found` };
  if (!['running', 'ready', 'client_review'].includes(run.status)) return { success: false, summary: `Blog run #${run.id} is ${run.status}` };
  const buf = Buffer.from(String(payload.mp3_base64 || ''), 'base64');
  // ID3 tag or an MPEG frame sync: anything else isn't an mp3.
  const isMp3 = buf.length > 1024 && (buf.subarray(0, 3).toString() === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0));
  if (!isMp3) return { success: false, summary: 'mp3_base64 is not an mp3 file' };
  if (buf.length > 4 * 1024 * 1024) return { success: false, summary: 'mp3 is larger than 4 MB' };

  const dir = process.env.AUDIO_DIR || path.join(__dirname, '..', '..', 'public', 'audio');
  fs.mkdirSync(dir, { recursive: true });
  const file = `blog-run-${run.id}.mp3`;
  fs.writeFileSync(path.join(dir, file), buf);
  db.prepare("UPDATE blog_agent_runs SET audio_url = ?, updated_at = datetime('now') WHERE id = ?").run(`/audio/${file}`, run.id);
  return { success: true, summary: `Audio stored for blog run #${run.id}` };
}

const COVER_TYPES = {
  png: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  webp: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP',
};

/**
 * Store a cover the worker generated (Gemini) where /blog-covers serves it
 * (BLOG_COVER_DIR, else public/blog-covers) and point the draft at it. Sent
 * while the run is still running, before submit_blog_draft, which then
 * carries the returned URL.
 */
export function attachBlogCover(payload) {
  const run = getRunRow(payload?.run_id);
  if (!run) return { success: false, summary: `Blog run #${payload?.run_id} not found` };
  if (!['running', 'ready', 'client_review'].includes(run.status)) return { success: false, summary: `Blog run #${run.id} is ${run.status}` };
  const buf = Buffer.from(String(payload.image_base64 || ''), 'base64');
  const ext = Object.keys(COVER_TYPES).find((k) => buf.length > 1024 && COVER_TYPES[k](buf));
  if (!ext) return { success: false, summary: 'image_base64 is not a PNG, JPEG or WebP image' };
  if (buf.length > 3.5 * 1024 * 1024) return { success: false, summary: 'cover image is larger than 3.5 MB' };

  const dir = process.env.BLOG_COVER_DIR || path.join(__dirname, '..', '..', 'public', 'blog-covers');
  fs.mkdirSync(dir, { recursive: true });
  const file = `blog-run-${run.id}.${ext}`;
  fs.writeFileSync(path.join(dir, file), buf);
  const url = `/blog-covers/${file}`;
  db.prepare("UPDATE blog_agent_runs SET cover_image_url = ?, cover_alt = COALESCE(?, cover_alt), cover_source = ?, updated_at = datetime('now') WHERE id = ?")
    .run(url, payload.cover_alt || null, String(payload.source || 'generated').slice(0, 40), run.id);
  return { success: true, summary: `Cover stored for blog run #${run.id}`, data: { cover_image_url: url } };
}

/** Bots load a calendar: [{ topic, target_keyword?, planned_for?, notes?, country? }]. */
export function addBlogTopics(clientId, topics, createdBy = 'agent') {
  const client = db.prepare('SELECT id FROM crm_clients WHERE id = ?').get(clientId);
  if (!client) return { error: 'Client not found' };
  if (!Array.isArray(topics) || topics.length === 0) return { error: 'topics must be a non-empty array' };
  if (topics.length > 60) return { error: 'at most 60 topics at a time' };
  const insert = db.prepare('INSERT INTO blog_topics (client_id, topic, target_keyword, notes, planned_for, created_by, country) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const ids = db.transaction(() => topics.map((t) => {
    if (!t?.topic || typeof t.topic !== 'string') throw new Error('every topic needs a "topic" string');
    if (t.country && !isCountry(t.country)) throw new Error(`"${t.country}" is not a country we can research`);
    const planned = t.planned_for && /^\d{4}-\d{2}-\d{2}$/.test(t.planned_for) ? t.planned_for : null;
    return insert.run(clientId, t.topic.trim().slice(0, 300), t.target_keyword || null, t.notes || null, planned, createdBy, t.country || null).lastInsertRowid;
  }))();
  return { ids };
}

// ---------------------------------------------------------------- publishing

function uniqueBlogSlug(base) {
  const slug = (base || 'post').toLowerCase().replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 120) || 'post';
  let candidate = slug;
  for (let n = 1; db.prepare('SELECT 1 FROM blog_posts WHERE slug = ?').get(candidate); n++) candidate = `${slug}-${n}`;
  return candidate;
}

function publishToHypheningBlog(run) {
  const refresh = refreshOf(run);
  if (refresh) {
    const n = db.prepare(`
      UPDATE blog_posts SET title = ?, excerpt = ?, content = ?, audio_url = ?, meta_title = ?, meta_description = ?, meta_keywords = ?,
        internal_links = ?, updated_at = datetime('now') WHERE id = ? AND slug = ?
    `).run(run.title, run.excerpt, run.content, run.audio_url, run.meta_title, run.meta_description, run.meta_keywords, run.internal_links || '[]', refresh.post_id, refresh.slug).changes;
    if (!n) throw new Error('the post is not in the Blogs tab any more');
    return { blog_post_id: refresh.post_id, published_url: `${SITE_URL}/blog/${refresh.slug}` };
  }
  const slug = uniqueBlogSlug(run.slug || run.title);
  const res = db.prepare(`
    INSERT INTO blog_posts (title, slug, excerpt, content, cover_image_url, audio_url, author, category, tags,
      meta_title, meta_description, meta_keywords, internal_links, status, published_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?)
  `).run(
    run.title, slug, run.excerpt, run.content, run.cover_image_url, run.audio_url,
    'Hyphening Media', run.category || 'General', (JSON.parse(run.tags || '[]') || []).join(', ') || null,
    run.meta_title, run.meta_description, run.meta_keywords, run.internal_links || '[]', now(),
  );
  return { blog_post_id: res.lastInsertRowid, published_url: `${SITE_URL}/blog/${slug}` };
}

async function publishToWordPress(run) {
  const cred = db.prepare('SELECT kind, endpoint_url, username, secret_enc FROM client_publish_credentials WHERE client_id = ?').get(run.client_id);
  if (!cred) throw new Error('No publishing key saved for this client');
  if (cred.kind !== 'wordpress') return null; // custom CMS: published by hand for now
  const key = process.env.CLIENT_CREDENTIALS_KEY;
  if (!key) throw new Error('CLIENT_CREDENTIALS_KEY is not set on the server');
  const auth = Buffer.from(`${cred.username}:${decrypt(cred.secret_enc, key)}`).toString('base64');
  const res = await fetch(`${cred.endpoint_url}/wp-json/wp/v2/posts`, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ title: run.title, slug: run.slug || undefined, excerpt: run.excerpt || '', content: markdownToHtml(run.content), status: 'publish' }),
  });
  if (!res.ok) throw new Error(`WordPress refused the post (HTTP ${res.status})`);
  const body = await res.json().catch(() => ({}));
  return { published_url: body.link || null };
}

/** A cover we drew and host ourselves (/blog-covers/...), not a stock photo. */
export const hasOwnCover = (run) => /^\/blog-covers\/[^/]+$/.test(run?.cover_image_url || '');

// ------------------------------------- signed publishing (client runs our endpoint)
// F16s's site has POST /api/hyphening/blog (their HypheningBlogController):
// upsert by slug; approving sends it with publish: true, so it goes live. Every
// request is signed: X-Hyphening-Signature = sha256=HMAC(secret, "<ts>.<raw body>").

/** The headers and raw body of a signed request. */
export function signedRequest(body, secret, ts = Math.floor(Date.now() / 1000)) {
  const raw = JSON.stringify(body);
  const sig = crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
  return {
    raw,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Hyphening-Timestamp': String(ts), 'X-Hyphening-Signature': `sha256=${sig}` },
  };
}

const absoluteUrl = (u) => (u && u.startsWith('/') ? `${SITE_URL}${u}` : u || null);
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The post as the client's endpoint takes it. The draft's own H1 is dropped: the site prints the title. */
export function signedPayload(run, live) {
  const audio = absoluteUrl(run.audio_url);
  return {
    title: String(run.title).slice(0, 255),
    slug: SLUG_RE.test(run.slug || '') ? run.slug : titleSlug(run.title),
    excerpt: String(run.excerpt || run.meta_description || run.title).slice(0, 2000),
    content: markdownToHtml(run.content).replace(/^\s*<h1>[\s\S]*?<\/h1>\s*/, ''),
    meta_title: run.meta_title ? String(run.meta_title).slice(0, 255) : null,
    meta_description: run.meta_description ? String(run.meta_description).slice(0, 500) : null,
    cover_image_url: absoluteUrl(run.cover_image_url),
    cover_alt: String(run.cover_alt || run.title).slice(0, 255),
    audio_url: audio && audio.startsWith('https://') ? audio : null,
    category: run.category ? String(run.category).slice(0, 100) : null,
    publish: !!live,
  };
}

/** Send one post, signed. Resolves { url, published } or throws with the site's reason. */
export async function publishSigned(run, { live, fetchFn = fetch } = {}) {
  const cred = db.prepare('SELECT kind, endpoint_url, secret_enc FROM client_publish_credentials WHERE client_id = ?').get(run.client_id);
  if (!cred || cred.kind !== 'signed') throw new Error('No signed publishing key saved for this client');
  const key = process.env.CLIENT_CREDENTIALS_KEY;
  if (!key) throw new Error('CLIENT_CREDENTIALS_KEY is not set on the server');
  if (!hasOwnCover(run)) throw new Error('the post has no cover of its own');
  const { raw, headers } = signedRequest(signedPayload(run, live), decrypt(cred.secret_enc, key));
  const res = await fetchFn(cred.endpoint_url, { method: 'POST', headers, body: raw, redirect: 'manual', signal: AbortSignal.timeout(60000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const why = data.error || Object.values(data.errors || {}).flat()[0] || data.message || '';
    throw new Error(`the site refused the post (HTTP ${res.status}${why ? `: ${String(why).slice(0, 200)}` : ''})`);
  }
  return { url: data.url || null, published: data.published === true };
}

/**
 * Approve one ready post and publish it where the client's settings say.
 * Not before its own cover is attached: no stock photos go live.
 * Targets the server can't publish to yet (custom CMS, repo file, handoff)
 * stop at 'approved' with a note saying who finishes it.
 */
export async function approveBlogRun(id, actor) {
  const run = getRunRow(id);
  if (!run) return { status: 404, error: 'Blog run not found' };
  if (run.status !== 'ready') return { status: 409, error: `Run is ${run.status}, not ready` };
  const refresh = refreshOf(run); // keeps the cover it has
  if (!refresh && !hasOwnCover(run)) return { status: 409, error: 'This post has no cover of its own yet. Antigravity draws it overnight (03:00 and 06:00); approve it once the cover is attached.' };
  const client = db.prepare('SELECT blog_enabled, blog_publish_target FROM crm_clients WHERE id = ?').get(run.client_id);
  if (!client?.blog_enabled) return { status: 403, error: 'Blog is switched off for this client' };

  db.prepare("UPDATE blog_agent_runs SET status = 'approved', approved_by = ?, approved_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(actor?.email || null, run.id);
  let published = null;
  let note = null;
  try {
    if (refresh?.by_hand) {
      note = 'Approved. This site does not let us change the post, so paste the new text in by hand: it is on the Site changes page.';
    } else if (client.blog_publish_target === 'hyphening_webhook') published = publishToHypheningBlog(run);
    else if (client.blog_publish_target === 'cms_api') {
      const kind = db.prepare('SELECT kind FROM client_publish_credentials WHERE client_id = ?').get(run.client_id)?.kind;
      if (kind === 'signed') {
        const sent = await publishSigned(run, { live: true });
        published = { published_url: sent.url };
      } else {
        published = await publishToWordPress(run);
      }
    }
    else if (client.blog_publish_target === 'repo_file') {
      db.prepare("UPDATE blog_agent_runs SET publish_state = 'queued', publish_log = NULL, error = NULL, updated_at = datetime('now') WHERE id = ?").run(run.id);
      pushRunSignal('blog_publish');
      note = 'Approved. The Mac adds it to the site repo, deploys the site and checks the post loads; the Blog tab shows it as published once it is live.';
    }
    if (!published && !note) {
      note = {
        cms_api: 'Approved. This CMS has no automatic publishing yet: Q publishes it per SOPs/Publish adapter - site CMS API.',
        repo_file: 'Approved. Q commits it to the site repo and deploys per SOPs/Publish adapter - repo file.',
        handoff: 'Approved. Download the post and send it to the client.',
      }[client.blog_publish_target];
    }
  } catch (err) {
    // Approval stands; publishing can be retried from the Blog tab.
    db.prepare("UPDATE blog_agent_runs SET error = ?, updated_at = datetime('now') WHERE id = ?").run(`Publish failed: ${err.message}`.slice(0, 1000), run.id);
    logAction({ actorId: actor?.id, actorEmail: actor?.email, action: 'blog_run_publish_failed', entityType: 'blog_run', entityId: run.id, diff: { error: err.message } });
    return { status: 502, error: `Approved, but publishing failed: ${err.message}`, run: serializeRun(getRunRow(run.id)) };
  }

  if (published) {
    db.prepare("UPDATE blog_agent_runs SET status = 'published', blog_post_id = ?, published_url = ?, published_at = datetime('now'), error = NULL, updated_at = datetime('now') WHERE id = ?")
      .run(published.blog_post_id || null, published.published_url || null, run.id);
    if (run.topic_id) db.prepare("UPDATE blog_topics SET status = 'published', updated_at = datetime('now') WHERE id = ?").run(run.topic_id);
    refreshDone(run, actor?.email);
  }
  logAction({ actorId: actor?.id, actorEmail: actor?.email, action: published ? 'blog_run_published' : 'blog_run_approved', entityType: 'blog_run', entityId: run.id, diff: { target: client.blog_publish_target, url: published?.published_url || null } });
  return { status: 200, run: serializeRun(getRunRow(run.id)), note };
}

/** Retry publishing an approved post whose publish step failed. */
export async function retryPublish(id, actor) {
  const run = getRunRow(id);
  if (!run || run.status !== 'approved') return { status: 409, error: 'Only approved, unpublished posts can be retried' };
  if (['queued', 'running'].includes(run.publish_state)) return { status: 409, error: `Publishing is already ${run.publish_state}` };
  db.prepare("UPDATE blog_agent_runs SET status = 'ready', updated_at = datetime('now') WHERE id = ?").run(run.id);
  return approveBlogRun(id, actor);
}

/**
 * A handoff post (approved, then downloaded and sent to the client by hand)
 * is marked sent once it has gone out, so it leaves "In progress". The live
 * URL is optional: the client may not have posted it yet.
 */
export function markBlogRunSent(id, actor, url = null) {
  const run = getRunRow(id);
  if (!run) return { status: 404, error: 'Blog run not found' };
  const client = db.prepare('SELECT blog_publish_target FROM crm_clients WHERE id = ?').get(run.client_id);
  if (run.status !== 'approved') return { status: 409, error: `Run is ${run.status}, not approved` };
  const byHand = !!refreshOf(run)?.by_hand;
  if (client?.blog_publish_target !== 'handoff' && !byHand) return { status: 409, error: 'Only posts sent by hand (handoff) are marked sent; this client publishes automatically' };
  const link = String(url || '').trim();
  if (link && !/^https?:\/\/\S+$/.test(link)) return { status: 400, error: 'The live link must start with http:// or https://' };
  db.prepare("UPDATE blog_agent_runs SET status = 'published', published_url = ?, published_at = datetime('now'), error = NULL, updated_at = datetime('now') WHERE id = ?")
    .run(link || run.refresh_url || null, run.id);
  refreshDone(run, actor?.email);
  if (run.topic_id) db.prepare("UPDATE blog_topics SET status = 'published', updated_at = datetime('now') WHERE id = ?").run(run.topic_id);
  logAction({ actorId: actor?.id, actorEmail: actor?.email, action: 'blog_run_marked_sent', entityType: 'blog_run', entityId: run.id, diff: { url: link || null } });
  return { status: 200, run: serializeRun(getRunRow(run.id)) };
}

/** Every <loc> in a sitemap, following a sitemap index one level down. */
async function sitemapUrls(url, fetchFn, depth = 0) {
  const res = await fetchFn(url, { redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'HypheningBlogCheck/1.0' } });
  if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
  const xml = await res.text();
  const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  if (depth === 0 && /<sitemapindex/i.test(xml)) {
    const nested = await Promise.all(locs.map((u) => sitemapUrls(u, fetchFn, 1).catch(() => [])));
    return nested.flat();
  }
  return locs;
}

/**
 * The address a Laravel admin makes from a title (Str::slug): accents
 * dropped, '@' as 'at', other punctuation removed, spaces and dashes to '-'.
 * F16s's admin builds a post's URL this way.
 */
export function titleSlug(title) {
  return String(title || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[_\p{Pd}]/gu, '-').replace(/@/g, '-at-')
    .replace(/[^-\p{L}\p{N}\s]+/gu, '').replace(/[-\s]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Handoff posts mark themselves sent once the client has put them up: for
 * each approved handoff post, look in the client's sitemap.xml for a page
 * whose last path segment is the post's slug, or the slug the client's admin
 * makes from its title (with the "-2" it adds when that is taken). Run by the scheduler; returns
 * what it marked, and per-client problems (a sitemap that won't load).
 */
export async function checkHandoffPublished({ fetchFn = fetch } = {}) {
  const waiting = db.prepare(`
    SELECT r.id, r.slug, r.title, r.client_id, c.website_url, c.blog_site_url
    FROM blog_agent_runs r JOIN crm_clients c ON c.id = r.client_id
    WHERE r.status = 'approved' AND c.blog_publish_target = 'handoff' AND r.refresh_url IS NULL AND r.slug IS NOT NULL AND r.slug != ''
  `).all();
  const byClient = new Map();
  for (const r of waiting) {
    if (!byClient.has(r.client_id)) byClient.set(r.client_id, []);
    byClient.get(r.client_id).push(r);
  }
  const marked = [];
  const problems = [];
  for (const runsOfClient of byClient.values()) {
    const site = runsOfClient[0].blog_site_url || runsOfClient[0].website_url;
    let origin;
    try { origin = new URL(site).origin; } catch { problems.push({ client_id: runsOfClient[0].client_id, error: 'no website URL' }); continue; }
    let urls;
    try { urls = await sitemapUrls(`${origin}/sitemap.xml`, fetchFn); } catch (err) { problems.push({ client_id: runsOfClient[0].client_id, error: err.message }); continue; }
    const bySlug = new Map();
    for (const u of urls) {
      try {
        const last = new URL(u).pathname.replace(/\/+$/, '').split('/').pop();
        if (last && !bySlug.has(last)) bySlug.set(last, u);
      } catch { /* not a URL */ }
    }
    for (const r of runsOfClient) {
      const fromTitle = titleSlug(r.title);
      let url = bySlug.get(r.slug) || (fromTitle && bySlug.get(fromTitle));
      if (!url && fromTitle) {
        const numbered = new RegExp(`^${fromTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d{1,3}$`);
        for (const [last, u] of bySlug) if (numbered.test(last)) { url = u; break; }
      }
      if (!url) continue;
      const res = markBlogRunSent(r.id, { email: 'sitemap check' }, url);
      if (res.status === 200) marked.push({ run_id: r.id, url });
    }
  }
  return { marked, problems };
}

// ------------------------------------------------- repo_file publishing (Mac)

/**
 * Hand the Mac's blog publish worker the approved repo posts waiting to go
 * out, with what it needs to write them into the client's site repo.
 */
export function claimBlogPublishes(worker = 'local', limit = 3) {
  const claim = db.transaction(() => {
    const rows = db.prepare(`
      SELECT r.id FROM blog_agent_runs r JOIN crm_clients c ON c.id = r.client_id
      WHERE r.status = 'approved' AND r.publish_state = 'queued' AND c.blog_publish_target = 'repo_file'
      ORDER BY r.id LIMIT ?
    `).all(limit);
    const mark = db.prepare("UPDATE blog_agent_runs SET publish_state = 'running', worker = ?, updated_at = datetime('now') WHERE id = ? AND publish_state = 'queued'");
    return rows.filter((r) => mark.run(worker, r.id).changes === 1).map((r) => r.id);
  });
  return claim().map((id) => {
    const run = serializeRun(getRunRow(id));
    const client = db.prepare('SELECT id, name, repo_path, website_url, blog_site_url, blog_author_name FROM crm_clients WHERE id = ?').get(run.client_id);
    return {
      run_id: id,
      client,
      refresh_slug: run.refresh?.slug || null, // change this post instead of adding one
      post: {
        title: run.title, slug: run.slug, excerpt: run.excerpt, content: run.content, category: run.category,
        tags: run.tags, internal_links: run.internal_links, cover_image_url: run.cover_image_url, cover_alt: run.cover_alt,
        meta_title: run.meta_title, meta_description: run.meta_description,
      },
    };
  });
}

/** The publish worker's result: live → published; anything else → failed, Retry publish in the Blog tab. */
export function finishBlogPublish(payload) {
  const run = getRunRow(payload?.run_id);
  if (!run) return { success: false, summary: `Blog run #${payload?.run_id} not found` };
  if (run.status !== 'approved' || run.publish_state !== 'running') return { success: false, summary: `Blog run #${run.id} is not being published` };
  const log = payload.log ? String(payload.log).slice(-8000) : null;
  if (payload.status === 'live') {
    db.prepare(`
      UPDATE blog_agent_runs SET status = 'published', publish_state = 'live', published_url = ?, publish_commit = ?, publish_log = ?,
        published_at = datetime('now'), error = NULL, updated_at = datetime('now') WHERE id = ?
    `).run(payload.published_url || null, payload.commit || null, log, run.id);
    if (run.topic_id) db.prepare("UPDATE blog_topics SET status = 'published', updated_at = datetime('now') WHERE id = ?").run(run.topic_id);
    refreshDone(run, run.approved_by);
    logAction({ action: 'blog_run_published', entityType: 'blog_run', entityId: run.id, diff: { target: 'repo_file', url: payload.published_url || null } });
    return { success: true, summary: `Blog run #${run.id} is live` };
  }
  const why = String(payload.error || payload.status || 'publish failed').slice(0, 1000);
  db.prepare("UPDATE blog_agent_runs SET publish_state = 'failed', publish_log = ?, error = ?, updated_at = datetime('now') WHERE id = ?")
    .run(log, `Publish failed: ${why}`, run.id);
  return { success: true, summary: `Blog run #${run.id} publish failed` };
}

/** Every ready post that passes its bar, for clients on morning-batch approval. A refresh replaces a live post, so it is approved one at a time. */
export async function approveAllReady(actor) {
  const ids = db.prepare(`
    SELECT r.id FROM blog_agent_runs r JOIN crm_clients c ON c.id = r.client_id
    WHERE r.status = 'ready' AND c.blog_publish_mode = 'approve_batch'
      AND r.quality_score IS NOT NULL AND r.quality_score >= r.quality_bar
      AND r.cover_image_url LIKE '/blog-covers/%' AND r.refresh_url IS NULL
    ORDER BY r.id
  `).all().map((r) => r.id);
  const results = [];
  for (const id of ids) {
    const r = await approveBlogRun(id, actor);
    results.push({ id, ok: r.status === 200, error: r.error || null });
  }
  return results;
}

export function rejectBlogRun(id, reason, actor, { by = '007' } = {}) {
  const run = getRunRow(id);
  if (!run) return { status: 404, error: 'Blog run not found' };
  if (!['ready', 'client_review'].includes(run.status)) return { status: 409, error: `Run is ${run.status}` };
  const text = String(reason || '').trim();
  if (!text) return { status: 400, error: 'Say what to change, so the redraft can fix it' };
  db.prepare("UPDATE blog_agent_runs SET status = 'rejected', reject_reason = ?, updated_at = datetime('now') WHERE id = ?").run(`${by}: ${text}`.slice(0, 2000), run.id);
  // Back in the queue: the next night redrafts it with this reason in the prompt.
  if (run.topic_id) db.prepare("UPDATE blog_topics SET status = 'planned', updated_at = datetime('now') WHERE id = ?").run(run.topic_id);
  if (run.refresh_url) requeueRefresh(run, actor?.email || by);
  logAction({ actorId: actor?.id, actorEmail: actor?.email, action: 'blog_run_rejected', entityType: 'blog_run', entityId: run.id, diff: { by, reason: text } });
  return { status: 200, run: serializeRun(getRunRow(run.id)) };
}

/** The client (or their clinician) approves a post in their portal; it then goes to 007. */
export function clientApproveBlogRun(id, clientId, note) {
  const run = getRunRow(id);
  if (!run || run.client_id !== clientId) return { status: 404, error: 'Post not found' };
  if (run.status !== 'client_review') return { status: 409, error: 'This post is not waiting for your review' };
  db.prepare("UPDATE blog_agent_runs SET status = 'ready', client_review_note = ?, client_reviewed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?")
    .run(note ? String(note).slice(0, 2000) : null, run.id);
  return { status: 200 };
}

/**
 * 007 sends a ready post to the client (or their clinician) from the Blog
 * Monitor. Portal only: it appears under "Posts to review" in their portal;
 * nothing is emailed. Their approval brings it back to 'ready' for 007.
 */
export function sendBlogRunToClient(id, actor) {
  const run = getRunRow(id);
  if (!run) return { status: 404, error: 'Blog run not found' };
  if (run.status !== 'ready') return { status: 409, error: `Run is ${run.status}, not ready` };
  const client = db.prepare('SELECT portal_token FROM crm_clients WHERE id = ?').get(run.client_id);
  if (!client?.portal_token) return { status: 409, error: 'This client has no portal link yet. Generate one in the Clients tab first.' };
  db.prepare("UPDATE blog_agent_runs SET status = 'client_review', client_review_note = NULL, updated_at = datetime('now') WHERE id = ?").run(run.id);
  logAction({ actorId: actor?.id, actorEmail: actor?.email, action: 'blog_run_sent_to_client', entityType: 'blog_run', entityId: run.id, diff: {} });
  return { status: 200, run: serializeRun(getRunRow(run.id)) };
}

// ------------------------------------------------- the OpenMausBot team's side
// Called through the signed webhook by scripts/blog-runs.mjs, the bots' tool.

const AGENT_STATUSES = ['queued', 'running', 'client_review', 'ready', 'approved', 'published', 'rejected', 'failed'];

/** Short list for the bots: no post bodies. */
export function listBlogRunsForAgents(statuses = ['ready', 'failed', 'client_review', 'running', 'queued'], sinceHours = 72) {
  const wanted = statuses.filter((s) => AGENT_STATUSES.includes(s));
  if (wanted.length === 0) return [];
  return db.prepare(`
    SELECT r.id, r.status, r.client_id, c.name AS client_name, t.topic, r.title, r.quality_score, r.quality_bar,
           r.blockers, r.error, r.audio_url, r.agent_recommendation, r.reject_reason, r.client_review_note, r.finished_at
    FROM blog_agent_runs r JOIN crm_clients c ON c.id = r.client_id LEFT JOIN blog_topics t ON t.id = r.topic_id
    WHERE r.status IN (${wanted.map(() => '?').join(',')}) AND r.updated_at >= datetime('now', ?)
    ORDER BY r.id
  `).all(...wanted, `-${Math.max(1, Math.min(720, sinceHours))} hours`).map((r) => ({
    ...r, blockers: (() => { try { return JSON.parse(r.blockers || '[]'); } catch { return []; } })(),
  }));
}

/** One draft in full, for Vesper's review. */
export function getBlogRunForAgent(id) {
  const run = serializeRun(getRunRow(id));
  if (!run) return null;
  const { id: runId, status, client_name, publish_target, title, slug, excerpt, content, meta_title, meta_description,
    cover_image_url, cover_alt, audio_url, quality_score, quality_bar, passes_bar, blockers, evidence, agent_recommendation, agent_review } = run;
  return { id: runId, status, client_name, publish_target, title, slug, excerpt, content, meta_title, meta_description,
    cover_image_url, cover_alt, audio_url, quality_score, quality_bar, passes_bar, blockers, evidence, agent_recommendation, agent_review };
}

/** Vesper's recommendation, shown next to the post in the Blog Monitor. Never changes the status. */
export function reviewBlogRun(payload) {
  const run = getRunRow(payload?.run_id);
  if (!run) return { success: false, summary: `Blog run #${payload?.run_id} not found` };
  if (!['ready', 'client_review'].includes(run.status)) return { success: false, summary: `Blog run #${run.id} is ${run.status}; only drafts waiting for approval can be reviewed` };
  const rec = String(payload.recommendation || '').replace('-', '_');
  if (!['approve', 'reject', 'needs_007'].includes(rec)) return { success: false, summary: 'recommendation must be approve, reject or needs_007' };
  const note = String(payload.note || '').trim();
  if (!note) return { success: false, summary: 'note is required: say why' };
  db.prepare("UPDATE blog_agent_runs SET agent_recommendation = ?, agent_review = ?, agent_reviewed_by = ?, agent_reviewed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?")
    .run(rec, note.slice(0, 2000), String(payload.by || 'agent').slice(0, 60), run.id);
  return { success: true, summary: `Review stored on blog run #${run.id}: ${rec}` };
}

/** Q puts a failed run's topic straight back in the queue, whatever the Blog switch says (like Draft now). */
export function retryBlogRun(payload) {
  const run = getRunRow(payload?.run_id);
  if (!run) return { success: false, summary: `Blog run #${payload?.run_id} not found` };
  if (run.status !== 'failed') return { success: false, summary: `Blog run #${run.id} is ${run.status}, not failed` };
  if (run.refresh_url) {
    const r = requeueRefresh(run, payload.by || 'agent retry');
    return r.status === 200 ? { success: true, summary: `Retry queued as blog run #${r.run_id}`, data: { queued: [{ run_id: r.run_id, client_id: run.client_id }] } } : { success: false, summary: r.error };
  }
  if (!run.topic_id) return { success: false, summary: `Blog run #${run.id} has no topic to retry` };
  const queued = queueBlogRuns({ clientId: run.client_id, topicId: run.topic_id, requestedBy: payload.by || 'agent retry', force: true });
  if (queued.length === 0) return { success: false, summary: 'Not queued: Blog may be off for this client, posts per month used up, or another run is already in flight today' };
  return { success: true, summary: `Retry queued as blog run #${queued[0].run_id}`, data: { queued } };
}

/** Counts for the health check, the morning brief and the Blog tab badge. */
export function blogRunSummary() {
  const counts = Object.fromEntries(db.prepare('SELECT status, COUNT(*) n FROM blog_agent_runs GROUP BY status').all().map((r) => [r.status, r.n]));
  const lastNight = db.prepare(`
    SELECT r.id, r.status, r.title, r.quality_score, r.quality_bar, r.error, c.name AS client_name
    FROM blog_agent_runs r JOIN crm_clients c ON c.id = r.client_id
    WHERE r.created_at >= datetime('now', '-24 hours') ORDER BY r.id
  `).all();
  return {
    generated_at: now(),
    automation: getMode('blog'),
    ready: counts.ready || 0,
    client_review: counts.client_review || 0,
    failed_last_24h: lastNight.filter((r) => r.status === 'failed').length,
    running: (counts.running || 0) + (counts.queued || 0),
    approved_unpublished: counts.approved || 0,
    last_24h: lastNight,
  };
}
