import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import db from '../../database.js';
import * as ctx from '../services/marketingContext.js';
import * as tasks from '../services/growthTasks.js';
import * as growth from '../services/growth.js';
import * as ob from '../services/coldOutbound.js';
import { saveBrain, missingSections, partlyUnknown, onlyUnknown } from '../services/clientBrain.js';
import { listManualTasks, closeManualTask, assignManualTask, countManualTasks } from '../services/manualTasks.js';
import { listSiteChanges, closeSiteChange, countSiteChanges } from '../services/siteChanges.js';
import { buildPrompt, jobFacts } from '../../scripts/lib/growthPrompts.mjs';
import { runJob } from '../../scripts/growth_worker.mjs';

// One transaction, rolled back at the end: the local database is left as it was.
let id; let other;
const user = { email: 'test@hyphening.example' };
const seq = (body = 'Hi, quick question.') => [{ day: 0, subject: 'awb drafts', body }];
const lead = (n, extra = {}) => ({ company: `Co ${n}`, domain: `${n}.example`, contact_email: `a@${n}.example`, sequence: seq(), ...extra });
const competitor = (domain, status = 'approved') => Number(db.prepare('INSERT INTO client_competitors (client_id, domain, url, status) VALUES (?, ?, ?, ?)').run(id, domain, `https://${domain}`, status).lastInsertRowid);
const comp = (domain) => db.prepare('SELECT * FROM client_competitors WHERE client_id = ? AND domain = ?').get(id, domain);
function finishedRun(card, monitor, result) {
  const run = Number(db.prepare("INSERT INTO growth_runs (client_id, card_key, monitor, status, started_at) VALUES (?, ?, ?, 'running', datetime('now'))").run(id, card, monitor).lastInsertRowid);
  return { run, out: growth.submitGrowthResult({ run_id: run, result }) };
}

beforeAll(() => {
  db.exec('BEGIN');
  const add = db.prepare(`INSERT INTO crm_clients (name, client_type, website_url, client_group, outbound_enabled, blog_writer_brief, brand_taboo_phrases, brand_niche_keywords)
    VALUES (?, 'marketing', ?, 'b2b_saas', 1, ?, ?, ?)`);
  id = Number(add.run('Sync Freight', 'https://www.syncfreight.example', 'NEVER WRITE that we book space.', '["instant booking","Cargo-XML"]', '["awb software"]').lastInsertRowid);
  other = Number(add.run('Other Co', 'https://other.example', null, '[]', null).lastInsertRowid);
  db.prepare("INSERT OR REPLACE INTO plugin_status (plugin, repo, installed_version) VALUES ('marketing-skills', 'x', '1')").run();
  competitor('rival.example');
  competitor('directory.example', 'rejected');
  db.prepare("INSERT INTO seo_audits (client_id, audit_type, url, summary, report_json) VALUES (?, 'competitor_pages', 'https://syncfreight.example', 'Old summary', '{}')").run(id);
  db.prepare("INSERT INTO seo_audits (client_id, audit_type, url, summary, report_json) VALUES (?, 'competitor_pages', 'https://syncfreight.example', 'New summary', ?)")
    .run(id, JSON.stringify({ feature_matrix: { rows: [{ vendor: 'Rival', e_awb: 'Add-on', ai_docs: 'Not stated', sources: ['https://rival.example/eawb'] }] } }));
  db.prepare("INSERT INTO seo_keywords (client_id, keyword, source, search_volume, intent, score) VALUES (?, 'freight software', 'ideas', 390, 'commercial', 9)").run(id);
});
afterAll(() => db.exec('ROLLBACK'));

