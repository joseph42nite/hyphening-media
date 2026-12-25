/**
 * Keyword-checked blog topics, the same loop for every client:
 *
 *   1. Collect: Search Console near misses (searches the client already shows
 *      up for at positions 4-30) and DataForSEO ideas from the client's niche
 *      keywords in onboarding (crm_clients.brand_niche_keywords), or from its
 *      top Search Console searches when onboarding has none.
 *   2. Check: monthly searches, difficulty and intent from DataForSEO.
 *   3. Score in code (scoreKeyword) and list the keepers in the Blog Monitor.
 *   4. 007 approves one → it becomes a blog topic (approveKeyword). A client
 *      with keywords_auto_approve = N gets its N best approved each month.
 *      Every step runs once per target country (crm_clients.blog_countries); a
 *      keyword found in several belongs to the one it scores best in.
 *   5. Next month's refresh records the client's new position for every
 *      keyword, approved ones included, so a post's keyword shows if it moved.
 *
 * No AI here: every number is an API call, every decision a rule below.
 */

import db from '../../database.js';
import * as gsc from './searchConsoleClient.js';
import { dfs, hasLogin } from '../../scripts/lib/dataforseo.mjs';
import { COUNTRIES, clientCountries, countryName } from '../../scripts/lib/countries.mjs';

// The rules. Kept as plain numbers so they are easy to argue with.
export const MIN_VOLUME = 20;        // monthly searches
export const MAX_DIFFICULTY = 30;    // 0-100; a young site rarely ranks above this
const NEAR_MISS = { from: 4, to: 30, minImpressions: 10 };
const INTENT_WEIGHT = { transactional: 1.5, commercial: 1.3, informational: 1, navigational: 0 };
const MAX_NEW_PER_REFRESH = 40;
const IDEAS_LIMIT = 300;
const AUTO_SEEDS = 10;

const defaultSources = { gsc, dfs, hasLogin };

const norm = (k) => String(k || '').toLowerCase().replace(/\s+/g, ' ').trim();
const round1 = (n) => (n == null ? null : Math.round(n * 10) / 10);

/** Onboarding's niche keywords: a JSON array as text, or one per line. */
export function nicheKeywords(text) {
  if (!text) return [];
  let list;
  try { list = JSON.parse(text); } catch { list = String(text).split('\n'); }
  return (Array.isArray(list) ? list : []).map(norm).filter(Boolean);
}

/**
 * { keep, score, reason } for one keyword. Near misses get leeway on volume
 * and difficulty: Google already shows the client for them.
 */
export function scoreKeyword({ search_volume: volume, difficulty, intent, position, impressions }) {
  const nearMiss = position != null && position >= NEAR_MISS.from && position <= NEAR_MISS.to
    && (impressions ?? 0) >= NEAR_MISS.minImpressions;
  if (intent === 'navigational') return { keep: false, reason: 'someone looking for a specific site' };
  if (volume == null && !nearMiss) return { keep: false, reason: 'no search data' };
  if ((volume ?? 0) < MIN_VOLUME && !nearMiss) return { keep: false, reason: 'too few searches' };
  // DataForSEO gives misspellings ("digiatl marketing") the real keyword's
  // volume but no difficulty, so an unscored idea is not a keyword to write for.
  if (difficulty == null && !nearMiss) return { keep: false, reason: 'no difficulty score, often a misspelling' };
  if ((difficulty ?? 0) > MAX_DIFFICULTY && !(nearMiss && position <= 20)) return { keep: false, reason: 'too hard to rank for yet' };

  // Search Console impressions cover 90 days; a third is a rough month.
  const demand = Math.max(volume ?? 0, Math.round((impressions ?? 0) / 3));
  const boost = !nearMiss ? 1 : position <= 10 ? 2 : position <= 20 ? 1.5 : 1.2;
  const ease = 1 - (difficulty ?? 20) / 100;
  const score = Math.round(demand * (INTENT_WEIGHT[intent] ?? 1) * boost * ease * 10) / 10;
  return { keep: score > 0, score, reason: null };
}

function last90Days(now = new Date()) {
  // Search Console's final data trails by 2-3 days.
  const end = new Date(now.getTime() - 3 * 86400000);
  const start = new Date(end.getTime() - 89 * 86400000);
  return { since: start.toISOString().slice(0, 10), until: end.toISOString().slice(0, 10) };
}

