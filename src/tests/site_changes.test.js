import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import db from '../../database.js';
import * as site from '../services/siteChanges.js';
import { outstandingCount } from '../services/tabNotifications.js';
import nightRouter from '../routes/seoNight.js';
import { ruleProblems } from '../../scripts/lib/fixReview.mjs';

// One transaction rolled back at the end, so the local database is left as it was.
beforeAll(() => db.exec('BEGIN'));
afterAll(() => db.exec('ROLLBACK'));

const makeClient = () => db.prepare(`
  INSERT INTO crm_clients (name, client_type, is_active, seo_enabled, ads_enabled, website_url)
  VALUES (?, 'marketing', 1, 1, 1, 'https://example.test/')
`).run(`Site client ${Math.random()}`).lastInsertRowid;
const seoAudit = (clientId, type = 'schema') => db.prepare(
  "INSERT INTO seo_audits (client_id, audit_type, url) VALUES (?, ?, 'https://example.test/')",
).run(clientId, type).lastInsertRowid;
const adsAudit = (clientId) => db.prepare("INSERT INTO ads_audits (client_id, agent_type) VALUES (?, 'google')").run(clientId).lastInsertRowid;

function seoRec(clientId, auditId, { status = 'fix_failed', error = null, priority = 'High' } = {}) {
  return db.prepare(`
    INSERT INTO seo_recommendations (audit_id, client_id, priority, metric, issue, action_required, status, fix_triage, fix_error)
    VALUES (?, ?, ?, 'm', 'issue', 'steps', ?, 'safe', ?)
  `).run(auditId, clientId, priority, status, error).lastInsertRowid;
}
function adsRec(clientId, auditId, error) {
  return db.prepare(`
    INSERT INTO ads_recommendations (audit_id, client_id, priority, metric, issue, action_required, status, fix_error)
    VALUES (?, ?, 'Medium', 'CPL', 'issue', 'steps', 'fix_failed', ?)
  `).run(auditId, clientId, error).lastInsertRowid;
}
const keysIn = (list, bucket) => list.buckets.find(b => b.key === bucket).items.map(i => i.key);
const seoRow = (id) => db.prepare('SELECT status, fix_approved, manual_note FROM seo_recommendations WHERE id = ?').get(id);

describe('router', () => {
  it('has the site-change routes behind authentication', () => {
    const paths = nightRouter.stack.filter(l => l.route).map(l => l.route.path);
    expect(paths).toEqual(expect.arrayContaining(['/site-changes', '/site-changes/by-hand', '/site-changes/retry-all', '/site-changes/:key/done', '/site-changes/:key/skip']));
    expect(paths.indexOf('/site-changes/retry-all')).toBeLessThan(paths.indexOf('/site-changes/:key/done'));
    expect(nightRouter.stack.map(l => l.name)).toContain('authenticate');
  });
});

