/**
 * The Gaps page: questions people ask in public, set against what the client
 * offers. One run (card audience_gaps in growth.js, started only by a click)
 * reads the client's Brain and website and sorts each question:
 *   solved       we already do this, with the claim or page that shows it
 *   could_solve  we don't yet: an idea, never something to claim
 *   not_for_us   kept apart, so the next run doesn't bring it back
 * A person then writes a post about it, saves the idea or dismisses it, or
 * replies where it was asked (gapReplies.js).
 */

import db from '../../database.js';
import { getBrain } from './clientBrain.js';
import { addBlogTopics } from './blogRuns.js';

const MAX_PER_RUN = 25;
const VERDICTS = ['solved', 'could_solve', 'not_for_us'];

const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const keyOf = (q) => q.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const webUrl = (u) => { try { return ['http:', 'https:'].includes(new URL(u).protocol) && String(u).length <= 500 ? String(u) : null; } catch { return null; } };
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return null; } };
const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };

/** What the run is given: questions the blog research already found, and the ones already on the page. */
export function gapFacts(clientId) {
  const known = new Map();
  for (const e of db.prepare('SELECT evidence FROM blog_agent_runs WHERE client_id = ? AND evidence IS NOT NULL ORDER BY id DESC LIMIT 30').pluck().all(clientId)) {
    for (const q of parse(e, {}).audience_questions || []) if (!known.has(keyOf(q.question))) known.set(keyOf(q.question), q);
  }
  const seen = db.prepare('SELECT question, verdict, status FROM audience_gaps WHERE client_id = ? ORDER BY id DESC LIMIT 200').all(clientId);
  const have = new Set(seen.map((s) => keyOf(s.question)));
  return { known_questions: [...known.entries()].filter(([k]) => !have.has(k)).map(([, q]) => q).slice(0, 40), already_listed: seen };
}

/** Stores a finished run's list. Returns { added, skipped }. */
export function addGapsFromRun(clientId, runId, list) {
  const website = hostOf(db.prepare('SELECT website_url FROM crm_clients WHERE id = ?').pluck().get(clientId));
  const claims = new Set(getBrain(clientId).claims.map((c) => keyOf(c.claim)));
  const insert = db.prepare(`
    INSERT INTO audience_gaps (client_id, run_id, question, question_key, urls_json, verdict, why, proof, proof_url, angle, post_title, target_keyword)
    VALUES (@clientId, @runId, @question, @key, @urls, @verdict, @why, @proof, @proofUrl, @angle, @postTitle, @keyword)
    ON CONFLICT (client_id, question_key) DO NOTHING
  `);
  let added = 0;
  let skipped = 0;
  for (const g of (Array.isArray(list) ? list : []).slice(0, MAX_PER_RUN)) {
    const question = clean(g?.question, 300);
    const urls = [...new Set((Array.isArray(g?.urls) ? g.urls : []).map(webUrl).filter(Boolean))].slice(0, 4);
    // Without the page it came from there is no telling it from an invented one.
    if (!keyOf(question) || !urls.length || !VERDICTS.includes(g.verdict)) { skipped++; continue; }
    const proof = clean(g.proof, 600) || null;
    const proofUrl = webUrl(g.proof_url);
    // "We solve this" needs an approved claim or a page on the client's own site.
    const shown = proof && (claims.has(keyOf(proof)) || (website && hostOf(proofUrl) === website));
    const verdict = g.verdict === 'solved' && !shown ? 'could_solve' : g.verdict;
    const why = [clean(g.why, 600), verdict !== g.verdict && 'No proof was found that we offer this today, so it is listed as an idea.'].filter(Boolean).join(' ');
    const n = insert.run({
      clientId, runId, question, key: keyOf(question), urls: JSON.stringify(urls), verdict, why: why || null,
      proof: verdict === 'solved' ? proof : null, proofUrl: verdict === 'solved' ? proofUrl : null,
      angle: clean(g.angle, 800) || null, postTitle: clean(g.post_title, 200) || null, keyword: clean(g.target_keyword, 100) || null,
    }).changes;
    if (n) added++; else skipped++;
  }
  return { added, skipped };
}

const shape = ({ urls_json: urls, question_key: _k, ...g }) => ({ ...g, urls: parse(urls, []) });

export function listGaps(clientId) {
  return db.prepare('SELECT * FROM audience_gaps WHERE client_id = ? ORDER BY id DESC').all(clientId).map(shape);
}

/** status: post (adds a blog topic), saved, dismissed or open (put back). */
export function decideGap(clientId, gapId, status, by) {
  const gap = db.prepare('SELECT * FROM audience_gaps WHERE id = ? AND client_id = ?').get(gapId, clientId);
  if (!gap) return { status: 404, error: 'Gap not found' };
  if (!['post', 'saved', 'dismissed', 'open'].includes(status)) return { status: 400, error: 'status must be post, saved, dismissed or open' };
  if (gap.status === 'post') return { status: 409, error: 'This one is already a blog topic. Change it in the Blog Monitor.' };
  let topicId = null;
  if (status === 'post') {
    if (!db.prepare('SELECT blog_enabled FROM crm_clients WHERE id = ?').get(clientId)?.blog_enabled) return { status: 409, error: 'Blog is off for this client. Save the idea instead.' };
    const notes = [
      `People ask: ${gap.question}`,
      gap.angle && `Angle: ${gap.angle}`,
      gap.verdict === 'solved' ? `What we offer: ${gap.proof}${gap.proof_url ? ` (${gap.proof_url})` : ''}`
        : 'We do NOT offer this today. Answer the question honestly and never say or imply that we do.',
    ].filter(Boolean).join('\n');
    const r = addBlogTopics(clientId, [{ topic: gap.post_title || gap.question, target_keyword: gap.target_keyword, notes }], by);
    if (r.error) return { status: 400, error: r.error };
    [topicId] = r.ids;
  }
  db.prepare("UPDATE audience_gaps SET status = ?, topic_id = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ?").run(status, topicId, String(by || '').slice(0, 80), gap.id);
  return { status: 200, gap: shape(db.prepare('SELECT * FROM audience_gaps WHERE id = ?').get(gap.id)) };
}
