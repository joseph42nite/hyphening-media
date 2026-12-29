/**
 * Replies to the public posts behind a gap (Gaps page).
 *
 *   "Draft a reply" → askForReply: a queued row and one gap_replies run
 *   → the Mac reads the post and drafts → saveReplies
 *   → a person edits it, copies it, posts it themselves and marks it posted.
 *
 * Nothing here posts anywhere. Two rules are kept in code, not only in the
 * prompt: a reply that names the client or links to it says who we are, and a
 * link is only added where we already solve the problem.
 */

import db from '../../database.js';
import { phraseHits } from './coldOutbound.js';

const MAX_PER_RUN = 8;
const WEEKLY_LIMIT = 5; // past this the page warns; it doesn't stop anyone
const LINK = /\{\{\s*link\s*\}\}/gi;

const oneLine = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || null;
const text = (s, max) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max) || null;
const parseUrl = (u) => { try { const x = new URL(String(u).trim()); return ['http:', 'https:'].includes(x.protocol) && x.href.length <= 500 ? x : null; } catch { return null; } };
const hostOf = (u) => parseUrl(u)?.hostname.replace(/^www\./, '') || null;
const get = (clientId, id) => db.prepare('SELECT * FROM gap_replies WHERE id = ? AND client_id = ?').get(id, clientId);
const clientOf = (id) => db.prepare('SELECT id, name, website_url FROM crm_clients WHERE id = ?').get(id);
const onSite = (host, site) => !!host && !!site && (host === site || host.endsWith(`.${site}`));

// ------------------------------------------------------------ the rules