/** DataForSEO Labs item → our fields. */
function fromDfs(item) {
  return {
    keyword: norm(item.keyword),
    search_volume: item.keyword_info?.search_volume ?? null,
    difficulty: item.keyword_properties?.keyword_difficulty ?? null,
    intent: item.search_intent_info?.main_intent ?? null,
  };
}

/** Seeds for one country: "freight software India" says nothing about searches in Dubai. */
export function seedsFor(seeds, country) {
  const others = Object.entries(COUNTRIES).filter(([code]) => code !== country).flatMap(([, c]) => [c.name.toLowerCase(), ...(c.aka || [])]);
  return seeds.filter((s) => !others.some((name) => ` ${s} `.includes(` ${name} `)));
}

/** Best of each country in turn, so a big country's searches don't crowd out the others. Rows come sorted by score. */
export function shareOut(rows, max) {
  const groups = [...rows.reduce((m, r) => m.set(r.country, [...(m.get(r.country) || []), r]), new Map()).values()];
  const out = [];
  for (let i = 0; out.length < max && groups.some((g) => i < g.length); i++) {
    for (const g of groups) if (i < g.length && out.length < max) out.push(g[i]);
  }
  return out;
}

/**
 * Everything found for one country: { found: Map(keyword → fields), cost, notes }.
 * `existing` is the client's saved keywords, `onlyCountry` false when it targets several.
 */
async function collect(client, country, { sources, now, existing, onlyCountry }) {
  const notes = [];
  const found = new Map(); // keyword → merged fields
  const merge = (k, fields) => found.set(k, { ...(found.get(k) || { keyword: k }), ...fields });
  const { location, gsc: gscCountry } = COUNTRIES[country];
  const place = { location_code: location, language_code: 'en' };
  let cost = 0;

  // 1. Search Console: where the client stands for every search it shows up for.
  if (!client.gsc_property) {
    notes.push('Search Console not connected, so no near misses or positions.');
  } else {
    try {
      for (const q of await sources.gsc.getQueries(client.gsc_property, { ...last90Days(now), ...(onlyCountry ? {} : { country: gscCountry }) })) {
        merge(norm(q.query), { position: round1(q.position), impressions: q.impressions, source: 'search_console' });
      }
    } catch (err) {
      notes.push(`Search Console failed: ${err.message}`);
    }
  }

  // 2. DataForSEO: volume, difficulty and intent, plus ideas from the seeds.
  const niche = nicheKeywords(client.brand_niche_keywords);
  let seeds = seedsFor(niche, country);
  if (!niche.length) {
    seeds = [...found.values()].filter(k => k.position != null && k.position <= NEAR_MISS.to)
      .sort((a, b) => (b.impressions ?? 0) - (a.impressions ?? 0)).slice(0, AUTO_SEEDS).map(k => k.keyword);
    if (seeds.length) notes.push('No niche keywords in onboarding, so the top Search Console searches were used as seeds.');
  }
  if (!sources.hasLogin()) {
    notes.push('DataForSEO login missing, so no search volumes or ideas.');
    return { found, cost, notes };
  }
  const nearMisses = [...found.values()]
    .filter(k => k.position >= NEAR_MISS.from && k.position <= NEAR_MISS.to && k.impressions >= NEAR_MISS.minImpressions)
    .map(k => k.keyword);
  // Approved keywords are re-checked too, so their numbers stay current.
  const approved = existing.filter(r => r.status === 'approved' && r.country === country).map(r => r.keyword);
  // Keywords the night sort took from audit findings ("write about X") get
  // their numbers here, then pass or leave by the same rules as any idea.
  const fromAudits = existing.filter(r => r.status === 'candidate' && r.source === 'audit').map(r => r.keyword);
  const toCheck = [...new Set([...nearMisses, ...approved, ...fromAudits])].slice(0, 700);
  try {
    if (toCheck.length) {
      const r = await sources.dfs('dataforseo_labs/google/keyword_overview/live', { ...place, keywords: toCheck });
      cost += r.cost;
      for (const item of r.items) { const k = fromDfs(item); merge(k.keyword, k); }
    }
    if (seeds.length) {
      // Ask only for ideas that pass the rules, in DataForSEO's relevance order;
      // otherwise typos and big generic terms fill the limit.
      const r = await sources.dfs('dataforseo_labs/google/keyword_ideas/live', {
        ...place, keywords: seeds.slice(0, 20), limit: IDEAS_LIMIT,
        filters: [['keyword_properties.keyword_difficulty', '<=', MAX_DIFFICULTY], 'and', ['keyword_info.search_volume', '>=', MIN_VOLUME]],
      });
      cost += r.cost;
      for (const item of r.items) {
        const k = fromDfs(item);
        merge(k.keyword, { ...k, source: found.get(k.keyword)?.source || 'ideas' });
      }
    } else {
      notes.push(niche.length ? 'Every niche keyword names another country, so no new ideas.' : 'No niche keywords in onboarding and no Search Console searches, so no new ideas.');
    }
  } catch (err) {
    notes.push(`DataForSEO failed: ${err.message}`);
  }
  return { found, cost, notes };
}

