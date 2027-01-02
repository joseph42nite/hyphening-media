import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import db from '../../database.js';
import { checkClient, runGoogleChecks, setTaskCheck, reopenChecked, googleChecksFor, covers, CHECKED_BY } from '../services/googleChecks.js';
import { pickProperty } from '../services/googleAccess.js';
import { listManualTasks, closeManualTask, assignManualTask, countManualTasks, assignees } from '../services/manualTasks.js';
import { submitSeoTriage, claimSeoFixBatches } from '../services/seoNight.js';
import { setMode } from '../services/automationMode.js';
import { triagePrompt } from '../../scripts/seo_fix_worker.mjs';

beforeAll(() => db.exec('BEGIN'));
afterAll(() => db.exec('ROLLBACK'));

const SITE = 'https://www.shop.test/';
const ago = (n) => new Date(Date.now() - n * 86400000);
const sql = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
const user = { email: 'admin@example.test' };

function makeClient({ property = 'sc-domain:shop.test', ga4 = '111', site = SITE } = {}) {
  return db.prepare("INSERT INTO crm_clients (name, client_type, is_active, seo_enabled, website_url, gsc_property, ga4_property_id) VALUES (?, 'marketing', 1, 1, ?, ?, ?)")
    .run(`Google client ${Math.random()}`, site, property, ga4).lastInsertRowid;
}
function task(clientId, { issue = 'No access', action = 'Grant access', check, whole = true, pages, created = ago(10) } = {}) {
  const audit = db.prepare("INSERT INTO seo_audits (client_id, audit_type, url) VALUES (?, 'google', ?)").run(clientId, SITE).lastInsertRowid;
  const id = db.prepare(`
    INSERT INTO seo_recommendations (audit_id, client_id, priority, metric, issue, action_required, status, fix_triage, manual_area, created_at)
    VALUES (?, ?, 'High', 'm', ?, ?, 'open', 'not_code', 'google', ?)
  `).run(audit, clientId, issue, action, sql(created)).lastInsertRowid;
  if (check) setTaskCheck(id, { check, covers_all: whole, pages });
  return id;
}
function post(clientId, url, when = ago(5)) {
  db.prepare("INSERT INTO blog_agent_runs (client_id, status, published_url, published_at) VALUES (?, 'published', ?, ?)").run(clientId, url, sql(when));
}
function fix(clientId, pageUrl, { status = 'live', commit = 'abc' } = {}) {
  const batch = db.prepare("INSERT INTO seo_fix_batches (client_id, night, status, deploy_finished_at) VALUES (?, '2026-12-01', ?, ?)").run(clientId, status, sql(ago(5))).lastInsertRowid;
  const id = task(clientId);
  db.prepare("UPDATE seo_recommendations SET status = 'completed', fix_triage = 'safe', fix_commit = ?, fix_batch_id = ?, page_url = ? WHERE id = ?").run(commit, batch, pageUrl, id);
}
const PASS = (when = ago(1)) => ({ verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: when.toISOString(), link: 'https://search.google.com/x' });
const visits = (days) => days.map((n) => ({ date: sql(ago(n)).slice(0, 10), host: 'www.shop.test', sessions: 4 }));
function sources({ sites = ['sc-domain:shop.test'], daily = visits([1, 2, 3]), inspect = () => PASS() } = {}) {
  const asked = [];
  return {
    asked,
    listSites: async () => { if (sites instanceof Error) throw sites; return sites.map((siteUrl) => ({ siteUrl, permissionLevel: 'siteFullUser' })); },
    getDailySessions: async () => { if (daily instanceof Error) throw daily; return daily; },
    inspectUrl: async (_p, url) => { asked.push(url); const r = inspect(url); if (r instanceof Error) throw r; return r; },
  };
}
const rec = (id) => db.prepare('SELECT * FROM seo_recommendations WHERE id = ?').get(id);
const page = (clientId, url) => db.prepare('SELECT * FROM google_pages WHERE client_id = ? AND url = ?').get(clientId, url);
const followUp = (clientId) => listManualTasks(clientId).areas.flatMap((a) => a.tasks).find((t) => t.key === `google-${clientId}`);

describe('the right Search Console property', () => {
  it('knows www and non-www addresses are different properties', () => {
    expect(covers('https://shop.test/', SITE)).toBe(false);
    expect(covers(SITE, `${SITE}a`)).toBe(true);
    expect(covers('sc-domain:shop.test', SITE)).toBe(true);
    expect(covers('sc-domain:shop.test', 'https://notshop.test/')).toBe(false);
  });
  it('picks the exact address when both are there', () => {
    const sites = [{ siteUrl: 'https://shop.test/' }, { siteUrl: SITE }];
    expect(pickProperty(sites, SITE)).toBe(SITE);
    expect(pickProperty(sites, 'https://shop.test')).toBe('https://shop.test/');
    expect(pickProperty([sites[0]], SITE)).toBe('https://shop.test/');
  });
});

