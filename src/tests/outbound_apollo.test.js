import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import db from '../../database.js';
import * as ob from '../services/coldOutbound.js';
import * as growth from '../services/growth.js';
import { approveLead, finishFollowUp, startFollowUp, PHONES_PER_RUN } from '../services/outboundFollowUps.js';
import { personProblem } from '../services/outboundApollo.js';
import { importLeads, _setResolver } from '../services/outboundImport.js';
import { saveBrain } from '../services/clientBrain.js';
import { executeEvent } from '../routes/webhooks.js';
import { apolloClient, readPhone } from '../../scripts/lib/apollo.mjs';
import { runJob } from '../../scripts/growth_worker.mjs';

// One transaction, rolled back at the end. Apollo and Claude are fakes: no network, no credits.
let f16s; let us;
const hookFn = async (event, payload) => { const r = executeEvent(event, JSON.parse(JSON.stringify(payload))); return { ...r, message: r.summary }; };
const seq = [{ day: 0, subject: 'awb drafts', body: 'Hi there' }];
const json = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });

/** Apollo with these people: { id, company, title, name, email, status, domain, country }. Records every call. */
function fakeApollo(people, { phones = {} } = {}) {
  const calls = [];
  const fetchFn = async (url, opts) => {
    const u = new URL(url);
    const route = u.pathname.replace('/api/v1', '');
    calls.push({ route, method: opts.method, query: u.searchParams, body: opts.body ? JSON.parse(opts.body) : null, headers: opts.headers });
    if (route === '/mixed_people/api_search') {
      const at = u.searchParams.getAll('q_organization_domains_list[]');
      return json(200, { people: people.filter((p) => !at.length || at.includes(p.domain)).map((p) => ({ id: p.id, first_name: p.name.split(' ')[0], title: p.title, organization: { name: p.company } })) });
    }
    if (route === '/people/bulk_match') {
      const ids = calls.at(-1).body.details.map((d) => d.id);
      return json(200, { credits_consumed: ids.length, matches: ids.map((i) => { const p = people.find((x) => x.id === i); return { id: i, name: p.name, title: p.title, email: p.email, email_status: p.status || 'verified', country: p.country || 'India', organization: { name: p.company, primary_domain: p.domain } }; }) });
    }
    if (route === '/people/match') {
      const has = phones[u.searchParams.get('id')];
      return json(200, { person: {}, request_id_str: has ? `9${u.searchParams.get('id').replace(/\D/g, '')}` : null, phone_enrichment: { status: has ? 'pending' : 'skipped' } });
    }
    if (route === '/webhook_result/1') return json(404, { error_details: { code: 'WEBHOOK_RESULT.NOT_FOUND.REQUEST_ID_UNKNOWN' } });
    if (route.startsWith('/webhook_result/')) {
      const first = calls.filter((c) => c.route === route).length === 1;
      if (first) return json(404, { error_details: { code: 'WEBHOOK_RESULT.NOT_FOUND.RESULT_PENDING', suggestions: [{ retry_after_seconds: 10 }] } });
      return json(200, { webhook_status: 'success', webhook_result: { credits_consumed: 9, people: [{ phone_numbers: [{ sanitized_number: '+911140000000', type_cd: 'work_hq' }, { sanitized_number: '+919800000001', type_cd: 'mobile', status_cd: 'valid_number' }] }] } });
    }
    throw new Error(`unexpected ${route}`);
  };
  return { calls, client: apolloClient({ key: 'test-key', fetchFn, wait: async () => {} }), count: (r) => calls.filter((c) => c.route === r).length };
}

