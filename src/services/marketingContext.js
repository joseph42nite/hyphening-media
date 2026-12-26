/**
 * What the other pages already know about a client, for the Brain and Outbound
 * runs: competitors and audits (SEO Monitor), keywords and writer brief (Blog
 * Monitor), published posts, and recommendations already handled.
 *
 * Read live when a run starts (contextFor), like the Brain itself: there is no
 * copy to go stale. The worker writes it as .agents/research.md, apart from
 * the Brain, because research is not an approved claim.
 *
 * Competitors are the SEO Monitor's one list (client_competitors), used by
 * SEO, Ads, link outreach and now Outbound. A run may suggest one; a person
 * adds it, swaps it for a current one, or turns it down.
 */

import db from '../../database.js';
import { nicheKeywords } from './keywordPlan.js';

const day = (t) => (t ? String(t).slice(0, 10) : null);
const cut = (v, n) => { const s = String(v ?? '').trim(); return s.length > n ? `${s.slice(0, n).trimEnd()}…` : s; };
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
export function domainOf(url) {
  try {
    const u = new URL(/^https?:\/\//i.test(String(url)) ? url : `https://${url}`);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
  } catch { return null; }
}

// ------------------------------------------------------------ the pieces

// The audits that say something about the market or the buyer. The technical ones don't.
const AUDITS = { competitor_pages: 'Competitor comparison', google: 'Search Console and analytics', content_brief: 'Homepage brief', plan: 'SEO plan' };

function latestAudits(clientId) {
  return db.prepare(`
    SELECT audit_type, summary, report_json, created_at FROM seo_audits a
    WHERE client_id = ? AND COALESCE(is_competitor, 0) = 0 AND audit_type IN (${Object.keys(AUDITS).map(() => '?').join(',')})
      AND id = (SELECT MAX(id) FROM seo_audits b WHERE b.client_id = a.client_id AND b.audit_type = a.audit_type AND COALESCE(b.is_competitor, 0) = 0)
  `).all(clientId, ...Object.keys(AUDITS));
}

function competitorLines(clientId) {
  const rows = db.prepare(`
    SELECT c.domain, c.label, c.notes, c.updated_at, c.created_at,
      (SELECT MAX(created_at) FROM seo_audits a WHERE a.client_id = c.client_id AND (a.competitor_domain = c.domain OR (a.is_competitor = 1 AND a.target_url LIKE '%' || c.domain || '%'))) AS checked
    FROM client_competitors c WHERE c.client_id = ? AND c.status = 'approved' ORDER BY c.domain
  `).all(clientId);
  return {
    count: rows.length, as_of: day(rows.map((r) => r.checked || r.updated_at || r.created_at).sort().pop()),
    lines: rows.map((r) => `- ${r.label ? `${r.label} (${r.domain})` : r.domain}${r.notes ? `: ${cut(r.notes, 300)}` : ''}${r.checked ? ` [last audited ${day(r.checked)}]` : ''}`),
  };
}

/** The vendor-by-vendor comparison in a competitor_pages report, when it has one. */
function comparisonRows(report) {
  const rows = report?.feature_matrix?.rows;
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, 12).map((r) => {
    const { vendor, sources, ...facts } = r || {};
    const text = Object.entries(facts).filter(([, v]) => v && !/^not stated\b/i.test(String(v)))
      .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('; ');
    return vendor ? `- ${vendor}: ${cut(text, 500) || 'nothing stated on the pages read'}${Array.isArray(sources) && sources[0] ? ` (${sources[0]})` : ''}` : null;
  }).filter(Boolean);
}

