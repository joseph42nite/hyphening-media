/**
 * Backlink outreach (vault: Companies/Hyphening/SOPs/Backlink outreach.md).
 *
 *   Boothroyd's weekly routine → queueOutreachRuns() → the Mac's outreach_worker
 *   claims each run with the client's competitors and open follow-ups, gathers
 *   candidates from DataForSEO, has Claude check each page and draft the email,
 *   and submits prospects (submitOutreachResults) or the reason it couldn't
 *   (failOutreachRun). 007 approves in the SEO Monitor's Outreach section; the
 *   assigned staff member copies the email or opens it in Gmail, sends it, and
 *   marks it sent. For clients with sending turned on, outreachSending.js
 *   sends it instead and reads the replies.
 *
 * Every run records whether DataForSEO worked, so a missing login or an empty
 * balance shows up in the SEO Monitor and the morning brief, not as silence.
 *
 * PR (128): staff paste journalists' quote requests (addQuoteRequest); the
 * Mac drafts the expert answer (claimQuoteDrafts / submitQuoteDrafts). The
 * weekly run also pitches authors of recent articles (kind article_pitch).
 * Both speak for the client, so for clients whose blog needs their review
 * (blog_review_required) 007's approval sends them to the client portal
 * first (client_review), and the client approves or asks for changes.
 */

import crypto from 'crypto';
import db from '../../database.js';
import { addBlogTopics } from './blogRuns.js';
import { outreachGapCandidates } from './backlinkGap.js';
import { isAutomatic, messagesFor, sendingState } from './outreachSending.js';

export const KINDS = ['broken_link', 'competitor_gap', 'mention', 'quote_request', 'article_pitch'];
/** Kinds that put words in the client's mouth: the client may need to approve them. */
export const PR_KINDS = ['quote_request', 'article_pitch'];
export const QUOTE_SOURCES = ['qwoted', 'featured', 'sourcebottle', 'hab2bw', 'journorequest', 'email', 'other'];
const DRAFT_RETRY_MINUTES = 30;

export const PROSPECTS_PER_RUN = 15;
export const FOLLOW_UP_AFTER_DAYS = 5;
const MAX_FOLLOW_UPS = 1;
const FAILURE_KINDS = ['dataforseo_missing', 'dataforseo_auth', 'dataforseo_funds', 'other'];

const FAILURE_TEXT = {
  dataforseo_missing: 'DataForSEO is not set up: add DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD to the Mac\'s hyphening-media .env',
  dataforseo_auth: 'DataForSEO rejected the login: check DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD on the Mac',
  dataforseo_funds: 'DataForSEO is out of balance or the payment failed: top up at app.dataforseo.com',
};

// ------------------------------------------------------------- settings

export function getSetting(key) {
  return db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key)?.value ?? null;
}