describe('what a run reads from the other pages', () => {
  it('has competitors, the newest comparison, keywords and the writer brief, for that client only', () => {
    const { markdown, sources } = ctx.contextFor(id);
    expect(markdown).toMatch(/- rival\.example/);
    expect(markdown).not.toMatch(/directory\.example/);
    expect(markdown).toMatch(/New summary/);
    expect(markdown).not.toMatch(/Old summary/);
    expect(markdown).toMatch(/- Rival: e awb: Add-on \(https:\/\/rival\.example\/eawb\)/);
    expect(markdown).not.toMatch(/ai docs/);
    expect(markdown).toMatch(/freight software, commercial, 390 searches/);
    expect(markdown).toMatch(/awb software/);
    expect(markdown).toMatch(/NEVER WRITE that we book space/);
    expect(Object.fromEntries(sources.map((s) => [s.key, s.count]))).toMatchObject({ competitors: 1, comparison: 1, audits: 1, keywords: 2, brief: 1, posts: 0 });
    expect(ctx.contextFor(other).markdown).not.toMatch(/rival|Rival/);
  });

  it('reaches the worker as its own file, not in job.json', async () => {
    const q = growth.queueGrowthRun(id, 'brain_build', 'test');
    expect(q.status).toBe(200);
    const job = growth.claimGrowthRuns('test', 5).find((j) => j.run_id === q.run.id);
    expect(job.research_markdown).toMatch(/rival\.example/);
    expect(jobFacts(job).research_markdown).toBeUndefined();
    expect(buildPrompt(job)).toMatch(/research\.md/);
    expect(buildPrompt(job)).toMatch(/competitor_suggestions/);
    growth.failGrowthRun({ run_id: q.run.id, error: 'test over' });
  });

  it('keeps competitors out of the prospects a run may bring', () => {
    ob.saveOutboundSettings(id, { sender_name: 'A', sending_domains: 'getsync.example', offer: 'x', booking_method: 'own_tool', reply_owner_email: 'a@b.example', postal_address: 'x', target_countries: 'India' });
    saveBrain(id, { sections: { product_overview: 'x', target_audience: 'x', pains: 'x', proof_points: 'No proof yet' }, claims: [{ claim: 'c', source: 's' }] });
    const q = growth.queueGrowthRun(id, 'outbound_prospects', 'test');
    expect(q.status).toBe(200);
    const job = growth.claimGrowthRuns('test', 5).find((j) => j.run_id === q.run.id);
    expect(job.suppression).toContain('rival.example');
    growth.failGrowthRun({ run_id: q.run.id, error: 'test over' });
  });
});

describe('"unknown" is not an answer', () => {
  it('counts as missing until a person fills it', () => {
    const unknown = 'Metrics: Unknown: ask the client.\nCustomers: Unknown: ask the client.';
    expect(onlyUnknown(unknown)).toBe(true);
    expect(onlyUnknown('No proof yet')).toBe(false);
    saveBrain(id, { sections: { proof_points: unknown, pains: 'Teams retype the same shipment data into three different systems.\nCost: Unknown: ask the client.' } });
    const card = growth.cardsFor(id, 'outbound').find((c) => c.key === 'outbound_prospects');
    expect(card.missing.map((m) => m.label)).toEqual(['Brain: Proof (only says it is unknown; if there is none, write "No proof yet")']);
    expect(card.still_unknown).toEqual(['Problems it solves']);
    const brain = saveBrain(id, { sections: { proof_points: 'No proof yet' } }).brain;
    expect(missingSections(brain, ['proof_points', 'pains'])).toEqual([]);
    expect(partlyUnknown(brain)).toEqual(['Problems it solves']);
  });
});

describe('picking from a proposal', () => {
  it('applies only the ticked sections and claims', () => {
    const { run } = finishedRun('brain_build', 'brain', {
      sections: { objections: 'Too new', goals: 'Book a demo' },
      claims: [{ claim: 'One', source: 'https://a.example' }, { claim: 'Two', source: 'https://a.example' }],
    });
    expect(growth.applyGrowthRun(id, run, { keys: [], claims: [] }).status).toBe(409);
    const r = growth.applyGrowthRun(id, run, { keys: ['goals'], claims: ['Two'] }, 'test');
    expect(r.applied).toEqual({ sections: ['goals'], claims: 1, learnings: 0 });
    expect(r.brain.sections.objections).toBeUndefined();
    expect(r.brain.claims.map((c) => c.claim)).toEqual(['c', 'Two']);
  });
});

describe('competitor suggestions', () => {
  const s = (url, extra = {}) => ({ name: 'Better', url, reason: 'Sells to the same forwarders', source_url: 'https://news.example/a', ...extra });
  it('waits for a person, and skips our own site, decided ones and ones with no source', () => {
    finishedRun('competitor_research', 'brain', { competitors_section: 'x', competitor_suggestions: [
      s('https://www.better.example/about', { replaces: 'rival.example' }), s('syncfreight.example'), s('directory.example'), s('rival.example'),
      s('nosource.example', { source_url: '' }), s('extra.example', { replaces: 'notours.example' }),
    ] });
    const list = ctx.listCompetitorSuggestions(id);
    expect(list.map((c) => [c.domain, c.suggested_replaces]).sort()).toEqual([['better.example', 'rival.example'], ['extra.example', null]]);
    expect(comp('directory.example').status).toBe('rejected');
    expect(ctx.contextFor(id).markdown).not.toMatch(/better\.example/);
  });

  it('replace swaps the old one out but still never emails it; reject sticks', () => {
    const better = comp('better.example');
    expect(ctx.decideCompetitor(id, better.id, 'replace', { replaces: 'nobody.example' }).status).toBe(400);
    expect(ctx.decideCompetitor(other, better.id, 'add').status).toBe(404);
    expect(ctx.decideCompetitor(id, better.id, 'replace', { replaces: 'rival.example' })).toMatchObject({ status: 200, replaced: 'rival.example' });
    expect(comp('better.example').status).toBe('approved');
    expect(comp('rival.example')).toMatchObject({ status: 'rejected', replaced_by: 'better.example' });
    expect(ctx.competitorDomains(id)).toEqual(expect.arrayContaining(['better.example', 'rival.example']));
    expect(ctx.decideCompetitor(id, comp('extra.example').id, 'reject').status).toBe(200);
    expect(ctx.suggestCompetitors(id, [s('extra.example')])).toBe(0);
    expect(ctx.competitorDomains(id)).not.toContain('extra.example');
    expect(ctx.decideCompetitor(id, better.id, 'add').status).toBe(409);
  });
});

