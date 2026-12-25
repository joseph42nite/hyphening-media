/**
 * Apollo for the growth worker: search (free), work emails (1 credit each) and
 * phone numbers (8 more for a mobile). Which people a client wants, who was
 * asked about before and what counts as a usable contact are the server's
 * rules (src/services/outboundApollo.js); this only talks to Apollo.
 *
 *   APOLLO_API_KEY   in the repo .env on the Mac; never logged or sent to the server
 *
 * The key needs mixed_people/api_search, people/match, people/bulk_match and
 * webhook_result (reading a phone result).
 */

import './hook.mjs'; // loads the repo .env

const BASE = 'https://api.apollo.io/api/v1';
const PAGE = 100;
const MAX_PAGES = 3;
const DOMAINS_PER_SEARCH = 50;
const PHONE_WAIT_MS = 4 * 60 * 1000;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

// Taken out of the environment, so the Claude runs this worker starts never have it.
const KEY = process.env.APOLLO_API_KEY || '';
delete process.env.APOLLO_API_KEY;

class ApolloError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}

export function apolloClient({ key = KEY, fetchFn = fetch, wait = sleep } = {}) {
  async function call(method, path, { query = {}, body } = {}, tries = 0) {
    if (!key) throw new ApolloError('APOLLO_API_KEY is not in the .env on the Mac');
    const url = new URL(BASE + path);
    for (const [k, v] of Object.entries(query)) for (const x of [].concat(v)) url.searchParams.append(Array.isArray(v) ? `${k}[]` : k, String(x));
    const res = await fetchFn(url, {
      method, headers: { 'x-api-key': key, accept: 'application/json', 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* reported below */ }
    if (res.ok) return json;
    // Refused before anything was looked up, so asking again costs nothing. No other error is retried: it might have been charged.
    if (res.status === 429 && tries < 2) { await wait(60000); return call(method, path, { query, body }, tries + 1); }
    const code = json?.error_details?.code || json?.error_code || '';
    const said = json?.error_details?.message || json?.error || json?.message || text;
    const why = res.status === 401 ? 'Apollo refused the API key' : res.status === 403 ? 'The Apollo key or plan does not allow this' : `Apollo answered ${res.status}`;
    const err = new ApolloError(`${why}: ${String(typeof said === 'string' ? said : JSON.stringify(said)).slice(0, 250)}`, res.status, code);
    err.retryAfter = json?.error_details?.suggestions?.find((s) => s.retry_after_seconds)?.retry_after_seconds;
    throw err;
  }

  /**
   * People with a verified email, best match first, one per company, leaving
   * out `seen_ids`, `known_companies` and whoever works at `known_domains`
   * (Apollo often has another name for a company). Each keyword is searched on its own
   * and the results are taken in turn, so one broad word doesn't crowd out the rest.
   */
  async function search({ titles, keywords, locations, seen_ids = [], known_companies = [], known_domains = [] }, limit) {
    const seen = new Set(seen_ids);
    const companies = new Set(known_companies.map((c) => String(c).trim().toLowerCase()));
    const find = (keyword, page, more = {}) => call('POST', '/mixed_people/api_search', { query: { person_titles: titles, organization_locations: locations, q_keywords: keyword, contact_email_status: ['verified'], per_page: PAGE, page, ...more } });
    // Results carry no website, so the same search is first asked for the known websites only; whoever it finds is left out below.
    for (const keyword of known_domains.length ? keywords : []) {
      for (let i = 0; i < known_domains.length; i += DOMAINS_PER_SEARCH) {
        for (let page = 1; page <= MAX_PAGES; page++) {
          const people = (await find(keyword, page, { q_organization_domains_list: known_domains.slice(i, i + DOMAINS_PER_SEARCH) }))?.people || [];
          for (const p of people) {
            seen.add(p.id);
            if (p.organization?.name) companies.add(p.organization.name.trim().toLowerCase());
          }
          if (people.length < PAGE) break;
        }
      }
    }
    const lists = [];
    for (const keyword of keywords) {
      const list = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const r = await find(keyword, page);
        const people = r?.people || [];
        list.push(...people.filter((p) => p?.id && !seen.has(p.id) && !companies.has(String(p.organization?.name || '').trim().toLowerCase())));
        if (people.length < PAGE || list.length >= limit * 2) break;
      }
      lists.push(list);
    }
    const out = [];
    for (let i = 0; out.length < limit && lists.some((l) => i < l.length); i++) {
      for (const l of lists) {
        const p = l[i];
        const company = String(p?.organization?.name || '').trim();
        if (!company || companies.has(company.toLowerCase()) || out.length >= limit) continue;
        companies.add(company.toLowerCase());
        out.push({ apollo_id: p.id, first_name: p.first_name || '', title: p.title || '', company });
      }
    }
    return out;
  }

  /** Work emails for up to 10 people: { people, credits }. Asks for no phone and no personal email, so 1 credit each at most. */
  async function emails(candidates) {
    const r = await call('POST', '/people/bulk_match', { query: { reveal_personal_emails: false, reveal_phone_number: false }, body: { details: candidates.map((c) => ({ id: c.apollo_id })) } });
    const found = new Map((r?.matches || []).filter((m) => m?.id).map((m) => [m.id, m]));
    const people = candidates.map((c) => {
      const m = found.get(c.apollo_id);
      const org = m?.organization || {};
      return {
        apollo_id: c.apollo_id, company: org.name || c.company, domain: org.primary_domain || org.website_url || null,
        name: m?.name || [m?.first_name, m?.last_name].filter(Boolean).join(' ') || null, title: m?.title || c.title,
        email: m?.email || null, email_status: m?.email_status || null, linkedin_url: m?.linkedin_url || null,
        city: m?.city || null, country: m?.country || org.country || null,
      };
    });
    const counted = Number(r?.credits_consumed);
    return { people, credits: Number.isFinite(counted) ? counted : people.filter((p) => p.email).length };
  }

  /** Whether the key may read phone results, checked before one is paid for: an unknown id is "not found" only to a key that may. */
  async function checkPhoneAccess() {
    try { await call('GET', '/webhook_result/1'); } catch (err) { if (err.status !== 404 && err.status !== 400) throw err; }
  }

  /**
   * One person's number. Apollo looks it up in the background, so this asks,
   * then polls (free). `onAsked(request_id)` runs as soon as it is paid for; pass
   * that id back as `request_id` to collect the result later instead of paying again.
   * → { status: found | none | failed, phone, note, credits, request_id }
   */
  async function phone({ apollo_id, email, request_id }, { onAsked = async () => {} } = {}) {
    let id = request_id;
    if (!id) {
      const r = await call('POST', '/people/match', { query: { ...(apollo_id ? { id: apollo_id } : { email }), reveal_personal_emails: false, reveal_phone_number: true, poll_only: true } });
      if (r?.phone_enrichment?.status !== 'pending' || !r.request_id_str) return { status: 'none', credits: Number(r?.credits_consumed) || 0, note: 'Apollo has no phone number for them' };
      id = String(r.request_id_str);
      await onAsked(id);
    }
    for (let waited = 0; waited < PHONE_WAIT_MS;) {
      try {
        const r = await call('GET', `/webhook_result/${encodeURIComponent(id)}`);
        if (r?.webhook_status !== 'in_progress') return { ...readPhone(r), request_id: id };
        await wait(10000); waited += 10000;
      } catch (err) {
        if (!/RESULT_PENDING|result_pending/.test(err.code || '')) throw err;
        const ms = Math.min(Math.max(Number(err.retryAfter) || 10, 5), 60) * 1000;
        await wait(ms); waited += ms;
      }
    }
    return { status: 'failed', request_id: id, credits: 0, note: 'Apollo is still looking. Try again later: it is not charged twice.' };
  }

  return { hasKey: !!key, search, emails, checkPhoneAccess, phone };
}

/** The best number in a finished phone result: valid ones only, a mobile first. */
export function readPhone(r) {
  const result = r?.webhook_result || {};
  const credits = Number(result.credits_consumed) || 0;
  if (r?.webhook_status === 'failed') return { status: 'failed', credits, note: `Apollo could not finish: ${String(r.failure_reason || 'no reason given').slice(0, 150)}` };
  const numbers = (result.people || []).flatMap((p) => p?.phone_numbers || []).filter((n) => (n?.sanitized_number || n?.raw_number) && !/invalid/i.test(n.status_cd || ''));
  const best = numbers.find((n) => n.type_cd === 'mobile') || numbers[0];
  if (!best) return { status: 'none', credits, note: 'Apollo has no phone number for them' };
  const dnc = best.dnc_status_cd && best.dnc_status_cd !== 'not_found' ? `Check before calling: Apollo's do-not-call status for this number is "${best.dnc_status_cd}".` : null;
  return { status: 'found', phone: best.sanitized_number || best.raw_number, credits, note: dnc };
}