export function setSetting(key, value, by) {
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at
  `).run(key, value, by || null);
}

/** Internal staff CC'd on outreach emails: a cleaned, comma-separated list. */
export function outreachCc() {
  return (getSetting('outreach_cc') || '').split(',').map((s) => s.trim()).filter((s) => /^[^\s@]+@[^\s@]+$/.test(s));
}

// ------------------------------------------------------------ runs (Mac)

/** Boothroyd's weekly start: one run per SEO-on client with nothing already queued or running. */
export function queueOutreachRuns({ by = 'agent', clientId = null } = {}) {
  const clients = db.prepare(`
    SELECT id, name, website_url FROM crm_clients
    WHERE is_active = 1 AND seo_enabled = 1 ${clientId ? 'AND id = ?' : ''} ORDER BY id
  `).all(...(clientId ? [clientId] : []));
  const queued = [];
  const skipped = [];
  for (const c of clients) {
    if (!c.website_url) { skipped.push({ client_name: c.name, reason: 'no website URL' }); continue; }
    const busy = db.prepare("SELECT 1 FROM outreach_runs WHERE client_id = ? AND status IN ('queued', 'running')").get(c.id);
    if (busy) { skipped.push({ client_name: c.name, reason: 'a run is already queued' }); continue; }
    const run = db.prepare('INSERT INTO outreach_runs (client_id, requested_by) VALUES (?, ?)').run(c.id, by);
    queued.push({ run_id: run.lastInsertRowid, client_id: c.id, client_name: c.name });
  }
  return { queued, skipped };
}

/** The worker takes every queued run with what it needs to work on. */
export function claimOutreachRuns(worker = 'mac') {
  const claim = db.transaction(() => {
    const runs = db.prepare("SELECT * FROM outreach_runs WHERE status = 'queued' ORDER BY id").all();
    for (const r of runs) {
      db.prepare("UPDATE outreach_runs SET status = 'running', started_at = datetime('now'), error = ? WHERE id = ?").run(`claimed by ${worker}`, r.id);
    }
    return runs;
  });
  return claim().map((r) => {
    const client = db.prepare('SELECT id, name, website_url, blog_compliance_profile FROM crm_clients WHERE id = ?').get(r.client_id);
    // Already known pages are skipped, so a weekly run only brings new ones.
    const knownPages = db.prepare('SELECT page_url FROM outreach_prospects WHERE client_id = ?').all(r.client_id).map((p) => p.page_url);
    return {
      run_id: r.id,
      client,
      // Article pitches: what the client's expert can speak to, and the topics to search.
      expert: expertProfile(r.client_id),
      pitch_keywords: pitchKeywords(r.client_id),
      competitors: db.prepare("SELECT domain, label FROM client_competitors WHERE client_id = ? AND status = 'approved' ORDER BY domain").all(r.client_id),
      known_pages: knownPages,
      // Blog, resource and community domains from the latest backlink gap
      // report against each approved competitor (src/services/backlinkGap.js).
      gap_candidates: outreachGapCandidates(r.client_id, knownPages),
      planned_topics: db.prepare("SELECT id, topic FROM blog_topics WHERE client_id = ? AND status IN ('planned', 'queued')").all(r.client_id),
      follow_ups: db.prepare(`
        SELECT id, page_url, site_domain, contact_name, email_subject, email_body FROM outreach_prospects
        WHERE client_id = ? AND status = 'sent' AND follow_up_count < ? AND sent_at <= datetime('now', ?)
      `).all(r.client_id, MAX_FOLLOW_UPS, `-${FOLLOW_UP_AFTER_DAYS} days`),
      to_verify: db.prepare(`
        SELECT id, live_url FROM outreach_prospects
        WHERE client_id = ? AND status = 'won' AND live_url IS NOT NULL
          AND (link_verified_at IS NULL OR link_verified_at <= datetime('now', '-7 days'))
      `).all(r.client_id),
      max_prospects: PROSPECTS_PER_RUN,
    };
  });
}

const str = (v, n) => (v == null || v === '' ? null : String(v).slice(0, n));
const jsonList = (s) => { try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a.map(String).filter(Boolean) : []; } catch { return []; } };

/** What the client's expert can speak to, and the voice rules, for quote answers and pitches. */
export function expertProfile(clientId) {
  const c = db.prepare(`
    SELECT name, website_url, blog_compliance_profile, brand_audience_primary, brand_audience_expertise, brand_positioning,
           brand_editorial_do, brand_editorial_dont, brand_taboo_phrases
    FROM crm_clients WHERE id = ?
  `).get(clientId) || {};
  return {
    name: c.name || null,
    website_url: c.website_url || null,
    compliance_profile: c.blog_compliance_profile || 'general',
    audience: c.brand_audience_primary || null,
    expertise: c.brand_audience_expertise || null,
    positioning: c.brand_positioning || null,
    do: jsonList(c.brand_editorial_do),
    dont: jsonList(c.brand_editorial_dont),
    taboo: jsonList(c.brand_taboo_phrases),
  };
}

/** Topics to look for recent articles on: the client's niche keywords, then its best approved SEO keywords. */
export function pitchKeywords(clientId) {
  const niche = jsonList(db.prepare('SELECT brand_niche_keywords FROM crm_clients WHERE id = ?').get(clientId)?.brand_niche_keywords);
  const seo = db.prepare("SELECT keyword FROM seo_keywords WHERE client_id = ? AND status = 'approved' ORDER BY score DESC LIMIT 5").all(clientId).map((k) => k.keyword);
  return [...new Set([...niche, ...seo].map((k) => k.trim()).filter(Boolean))].slice(0, 4);
}

/** Whether this prospect waits for the client in their portal after 007 approves it. */
export function needsClientReview(clientId, kind) {
  if (!PR_KINDS.includes(kind)) return false;
  const r = db.prepare('SELECT blog_review_required FROM crm_clients WHERE id = ?').get(clientId)?.blog_review_required;
  return Boolean(r && r !== 'none');
}

// ------------------------------------------------------- quote requests

const isUrl = (u) => /^https?:\/\/[^\s]+$/i.test(u || '');
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return null; } };

/**
 * Staff paste a journalist's request: { client_id, request_text, source, url?,
 * outlet?, contact_name?, contact_email?, deadline? }. It waits as 'drafting'
 * until the Mac drafts the answer.
 */
export function addQuoteRequest(body, user) {
  const clientId = parseInt(body?.client_id, 10);
  if (!clientId || !db.prepare('SELECT 1 FROM crm_clients WHERE id = ?').get(clientId)) return { status: 400, error: 'Pick a client' };
  const text = str(String(body?.request_text || '').trim(), 6000);
  if (!text || text.length < 30) return { status: 400, error: 'Paste the whole request (what they need and the questions)' };
  const source = QUOTE_SOURCES.includes(body?.source) ? body.source : 'other';
  const url = isUrl(body?.url) ? String(body.url).trim() : null;
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body?.contact_email || '') ? String(body.contact_email).trim() : null;
  const deadline = /^\d{4}-\d{2}-\d{2}$/.test(body?.deadline || '') ? body.deadline : null;
  const outlet = str(String(body?.outlet || '').trim(), 200) || (url && hostOf(url)) || source;
  // page_url keeps prospects unique; a request with no link gets its own id.
  const pageUrl = url || `quote:${crypto.randomUUID()}`;
  try {
    const r = db.prepare(`
      INSERT INTO outreach_prospects (client_id, kind, status, site_domain, page_url, request_text, request_source, deadline,
        contact_name, contact_email, requested_by, email_cc)
      VALUES (?, 'quote_request', 'drafting', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(clientId, outlet, pageUrl, text, source, deadline, str(body?.contact_name, 200), email, user?.email || null, outreachCc().join(', ') || null);
    return { status: 200, prospect: getProspect(r.lastInsertRowid) };
  } catch (err) {
    if (/UNIQUE/.test(err.message)) return { status: 409, error: 'This request is already in Outreach' };
    throw err;
  }
}

