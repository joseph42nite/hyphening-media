import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import db from '../../database.js';
import { assess, blogDecayList, blogPath, checkBlogDecay, periods, runBlogDecay, setDecayHandled } from '../services/blogDecay.js';

beforeAll(() => { db.exec('BEGIN'); db.exec('UPDATE crm_clients SET blog_enabled = 0'); });
afterAll(() => db.exec('ROLLBACK'));

const NOW = new Date('2027-01-05T02:00:00Z');
const later = (days) => new Date(NOW.getTime() + days * 86400000);
const makeClient = (gsc = 'sc-domain:example.test', blog = 'https://example.test/blog') => Number(db.prepare(`
  INSERT INTO crm_clients (name, client_type, is_active, blog_enabled, gsc_property, blog_site_url) VALUES (?, 'marketing', 1, 1, ?, ?)
`).run(`Decay client ${Math.random()}`, gsc, blog).lastInsertRowid);

/** before / now: { url: [clicks, impressions] }, the same for both spans. */
function fake(before, now, { status = {}, at = NOW } = {}) {
  const starts = new Set([28, 90].map((s) => periods(s, at).before.since));
  const rows = (o) => Object.entries(o).map(([page, [clicks, impressions]]) => ({ page, clicks, impressions }));
  return {
    gsc: { getPages: async (_, { since }) => rows(starts.has(since) ? before : now) },
    pageStatus: async (url) => status[new URL(url).pathname] ?? 200,
  };
}
const mine = (id) => blogDecayList().find((c) => c.client_id === id);

describe('blog traffic check', () => {
  it('compares two periods of the same length, side by side', () => {
    expect(periods(28, NOW)).toEqual({
      now: { since: '2026-12-06', until: '2027-01-02' },
      before: { since: '2026-11-08', until: '2026-12-05' },
    });
  });

  it('counts only posts on the client\'s own blog, one page per address', () => {
    const root = 'https://www.example.test/blogs/';
    for (const u of ['http://example.test/blogs/a', 'https://www.example.test/blogs/a/', 'https://example.test/blogs/a?utm_source=x#top']) {
      expect(blogPath(u, root)).toBe('/blogs/a');
    }
    for (const u of ['https://example.test/blogs', 'https://example.test/', 'https://shop.example.test/blogs/a', 'https://example.test/blogsmith/a', 'nonsense']) {
      expect(blogPath(u, root)).toBeNull();
    }
  });

  it('also counts the folder our published posts are in', async () => {
    const id = makeClient('sc-domain:example.test', 'https://example.test/blogs-and-news');
    db.prepare("INSERT INTO blog_agent_runs (client_id, status, published_url) VALUES (?, 'published', 'https://example.test/blog/a')").run(id);
    const rows = { 'https://example.test/blog/a': [50, 500], 'https://example.test/blogs-and-news/b': [50, 500], 'https://example.test/blog': [50, 500] };
    expect(await checkBlogDecay(id, { now: NOW, sources: fake(rows, {}) })).toMatchObject({ checked: 2, flagged: 2 });
  });

  it('ignores small numbers, growth and small falls', () => {
    const n = (clicks, views) => ({ 28: { clicks, views } });
    expect(assess(n([5, 1], [150, 20]))).toBeNull();
    expect(assess(n([20, 40], [500, 900]))).toBeNull();
    expect(assess(n([20, 17], [500, 450]))).toBeNull();
    expect(assess(n([20, 10], [500, 490])).drop).toBe(0.5);
    expect(assess(n([0, 0], [400, 100])).drop).toBe(0.75);
  });

  it('lists what fell, worst first, and skips forwarded pages', async () => {
    const id = makeClient();
    const u = (p) => `https://example.test/blog/${p}`;
    const result = await checkBlogDecay(id, { now: NOW, sources: fake(
      { [u('clicks')]: [20, 500], [u('both')]: [100, 1000], [u('moved')]: [90, 900], [u('gone')]: [30, 300], [u('fine')]: [50, 500] },
      { [u('clicks')]: [14, 500], [u('both')]: [55, 550], [u('fine')]: [60, 600] },
      { status: { '/blog/moved': 301, '/blog/gone': 404 } },
    ) });
    expect(result).toMatchObject({ checked: 5, flagged: 3 });
    const { pages, totals, checked_at } = mine(id);
    expect(pages.map((p) => [p.path, p.severity, p.drop_pct])).toEqual([
      ['/blog/gone', 'critical', 100], ['/blog/both', 'high', 45], ['/blog/clicks', 'warning', 30],
    ]);
    expect(pages[0].suggestion).toContain('gone');
    expect(pages[2].suggestion).toContain('title');
    expect(pages[1].numbers['28']).toEqual({ clicks: [100, 55], views: [1000, 550] });
    expect(totals['28'].clicks).toEqual([290, 129]);
    expect(checked_at).toBe('2027-01-05 02:00:00');
  });

  it('drops recovered pages, and keeps handled ones quiet for 60 days', async () => {
    const id = makeClient();
    const a = 'https://example.test/blog/a';
    const b = 'https://example.test/blog/b';
    const run = (at, now) => checkBlogDecay(id, { now: at, sources: fake({ [a]: [100, 1000], [b]: [100, 1000] }, now, { at }) });
    await run(NOW, { [a]: [10, 100], [b]: [10, 100] });
    const page = mine(id).pages.find((p) => p.path === '/blog/a');
    setDecayHandled(page.id, true, 'me@example.test');
    db.prepare('UPDATE blog_decay_pages SET handled_at = ? WHERE id = ?').run('2027-01-05 03:00:00', page.id);
    await run(later(30), { [a]: [10, 100], [b]: [100, 1000] });
    expect(mine(id).pages.map((p) => [p.path, p.status])).toEqual([['/blog/a', 'handled']]);
    await run(later(61), { [a]: [10, 100], [b]: [100, 1000] });
    expect(mine(id).pages[0].status).toBe('open');
    expect(() => setDecayHandled(999999, true, 'x')).toThrow('not found');
  });

  it('a failed check says why, keeps the old list, and does not stop other clients', async () => {
    const none = makeClient(null);
    const ok = makeClient();
    const results = await runBlogDecay({ now: NOW, sources: fake({ 'https://example.test/blog/a': [50, 500] }, {}) });
    expect(results.find((r) => r.client_id === none).error).toContain('not connected');
    expect(results.find((r) => r.client_id === ok).flagged).toBe(1);
    await expect(checkBlogDecay(ok, { now: NOW, sources: { gsc: { getPages: async () => { throw new Error('Search Console 403'); } } } })).rejects.toThrow('403');
    expect(mine(ok)).toMatchObject({ error: 'Search Console 403', pages: [{ path: '/blog/a' }] });
    expect(mine(ok).totals['28'].pages).toBe(1);
  });
});