/** `fields` over `row`, except where a field came back empty. */
const fill = (row, fields) => ({ ...row, ...Object.fromEntries(Object.entries(fields || {}).filter(([, v]) => v != null)) });

/**
 * One client's refresh. Returns { added, updated, cost, notes }.
 * `sources` exists so tests can stand in for the APIs.
 */
export async function refreshKeywords(clientId, { sources = defaultSources, now = new Date() } = {}) {
  const client = db.prepare('SELECT id, name, gsc_property, brand_niche_keywords, blog_countries FROM crm_clients WHERE id = ?').get(clientId);
  if (!client) throw new Error(`Client ${clientId} not found`);

  const countries = clientCountries(client.blog_countries);
  const onlyCountry = countries.length === 1;
  const saved = db.prepare('SELECT * FROM seo_keywords WHERE client_id = ?').all(clientId);
  const byCountry = new Map();
  const noted = new Map(); // note → countries it is about
  let cost = 0;
  for (const country of countries) {
    const r = await collect(client, country, { sources, now, existing: saved, onlyCountry });
    byCountry.set(country, r.found);
    cost += r.cost;
    for (const n of r.notes) noted.set(n, [...(noted.get(n) || []), country]);
  }
  // A note about every country is said once, without naming them.
  const notes = [...noted].map(([n, list]) => (list.length === countries.length ? n : `${list.map(countryName).join(', ')}: ${n}`));

  /** The country a keyword is worth most in: { country, k, keep, score }. */
  const bestOf = (keyword, row = null) => {
    let best = null;
    for (const country of countries) {
      const k = byCountry.get(country).get(keyword);
      if (!k && row?.country !== country) continue;
      const s = scoreKeyword(row?.country === country ? fill(row, k) : k);
      if (!best || (s.keep && !best.keep) || (s.keep === best.keep && (s.score ?? 0) > (best.score ?? 0))) best = { country, k: k || {}, ...s };
    }
    return best;
  };

  // 3. Score and save.
  const topics = new Set(db.prepare("SELECT target_keyword FROM blog_topics WHERE client_id = ? AND status <> 'skipped' AND target_keyword IS NOT NULL")
    .all(clientId).map(r => norm(r.target_keyword)));

  // Another country's numbers replace the old ones; the same country's empty ones don't.
  const update = db.prepare(`
    UPDATE seo_keywords SET
      search_volume = CASE WHEN country = @country THEN COALESCE(@search_volume, search_volume) ELSE @search_volume END,
      difficulty = CASE WHEN country = @country THEN COALESCE(@difficulty, difficulty) ELSE @difficulty END,
      intent = COALESCE(@intent, intent), impressions = @impressions,
      prev_position = CASE WHEN country = @country THEN position END, position = @position,
      score = @score, country = @country, checked_at = datetime('now')
    WHERE id = @id
  `);
  const insert = db.prepare(`
    INSERT INTO seo_keywords (client_id, keyword, country, source, search_volume, difficulty, intent, impressions, position, score)
    VALUES (@client_id, @keyword, @country, @source, @search_volume, @difficulty, @intent, @impressions, @position, @score)
  `);
  const removeStale = db.prepare("DELETE FROM seo_keywords WHERE id = ? AND status = 'candidate'");
  const numbers = (k) => ({
    search_volume: k.search_volume ?? null, difficulty: k.difficulty ?? null, intent: k.intent ?? null,
    impressions: k.impressions ?? null, position: k.position ?? null,
  });

  const result = db.transaction(() => {
    // Read again: a keyword may have been decided or added while the APIs answered.
    const existing = new Map(db.prepare('SELECT * FROM seo_keywords WHERE client_id = ?').all(clientId).map(r => [r.keyword, r]));
    let updated = 0;
    for (const [keyword, row] of existing) {
      if (row.status !== 'candidate') {
        // Its post is written for its country, so it never moves. A country no longer targeted wasn't checked.
        if (!byCountry.has(row.country)) continue;
        const k = byCountry.get(row.country).get(keyword) || {};
        update.run({ id: row.id, country: row.country, ...numbers(k), score: scoreKeyword(fill(row, k)).score ?? null });
        updated++;
        continue;
      }
      const best = bestOf(keyword, row);
      // A candidate that no longer passes the rules leaves the list.
      if (!best?.keep) { removeStale.run(row.id); continue; }
      update.run({ id: row.id, country: best.country, ...numbers(best.k), score: best.score });
      updated++;
    }
    const fresh = [];
    for (const keyword of new Set([...byCountry.values()].flatMap((found) => [...found.keys()]))) {
      if (existing.has(keyword) || topics.has(keyword)) continue;
      const best = bestOf(keyword);
      if (best.keep) fresh.push({ keyword, country: best.country, source: best.k.source || 'ideas', ...numbers(best.k), score: best.score });
    }
    fresh.sort((a, b) => b.score - a.score);
    const added = shareOut(fresh, MAX_NEW_PER_REFRESH);
    for (const k of added) insert.run({ client_id: clientId, ...k });
    return { added: added.length, updated };
  })();

  return { ...result, cost: Math.round(cost * 10000) / 10000, notes };
}