/** The Mac takes pasted requests to draft, soonest deadline first. */
export function claimQuoteDrafts(worker = 'mac') {
  const claim = db.transaction(() => {
    const rows = db.prepare(`
      SELECT * FROM outreach_prospects
      WHERE status = 'drafting' AND (draft_claimed_at IS NULL OR draft_claimed_at <= datetime('now', ?))
      ORDER BY COALESCE(deadline, '9999-12-31'), id LIMIT 10
    `).all(`-${DRAFT_RETRY_MINUTES} minutes`);
    for (const r of rows) db.prepare("UPDATE outreach_prospects SET draft_claimed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(r.id);
    return rows;
  });
  return claim().map((r) => ({
    id: r.id,
    worker,
    expert: expertProfile(r.client_id),
    request_text: r.request_text,
    source: r.request_source,
    outlet: r.site_domain,
    url: isUrl(r.page_url) ? r.page_url : null,
    contact_name: r.contact_name,
    deadline: r.deadline,
  }));
}

/**
 * Drafts back from the Mac: { drafts: [{ id, relevant, reason, email_subject,
 * email_body, our_url }], failed: [{ id, error }] }. Every request lands in
 * To approve, drafted or not: someone pasted it, so 007 decides.
 */
export function submitQuoteDrafts(payload) {
  let drafted = 0;
  let failed = 0;
  const apply = db.transaction(() => {
    for (const d of Array.isArray(payload?.drafts) ? payload.drafts : []) {
      const ok = d?.relevant !== false && d?.email_subject && d?.email_body;
      const res = db.prepare(`
        UPDATE outreach_prospects SET status = 'to_approve', email_subject = ?, email_body = ?, our_url = ?, reason = ?,
          draft_error = NULL, draft_claimed_at = NULL, updated_at = datetime('now')
        WHERE id = ? AND kind = 'quote_request' AND status = 'drafting'
      `).run(ok ? str(d.email_subject, 300) : null, ok ? str(d.email_body, 6000) : null, isUrl(d?.our_url) ? str(d.our_url, 1000) : null,
        str(ok ? d.reason : `Not a fit: ${d?.reason || 'no reason given'}`, 500), d?.id);
      drafted += res.changes;
    }
    for (const f of Array.isArray(payload?.failed) ? payload.failed : []) {
      // A second failure stops retrying: it goes to To approve with the error, to write by hand.
      const p = db.prepare("SELECT draft_error FROM outreach_prospects WHERE id = ? AND status = 'drafting'").get(f?.id);
      if (!p) continue;
      db.prepare(`
        UPDATE outreach_prospects SET status = ?, draft_error = ?, draft_claimed_at = NULL, updated_at = datetime('now') WHERE id = ?
      `).run(p.draft_error ? 'to_approve' : 'drafting', str(f.error, 500) || 'unknown error', f.id);
      failed++;
    }
  });
  apply();
  return { success: true, summary: `Quote requests: ${drafted} drafted, ${failed} failed` };
}

// -------------------------------------------------- the client's review

/** What waits for this client in their portal. */
export function clientReviews(clientId) {
  return db.prepare(`
    SELECT id, kind, site_domain, page_url, page_title, request_text, deadline, contact_name, email_subject, email_body, updated_at
    FROM outreach_prospects WHERE client_id = ? AND status = 'client_review' ORDER BY COALESCE(deadline, '9999-12-31'), id
  `).all(clientId).map((r) => ({ ...r, page_url: isUrl(r.page_url) ? r.page_url : null }));
}

/** The client approves, optionally with their own wording: it goes to the sender's To send list. */
export function clientApproveProspect(id, clientId, { email_body, note } = {}) {
  const p = db.prepare('SELECT * FROM outreach_prospects WHERE id = ? AND client_id = ?').get(id, clientId);
  if (!p) return { status: 404, error: 'Not found' };
  if (p.status !== 'client_review') return { status: 409, error: 'This is not waiting for your review' };
  const body = str(String(email_body ?? '').trim(), 6000) || p.email_body;
  db.prepare(`
    UPDATE outreach_prospects SET status = 'to_send', email_body = ?, client_note = ?, client_reviewed_at = datetime('now'), updated_at = datetime('now')
    WHERE id = ?
  `).run(body, str(note, 1000), p.id);
  return { status: 200 };
}

/** The client wants changes: back to 007's To approve with their note. */
export function clientRequestChanges(id, clientId, note) {
  const p = db.prepare('SELECT * FROM outreach_prospects WHERE id = ? AND client_id = ?').get(id, clientId);
  if (!p) return { status: 404, error: 'Not found' };
  if (p.status !== 'client_review') return { status: 409, error: 'This is not waiting for your review' };
  if (!String(note || '').trim()) return { status: 400, error: 'Tell us what to change' };
  db.prepare(`
    UPDATE outreach_prospects SET status = 'to_approve', client_note = ?, client_reviewed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?
  `).run(str(note, 1000), p.id);
  return { status: 200 };
}

/**
 * The worker's results for one run:
 * { run_id, prospects: [...], follow_ups: [{ id, subject, body }], verified: [{ id, live }],
 *   own_broken: [{ dead_url, linking_pages: [...], redirect_to }], stats: {...}, cost_usd }
 */
export function submitOutreachResults(payload) {
  const run = db.prepare('SELECT * FROM outreach_runs WHERE id = ?').get(payload?.run_id);
  if (!run) return { success: false, summary: `Outreach run #${payload?.run_id} not found` };
  if (run.status !== 'running') return { success: false, summary: `Outreach run #${run.id} is ${run.status}, not running` };
  const cc = outreachCc().join(', ') || null;
  let added = 0;

  const apply = db.transaction(() => {
    for (const p of Array.isArray(payload.prospects) ? payload.prospects : []) {
      // Quote requests come from staff, never from a run.
      if (!KINDS.includes(p?.kind) || p.kind === 'quote_request' || !/^https?:\/\//.test(p?.page_url || '')) continue;
      if (!p.email_subject || !p.email_body) continue;
      let topicId = null;
      if (!p.our_url && p.proposed_topic) {
        const r = addBlogTopics(run.client_id, [{ topic: String(p.proposed_topic).slice(0, 300), notes: `From backlink outreach: ${p.page_url}` }], 'outreach');
        topicId = r.ids?.[0] ?? null;
      }
      const res = db.prepare(`
        INSERT OR IGNORE INTO outreach_prospects (client_id, kind, site_domain, page_url, page_title, dead_url, competitor_domain,
          domain_rank, our_url, blog_topic_id, reason, contact_name, contact_email, contact_url, email_subject, email_body, email_cc, run_id, published_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(run.client_id, p.kind, str(p.site_domain, 200) || new URL(p.page_url).hostname, str(p.page_url, 1000), str(p.page_title, 300),
        str(p.dead_url, 1000), str(p.competitor_domain, 200), Number.isFinite(p.domain_rank) ? Math.round(p.domain_rank) : null,
        str(p.our_url, 1000), topicId, str(p.reason, 500), str(p.contact_name, 200), str(p.contact_email, 200), str(p.contact_url, 1000),
        str(p.email_subject, 300), str(p.email_body, 6000), cc, run.id, /^\d{4}-\d{2}-\d{2}/.test(p.published_at || '') ? p.published_at.slice(0, 10) : null);
      added += res.changes;
    }
    for (const f of Array.isArray(payload.follow_ups) ? payload.follow_ups : []) {
      if (!f?.subject || !f?.body) continue;
      db.prepare(`
        UPDATE outreach_prospects SET status = 'follow_up_to_approve', email_subject = ?, email_body = ?, updated_at = datetime('now')
        WHERE id = ? AND client_id = ? AND status = 'sent'
      `).run(str(f.subject, 300), str(f.body, 6000), f.id, run.client_id);
    }
    for (const v of Array.isArray(payload.verified) ? payload.verified : []) {
      if (v?.live) db.prepare("UPDATE outreach_prospects SET link_verified_at = datetime('now') WHERE id = ? AND client_id = ?").run(v.id, run.client_id);
      else db.prepare("UPDATE outreach_prospects SET reply_note = trim(coalesce(reply_note, '') || ' · Link not found on ' || date('now')) WHERE id = ? AND client_id = ?").run(v.id, run.client_id);
    }
    addOwnBrokenRecommendations(run, payload.own_broken);
    db.prepare(`
      UPDATE outreach_runs SET status = 'done', failure_kind = NULL, error = NULL, stats = ?, cost_usd = ?, finished_at = datetime('now') WHERE id = ?
    `).run(JSON.stringify({ ...(payload.stats || {}), prospects_added: added }), Number(payload.cost_usd) || 0, run.id);
  });
  apply();
  return { success: true, summary: `Outreach run #${run.id}: ${added} new prospect(s)` };
}

/**
 * Other sites linking to the client's own dead pages: an internal fix (a 301
 * redirect), never outreach and never shown to the client. They join the
 * night SEO queue as recommendations of a 'backlinks' audit.
 */
function addOwnBrokenRecommendations(run, ownBroken) {
  const items = (Array.isArray(ownBroken) ? ownBroken : []).filter((o) => /^https?:\/\//.test(o?.dead_url || ''));
  if (!items.length) return;
  const client = db.prepare('SELECT website_url FROM crm_clients WHERE id = ?').get(run.client_id);
  const audit = db.prepare(`
    INSERT INTO seo_audits (client_id, audit_type, url, report_json) VALUES (?, 'backlinks', ?, ?)
  `).run(run.client_id, client.website_url, JSON.stringify({ source: 'outreach_run', run_id: run.id, own_broken: items }));
  for (const o of items) {
    const exists = db.prepare(`
      SELECT 1 FROM seo_recommendations WHERE client_id = ? AND metric = 'Broken backlink target' AND page_url = ? AND status NOT IN ('completed', 'ignored')
    `).get(run.client_id, o.dead_url);
    if (exists) continue;
    const linking = (o.linking_pages || []).slice(0, 5);
    db.prepare(`
      INSERT INTO seo_recommendations (audit_id, client_id, priority, metric, issue, action_required, page_url)
      VALUES (?, ?, 'Medium', 'Broken backlink target', ?, ?, ?)
    `).run(audit.lastInsertRowid, run.client_id,
      `${linking.length || 'Some'} other site(s) link to ${o.dead_url}, which no longer loads${linking.length ? ` (e.g. ${linking.join(', ')})` : ''}.`,
      o.redirect_to ? `Add a 301 redirect from ${new URL(o.dead_url).pathname} to ${o.redirect_to}.` : `Add a 301 redirect from ${new URL(o.dead_url).pathname} to the closest live page.`,
      o.dead_url);
  }
}

/** The worker couldn't finish: { run_id, failure_kind, error }. */
export function failOutreachRun(payload) {
  const run = db.prepare('SELECT * FROM outreach_runs WHERE id = ?').get(payload?.run_id);
  if (!run) return { success: false, summary: `Outreach run #${payload?.run_id} not found` };
  const kind = FAILURE_KINDS.includes(payload.failure_kind) ? payload.failure_kind : 'other';
  db.prepare(`
    UPDATE outreach_runs SET status = 'failed', failure_kind = ?, error = ?, stats = ?, cost_usd = ?, finished_at = datetime('now') WHERE id = ?
  `).run(kind, str(payload.error, 1000) || FAILURE_TEXT[kind] || 'unknown error', JSON.stringify(payload.stats || {}), Number(payload.cost_usd) || 0, run.id);
  return { success: true, summary: `Outreach run #${run.id} failed: ${kind}` };
}

/** Whether DataForSEO worked on the latest finished run: what the SEO Monitor and the brief show. */
export function dataForSeoStatus() {
  const last = db.prepare("SELECT * FROM outreach_runs WHERE status IN ('done', 'failed') ORDER BY id DESC LIMIT 1").get();
  if (!last) return { state: 'never', message: 'No outreach run yet' };
  if (last.status === 'done') return { state: 'ok', at: last.finished_at, message: `Worked on the last run (${last.finished_at} UTC)` };
  const state = last.failure_kind === 'other' ? 'failed' : last.failure_kind.replace('dataforseo_', '');
  return { state, at: last.finished_at, message: last.error || FAILURE_TEXT[last.failure_kind] || 'The last run failed', failure_kind: last.failure_kind };
}

// ------------------------------------------------------------ the portal

const PROSPECT_FIELDS = `p.*, c.name AS client_name, u.name AS assignee_name, u.email AS assignee_email`;

/**
 * Everyone on the team but the video editor login works outreach: they see
 * every prospect, paste quote requests, send and record outcomes. Approving
 * stays 007's. (The routes keep the video editor out entirely.)
 */
export const OUTREACH_ROLES = ['admin', 'super_admin', 'ops_social_media_manager', 'cinematographer'];
const SEES_ALL = OUTREACH_ROLES;
/** Who may reword an email while it waits for approval. Approving stays 007's. */
export const OUTREACH_EDIT_ROLES = ['admin', 'super_admin', 'ops_social_media_manager'];

export function outreachReport(user) {
  const admin = ['admin', 'super_admin'].includes(user.role);
  const seesAll = SEES_ALL.includes(user.role);
  const rows = db.prepare(`
    SELECT ${PROSPECT_FIELDS} FROM outreach_prospects p
    JOIN crm_clients c ON c.id = p.client_id LEFT JOIN users u ON u.id = p.assigned_to
    WHERE p.status <> 'rejected' ${seesAll ? '' : 'AND p.assigned_to = ?'}
    ORDER BY CASE p.status WHEN 'drafting' THEN 0 WHEN 'to_approve' THEN 0 WHEN 'follow_up_to_approve' THEN 1 WHEN 'to_send' THEN 2 WHEN 'follow_up_to_send' THEN 3 ELSE 4 END,
             COALESCE(p.deadline, '9999-12-31'), p.domain_rank DESC, p.id DESC
    LIMIT 500
  `).all(...(seesAll ? [] : [user.id]));
  const sending = Object.fromEntries(db.prepare('SELECT id FROM crm_clients WHERE is_active = 1 AND seo_enabled = 1').all().map((c) => [c.id, sendingState(c.id)]));
  const messages = messagesFor(rows.map((p) => p.id));
  const runs = db.prepare(`
    SELECT r.*, c.name AS client_name FROM outreach_runs r JOIN crm_clients c ON c.id = r.client_id
    WHERE r.id IN (SELECT MAX(id) FROM outreach_runs GROUP BY client_id) ORDER BY c.name
  `).all().map((r) => ({ ...r, stats: safeJson(r.stats) }));
  return {
    admin,
    can_edit: OUTREACH_EDIT_ROLES.includes(user.role),
    dataforseo: dataForSeoStatus(),
    cc: outreachCc(),
    runs,
    sending,
    prospects: rows.map((p) => ({ ...p, automatic: isAutomatic(p), messages: messages[p.id] || [] })),
    // Clients whose approval PR emails wait for in the portal.
    client_review: db.prepare("SELECT id FROM crm_clients WHERE blog_review_required IS NOT NULL AND blog_review_required <> 'none'").all().map((c) => c.id),
    sources: QUOTE_SOURCES,
    staff: admin ? db.prepare("SELECT id, name, email FROM users WHERE is_active = 1 AND role <> 'api_readonly' ORDER BY name").all() : [],
  };
}

const safeJson = (s) => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
const getProspect = (id) => db.prepare(`SELECT ${PROSPECT_FIELDS} FROM outreach_prospects p JOIN crm_clients c ON c.id = p.client_id LEFT JOIN users u ON u.id = p.assigned_to WHERE p.id = ?`).get(id);

const WAITING = ['to_approve', 'follow_up_to_approve'];
/** seen_at is the updated_at the person had on screen: never save or approve over text they have not read. */
const changedSince = (p, seenAt) => seenAt !== undefined && seenAt !== p.updated_at;
const CHANGED = { status: 409, error: 'Someone changed this email after you opened it. The latest version is loaded now: check it and try again' };

/** Reword an email that waits for approval, without approving it: { email_subject, email_body, contact_email, seen_at }. */
export function editProspect(id, edits = {}, user) {
  if (!OUTREACH_EDIT_ROLES.includes(user.role)) return { status: 403, error: 'You cannot edit outreach emails' };
  const p = getProspect(id);
  if (!p) return { status: 404, error: 'Prospect not found' };
  if (!WAITING.includes(p.status)) return { status: 409, error: 'Only emails waiting for approval can be edited' };
  if (changedSince(p, edits.seen_at)) return CHANGED;
  const subject = str(edits.email_subject === undefined ? p.email_subject : String(edits.email_subject ?? '').trim(), 300);
  const body = str(edits.email_body === undefined ? p.email_body : String(edits.email_body ?? '').trim(), 6000);
  const contact = str(edits.contact_email === undefined ? p.contact_email : String(edits.contact_email ?? '').trim(), 200);
  if (!subject || !body) return { status: 400, error: 'The email needs a subject and a body' };
  if (contact && contact !== p.contact_email && !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(contact)) return { status: 400, error: 'That contact email is not valid' };
  db.prepare("UPDATE outreach_prospects SET email_subject = ?, email_body = ?, contact_email = ?, updated_at = datetime('now') WHERE id = ?").run(subject, body, contact, p.id);
  return { status: 200, prospect: getProspect(p.id) };
}

/** The link this waiting email calls dead, or null. */
export const deadUrlOf = (id) => db.prepare("SELECT dead_url FROM outreach_prospects WHERE id = ? AND status IN ('to_approve', 'follow_up_to_approve')").get(id)?.dead_url || null;

/** 007 approves (with any edits) and assigns: { assigned_to, email_subject, email_body, email_cc, our_url, contact_email }. */
export function approveProspect(id, edits, user) {
  const p = getProspect(id);
  if (!p) return { status: 404, error: 'Prospect not found' };
  if (!WAITING.includes(p.status)) return { status: 409, error: `This prospect is ${p.status}` };
  if (changedSince(p, edits?.seen_at)) return CHANGED;
  const assignee = parseInt(edits?.assigned_to, 10) || p.assigned_to;
  if (!assignee || !db.prepare('SELECT 1 FROM users WHERE id = ? AND is_active = 1').get(assignee)) {
    return { status: 400, error: 'Choose who sends it' };
  }
  const subject = str(edits?.email_subject ?? p.email_subject, 300);
  const body = str(edits?.email_body ?? p.email_body, 6000);
  if (!subject || !body) return { status: 400, error: 'The email needs a subject and a body' };
  db.prepare(`
    UPDATE outreach_prospects SET status = ?, assigned_to = ?, email_subject = ?, email_body = ?, email_cc = ?, our_url = ?,
      contact_email = ?, approved_by = ?, approved_at = datetime('now'), by_hand = 0, send_failures = 0, send_error = NULL, updated_at = datetime('now') WHERE id = ?
  `).run(p.status === 'follow_up_to_approve' ? 'follow_up_to_send' : needsClientReview(p.client_id, p.kind) ? 'client_review' : 'to_send', assignee, subject, body,
    str(edits?.email_cc ?? p.email_cc, 1000), str(edits?.our_url ?? p.our_url, 1000), str(edits?.contact_email ?? p.contact_email, 200),
    user.email, p.id);
  return { status: 200, prospect: getProspect(p.id) };
}

export function rejectProspect(id) {
  const res = db.prepare(`
    UPDATE outreach_prospects SET status = CASE status WHEN 'follow_up_to_approve' THEN 'lost' ELSE 'rejected' END, updated_at = datetime('now')
    WHERE id = ? AND status IN ('drafting', 'to_approve', 'follow_up_to_approve')
  `).run(id);
  return res.changes ? { status: 200 } : { status: 409, error: 'Only prospects waiting for approval can be rejected' };
}

const mayAct = (p, user) => SEES_ALL.includes(user.role) || p.assigned_to === user.id;

/** The staff member sent it from Gmail. */
export function markSent(id, user) {
  const p = getProspect(id);
  if (!p) return { status: 404, error: 'Prospect not found' };
  if (!mayAct(p, user)) return { status: 403, error: 'This email is assigned to someone else' };
  if (!['to_send', 'follow_up_to_send'].includes(p.status)) return { status: 409, error: `This prospect is ${p.status}` };
  db.prepare(`
    UPDATE outreach_prospects SET status = 'sent', sent_at = datetime('now'),
      follow_up_count = follow_up_count + CASE status WHEN 'follow_up_to_send' THEN 1 ELSE 0 END, updated_at = datetime('now') WHERE id = ?
  `).run(p.id);
  return { status: 200 };
}

/** { outcome: replied|won|lost, live_url?, note? } */
export function markOutcome(id, { outcome, live_url, note } = {}, user) {
  const p = getProspect(id);
  if (!p) return { status: 404, error: 'Prospect not found' };
  if (!mayAct(p, user)) return { status: 403, error: 'This email is assigned to someone else' };
  if (!['replied', 'won', 'lost'].includes(outcome)) return { status: 400, error: 'Outcome must be replied, won or lost' };
  if (!['sent', 'replied', 'won', 'follow_up_to_approve'].includes(p.status)) return { status: 409, error: `This prospect is ${p.status}` };
  if (outcome === 'won' && !/^https?:\/\//.test(live_url || '')) return { status: 400, error: 'Add the page where the link is live' };
  db.prepare(`
    UPDATE outreach_prospects SET status = ?, live_url = COALESCE(?, live_url), reply_note = COALESCE(?, reply_note), updated_at = datetime('now') WHERE id = ?
  `).run(outcome, str(live_url, 1000), str(note, 500), p.id);
  return { status: 200 };
}

// ------------------------------------------------------------ the brief

export function outreachSummaryText() {
  const dfs = dataForSeoStatus();
  const count = (status) => db.prepare('SELECT COUNT(*) AS n FROM outreach_prospects WHERE status = ?').get(status).n;
  // What each kind of ask has done since it was sent: the number that says which to keep.
  const byKind = db.prepare(`
    SELECT kind, COUNT(*) AS sent, SUM(status IN ('replied', 'won')) AS replied, SUM(status = 'won') AS won
    FROM outreach_prospects WHERE sent_at IS NOT NULL GROUP BY kind ORDER BY kind
  `).all();
  const lines = [
    `Outreach: ${count('drafting')} drafting · ${count('to_approve') + count('follow_up_to_approve')} to approve · ${count('client_review')} with the client · ${count('to_send') + count('follow_up_to_send')} to send · ${count('sent')} waiting for a reply · ${count('won')} won`,
    ...(byKind.length ? [`By kind (sent → replied → won): ${byKind.map((k) => `${k.kind} ${k.sent} → ${k.replied} → ${k.won}`).join(' · ')}`] : []),
    dfs.state === 'ok' || dfs.state === 'never'
      ? `DataForSEO: ${dfs.message}`
      : `DataForSEO PROBLEM: ${dfs.message}`,
  ];
  return lines.join('\n');
}