/** Claude: keeps whoever `pick` allows, then drafts for everyone given unless `draft` says otherwise. */
const fakeClaude = ({ pick = () => true, draft } = {}) => async ({ cwd }) => {
  const job = JSON.parse(await fs.readFile(path.join(cwd, 'job.json'), 'utf8'));
  const answer = job.candidates
    ? { keep: job.candidates.filter(pick).map((c) => c.apollo_id), turned_down: job.candidates.filter((c) => !pick(c)).map((c) => ({ apollo_id: c.apollo_id, reason: 'wrong kind of company' })) }
    : (draft ? draft(job) : { leads: job.people.map((p) => ({ apollo_id: p.apollo_id, company: p.company, score: 'hot', sequence: seq })), summary: 'done' });
  await fs.writeFile(path.join(cwd, 'result.json'), JSON.stringify(answer));
  return '';
};
const person = (n, extra = {}) => ({ id: `p${n}`, company: `Cargo ${n}`, title: 'Director', name: `Asha ${n}`, email: `asha@cargo${n}.example`, domain: `cargo${n}.example`, ...extra });

/** Queue a run for the client and do it with these fakes. */
async function run(clientId, card, apollo, claude = fakeClaude()) {
  if (card) expect(growth.queueGrowthRun(clientId, card, 'test')).toMatchObject({ status: 200 });
  const job = growth.claimGrowthRuns('test', 5).find((j) => j.client.id === clientId);
  await runJob(job, { hookFn, claude, apollo: apollo.client, pluginOk: () => true });
  return growth.getGrowthRun(clientId, job.run_id);
}
const leadOf = (clientId, email) => ob.listLeads(clientId).find((l) => l.contact_email === email);

beforeAll(() => {
  db.exec('BEGIN');
  db.prepare("UPDATE crm_clients SET name = 'Someone Else' WHERE name = 'Hyphening Media'").run();
  db.prepare("INSERT OR REPLACE INTO plugin_status (plugin, repo, installed_version) VALUES ('marketing-skills', 'x', '1')").run();
  const add = db.prepare("INSERT INTO crm_clients (name, client_type, website_url, client_group, outbound_enabled) VALUES (?, 'marketing', ?, 'b2b_services', 1)");
  f16s = Number(add.run('Test F16s', 'https://f16s.example').lastInsertRowid);
  us = Number(add.run('Hyphening Media', 'https://hyphening.example').lastInsertRowid);
  for (const c of [f16s, us]) {
    saveBrain(c, { sections: { product_overview: 'x', target_audience: 'x', pains: 'x', proof_points: 'No proof yet' }, claims: [{ claim: 'c', source: 's' }] });
    ob.saveOutboundSettings(c, { sender_name: 'A', sending_domains: `get${c}.example`, offer: 'x', booking_method: 'reply_only', reply_owner_email: 'a@b.example', postal_address: 'x', target_countries: 'India, UAE', data_sources: ['apollo'], named_only: true, apollo_credit_limit: 3 });
  }
});
afterAll(() => { db.exec('ROLLBACK'); _setResolver(null); });

describe('Apollo setup', () => {
  it('asks for titles and keywords before a run, and keeps commas inside a place', () => {
    const card = () => growth.cardsFor(f16s, 'outbound').find((c) => c.key === 'outbound_prospects');
    expect(card().missing.map((m) => m.label)).toEqual(['Apollo search: job titles and keywords']);
    for (const c of [f16s, us]) ob.saveOutboundSettings(c, { apollo_titles: 'Owner, Director', apollo_keywords: 'air freight', apollo_locations: 'Bengaluru, India\nUAE' });
    expect(ob.getOutboundSettings(f16s).apollo_locations).toEqual(['Bengaluru, India', 'UAE']);
    expect(card().ready).toBe(true);
  });
  it('never offers the phone run as a card', () => {
    expect(growth.cardsFor(f16s, 'outbound').some((c) => c.key === 'outbound_phones')).toBe(false);
    expect(growth.queueGrowthRun(f16s, 'outbound_phones').status).toBe(404);
  });
});