describe('open tasks', () => {
  it('closes a finished access task, shows why, and a reopened one stays open', async () => {
    const id = makeClient();
    const t = task(id, { check: 'gsc_access' });
    expect(await checkClient(id, { sources: sources() })).toMatchObject({ tasks_checked: 1, tasks_closed: 1 });
    expect(rec(t)).toMatchObject({ status: 'completed', manual_by: CHECKED_BY });
    expect(googleChecksFor(id).closed[0]).toMatchObject({ id: t, note: 'Connected: sc-domain:shop.test' });
    expect(reopenChecked(makeClient(), t).status).toBe(404);
    expect(reopenChecked(id, t).status).toBe(200);
    await checkClient(id, { sources: sources() });
    expect(rec(t).status).toBe('open');
  });
  it('leaves a partly covered task open with a note', async () => {
    const id = makeClient();
    const t = task(id, { check: 'ga4_visits', whole: false });
    await checkClient(id, { sources: sources() });
    expect(rec(t).status).toBe('open');
    expect(listManualTasks(id).areas[0].tasks[0].checked.note).toMatch(/receiving visits/);
  });
  it('never closes security, spam or review work', async () => {
    const id = makeClient();
    const ids = ['Injected gambling spam', 'The site was hacked', 'Check Manual Actions', 'Ask for reviews'].map((issue) => task(id, { issue, check: 'gsc_access' }));
    await checkClient(id, { sources: sources() });
    for (const t of ids) expect(rec(t).status).toBe('open');
  });
  it('closes nothing when Google is down', async () => {
    const id = makeClient();
    const ids = ['gsc_access', 'ga4_access', 'ga4_visits'].map((check) => task(id, { check }));
    ids.push(task(id, { check: 'pages_indexed', pages: [`${SITE}a`] }));
    await checkClient(id, { sources: sources({ sites: new Error('503'), daily: new Error('503'), inspect: () => new Error('503') }) });
    for (const t of ids) expect(rec(t)).toMatchObject({ status: 'open', google_check_note: expect.stringMatching(/could not/i) });
  });
  it('flags a property for the other address, and keeps its access task open', async () => {
    const id = makeClient({ property: 'https://shop.test/' });
    const t = task(id, { check: 'gsc_access' });
    await checkClient(id, { sources: sources({ sites: ['https://shop.test/'] }) });
    expect(rec(t).status).toBe('open');
    expect(googleChecksFor(id).status).toMatchObject({ gsc: 'wrong_address' });
  });
  it('a stray visit, or visits to another host, is not GA4 working', async () => {
    const id = makeClient();
    const t = task(id, { check: 'ga4_visits' });
    await checkClient(id, { sources: sources({ daily: visits([2]) }) });
    expect(rec(t).status).toBe('open');
    await checkClient(id, { sources: sources({ daily: visits([1, 2, 3]).map((r) => ({ ...r, host: 'ops.shop.test' })) }) });
    expect(rec(t).status).toBe('open');
  });
  it('closes an indexing task only when every page was visited since', async () => {
    const id = makeClient();
    const t = task(id, { check: 'pages_indexed', pages: [`${SITE}a`, `${SITE}b`] });
    await checkClient(id, { sources: sources({ inspect: (u) => (u.endsWith('b') ? PASS(ago(20)) : PASS()) }) });
    expect(rec(t)).toMatchObject({ status: 'open', google_check_note: expect.stringMatching(/^1 of 2/) });
    await checkClient(id, { sources: sources() });
    expect(rec(t).status).toBe('completed');
  });
});