describe('who may be emailed, and what it may say', () => {
  it('drops competitors and sites the link outreach is writing to', () => {
    const put = db.prepare("INSERT INTO outreach_prospects (client_id, kind, status, site_domain, page_url) VALUES (?, 'mention', ?, ?, ?)");
    put.run(id, 'sent', 'www.linksite.example', 'https://linksite.example/a');
    put.run(id, 'lost', 'oldlink.example', 'https://oldlink.example/a');
    const r = ob.insertLeads(id, [lead('rival'), lead('linksite'), lead('oldlink'), lead('sub', { domain: 'sales.better.example' })]);
    expect(r.added).toBe(1);
    expect(r.skipped.map((x) => x.reason)).toEqual(['a competitor', 'already being contacted for a link', 'a competitor']);
  });

  it('blocks approving a banned phrase until it is reworded', () => {
    ob.insertLeads(id, [lead('banned', { sequence: seq('We send cargo XML messages.') })]);
    const l = ob.listLeads(id).find((x) => x.company === 'Co banned');
    expect(l.phrase_hits).toEqual(['Cargo-XML']);
    expect(ob.decideLead(id, l.id, 'approve')).toMatchObject({ status: 409, error: expect.stringContaining('Cargo-XML') });
    expect(ob.updateLead(id, l.id, { sequence: seq('We send it straight to the airlines.') }).status).toBe(200);
    expect(ob.decideLead(id, l.id, 'approve').status).toBe(200);
    expect(ob.updateLead(id, l.id, { sequence: seq('Instant booking!') }).status).toBe(409);
  });

  it('checks again at approval, when a competitor was added since', () => {
    ob.insertLeads(id, [lead('later')]);
    competitor('later.example');
    const l = ob.listLeads(id).find((x) => x.company === 'Co later');
    expect(ob.decideLead(id, l.id, 'approve').error).toMatch(/a competitor/);
  });

  it('checks again before sending: a confirmed competitor stops, a suggested one waits', () => {
    ob.insertLeads(id, [lead('midway')]);
    const l = ob.listLeads(id).find((x) => x.company === 'Co midway');
    expect(ob.decideLead(id, l.id, 'approve').status).toBe(200);
    const inCsv = () => ob.exportApprovedCsv(id).csv.includes('a@midway.example');
    expect(inCsv()).toBe(true);
    ctx.suggestCompetitors(id, [{ name: 'Midway', url: 'midway.example', reason: 'r', source_url: 'https://x.example' }]);
    expect(ob.sendBlock(id, 'a@midway.example')).toEqual({ hold: 'suggested as a competitor' });
    expect(inCsv()).toBe(false);
    ctx.decideCompetitor(id, comp('midway.example').id, 'reject');
    expect(inCsv()).toBe(true);
    ctx.decideCompetitor(id, competitor('newrival.example', 'discovered'), 'add');
    expect(ob.sendBlock(id, 'a@newrival.example')).toEqual({ stop: 'a competitor' });
  });
});

