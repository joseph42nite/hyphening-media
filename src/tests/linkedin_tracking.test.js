import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import db from '../../database.js';
import { extractPlatformId, extractLinkedInId } from '../services/linkExtractor.js';
import { findMatchingMedia, isLinkedInRow, syncSingleContentMetrics } from '../services/metricSyncWorker.js';
import * as li from '../services/linkedinTracking.js';
import router from '../routes/linkedin.js';

// One transaction rolled back at the end, so the local database is left as it was.
beforeAll(() => db.exec('BEGIN'));
afterAll(() => db.exec('ROLLBACK'));

const makeClient = () => db.prepare("INSERT INTO crm_clients (name, client_type, is_active, website_url) VALUES ('F16s E-Freight', 'marketing', 1, 'https://f16sefreight.com')").run().lastInsertRowid;

describe('router', () => {
  it('authenticates every route', () => {
    expect(router.stack.map(l => l.name)).toContain('authenticate');
  });
});

describe('LinkedIn link IDs', () => {
  it.each([
    ['https://www.linkedin.com/feed/update/urn:li:activity:7271234567890123456/', '7271234567890123456'],
    ['https://www.linkedin.com/feed/update/urn:li:share:7271234567890123457/', '7271234567890123457'],
    ['https://www.linkedin.com/feed/update/urn:li:ugcPost:7271234567890123458/', '7271234567890123458'],
    ['https://www.linkedin.com/feed/update/urn%3Ali%3AugcPost%3A7271234567890123459', '7271234567890123459'],
    ['https://www.linkedin.com/posts/joseph-george_freight-ebl-activity-7271234567890123460-AbCd?utm_source=share', '7271234567890123460'],
  ])('%s', (link, id) => {
    expect(extractLinkedInId(link)).toBe(id);
    expect(extractPlatformId(link, 'linkedin')).toEqual({ linkedin_post_id: id });
  });
  it('finds nothing in a profile link', () => {
    expect(extractLinkedInId('https://www.linkedin.com/in/joseph-george/')).toBeNull();
  });
});

describe('metric sync never treats LinkedIn as Instagram', () => {
  const igPost = { id: '1789', timestamp: '2026-12-10T06:00:00+0000', media_type: 'IMAGE', like_count: 999, comments_count: 50, shortcode: 'ABC' };

  it('knows a LinkedIn row by platform or by its only link', () => {
    expect(isLinkedInRow({ platform: 'linkedin' })).toBe(true);
    expect(isLinkedInRow({ platform: null, linkedin_link: 'https://www.linkedin.com/posts/x-activity-7271234567890123460' })).toBe(true);
    expect(isLinkedInRow({ platform: null, link: 'https://www.instagram.com/p/ABC/' })).toBe(false);
    expect(isLinkedInRow({ platform: 'instagram', linkedin_link: 'https://www.linkedin.com/x' })).toBe(false);
  });
  it('does not hand a LinkedIn row an IG post from the same day', () => {
    expect(findMatchingMedia({ platform: 'linkedin', date: '2026-12-10', post_type: 'Image' }, [igPost])).toBeNull();
    expect(findMatchingMedia({ platform: null, date: '2026-12-10', linkedin_link: 'https://www.linkedin.com/feed/update/urn:li:activity:7271234567890123456/' }, [igPost])).toBeNull();
    // Instagram rows still match by date as before.
    expect(findMatchingMedia({ platform: 'instagram', date: '2026-12-10', post_type: 'Static' }, [igPost])?.id).toBe('1789');
  });
  it('leaves hand-typed LinkedIn numbers alone', async () => {
    const c = makeClient();
    const post = li.createPost(c, { author: 'Joseph', date: '2026-12-10', post_type: 'Document', status: 'Posted' }).post;
    li.saveMetrics(c, post.id, { impressions: 1500, comments: 4 });
    expect(await syncSingleContentMetrics(post.id)).toEqual({ skipped: 'linkedin' });
    const row = db.prepare('SELECT impressions, comments, views, likes FROM marketing_content_tracker WHERE id = ?').get(post.id);
    expect(row).toMatchObject({ impressions: 1500, comments: 4, views: 0, likes: 0 });
  });
});

describe('LinkedIn posts and scorecard', () => {
  it('stores LinkedIn post types and the author, and builds the UTM link', () => {
    const c = makeClient();
    const r = li.createPost(c, { author: 'Deepanjan', date: '2026-12-15', post_type: 'Video', title: 'Why e-AWB saves a day!' });
    expect(r.status).toBe(200);
    expect(r.post).toMatchObject({ author: 'Deepanjan', post_type: 'Video', status: 'Draft', needs_numbers: false });
    expect(r.post.utm_url).toBe('https://f16sefreight.com/?utm_source=linkedin&utm_medium=social&utm_campaign=f16s-linkedin&utm_content=deepanjan-20261215-why-e-awb-saves-a-day');
    expect(li.createPost(c, { author: 'Joseph', post_type: 'Reel' }).status).toBe(400);
    expect(li.createPost(c, { post_type: 'Text' }).status).toBe(400);
  });
  it('scores by author and week, best first, and lists posts still missing numbers', () => {
    const c = makeClient();
    const a = li.createPost(c, { author: 'Joseph', date: '2026-12-08', post_type: 'Text', title: 'A', status: 'Posted' }).post;
    const b = li.createPost(c, { author: 'Deepanjan', date: '2026-12-09', post_type: 'Document', title: 'B', status: 'Posted' }).post;
    const d = li.createPost(c, { author: 'Joseph', date: '2026-12-16', post_type: 'Image', title: 'D', status: 'Posted' }).post;
    li.saveMetrics(c, a.id, { impressions: 2000, reactions: 30, comments: 5, reposts: 1, dms: 0, demo_requests: 0 });
    li.saveMetrics(c, b.id, { impressions: 800, reactions: 10, comments: 2, reposts: 0, dms: 2, demo_requests: 1 });
    expect(li.postScore({ impressions: 2000, reactions: 30, comments: 5, reposts: 1 })).toBe(67);
    const card = li.scorecard(c);
    expect(card.rows.map(r => [r.author, r.week, r.score])).toEqual([
      ['Joseph', '2026-12-07', 67],
      ['Deepanjan', '2026-12-07', 44],
    ]);
    expect(card.needs_numbers).toEqual([{ id: d.id, author: 'Joseph', date: '2026-12-16', title: 'D', note: 'add numbers before review' }]);
  });
  it('rejects negative or non-numeric metrics', () => {
    const c = makeClient();
    const p = li.createPost(c, { author: 'Joseph', post_type: 'Text' }).post;
    expect(li.saveMetrics(c, p.id, { impressions: -1 }).status).toBe(400);
    expect(li.saveMetrics(c, p.id, {}).status).toBe(400);
  });
});