describe('a prospects run through Apollo', () => {
  const people = [
    person(1), person(2, { company: 'Pet Shop' }), person(3, { email: 'info@cargo3.example' }), person(4, { email: 'asha@elsewhere.example' }),
    person(5), person(6), person(7),
  ];
  it('picks before paying, stays under the credit limit, and stores only checked people', async () => {
    const a = fakeApollo(people);
    const r = await run(f16s, 'outbound_prospects', a, fakeClaude({ pick: (c) => c.company !== 'Pet Shop' }));
    expect(r).toMatchObject({ status: 'done', error: null });
    const search = a.calls.findLast((c) => c.route === '/mixed_people/api_search').query;
    expect(search.getAll('contact_email_status[]')).toEqual(['verified']);
    expect(search.getAll('organization_locations[]')).toEqual(['Bengaluru, India', 'United Arab Emirates']);
    const paid = a.calls.filter((c) => c.route === '/people/bulk_match');
    expect(paid.flatMap((c) => c.body.details.map((d) => d.id))).toEqual(['p1', 'p3', 'p4']);
    expect(paid[0].query.get('reveal_phone_number')).toBe('false');
    expect(a.count('/people/match')).toBe(0);
    expect(r.result.apollo).toMatchObject({ credits: 3, found: 7, turned_down: 1 });
    expect(r.result.skipped.map((s) => s.reason)).toEqual(['shared inbox, not a person', "email is at elsewhere.example, not the company's own domain"]);
    expect(ob.listLeads(f16s).map((l) => [l.contact_name, l.contact_email, l.email_status])).toEqual([['Asha 1', 'asha@cargo1.example', 'valid']]);
  });

  it('pays for nobody twice, and keeps paid contacts when the drafting fails', async () => {
    const a = fakeApollo(people);
    const r = await run(f16s, 'outbound_prospects', a, fakeClaude({ draft: () => ({ nope: true }) }));
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/3 Apollo credits used; the contacts are kept/);
    expect(a.calls.find((c) => c.route === '/people/bulk_match').body.details.map((d) => d.id)).toEqual(['p5', 'p6', 'p7']);
    const b = fakeApollo(people);
    const r2 = await run(f16s, 'outbound_prospects', b);
    expect(b.calls).toHaveLength(0);
    expect(r2.result.apollo).toMatchObject({ credits: 0, carried: 3 });
    expect(ob.listLeads(f16s)).toHaveLength(4);
  });

  it('leaves out companies that are already leads before paying, whatever name Apollo has for them', async () => {
    const same = person(20, { company: 'CARGO ONE AIR AGENCIES PRIVATE LIMITED', domain: 'cargo1.example', email: 'veena@cargo1.example' });
    const colleague = person(21, { company: same.company, domain: undefined, email: 'raj@cargo1.example' });
    const a = fakeApollo([same, colleague]);
    const r = await run(f16s, 'outbound_prospects', a);
    expect(r).toMatchObject({ status: 'done', error: null });
    const asked = a.calls[0].query;
    expect(asked.getAll('q_organization_domains_list[]')).toContain('cargo1.example');
    expect(asked.getAll('person_titles[]')).toEqual(['Owner', 'Director']);
    expect(a.count('/people/bulk_match')).toBe(0);
    // Should one still get through, the server turns it down before anything is written.
    expect(personProblem(f16s, { ...same, email_status: 'verified', country: 'India' })).toBe('company already a lead');
  });

  it('refuses an address Apollo did not return, whatever the model writes', async () => {
    const a = fakeApollo([person(8), person(9)]);
    const r = await run(f16s, 'outbound_prospects', a, fakeClaude({ draft: () => ({
      leads: [{ apollo_id: 'p8', company: 'X', contact_name: 'Wrong', contact_email: 'guess@cargo8.example', sequence: seq }, { apollo_id: 'made-up', company: 'Invented', contact_email: 'ceo@invented.example', sequence: seq }],
      turned_down: [{ apollo_id: 'p9', reason: 'does sea freight only' }],
    }) }));
    expect(leadOf(f16s, 'asha@cargo8.example').contact_name).toBe('Asha 8');
    expect(leadOf(f16s, 'guess@cargo8.example')).toBeUndefined();
    expect(r.result.skipped.map((s) => s.reason)).toEqual(['not one of the people Apollo returned', 'does sea freight only']);
  });

  it('leaves out other countries and the do-not-contact list', async () => {
    ob.addSuppression(f16s, 'cargo21.example');
    const r = await run(f16s, 'outbound_prospects', fakeApollo([person(20, { country: 'Russia' }), person(21), person(22, { country: 'United Arab Emirates' })]));
    expect(r.result.skipped.map((s) => s.reason)).toEqual(['outside the target countries (Russia)', 'on the do-not-contact list']);
    expect(leadOf(f16s, 'asha@cargo22.example')).toBeTruthy();
  });

  it('stops with the reason when Apollo refuses, without falling back to the web', async () => {
    const client = apolloClient({ key: 'bad', fetchFn: async () => json(401, { error: 'Invalid API key' }), wait: async () => {} });
    const r = await run(f16s, 'outbound_prospects', { client });
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/refused the API key/);
    const none = await run(f16s, 'outbound_prospects', { client: apolloClient({ key: '' }) });
    expect(none.error).toMatch(/not in the \.env/);
  });

  it('stores a batch once when it is sent twice', () => {
    const runId = db.prepare("SELECT max(id) id FROM growth_runs WHERE client_id = ? AND card_key = 'outbound_prospects'").get(f16s).id;
    const p = [{ apollo_id: 'twice', company: 'Twice', name: 'T W', email: 't@twice.example', email_status: 'verified', domain: 'twice.example', country: 'India' }];
    for (let i = 0; i < 2; i++) expect(executeEvent('save_apollo_people', { run_id: runId, people: p }).data.ready).toHaveLength(1);
    db.prepare("DELETE FROM outbound_apollo_people WHERE apollo_id = 'twice'").run();
  });
});

