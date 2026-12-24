/**
 * Find prospects through Apollo: the server's half. The Mac worker
 * (scripts/growth_worker.mjs, scripts/lib/apollo.mjs) searches and pays; this
 * decides what a run may ask for, keeps everyone it paid for, and lets a lead
 * in only with an email Apollo returned.
 *
 *   claim → apolloJob: the search, the credit limit, who was asked about
 *     before, and people already paid for but not written to yet
 *   save_apollo_people → each batch is stored as soon as it is paid for, so a
 *     run that fails later loses nothing
 *   submit_growth_result → leadsFromApollo: name, title and email come from
 *     the stored record, never from what the model wrote
 */

import db from '../../database.js';
import { contactBlock, getOutboundSettings, insertLeads, isGenericEmail, normDomain, normEmail, usesApollo } from './coldOutbound.js';

const NOT_FIT_DAYS = 90;
const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|rediffmail|hotmail|outlook|live|icloud|aol|proton|protonmail)\./;
const cut = (v, n) => (v == null ? null : String(v).trim().slice(0, n) || null);

// Apollo writes countries out in full; people type the short form.
const COUNTRY = { uae: 'united arab emirates', 'u.a.e.': 'united arab emirates', emirates: 'united arab emirates', uk: 'united kingdom', 'u.k.': 'united kingdom', 'great britain': 'united kingdom', england: 'united kingdom', us: 'united states', usa: 'united states', 'u.s.': 'united states', 'u.s.a.': 'united states', 'united states of america': 'united states', ksa: 'saudi arabia' };
const country = (c) => { const s = String(c ?? '').trim().toLowerCase(); return COUNTRY[s] || s; };
/** A place as Apollo's search expects it: UAE becomes United Arab Emirates. */
const place = (p) => { const full = COUNTRY[String(p).trim().toLowerCase()]; return full ? full.replace(/\b\w/g, (x) => x.toUpperCase()) : p; };

/** wemovers.ae and wemovers.com are one company; wemovers.ae and otherfirm.com are not. */
const LAST = new Set(['com', 'co', 'net', 'org', 'gov', 'edu', 'ac']);
function brandOf(domain) {
  const parts = String(domain || '').split('.');
  parts.pop();
  if (parts.length > 1 && LAST.has(parts[parts.length - 1])) parts.pop();
  return parts.pop() || '';
}
const sameCompany = (a, b) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`) || (!!brandOf(a) && brandOf(a) === brandOf(b));

/** Websites and mail domains of the companies that are already this client's leads. */
const leadDomains = (clientId) => [...new Set(db.prepare('SELECT domain, contact_email FROM outbound_leads WHERE client_id = ?').all(clientId)
  .flatMap((l) => [normDomain(l.domain), normDomain(l.contact_email)]).filter((d) => d && !FREE_MAIL.test(d)))];

/** Why someone Apollo returned can't be a lead, or null. */
export function personProblem(clientId, p, settings = getOutboundSettings(clientId)) {
  const email = normEmail(p.email);
  if (!email) return 'Apollo has no email for them';
  if (p.email_status !== 'verified') return 'email not verified';
  if (!cut(p.name, 120)) return 'no name';
  if (isGenericEmail(email)) return 'shared inbox, not a person';
  const mail = email.split('@')[1];
  if (FREE_MAIL.test(mail)) return 'personal email address';
  const site = normDomain(p.domain);
  if (site && !sameCompany(mail, site)) return `email is at ${mail}, not the company's own domain`;
  const where = country(p.country);
  if (where && settings.excluded_countries.some((c) => country(c) === where)) return `excluded country (${p.country})`;
  if (where && settings.target_countries.length && !settings.target_countries.some((c) => country(c) === where)) return `outside the target countries (${p.country})`;
  const known = leadDomains(clientId);
  if (known.includes(mail) || known.includes(site)) return 'company already a lead';
  return contactBlock(clientId, email, site || mail);
}

const readyPeople = (clientId) => db.prepare("SELECT * FROM outbound_apollo_people WHERE client_id = ? AND status = 'ready' ORDER BY id LIMIT 50").all(clientId);
const forWorker = (p) => ({ apollo_id: p.apollo_id, company: p.company, domain: p.domain, name: p.name, title: p.title, email: p.email, linkedin_url: p.linkedin_url, city: p.city, country: p.country });
const setStatus = db.prepare('UPDATE outbound_apollo_people SET status = ?, reason = ? WHERE client_id = ? AND apollo_id = ?');

/** The Apollo part of a Find prospects job, or null when the client doesn't use it. */
export function apolloJob(clientId, wanted) {
  const s = getOutboundSettings(clientId);
  if (!usesApollo(s)) return null;
  return {
    titles: s.apollo_titles, keywords: s.apollo_keywords,
    locations: (s.apollo_locations.length ? s.apollo_locations : s.target_countries).map(place),
    want: Math.min(wanted, s.apollo_credit_limit),
    seen_ids: db.prepare("SELECT apollo_id FROM outbound_apollo_people WHERE client_id = ? AND (status != 'not_fit' OR created_at > datetime('now', ?))").all(clientId, `-${NOT_FIT_DAYS} days`).map((r) => r.apollo_id),
    known_companies: db.prepare('SELECT DISTINCT company FROM outbound_leads WHERE client_id = ?').all(clientId).map((r) => r.company),
    known_domains: leadDomains(clientId),
    ready: readyPeople(clientId).map(forWorker),
  };
}