describe('which bucket', () => {
  it('splits failed fixes by why they failed', () => {
    expect(site.failedBucket('Held by the night review: risky')).toBe('by_hand');
    expect(site.failedBucket('"npm --prefix frontend run build" failed: vite error')).toBe('retry');
    expect(site.failedBucket('Deploy rolled back: health check')).toBe('retry');
    expect(site.failedBucket('Edited files it may not touch: .htaccess')).toBe('by_hand');
    expect(site.failedBucket('No change made: the footer is in src/components, outside the editable paths')).toBe('by_hand');
    expect(site.failedBucket('No change made: needs the confirmed clinic hours')).toBe('by_hand');
    expect(site.failedBucket(null)).toBe('by_hand');
  });

  // The five holds from Dr. Divya's night run of 17/12/2026, word for word.
  it('retries what a review rule caught, and gives the reviewer\'s own holds to a person', () => {
    const held = (why) => site.failedBucket(`Held by the night review: ${why}`);
    expect(held('adds "best": a claim the night fixes may not make (healthcare client)')).toBe('retry');
    expect(held('hair-loss.html: the title is 81 characters (keep it to 65): "Hair Loss Treatment in Whitefield, Bangalore |Dr. Divya\'s Skin and Hair Solutions"; tattoo-removal.html: the title is 82 characters (keep it to 65): "Laser Tattoo Removal in Whitefield, Bangalore |Dr. Divya\'s Skin and Hair Solutions"')).toBe('retry');
    expect(held('the-truth-about-acne.html: the meta description is 163 characters (keep it to 160)')).toBe('retry');
    expect(held('It adds new medical advice, a list of childhood conditions treated, and the doctor\'s qualifications and pediatric experience to the page, so someone should confirm these are accurate before it goes live.')).toBe('by_hand');
    expect(held('The new tattoo removal link adds medical wording ("Q-Switched Nd:YAG laser treatment for tattoo ink") that wasn\'t on this skin care page before, so please approve it; it matches the tattoo removal page and the link works.')).toBe('by_hand');
    expect(held('index.html: the title names "Dr Divya Clinic" twice: "A | Dr Divya Clinic | Dr Divya Clinic"')).toBe('retry');
    expect(held('the review gave no clear answer: timeout')).toBe('retry');
  });

  it('keeps up with the wording the review rules actually write', () => {
    const long = 'x'.repeat(70);
    const problems = ruleProblems({
      healthcare: true,
      diff: '+<p>The best and painless care</p>',
      changes: [{ page: 'acne/index.html', before: { title: 'Acne', description: 'd' }, after: { title: `${long} | Clinic Name Here | Clinic Name Here`, description: 'd'.repeat(170) } }],
    });
    expect(problems.length).toBeGreaterThanOrEqual(4);
    expect(site.failedBucket(`Held by the night review: ${problems.join('; ')}`)).toBe('retry');
  });

  it('lists needs-your-OK, retry and by-hand, SEO and ads together, most urgent first', () => {
    const id = makeClient();
    const a = seoAudit(id);
    const ok = seoRec(id, a, { status: 'needs_007' });
    const held = seoRec(id, a, { error: 'Held by the night review: a.html: the meta description is 170 characters (keep it to 160)', priority: 'Low' });
    const off = seoRec(id, a, { error: 'Edited files it may not touch: x', priority: 'Medium' });
    const crit = seoRec(id, a, { error: 'No change made: off limits', priority: 'Critical' });
    const ads = adsRec(id, adsAudit(id), '"npm run build" failed: x');
    const gone = seoRec(id, a, { error: 'x' });
    db.prepare('UPDATE seo_recommendations SET superseded_by_audit_id = ? WHERE id = ?').run(a, gone);
    seoRec(id, a, { status: 'open' });

    const list = site.listSiteChanges(id);
    expect(list.total).toBe(5);
    expect(keysIn(list, 'needs_ok')).toEqual([String(ok)]);
    expect(keysIn(list, 'retry')).toEqual([`ads-${ads}`, String(held)]);
    expect(keysIn(list, 'by_hand')).toEqual([String(crit), String(off)]);
    expect(list.buckets.find(b => b.key === 'by_hand').items[1].why).toBe('Edited files it may not touch: x');
    expect(site.countSiteChanges(id)).toEqual({ needs_ok: 1, retry: 2, by_hand: 2 });
    expect(site.siteChangeSummaryLines().some(l => l.endsWith(': 2 to do by hand, 2 the bot can retry, 1 need your OK'))).toBe(true);
  });
});