describe('named contacts only', () => {
  it('holds for a run, a sheet and an edit', async () => {
    const r = ob.insertLeads(f16s, [{ company: 'A', contact_email: 'sales@a1.example', contact_name: 'X', sequence: seq }, { company: 'B', contact_email: 'x@b1.example', sequence: seq }]);
    expect(r.added).toBe(0);
    expect(r.skipped.map((s) => s.reason)).toEqual(['shared inbox (sales@a1.example)', "no person's name"]);
    expect(ob.updateLead(f16s, leadOf(f16s, 'asha@cargo1.example').id, { contact_email: 'info@cargo1.example' }).status).toBe(400);
    expect(ob.isGenericEmail('infosys.lead@x.example')).toBe(false);
  });
  it('reads a sheet\'s email status', async () => {
    _setResolver({ mx: async () => [{ exchange: 'mx.example' }], a: async () => ['1.1.1.1'] });
    const csv = 'company,name,email,apollo_status\nGood,Ravi K,ravi@good1.example,verified\nBad,Tom B,tom@bad1.example,Unavailable\nBox,Ann C,info@box1.example,verified\n';
    const r = await importLeads(f16s, { csv, sequence: seq });
    expect(r.added).toBe(1);
    expect(r.skipped.map((s) => s.reason)).toEqual(['email not verified (Unavailable)', 'shared inbox (info@box1.example)']);
    expect(leadOf(f16s, 'ravi@good1.example').email_status).toBe('valid');
  });
});