describe('one recommendation, every page', () => {
  const recs = (r) => [
    { title: 'Approve the claims', kind: 'ask_client', priority: 'high', detail: 'Send the list' },
    { title: 'Interview five customers', kind: 'by_hand' },
    { title: 'Add a plans page', kind: 'site_change', detail: 'List what each plan includes', page_url: 'https://syncfreight.example/plans' },
    ...(r || []),
  ];
  const find = (title) => tasks.listRecommendations(id, { status: null }).find((r) => r.title === title);

  it('shows in Manual tasks or Site changes by kind', () => {
    finishedRun('outbound_retro', 'outbound', { health: 'ok', recommendations: recs([{ title: 'Odd', kind: 'nonsense' }]) });
    const areas = Object.fromEntries(listManualTasks(id).areas.map((a) => [a.key, a.tasks.map((t) => t.issue)]));
    expect(areas.client).toEqual(['Approve the claims']);
    expect(areas.outbound.sort()).toEqual(['Interview five customers', 'Odd']);
    expect(countManualTasks(id)).toEqual({ total: 3, high: 1 });
    const byHand = listSiteChanges(id).buckets.find((b) => b.key === 'by_hand').items;
    expect(byHand.map((i) => [i.issue, i.steps, i.page_url])).toEqual([['Add a plans page', 'List what each plan includes', 'https://syncfreight.example/plans']]);
    expect(listManualTasks(id).areas.find((a) => a.key === 'client').tasks[0].steps).toBe('Send the list');
    expect(countSiteChanges(id).by_hand).toBe(1);
  });

  it('done in Manual tasks is done in Outbound, and can be reopened', () => {
    const r = find('Approve the claims');
    expect(assignManualTask(`growth-${r.id}`, null).status).toBe(200);
    expect(closeManualTask(`growth-${r.id}`, 'skip', { user }).status).toBe(400);
    expect(closeManualTask(`growth-${r.id}`, 'done', { user }).status).toBe(200);
    expect(find('Approve the claims')).toMatchObject({ status: 'done', closed_by: user.email });
    expect(tasks.listRecommendations(id, { status: 'closed' }).map((x) => x.title)).toEqual(['Approve the claims']);
    expect(closeManualTask(`growth-${r.id}`, 'done', { user }).status).toBe(409);
    expect(tasks.reopenGrowthTask(r.id, { clientId: other }).status).toBe(404);
    expect(tasks.reopenGrowthTask(r.id, { clientId: id }).status).toBe(200);
    expect(find('Approve the claims')).toMatchObject({ status: 'open', closed_by: null });
  });

  it('closes from Site changes, one or the whole bucket', () => {
    const r = find('Add a plans page');
    expect(closeSiteChange(`growth-${r.id}`, 'skip', { note: 'No prices yet', user }).status).toBe(200);
    tasks.reopenGrowthTask(r.id);
    expect(closeSiteChange(`by_hand-${id}`, 'done', { user })).toEqual({ status: 200, closed: 1 });
    expect(find('Add a plans page').status).toBe('done');
  });

  it('is not suggested again once turned down; a done one can come back', () => {
    tasks.closeGrowthTask(find('Interview five customers').id, 'skip', { note: 'Client said no', user });
    const { out } = finishedRun('outbound_retro', 'outbound', { health: 'ok', recommendations: recs() });
    expect(out.summary).toMatch(/1 recommendation/); // only the done one; the others are open or turned down
    expect(ctx.contextFor(id).markdown).toMatch(/- Interview five customers: not doing \(Client said no\)/);
  });

  it('moves between lists, but a reply draft stays a reply', () => {
    const r = find('Odd');
    expect(tasks.setGrowthTaskKind(r.id, 'site_change', { clientId: id }).status).toBe(200);
    expect(listSiteChanges(id).buckets.find((b) => b.key === 'by_hand').items.map((i) => i.issue)).toContain('Odd');
    finishedRun('outbound_replies', 'outbound', { drafts: [{ company: 'Co 1', category: 'positive', suggested_reply: 'Hi' }] });
    const reply = tasks.listRecommendations(id).find((x) => x.kind === 'reply');
    expect(tasks.setGrowthTaskKind(reply.id, 'by_hand').status).toBe(400);
    expect(listManualTasks(id).areas.flatMap((a) => a.tasks).some((t) => t.issue.startsWith('Reply to'))).toBe(false);
  });
});

describe('the worker', () => {
  it('writes the research next to the Brain', async () => {
    let seen = null;
    const sent = [];
    const job = { run_id: 1, card_key: 'brain_build', skills: ['product-marketing'], client: { name: 'X', website_url: 'https://x.example' }, brain_markdown: 'B', research_markdown: 'R' };
    await runJob(job, {
      hookFn: async (e, p) => { sent.push([e, p]); return {}; },
      claude: async ({ cwd }) => {
        const f = path.join(cwd, '.agents/research.md');
        seen = existsSync(f) ? readFileSync(f, 'utf8') : null;
        return '{"sections": {"goals": "x"}}';
      },
    });
    if (sent.some(([e, p]) => e === 'fail_growth_run' && /not installed/.test(p.error))) return; // no plugin on this machine
    expect(seen).toBe('R');
  });
});