function keywordLines(clientId) {
  const rows = db.prepare(`
    SELECT keyword, search_volume, intent, position, checked_at FROM seo_keywords WHERE client_id = ? AND status != 'rejected'
    ORDER BY CASE intent WHEN 'transactional' THEN 0 WHEN 'commercial' THEN 1 ELSE 2 END, score DESC LIMIT 25
  `).all(clientId);
  const niche = nicheKeywords(db.prepare('SELECT brand_niche_keywords k FROM crm_clients WHERE id = ?').get(clientId)?.k);
  const have = new Set(rows.map((r) => r.keyword));
  const extra = niche.filter((k) => !have.has(k)).slice(0, 25);
  const lines = rows.map((r) => `- ${r.keyword}${[r.intent, r.search_volume != null && `${r.search_volume} searches a month in India`, r.position != null && `we rank ${r.position}`].filter(Boolean).map((x) => `, ${x}`).join('')}`);
  if (extra.length) lines.push(`- From onboarding: ${extra.join(', ')}`);
  return { count: rows.length + extra.length, as_of: day(rows.map((r) => r.checked_at).sort().pop()), lines };
}

function postLines(clientId) {
  const rows = db.prepare(`
    SELECT title, published_url, published_at FROM blog_agent_runs
    WHERE client_id = ? AND status = 'published' AND title IS NOT NULL ORDER BY published_at DESC, id DESC LIMIT 20
  `).all(clientId);
  return { count: rows.length, as_of: day(rows[0]?.published_at), lines: rows.map((r) => `- ${r.title}${r.published_url ? ` (${r.published_url})` : ''}`) };
}

function handledLines(clientId) {
  const rows = db.prepare(`
    SELECT title, status, closed_note, COALESCE(closed_at, updated_at) AS at FROM growth_recommendations
    WHERE client_id = ? AND kind != 'reply' AND (status = 'open' OR COALESCE(closed_at, updated_at) >= datetime('now', '-180 days'))
    ORDER BY id DESC LIMIT 60
  `).all(clientId);
  const word = { open: 'still open', done: 'done', dismissed: 'not doing' };
  return { count: rows.length, as_of: day(rows.map((r) => r.at).sort().pop()), lines: rows.map((r) => `- ${r.title}: ${word[r.status]}${r.closed_note ? ` (${cut(r.closed_note, 200)})` : ''}`) };
}

// ------------------------------------------------------------ the whole

/** { sources: [{ key, label, where, count, as_of }], markdown } for one client. */
export function contextFor(clientId) {
  const client = db.prepare('SELECT name, blog_writer_brief FROM crm_clients WHERE id = ?').get(clientId);
  if (!client) return null;
  const competitors = competitorLines(clientId);
  const audits = latestAudits(clientId);
  const comparison = audits.find((a) => a.audit_type === 'competitor_pages');
  const matrix = comparison ? comparisonRows(parse(comparison.report_json)) : [];
  const keywords = keywordLines(clientId);
  const posts = postLines(clientId);
  const handled = handledLines(clientId);
  const brief = cut(client.blog_writer_brief, 8000);

  const sources = [
    { key: 'competitors', label: 'Approved competitors', where: 'SEO Monitor', count: competitors.count, as_of: competitors.as_of },
    { key: 'comparison', label: 'Competitor comparison', where: 'SEO Monitor → competitor pages', count: matrix.length || (comparison ? 1 : 0), as_of: day(comparison?.created_at) },
    { key: 'audits', label: 'SEO findings', where: 'SEO Monitor', count: audits.length, as_of: day(audits.map((a) => a.created_at).sort().pop()) },
    { key: 'keywords', label: 'Keywords', where: 'Blog Monitor and onboarding', count: keywords.count, as_of: keywords.as_of },
    { key: 'brief', label: 'Writer brief', where: 'Onboarding → Blog pipeline', count: brief ? 1 : 0, as_of: null },
    { key: 'posts', label: 'Published posts', where: 'Blog Monitor', count: posts.count, as_of: posts.as_of },
    { key: 'handled', label: 'Recommendations so far', where: 'Outbound', count: handled.count, as_of: handled.as_of },
  ];

  const out = [`# Research on file: ${client.name}`, '',
    'From the other pages of the Ops Center, read when this run started. Background only: nothing here is an approved claim, and every line is as old as its date.'];
  const section = (title, lines) => { if (lines.length) out.push('', `## ${title}`, '', ...lines); };
  section('Competitors we track', competitors.lines);
  section(`What this client and its competitors say on their own sites (read ${day(comparison?.created_at)}; "not stated" is left out, and is not "doesn't have it")`, matrix);
  for (const a of audits) section(`${AUDITS[a.audit_type]} (${day(a.created_at)})`, a.summary ? [cut(a.summary, 1800)] : []);
  section('What buyers search for', keywords.lines);
  section('Writer brief (its "never write" rules apply to you too)', brief ? [brief] : []);
  section('Posts already published', posts.lines);
  section('Recommendations already made', handled.lines);
  return { sources, markdown: `${out.join('\n')}\n` };
}