describe('actions', () => {
  it('closes one item, or a whole bucket; skip needs a reason', () => {
    const id = makeClient();
    const a = seoAudit(id);
    const r1 = seoRec(id, a, { error: 'off limits' });
    const r2 = seoRec(id, a, { error: 'off limits' });
    const r3 = seoRec(id, a, { error: '"npm run build" failed: x' });
    const user = { email: 'joseph@hyphening.com' };

    expect(site.closeSiteChange(String(r1), 'done', { user }).status).toBe(200);
    expect(seoRow(r1).status).toBe('completed');
    expect(site.closeSiteChange(String(r1), 'done', { user }).status).toBe(409);

    expect(site.closeSiteChange(`by_hand-${id}`, 'skip', { user }).status).toBe(400);
    expect(site.closeSiteChange(`by_hand-${id}`, 'skip', { note: 'client will do it', user })).toEqual({ status: 200, closed: 1 });
    expect(seoRow(r2)).toMatchObject({ status: 'ignored', manual_note: 'client will do it' });
    expect(seoRow(r3).status).toBe('fix_failed'); // other bucket untouched
    expect(site.closeSiteChange(`by_hand-${id}`, 'done', { user }).status).toBe(409);
  });

  it('retry all sends every retry item to tonight, and nothing else', () => {
    const id = makeClient();
    const a = seoAudit(id);
    const r1 = seoRec(id, a, { error: 'Held by the night review: adds "best": a claim the night fixes may not make' });
    const r2 = adsRec(id, adsAudit(id), '"npm run build" failed: x');
    const hand = seoRec(id, a, { error: 'off limits' });

    expect(site.retryAllTonight(id, { email: 'joseph@hyphening.com' })).toEqual({ status: 200, queued: 2 });
    expect(seoRow(r1)).toMatchObject({ status: 'open', fix_approved: 1 });
    expect(db.prepare('SELECT status, fix_approved FROM ads_recommendations WHERE id = ?').get(r2)).toEqual({ status: 'open', fix_approved: 1 });
    expect(seoRow(hand).status).toBe('fix_failed');
    expect(site.listSiteChanges(id).total).toBe(1);
    expect(site.retryAllTonight(id, {}).status).toBe(409);
  });
});

describe('the Do by hand page', () => {
  const mine = (id) => site.listByHand().find((c) => c.client_id === Number(id));

  it('gathers website, ads and blog work for a person, and only counts the bot\'s', () => {
    const id = makeClient();
    db.prepare("UPDATE crm_clients SET blog_enabled = 1, blog_publish_target = 'handoff' WHERE id = ?").run(id);
    const audit = seoAudit(id);
    const before = outstandingCount('sitechanges');
    const hand = seoRec(id, audit, { error: 'No change made: needs the confirmed clinic hours' });
    const ads = adsRec(id, adsAudit(id), 'No change made: outside the editable paths');
    seoRec(id, audit, { error: 'Deploy rolled back: health check' });
    seoRec(id, audit, { status: 'needs_007' });
    const page = (path, status) => db.prepare(`
      INSERT INTO blog_decay_pages (client_id, path, url, severity, drop_pct, numbers_json, suggestion, status, first_seen_at, checked_at)
      VALUES (?, ?, 'https://example.test' || ?, 'high', 50, '{}', 's', ?, datetime('now'), datetime('now'))
    `).run(id, path, path, status);
    page('/blog/falling', 'open');
    page('/blog/seen', 'handled');
    const post = (title, status) => db.prepare('INSERT INTO blog_agent_runs (client_id, title, status) VALUES (?, ?, ?)').run(id, title, status);
    post('Send me', 'approved');
    post('Still a draft', 'ready');

    const got = mine(id);
    expect(got.buckets.find((b) => b.key === 'by_hand').items.map((i) => i.key).sort()).toEqual([String(hand), `ads-${ads}`].sort());
    expect(got.posts_losing_traffic.map((p) => p.path)).toEqual(['/blog/falling']);
    expect(got.posts_to_send.map((p) => p.title)).toEqual(['Send me']);
    expect(got).toMatchObject({ total: 4, waiting: 2 });
    expect(outstandingCount('sitechanges')).toBe(before + 4);

    site.closeSiteChange(String(hand), 'done', { user: { email: 'a@b.test' } });
    expect(mine(id).total).toBe(3);

    // Posts that publish themselves are nobody's hand work.
    db.prepare("UPDATE crm_clients SET blog_publish_target = 'repo_file' WHERE id = ?").run(id);
    expect(mine(id).posts_to_send).toEqual([]);
  });
});