/** Does the text name the client, or its website? */
function mentions(body, client) {
  const site = hostOf(client.website_url);
  const flat = ` ${String(body).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  return [client.name, site, site?.split('.')[0]].filter(Boolean)
    .map((n) => n.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim())
    .some((n) => n.length > 2 && flat.includes(` ${n} `));
}

const SAYS_WHO = /\b(?:I|we)\s+(?:(?:also|actually|currently)\s+)?(?:work (?:with|for|at|on)|run|founded|co-?founded)\b|\b(?:I['’]?m|I am|we['’]?re|we are)\s+(?:(?:the|a|an|one of the)\s+)?(?:part of|with|from|at|on|founders?|co-?founders?|team)\b|\bdisclosure\b|\bmy (?:own )?(?:agency|company|team)\b/i;

/** What to know before posting. `stop` ones must be fixed first. */
function checksFor(r, gap, client) {
  if (!r.body || r.status === 'posted') return [];
  const out = [];
  const named = mentions(r.body, client);
  if (named && !SAYS_WHO.test(r.body)) out.push({ stop: true, text: `Say who we are, for example "I work with ${client.name}".` });
  if (/\{\{|\}\}/.test(r.body)) out.push({ stop: true, text: 'Replace or remove the {{ }} mark.' });
  const phrases = phraseHits(client.id, [{ body: r.body }]);
  if (phrases.length) out.push({ stop: true, text: `Uses a phrase this client never says: ${phrases.join(', ')}.` });
  if (named && gap.verdict !== 'solved') out.push({ text: 'We don\'t offer this today. Make sure the reply doesn\'t suggest we do.' });
  const site = hostOf(client.website_url);
  const others = (r.body.match(/https?:\/\/[^\s)\]>"]+/gi) || []).filter((u) => !onSite(hostOf(u), site));
  if (others.length) out.push({ text: `Links to another website (${[...new Set(others.map((u) => hostOf(u) || u))].join(', ')}). Open it before posting.` });
  if (r.takes_replies === 'no') out.push({ text: 'This post looks closed to new replies.' });
  const year = parseInt(r.post_date, 10);
  if (year && year < new Date().getUTCFullYear() - 1) out.push({ text: `The post is from ${year}. Few people may see a new reply.` });
  return out;
}

const shape = (r, gap, client) => {
  const checks = checksFor(r, gap, client);
  const { client_id: _c, run_id: _r, requested_by: _q, ...rest } = r;
  return { ...rest, checks, can_post: r.status === 'draft' && !!r.body && !checks.some((c) => c.stop) };
};
const shaped = (id) => {
  const r = db.prepare('SELECT * FROM gap_replies WHERE id = ?').get(id);
  return shape(r, db.prepare('SELECT * FROM audience_gaps WHERE id = ?').get(r.gap_id), clientOf(r.client_id));
};

// ------------------------------------------------------------ the page

export function listReplies(clientId) {
  const client = clientOf(clientId);
  const gaps = new Map(db.prepare('SELECT * FROM audience_gaps WHERE client_id = ?').all(clientId).map((g) => [g.id, g]));
  return db.prepare('SELECT * FROM gap_replies WHERE client_id = ? ORDER BY id').all(clientId).map((r) => shape(r, gaps.get(r.gap_id), client));
}

export function replyPace(clientId) {
  const posted = db.prepare("SELECT COUNT(*) FROM gap_replies WHERE client_id = ? AND status = 'posted' AND posted_at >= datetime('now', '-7 days')").pluck().get(clientId);
  return { posted_this_week: posted, weekly_limit: WEEKLY_LIMIT };
}

/** Ask for a draft, or a new one. `postText` is the post pasted by hand. growth.js checks the client is ready first. */
export function askForReply(clientId, gapId, { url, post_text: postText } = {}, by = 'admin') {
  const gap = db.prepare('SELECT * FROM audience_gaps WHERE id = ? AND client_id = ?').get(gapId, clientId);
  if (!gap) return { status: 404, error: 'Gap not found' };
  if (gap.verdict === 'not_for_us') return { status: 409, error: 'This question is marked as not for us' };
  // A link already on the gap is kept exactly as it is, so both stay one post.
  const raw = String(url ?? '').trim();
  const known = JSON.parse(gap.urls_json).includes(raw);
  const link = known ? raw : parseUrl(raw)?.href;
  if (!link) return { status: 400, error: 'Paste the full link to the post, starting with https://' };
  if (onSite(hostOf(link), hostOf(clientOf(clientId).website_url))) return { status: 400, error: 'That is the client\'s own website' };
  const pasted = text(postText, 6000);
  const have = db.prepare('SELECT * FROM gap_replies WHERE gap_id = ? AND url = ?').get(gapId, link);
  if (have?.status === 'posted') return { status: 409, error: 'Already replied to this post' };
  if (have?.status === 'drafting') return { status: 409, error: 'This reply is being written now' };
  const id = db.transaction(() => {
    const rowId = db.prepare(`
      INSERT INTO gap_replies (client_id, gap_id, url, pasted_text, requested_by) VALUES (@clientId, @gapId, @link, @pasted, @by)
      ON CONFLICT (gap_id, url) DO UPDATE SET status = 'queued', note = NULL, pasted_text = COALESCE(excluded.pasted_text, pasted_text),
        requested_by = excluded.requested_by, updated_at = datetime('now')
      RETURNING id
    `).pluck().get({ clientId, gapId, link, pasted, by: String(by).slice(0, 80) });
    queueWaitingReplies(clientId, by);
    return rowId;
  })();
  return { status: 200, reply: shaped(id) };
}

/** { body } saves an edit; { posted: true, posted_url } or { posted: false } records what a person did. */
export function updateReply(clientId, replyId, { body, posted, posted_url: postedUrl } = {}, by = 'admin') {
  const r = get(clientId, replyId);
  if (!r) return { status: 404, error: 'Reply not found' };
  if (posted === false) {
    if (r.status !== 'posted') return { status: 409, error: 'This reply is not marked as posted' };
    db.prepare("UPDATE gap_replies SET status = 'draft', posted_url = NULL, posted_by = NULL, posted_at = NULL, updated_at = datetime('now') WHERE id = ?").run(r.id);
    return { status: 200, reply: shaped(r.id) };
  }
  if (r.status !== 'draft') return { status: 409, error: r.status === 'posted' ? 'This reply is already posted' : 'There is no draft to change yet' };
  if (body !== undefined) {
    const next = text(body, 5000);
    if (!next) return { status: 400, error: 'The reply is empty' };
    db.prepare("UPDATE gap_replies SET body = ?, updated_at = datetime('now') WHERE id = ?").run(next, r.id);
  }
  if (posted === true) {
    const link = postedUrl ? parseUrl(postedUrl)?.href : null;
    if (postedUrl && !link) return { status: 400, error: 'The link to the reply must start with https://' };
    db.prepare("UPDATE gap_replies SET status = 'posted', posted_url = ?, posted_by = ?, posted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(link, String(by).slice(0, 80), r.id);
  }
  return { status: 200, reply: shaped(r.id) };
}

export function removeReply(clientId, replyId) {
  const r = get(clientId, replyId);
  if (!r) return { status: 404, error: 'Reply not found' };
  if (['drafting', 'posted'].includes(r.status)) return { status: 409, error: r.status === 'posted' ? 'A posted reply stays on the list' : 'This reply is being written now' };
  db.transaction(() => {
    db.prepare('DELETE FROM gap_replies WHERE id = ?').run(r.id);
    if (!db.prepare("SELECT 1 FROM gap_replies WHERE client_id = ? AND status = 'queued'").get(clientId)) {
      db.prepare("UPDATE growth_runs SET status = 'cancelled', finished_at = datetime('now') WHERE client_id = ? AND card_key = 'gap_replies' AND status = 'queued'").run(clientId);
    }
  })();
  return { status: 200 };
}

// ------------------------------------------------------------ worker

/**
 * One run for all the replies waiting. A client has one live run at a time and
 * a running one has already taken its posts, so growth.js calls this again
 * when a run ends.
 */
export function queueWaitingReplies(clientId, by = 'replies') {
  const waiting = db.prepare("SELECT 1 FROM gap_replies WHERE client_id = ? AND status = 'queued'").get(clientId);
  const live = db.prepare("SELECT 1 FROM growth_runs WHERE client_id = ? AND card_key = 'gap_replies' AND status IN ('queued', 'running')").get(clientId);
  if (waiting && !live) db.prepare("INSERT INTO growth_runs (client_id, card_key, monitor, requested_by) VALUES (?, 'gap_replies', 'gaps', ?)").run(clientId, String(by).slice(0, 80));
}

/** The posts one run answers. They are 'drafting' from here on. */
export function replyFacts(clientId, runId) {
  const rows = db.prepare(`
    SELECT r.id AS reply_id, r.url, r.pasted_text, r.body AS last_draft, g.question, g.verdict, g.proof, g.proof_url, g.angle
    FROM gap_replies r JOIN audience_gaps g ON g.id = r.gap_id WHERE r.client_id = ? AND r.status = 'queued' ORDER BY r.id LIMIT ?
  `).all(clientId, MAX_PER_RUN);
  const mark = db.prepare("UPDATE gap_replies SET status = 'drafting', run_id = ? WHERE id = ?");
  for (const r of rows) mark.run(runId, r.reply_id);
  return {
    posts: rows,
    recent_replies: db.prepare("SELECT body FROM gap_replies WHERE client_id = ? AND status = 'posted' ORDER BY posted_at DESC LIMIT 10").pluck().all(clientId),
  };
}

/** The page to link to, tagged so visits from this reply show up in analytics. */
function taggedLink(url, gap, client, postUrl) {
  const site = hostOf(client.website_url);
  const page = [url, gap.proof_url, client.website_url].find((u) => onSite(hostOf(u), site));
  if (!page) return null;
  const u = new URL(page);
  u.searchParams.set('utm_source', hostOf(postUrl) || 'forum');
  u.searchParams.set('utm_medium', 'community');
  u.searchParams.set('utm_campaign', `gap-${gap.id}`);
  return u.href;
}

/** Stores a finished run's drafts. Returns how many can be used. */
export function saveReplies(run, list) {
  const client = clientOf(run.client_id);
  let n = 0;
  for (const d of (Array.isArray(list) ? list : []).slice(0, MAX_PER_RUN)) {
    const r = db.prepare("SELECT * FROM gap_replies WHERE id = ? AND run_id = ? AND status = 'drafting'").get(d?.reply_id, run.id);
    if (!r) continue;
    const gap = db.prepare('SELECT * FROM audience_gaps WHERE id = ?').get(r.gap_id);
    let body = text(d.body, 5000);
    if (body) {
      const link = gap.verdict === 'solved' && d.link_allowed === true ? taggedLink(d.link_url, gap, client, r.url) : null;
      body = text(body.replace(LINK, () => link || ''), 5000);
    }
    if (body && mentions(body, client) && !SAYS_WHO.test(body)) body += `\n\n(Disclosure: I work with ${client.name}.)`;
    // A reply to a post nobody could read would be a guess, so there is none.
    const read = !!r.pasted_text || d.read === true;
    const status = !read ? 'needs_post' : body ? 'draft' : 'failed';
    db.prepare(`
      UPDATE gap_replies SET status = @status, body = CASE WHEN @status = 'draft' THEN @body ELSE body END, note = @note,
        post_title = COALESCE(@title, post_title), post_excerpt = COALESCE(@excerpt, post_excerpt), post_date = COALESCE(@date, post_date),
        takes_replies = @takes, updated_at = datetime('now') WHERE id = @id
    `).run({
      id: r.id, status, body, note: oneLine(d.note, 600), title: oneLine(d.post_title, 300), excerpt: text(d.post_excerpt, 1500),
      date: /^\d{4}(-\d\d){0,2}$/.test(d.post_date || '') ? d.post_date : null,
      takes: ['yes', 'no'].includes(d.takes_replies) ? d.takes_replies : 'unknown',
    });
    if (status === 'draft') n++;
  }
  return n;
}

/** A run ended: a post it left without an answer can be tried again. */
export function releaseReplies(clientId, reason) {
  db.prepare("UPDATE gap_replies SET status = 'failed', note = ?, updated_at = datetime('now') WHERE client_id = ? AND status = 'drafting'").run(oneLine(reason, 300), clientId);
}