// ------------------------------------------------------------ competitors

/**
 * Domains that are never a prospect: approved competitors, swapped-out ones,
 * and suggestions waiting for a decision (left out with { decided: true }).
 */
export function competitorDomains(clientId, { decided = false } = {}) {
  return db.prepare(`
    SELECT domain FROM client_competitors
    WHERE client_id = ? AND (status = 'approved' OR replaced_by IS NOT NULL OR (? = 0 AND status = 'discovered' AND suggested_at IS NOT NULL))
  `).all(clientId, decided ? 1 : 0).map((r) => r.domain);
}

/** Sites the link outreach is already writing to (outreach.js): a sales email on top would clash. */
export function linkOutreachDomains(clientId) {
  return [...new Set(db.prepare(`
    SELECT DISTINCT site_domain FROM outreach_prospects
    WHERE client_id = ? AND status IN ('client_review', 'to_send', 'sent', 'follow_up_to_approve', 'follow_up_to_send', 'replied', 'won')
  `).all(clientId).map((r) => domainOf(r.site_domain)).filter(Boolean))];
}

// Shared by many businesses: these match by exact address or not at all, never by domain.
const SHARED_DOMAINS = ['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'yahoo.in', 'ymail.com', 'rediffmail.com',
  'hotmail.com', 'outlook.com', 'outlook.in', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com',
  'zohomail.com', 'zohomail.in', 'instagram.com', 'facebook.com', 'linkedin.com', 'youtube.com', 'youtu.be', 'wa.me', 'whatsapp.com',
  'linktr.ee', 'practo.com', 'justdial.com', 'indiamart.com', 'google.com', 'goo.gl', 'g.page', 'bit.ly', 'wixsite.com',
  'wordpress.com', 'blogspot.com', 'myshopify.com', 'business.site'];
const isShared = (d) => SHARED_DOMAINS.some((s) => d === s || d.endsWith(`.${s}`));

/**
 * People Hyphening already knows, so its own outbound never pitches them:
 * clients (current and past), enquiries, and anyone another client's outbound
 * run from this Ops Center has written to. Only for the Hyphening Media
 * client; empty for everyone else, whose prospects are none of our business
 * to compare. { client, lead, contacted }, each { domains, emails }.
 */
export function agencyContacts(clientId) {
  const group = (rows) => {
    const emails = new Set(); const domains = new Set();
    for (const r of rows) {
      const email = String(r.email ?? '').trim().toLowerCase();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) emails.add(email);
      for (const d of [domainOf(r.site), domainOf(r.site2), email.includes('@') ? domainOf(email.split('@').pop()) : null]) {
        if (d && !isShared(d)) domains.add(d);
      }
    }
    return { emails: [...emails], domains: [...domains] };
  };
  if (db.prepare('SELECT name FROM crm_clients WHERE id = ?').get(clientId)?.name !== 'Hyphening Media') {
    return { client: group([]), lead: group([]), contacted: group([]) };
  }
  return {
    client: group(db.prepare('SELECT contact_email AS email, website_url AS site, blog_site_url AS site2 FROM crm_clients WHERE id != ?').all(clientId)),
    lead: group([
      // A row Outbound itself added (outboundFollowUps.js) doesn't stop its own emails, until it is won or lost there.
      ...db.prepare("SELECT email, website AS site FROM leads WHERE spam_reason IS NULL AND (outbound_lead_id IS NULL OR source LIKE 'website:%' OR status IN ('Converted', 'Lost'))").all(),
      ...db.prepare('SELECT email FROM campaign_leads WHERE client_id = ? AND email IS NOT NULL').all(clientId),
    ]),
    contacted: group(db.prepare("SELECT contact_email AS email, domain AS site FROM outbound_leads WHERE client_id != ? AND status NOT IN ('to_approve', 'rejected')").all(clientId)),
  };
}

