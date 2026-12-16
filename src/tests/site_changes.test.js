import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import db from '../../database.js';
import * as site from '../services/siteChanges.js';
import nightRouter from '../routes/seoNight.js';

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
    expect(paths).toEqual(expect.arrayContaining(['/site-changes', '/site-changes/retry-all', '/site-changes/:key/done', '/site-changes/:key/skip']));
    expect(paths.indexOf('/site-changes/retry-all')).toBeLessThan(paths.indexOf('/site-changes/:key/done'));
    expect(nightRouter.stack.map(l => l.name)).toContain('authenticate');
  });
});

describe('which bucket', () => {
  it('splits failed fixes by why they failed', () => {
    expect(site.failedBucket('Held by the night review: risky')).toBe('retry');
    expect(site.failedBucket('"npm --prefix frontend run build" failed: vite error')).toBe('retry');
    expect(site.failedBucket('Deploy rolled back: health check')).toBe('retry');
    expect(site.failedBucket('Edited files it may not touch: .htaccess')).toBe('by_hand');
    expect(site.failedBucket('No change made: the footer is in src/components, outside the editable paths')).toBe('by_hand');
    expect(site.failedBucket('No change made: needs the confirmed clinic hours')).toBe('by_hand');
    expect(site.failedBucket(null)).toBe('by_hand');
  });

  it('lists needs-your-OK, retry and by-hand, SEO and ads together, most urgent first', () => {
    const id = makeClient();
    const a = seoAudit(id);
    const ok = seoRec(id, a, { status: 'needs_007' });
    const held = seoRec(id, a, { error: 'Held by the night review: x', priority: 'Low' });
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
    const r3 = seoRec(id, a, { error: 'Held by the night review: x' });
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
    const r1 = seoRec(id, a, { error: 'Held by the night review: x' });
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