/**
 * { run_id, people, not_fit } from the worker: people it has just paid for, and
 * candidates it turned down before paying. Returns who can be written to.
 */
export function saveApolloPeople({ run_id, people, not_fit } = {}) {
  const run = db.prepare('SELECT id, client_id, card_key, status FROM growth_runs WHERE id = ?').get(run_id);
  if (!run || run.card_key !== 'outbound_prospects') return { success: false, summary: `Prospects run #${run_id} not found` };
  // Stored even if the run was timed out meanwhile: the credits are spent.
  const settings = getOutboundSettings(run.client_id);
  const save = db.prepare(`
    INSERT INTO outbound_apollo_people (client_id, apollo_id, status, reason, company, domain, name, title, email, linkedin_url, city, country, run_id)
    VALUES (@client_id, @apollo_id, @status, @reason, @company, @domain, @name, @title, @email, @linkedin_url, @city, @country, @run_id)
    ON CONFLICT(client_id, apollo_id) DO UPDATE SET status = excluded.status, reason = excluded.reason, company = excluded.company, domain = excluded.domain,
      name = excluded.name, title = excluded.title, email = excluded.email, linkedin_url = excluded.linkedin_url, city = excluded.city,
      country = excluded.country, run_id = excluded.run_id, created_at = datetime('now')
    WHERE outbound_apollo_people.status = 'not_fit'
  `);
  const row = (p, status, reason) => ({
    client_id: run.client_id, apollo_id: cut(p.apollo_id, 60), status, reason: cut(reason, 300), company: cut(p.company, 200),
    domain: normDomain(p.domain), name: cut(p.name, 120), title: cut(p.title, 120), email: normEmail(p.email),
    linkedin_url: cut(p.linkedin_url, 300)?.replace(/^http:/, 'https:') || null, city: cut(p.city, 80), country: cut(p.country, 60), run_id: run.id,
  });
  const skipped = [];
  const ready = [];
  db.transaction(() => {
    for (const p of (Array.isArray(not_fit) ? not_fit : []).slice(0, 100)) if (p?.apollo_id) save.run(row(p, 'not_fit', p.reason));
    for (const p of (Array.isArray(people) ? people : []).slice(0, 50)) {
      if (!p?.apollo_id) continue;
      const problem = personProblem(run.client_id, p, settings);
      const r = row(p, problem ? 'skipped' : 'ready', problem);
      // Already stored (the worker sent it again after a dropped connection): what was decided then stands.
      if (!save.run(r).changes) {
        const was = db.prepare('SELECT status FROM outbound_apollo_people WHERE client_id = ? AND apollo_id = ?').get(run.client_id, r.apollo_id);
        if (was?.status === 'ready') ready.push(forWorker(r));
        continue;
      }
      if (problem) skipped.push({ lead: r.company || r.name || r.apollo_id, reason: problem }); else ready.push(forWorker(r));
    }
  })();
  return { success: true, summary: `${ready.length} usable, ${skipped.length} skipped`, data: { ready, skipped } };
}

/**
 * The drafts a run wrote for people Apollo returned. A draft for anyone else is
 * refused, so a guessed address can't get in. `turned_down` are people the run
 * found to be a poor fit after reading their website.
 */
export function leadsFromApollo(clientId, runId, leads, turned_down) {
  const people = new Map(readyPeople(clientId).map((p) => [p.apollo_id, p]));
  const out = { added: 0, skipped: [] };
  for (const l of (Array.isArray(leads) ? leads : []).slice(0, 50)) {
    const p = people.get(String(l?.apollo_id ?? ''));
    if (!p) { out.skipped.push({ lead: cut(l?.company, 200) || '(no company)', reason: 'not one of the people Apollo returned' }); continue; }
    people.delete(p.apollo_id);
    const r = insertLeads(clientId, [{
      ...l, apollo_id: p.apollo_id, company: p.company || l.company, domain: p.domain || p.email.split('@')[1], contact_name: p.name, contact_title: p.title,
      contact_email: p.email, email_status: 'valid', linkedin_url: p.linkedin_url, country: p.country || l.country, city: p.city,
    }], { runId });
    out.added += r.added;
    out.skipped.push(...r.skipped);
    if (r.added) setStatus.run('used', null, clientId, p.apollo_id);
    // No draft is the run's failure, not the person's: they stay for the next run.
    else if (r.skipped[0]?.reason !== 'no email drafted') setStatus.run('skipped', r.skipped[0]?.reason || null, clientId, p.apollo_id);
  }
  for (const t of (Array.isArray(turned_down) ? turned_down : []).slice(0, 50)) {
    const p = people.get(String(t?.apollo_id ?? ''));
    if (!p) continue;
    people.delete(p.apollo_id);
    setStatus.run('skipped', cut(t.reason, 300) || 'not a fit', clientId, p.apollo_id);
    out.skipped.push({ lead: p.company || p.name, reason: cut(t.reason, 300) || 'not a fit' });
  }
  out.kept = people.size; // paid for, not written to yet
  return out;
}