describe('following up by phone', () => {
  it("puts another client's lead on its To call list and fills the number in", async () => {
    const lead = leadOf(f16s, 'asha@cargo1.example');
    const r = approveLead(f16s, lead.id, 'test', { followUp: true });
    expect(r).toMatchObject({ status: 200, phone_queued: true });
    expect(r.lead).toMatchObject({ status: 'approved', follow_up_status: 'open', phone_status: 'queued' });
    expect(db.prepare('SELECT COUNT(*) n FROM leads WHERE outbound_lead_id = ?').get(lead.id).n).toBe(0);
    const a = fakeApollo([], { phones: { p1: true } });
    const done = await run(f16s, null, a);
    expect(done).toMatchObject({ status: 'done', summary: expect.stringMatching(/1 numbers found.*9 Apollo credits/) });
    const ask = a.calls.find((c) => c.route === '/people/match').query;
    expect([ask.get('id'), ask.get('reveal_phone_number'), ask.get('poll_only')]).toEqual(['p1', 'true', 'true']);
    expect(ob.getLead(f16s, lead.id)).toMatchObject({ phone: '+919800000001', phone_status: 'found' });
    // Asking again with a number on file buys nothing.
    expect(startFollowUp(f16s, lead.id).phone_queued).toBe(false);
    expect(finishFollowUp(f16s, lead.id).lead.follow_up_status).toBe('done');
    expect(finishFollowUp(f16s, lead.id).status).toBe(409);
  });

  it('checks the key can read results before paying, and collects a slow result without paying again', async () => {
    const lead = leadOf(f16s, 'asha@cargo5.example');
    approveLead(f16s, lead.id, 'test', { followUp: true });
    const calls = [];
    const no = apolloClient({ key: 'k', fetchFn: async (u) => { calls.push(String(u)); return json(403, { error: 'no scope' }); }, wait: async () => {} });
    expect((await run(f16s, null, { client: no })).status).toBe('failed');
    expect(calls.some((c) => c.includes('/people/match'))).toBe(false);
    expect(ob.getLead(f16s, lead.id).phone_status).toBe('failed');

    startFollowUp(f16s, lead.id);
    let paid = 0;
    const slow = apolloClient({ key: 'k', wait: async () => {}, fetchFn: async (u) => {
      if (String(u).includes('/people/match')) { paid++; return json(200, { request_id_str: '-77', phone_enrichment: { status: 'pending' } }); }
      return json(404, { error_details: { code: String(u).endsWith('/1') ? 'WEBHOOK_RESULT.NOT_FOUND.REQUEST_ID_UNKNOWN' : 'WEBHOOK_RESULT.NOT_FOUND.RESULT_PENDING' } });
    } });
    await run(f16s, null, { client: slow });
    expect(ob.getLead(f16s, lead.id)).toMatchObject({ phone_status: 'failed', phone_request_id: '-77' });
    startFollowUp(f16s, lead.id);
    const a = fakeApollo([]);
    a.calls.push({ route: '/webhook_result/-77' }); // past its first "pending"
    await run(f16s, null, a);
    expect(paid).toBe(1);
    expect(a.count('/people/match')).toBe(0);
    expect(ob.getLead(f16s, lead.id).phone).toBe('+919800000001');
  });

  it('keeps a lead asked for while another lookup is running, and looks it up next', () => {
    const names = ['w1', 'w2', 'w3', 'w4'];
    ob.insertLeads(f16s, names.map((n) => ({ company: n, contact_name: 'N', contact_email: `n@${n}.example`, sequence: seq })));
    const id = (n) => leadOf(f16s, `n@${n}.example`).id;
    const ask = (n) => expect(approveLead(f16s, id(n), 't', { followUp: true })).toMatchObject({ status: 200, phone_queued: true, lead: { follow_up_status: 'open', phone_status: 'queued' } });
    const claim = () => growth.claimGrowthRuns('test', 5).filter((j) => j.client.id === f16s && j.card_key === 'outbound_phones');
    const live = () => db.prepare("SELECT COUNT(*) n FROM growth_runs WHERE client_id = ? AND card_key = 'outbound_phones' AND status IN ('queued', 'running')").get(f16s).n;

    ask('w1');
    const [first] = claim();
    ask('w2'); // the running lookup already has its leads
    expect(first.phones.map((p) => p.lead_id)).toEqual([id('w1')]);
    expect(claim()).toEqual([]);
    growth.submitGrowthResult({ run_id: first.run_id, result: {}, summary: 'ok' });

    const [second] = claim();
    expect(second.phones.map((p) => p.lead_id)).toEqual([id('w2')]);
    ask('w3');
    growth.failGrowthRun({ run_id: second.run_id, error: 'no answer' });
    expect(ob.getLead(f16s, id('w2')).phone_status).toBe('failed'); // not tried again by itself

    const [third] = claim();
    expect(third.phones.map((p) => p.lead_id)).toEqual([id('w3')]);
    ask('w4');
    db.prepare("UPDATE growth_runs SET started_at = datetime('now', '-2 hours') WHERE id = ?").run(third.run_id); // the Mac went away
    const [fourth] = claim();
    expect(fourth.phones.map((p) => p.lead_id)).toEqual([id('w4')]);
    growth.submitGrowthResult({ run_id: fourth.run_id, result: {}, summary: 'ok' });
    expect(live()).toBe(0); // nobody waiting, so no more runs
  });

  it('limits lookups per batch, before approving', () => {
    const runId = leadOf(f16s, 'asha@cargo6.example').run_id;
    db.prepare("UPDATE outbound_leads SET phone_requested_at = NULL WHERE client_id = ?").run(f16s);
    ob.insertLeads(f16s, Array.from({ length: PHONES_PER_RUN }, (_, i) => ({ company: `L${i}`, contact_name: 'N', contact_email: `n@l${i}.example`, sequence: seq })), { runId });
    for (let i = 0; i < PHONES_PER_RUN; i++) expect(approveLead(f16s, leadOf(f16s, `n@l${i}.example`).id, 't', { followUp: true }).status).toBe(200);
    const next = leadOf(f16s, 'asha@cargo6.example');
    expect(approveLead(f16s, next.id, 't', { followUp: true })).toMatchObject({ status: 409 });
    expect(ob.getLead(f16s, next.id).status).toBe('to_approve');
    expect(approveLead(f16s, next.id, 't').status).toBe(200);
  });

  it("puts Hyphening's lead in Leads without stopping its emails, until it is lost there", async () => {
    await run(us, 'outbound_prospects', fakeApollo([person(31)]));
    const lead = leadOf(us, 'asha@cargo31.example');
    expect(approveLead(us, lead.id, 'test', { followUp: true }).lead.follow_up_status).toBe('in_leads');
    const row = () => db.prepare('SELECT * FROM leads WHERE outbound_lead_id = ?').get(lead.id);
    expect(row()).toMatchObject({ client_name: 'Asha 31', company_name: 'Cargo 31', email: 'asha@cargo31.example', source: 'outbound', status: 'New', phone: null });
    expect(row().follow_up_date).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(ob.sendBlock(us, lead.contact_email, lead.domain)).toBeNull();
    await run(us, null, fakeApollo([], { phones: { p31: true } }));
    expect(row().phone).toBe('+919800000001');
    db.prepare("UPDATE leads SET status = 'Lost' WHERE id = ?").run(row().id);
    expect(ob.sendBlock(us, lead.contact_email, lead.domain)).toEqual({ stop: 'already one of our leads' });
  });

  it('reads the best number, and says when there is none', () => {
    const wrap = (phone_numbers) => ({ webhook_status: 'success', webhook_result: { people: [{ phone_numbers }] } });
    expect(readPhone(wrap([])).status).toBe('none');
    expect(readPhone(wrap([{ sanitized_number: '+1', type_cd: 'mobile', status_cd: 'invalid_number' }, { sanitized_number: '+2', type_cd: 'other', dnc_status_cd: 'dnc' }]))).toMatchObject({ phone: '+2', note: expect.stringMatching(/do-not-call/) });
  });
});