/**
 * Suggestions from a run: [{ name, url, reason, source_url, replaces }]. Each
 * needs a reason and a source. One already approved or turned down is left
 * alone, whoever decided it.
 */
export function suggestCompetitors(clientId, list) {
  const own = domainOf(db.prepare('SELECT website_url FROM crm_clients WHERE id = ?').get(clientId)?.website_url);
  const find = db.prepare('SELECT * FROM client_competitors WHERE client_id = ? AND domain = ?');
  let n = 0;
  for (const s of (Array.isArray(list) ? list : []).slice(0, 10)) {
    const domain = domainOf(s?.url);
    const reason = cut(s?.reason, 600);
    if (!domain || domain === own || !reason || !/^https?:\/\//.test(s?.source_url || '')) continue;
    const cur = find.get(clientId, domain);
    if (cur && cur.status !== 'discovered') continue;
    const old = domainOf(s.replaces);
    const replaces = old && old !== domain && find.get(clientId, old)?.status === 'approved' ? old : null;
    db.prepare(`
      INSERT INTO client_competitors (client_id, domain, url, label, status, suggested_reason, suggested_source_url, suggested_replaces, suggested_at)
      VALUES (?, ?, ?, ?, 'discovered', ?, ?, ?, datetime('now'))
      ON CONFLICT(client_id, domain) DO UPDATE SET label = COALESCE(label, excluded.label), suggested_reason = excluded.suggested_reason,
        suggested_source_url = excluded.suggested_source_url, suggested_replaces = excluded.suggested_replaces,
        suggested_at = excluded.suggested_at, updated_at = datetime('now')
    `).run(clientId, domain, `https://${domain}`, cut(s.name, 120) || null, reason, cut(s.source_url, 500), replaces);
    n++;
  }
  return n;
}

export function listCompetitorSuggestions(clientId) {
  return db.prepare(`
    SELECT id, domain, url, label, suggested_reason, suggested_source_url, suggested_replaces, suggested_at
    FROM client_competitors WHERE client_id = ? AND status = 'discovered' AND suggested_at IS NOT NULL ORDER BY suggested_at DESC, id DESC
  `).all(clientId);
}

export function approvedCompetitors(clientId) {
  return db.prepare("SELECT domain, label FROM client_competitors WHERE client_id = ? AND status = 'approved' ORDER BY domain").all(clientId);
}

/** add, replace (swaps out `replaces`, an approved domain) or reject. */
export function decideCompetitor(clientId, id, decision, { replaces } = {}) {
  const c = db.prepare('SELECT * FROM client_competitors WHERE id = ? AND client_id = ?').get(id, clientId);
  if (!c) return { status: 404, error: 'Competitor not found' };
  if (c.status !== 'discovered') return { status: 409, error: `This one is already ${c.status}` };
  if (!['add', 'replace', 'reject'].includes(decision)) return { status: 400, error: 'decision must be add, replace or reject' };
  const old = decision === 'replace'
    ? db.prepare("SELECT * FROM client_competitors WHERE client_id = ? AND domain = ? AND status = 'approved'").get(clientId, domainOf(replaces)) : null;
  if (decision === 'replace' && !old) return { status: 400, error: 'Choose which current competitor it replaces' };
  db.transaction(() => {
    db.prepare("UPDATE client_competitors SET status = ?, replaced_by = NULL, updated_at = datetime('now') WHERE id = ?").run(decision === 'reject' ? 'rejected' : 'approved', c.id);
    if (old) db.prepare("UPDATE client_competitors SET status = 'rejected', replaced_by = ?, updated_at = datetime('now') WHERE id = ?").run(c.domain, old.id);
  })();
  return { status: 200, domain: c.domain, replaced: old?.domain || null };
}