describe('pages changed by a deploy', () => {
  it('asks about the ones Google missed, in one task, and finishes when they are indexed', async () => {
    const id = makeClient();
    fix(id, `${SITE}fixed`); post(id, `${SITE}blog/new`); post(id, `${SITE}blog/seen`);
    const missed = (u) => (u.endsWith('seen') ? PASS() : u.endsWith('new') ? { verdict: 'NEUTRAL', coverageState: 'URL is unknown to Google' } : PASS(ago(9)));
    expect(await checkClient(id, { sources: sources({ inspect: missed }) })).toMatchObject({ pages_checked: 3, pages_indexed: 1, pages_to_ask: 2 });
    expect(followUp(id).issue).toBe('Ask Google to index 2 pages');
    expect(followUp(id).area).toBe('google');
    expect(countManualTasks(id).total).toBe(1);

    expect(assignManualTask(`google-${id}`, assignees()[0]).status).toBe(200);
    expect(followUp(id).assigned_to).toBe(assignees()[0]);
    expect(closeManualTask(`google-${id}`, 'skip', { user }).status).toBe(400);
    expect(closeManualTask(`google-${id}`, 'done', { user }).status).toBe(200);
    expect(closeManualTask(`google-${id}`, 'done', { user }).status).toBe(409);
    await checkClient(id, { sources: sources({ inspect: missed }) });
    expect(followUp(id)).toBeUndefined();
    expect(googleChecksFor(id).asked).toBe(2);
    await checkClient(id, { sources: sources({ inspect: missed }), now: new Date(Date.now() + 15 * 86400000) });
    expect(followUp(id).pages).toHaveLength(2);
    await checkClient(id, { sources: sources() });
    expect(followUp(id)).toBeUndefined();
    expect(page(id, `${SITE}fixed`).status).toBe('done');
  });
  it('leaves out recent changes, the home page, fixes not live, and other sites', async () => {
    const id = makeClient();
    post(id, `${SITE}blog/today`, ago(1)); post(id, 'https://elsewhere.test/a');
    fix(id, SITE); fix(id, `${SITE}rolled-back`, { status: 'rolled_back' }); fix(id, `${SITE}no-commit`, { commit: null });
    const s = sources();
    await checkClient(id, { sources: s });
    expect(s.asked).toEqual([]);
    expect(page(id, `${SITE}blog/today`).status).toBe('waiting');
  });
  it('keeps a page waiting when Google errors or gives no clear answer, and stops after a refusal', async () => {
    const id = makeClient();
    for (const n of [1, 2, 3, 4, 5, 6, 7]) post(id, `${SITE}blog/${n}`);
    const s = sources({ inspect: () => new Error('Search Console 429: quota') });
    await checkClient(id, { sources: s });
    expect(s.asked).toHaveLength(5);
    await checkClient(id, { sources: sources({ inspect: () => ({}) }) });
    expect(followUp(id)).toBeUndefined();
  });
  it('a dropped page comes back only after a newer change', async () => {
    const id = makeClient();
    const missed = sources({ inspect: () => PASS(ago(20)) });
    post(id, `${SITE}blog/x`, ago(8));
    await checkClient(id, { sources: missed });
    closeManualTask(`google-${id}`, 'skip', { note: 'old post', user });
    await checkClient(id, { sources: missed });
    expect(followUp(id)).toBeUndefined();
    post(id, `${SITE}blog/x`, ago(4));
    await checkClient(id, { sources: missed });
    expect(followUp(id).pages).toHaveLength(1);
  });
});

describe('the night sort and the switch', () => {
  it('saves the check for new and already sorted tasks, and refuses bad ones', () => {
    const id = makeClient();
    const batch = db.prepare("INSERT INTO seo_fix_batches (client_id, night, status) VALUES (?, '2026-12-02', 'running')").run(id).lastInsertRowid;
    const [fresh, old, none, wrong] = [task(id), task(id), task(id), task(id)];
    db.prepare('UPDATE seo_recommendations SET fix_triage = NULL, manual_area = NULL WHERE id = ?').run(fresh);
    submitSeoTriage({ batch_id: batch, results: [
      { id: fresh, triage: 'not_code', area: 'google', group: 'x', check: 'ga4_access', covers_all: true, reason: 'r' },
      { id: old, triage: 'label', check: 'pages_indexed', pages: [`${SITE}a`, 'https://elsewhere.test/'], covers_all: true },
      { id: none, triage: 'label', check: null },
      { id: wrong, triage: 'label', check: 'delete_everything', covers_all: true },
    ] });
    expect(rec(fresh)).toMatchObject({ google_check: 'ga4_access', google_check_whole: 1, manual_area: 'google' });
    expect(rec(old)).toMatchObject({ google_check: 'pages_indexed', google_check_whole: 0, google_check_pages: JSON.stringify([`${SITE}a`]), status: 'open' });
    expect(rec(none).google_check).toBe('none');
    expect(rec(wrong).google_check).toBe('none');
  });
  it('hands the worker the tasks still to label', () => {
    const id = makeClient();
    const t = task(id, { issue: 'Label me' });
    db.prepare("INSERT INTO seo_fix_batches (client_id, night, status) VALUES (?, '2026-12-03', 'queued')").run(id);
    const job = claimSeoFixBatches('test').find((b) => b.client.id === id);
    expect(job.to_label.map((x) => x.id)).toEqual([t]);
    expect(triagePrompt(job, { seo_fixes: { paths: ['a'] } })).toMatch(/Label me/);
  });
  it('does nothing at night while the switch is off', async () => {
    setMode('google_checks', 'manual');
    const s = sources();
    s.listSites = () => { throw new Error('should not run'); };
    expect((await runGoogleChecks({ sources: s })).skipped).toMatch(/off/);
  });
});