/** The client's N best candidates become topics, if it has auto-approve on. Returns how many. */
export function autoApprove(clientId) {
  const n = db.prepare('SELECT keywords_auto_approve FROM crm_clients WHERE id = ?').get(clientId)?.keywords_auto_approve || 0;
  if (n <= 0) return 0;
  const best = shareOut(db.prepare("SELECT id, country FROM seo_keywords WHERE client_id = ? AND status = 'candidate' ORDER BY score DESC").all(clientId), n);
  for (const k of best) approveKeyword(k.id, 'auto');
  return best.length;
}

/** Every active marketing client, once a month. */
export async function runMonthlyKeywords({ sources = defaultSources } = {}) {
  const clients = db.prepare("SELECT id, name FROM crm_clients WHERE is_active = 1 AND client_type = 'marketing'").all();
  const results = [];
  for (const c of clients) {
    try {
      const r = await refreshKeywords(c.id, { sources });
      results.push({ client_id: c.id, name: c.name, ...r, auto_approved: autoApprove(c.id) });
    } catch (err) {
      results.push({ client_id: c.id, name: c.name, error: err.message });
    }
  }
  for (const r of results) {
    console.log(`[KEYWORDS] ${r.name}: ${r.error ? 'ERROR ' + r.error : `${r.added} new, ${r.updated} rechecked, ${r.auto_approved} auto-approved, $${r.cost}${r.notes.length ? ' — ' + r.notes.join(' ') : ''}`}`);
  }
  return results;
}

/** Approving a keyword makes it the client's next blog topic. Returns the topic id. */
export function approveKeyword(id, by) {
  const k = db.prepare('SELECT * FROM seo_keywords WHERE id = ?').get(id);
  if (!k) throw new Error('Keyword not found');
  if (k.status !== 'candidate') throw new Error(`Keyword is already ${k.status}`);
  const facts = [
    k.search_volume != null ? `${k.search_volume} searches/month in ${countryName(k.country)}` : null,
    k.difficulty != null ? `difficulty ${k.difficulty}/100` : null,
    k.intent ? `${k.intent} intent` : null,
    k.position != null ? `client ranks #${k.position} today` : null,
  ].filter(Boolean).join(', ');
  return db.transaction(() => {
    db.prepare("UPDATE seo_keywords SET status = 'approved', decided_by = ?, decided_at = datetime('now') WHERE id = ?").run(by, id);
    return db.prepare(`
      INSERT INTO blog_topics (client_id, topic, target_keyword, notes, created_by, keyword_id, country)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(k.client_id, k.keyword, k.keyword, `Write for the search "${k.keyword}" (${facts}).`, by, id, k.country).lastInsertRowid;
  })();
}

export function rejectKeyword(id, by) {
  const changed = db.prepare("UPDATE seo_keywords SET status = 'rejected', decided_by = ?, decided_at = datetime('now') WHERE id = ? AND status = 'candidate'")
    .run(by, id).changes;
  if (!changed) throw new Error('Only a candidate keyword can be rejected');
}
