/**
 * The outreach worker with DataForSEO, Claude, the web and the webhook faked:
 * what it suggests, what it double-checks before asking Claude, and how a
 * DataForSEO failure surfaces.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { runOutreach, pitchCandidates, draftQuotes } from '../../scripts/outreach_worker.mjs';
import { dfs, DataForSeoError } from '../../scripts/lib/dataforseo.mjs';

const job = {
  run_id: 5,
  client: { id: 10, name: 'Client Co', website_url: 'https://client.example/', blog_compliance_profile: 'general' },
  competitors: [{ domain: 'rival.example' }, { domain: 'other.example' }],
  known_pages: ['https://known.example/page'],
  planned_topics: [],
  follow_ups: [],
  to_verify: [],
  max_prospects: 15,
};

const DATA = {
  'dataforseo_labs/google/competitors_domain/live': [{ domain: 'newrival.example' }, { domain: 'justdial.com' }, { domain: 'client.example' }],
  backlinks: {
    'client.example': [{ url_from: 'https://a.example/x', url_to: 'https://client.example/gone' }],
    'rival.example': [
      { url_from: 'https://good.example/list', url_to: 'https://rival.example/dead', domain_from_rank: 400 },
      { url_from: 'https://alive.example/list', url_to: 'https://rival.example/fine', domain_from_rank: 500 },
      { url_from: 'https://known.example/page', url_to: 'https://rival.example/dead2' },
    ],
    'other.example': [],
  },
  referring: { 'rival.example': [{ domain: 'both.example', rank: 300 }, { domain: 'ours.example', rank: 1 }], 'other.example': [{ domain: 'both.example', rank: 300 }, { domain: 'ours.example', rank: 1 }], 'client.example': [{ domain: 'ours.example' }] },
  mentions: [{ url: 'https://press.example/story' }, { url: 'https://linked.example/story' }],
};

async function fakeDfs(path, task) {
  const cost = 0.01;
  if (path.startsWith('dataforseo_labs')) return { items: DATA[path], cost };
  if (path === 'backlinks/backlinks/live') return { items: DATA.backlinks[task.target], cost };
  if (path === 'backlinks/referring_domains/live') return { items: DATA.referring[task.target], cost };
  if (path === 'content_analysis/search/live') return { items: DATA.mentions, cost };
  throw new Error(`unexpected ${path}`);
}

const STATUS = { 'https://client.example/gone': 404, 'https://rival.example/dead': 404, 'https://rival.example/fine': 200 };
const HTML = {
  'https://client.example/sitemap.xml': '<urlset><url><loc>https://client.example/guide</loc></url></urlset>',
  'https://press.example/story': '<p>Client Co did good work</p>',
  'https://linked.example/story': '<a href="https://client.example/">Client Co</a>',
  'https://both.example/': '<p>tools we like</p>',
};
async function fakeFetch(url) {
  const status = STATUS[url] ?? (HTML[url] !== undefined || url.startsWith('https://good.example') || url.startsWith('https://alive.example') ? 200 : 404);
  return { status, ok: status === 200, text: async () => HTML[url] || '<html></html>' };
}

const asked = [];
async function fakeClaude(prompt) {
  const page = prompt.match(/Page to look at: (\S+)/)?.[1];
  asked.push(page);
  return { code: 0, err: '', out: `<json>${JSON.stringify({ relevant: true, reason: 'fits', our_url: 'https://client.example/guide', contact_email: 'ed@site.example', email_subject: 'Quick note', email_body: 'Hi\nThanks,' })}</json>` };
}

describe('runOutreach', () => {
  it('suggests real competitors, files own dead pages, and only asks Claude about checked candidates', async () => {
    const calls = [];
    const r = await runOutreach(job, { dfsFn: fakeDfs, claudeFn: fakeClaude, fetchFn: fakeFetch, hookFn: async (e, p) => { calls.push([e, p]); return {}; } });

    const suggested = calls.find(c => c[0] === 'report_competitors')[1].competitors.map(c => c.url);
    expect(suggested).toEqual(['https://newrival.example']); // not the directory, not the client itself

    expect(r.own_broken).toEqual([{ dead_url: 'https://client.example/gone', linking_pages: ['https://a.example/x'] }]);
    const pages = r.prospects.map(p => `${p.kind} ${p.page_url}`);
    expect(pages).toContain('broken_link https://good.example/list');
    expect(pages).not.toContain('broken_link https://alive.example/list'); // its "dead" link loads
    expect(asked).not.toContain('https://known.example/page'); // already a prospect
    expect(pages).toContain('mention https://press.example/story');
    expect(pages).not.toContain('mention https://linked.example/story'); // already links to us
    expect(pages).toContain('competitor_gap https://both.example/');
    expect(r.cost_usd).toBeGreaterThan(0);
    expect(calls.at(-1)[0]).toBe('submit_outreach_results');
  });

  it('lets a DataForSEO failure through with its kind, so the run is failed with that reason', async () => {
    const failing = async () => { throw new DataForSeoError('funds', 'DataForSEO backlinks/backlinks/live: 40200 Payment Required'); };
    await expect(runOutreach(job, { dfsFn: failing, claudeFn: fakeClaude, fetchFn: fakeFetch, hookFn: async () => ({}) }))
      .rejects.toMatchObject({ kind: 'funds' });
  });
});

describe('dataforseo client', () => {
  const saved = { fetch: globalThis.fetch, login: process.env.DATAFORSEO_LOGIN, pass: process.env.DATAFORSEO_PASSWORD };
  afterEach(() => {
    globalThis.fetch = saved.fetch;
    process.env.DATAFORSEO_LOGIN = saved.login ?? '';
    process.env.DATAFORSEO_PASSWORD = saved.pass ?? '';
  });
  const answer = (body, status = 200) => { globalThis.fetch = async () => ({ ok: status === 200, status, statusText: '', json: async () => body }); };

  it('says when the login is missing, rejected, or out of balance', async () => {
    process.env.DATAFORSEO_LOGIN = '';
    await expect(dfs('x', {})).rejects.toMatchObject({ kind: 'missing' });
    process.env.DATAFORSEO_LOGIN = 'l';
    process.env.DATAFORSEO_PASSWORD = 'p';
    answer({ status_code: 40100, status_message: 'You are not authorized' });
    await expect(dfs('x', {})).rejects.toMatchObject({ kind: 'auth' });
    answer({ status_code: 20000, tasks: [{ status_code: 40200, status_message: 'Payment Required.' }] });
    await expect(dfs('x', {})).rejects.toMatchObject({ kind: 'funds' });
    answer({}, 402);
    await expect(dfs('x', {})).rejects.toMatchObject({ kind: 'funds' });
    answer({ status_code: 20000, cost: 0.02, tasks: [{ status_code: 20000, result: [{ items: [{ domain: 'a' }] }] }] });
    await expect(dfs('x', {})).resolves.toEqual({ items: [{ domain: 'a' }], cost: 0.02 });
  });

  it('tries a DataForSEO server error once more and names the real error', async () => {
    process.env.DATAFORSEO_LOGIN = 'l';
    process.env.DATAFORSEO_PASSWORD = 'p';
    let calls = 0;
    const ok = { status_code: 20000, cost: 0.01, tasks: [{ status_code: 20000, result: [{ items: [{ keyword: 'a' }] }] }] };
    globalThis.fetch = async () => (++calls === 1
      ? { ok: false, status: 500, statusText: '', json: async () => ({ status_code: 20000, status_message: 'Ok.' }) }
      : { ok: true, status: 200, json: async () => ok });
    await expect(dfs('x', {}, { retryDelayMs: 0 })).resolves.toEqual({ items: [{ keyword: 'a' }], cost: 0.01 });
    expect(calls).toBe(2);

    answer({ status_code: 20000, tasks: [{ status_code: 50000, status_message: 'Internal Error.' }] });
    await expect(dfs('x', {}, { retryDelayMs: 0 })).rejects.toThrow('x: 50000 Internal Error.');
    answer({ status_code: 40501, status_message: 'Invalid Field' });
    calls = 0;
    const once = globalThis.fetch;
    globalThis.fetch = async (...a) => { calls++; return once(...a); };
    await expect(dfs('x', {}, { retryDelayMs: 0 })).rejects.toThrow(/40501/);
    expect(calls).toBe(1); // a mistake in our request is not retried
  });
});

describe('article pitches and quote drafts', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const item = (url, extra = {}) => ({ url, domain_rank: 200, content_info: { title: 'Winter hair fall', author: 'Ria', date_published: '2026-11-20 10:00:00 +00:00' }, ...extra });

  it('keeps recent articles with an author, one per site, best ranked first', () => {
    const c = pitchCandidates([
      item('https://mag.example/a'),
      item('https://mag.example/b', { domain_rank: 400 }),
      item('https://old.example/a', { content_info: { author: 'X', date_published: '2026-08-01' } }),
      item('https://anon.example/a', { content_info: { date_published: '2026-11-25' } }),
      item('https://client.example/blog'),
      item('https://www.youtube.com/watch'),
      item('https://known.example/page'),
    ], { domain: 'client.example', known: new Set(['https://known.example/page']), now });
    expect(c.map(x => x.page_url)).toEqual(['https://mag.example/b']);
    expect(c[0]).toMatchObject({ kind: 'article_pitch', author: 'Ria', published_at: '2026-11-20' });
  });

  it('a run pitches recent articles with the pitch prompt, at most five', async () => {
    const prompts = [];
    const articles = Array.from({ length: 9 }, (_, i) => item(`https://site${i}.example/story`, { domain_rank: 100 + i }));
    const dfsFn = async (path, task) => (path === 'content_analysis/search/live' && task.page_type ? { items: articles, cost: 0.01 } : fakeDfs(path, task));
    const fetchFn = async (url) => (/site\d\.example/.test(url) ? { status: 200, ok: true, text: async () => '<p>story</p>' } : fakeFetch(url));
    const claudeFn = async (prompt) => { prompts.push(prompt); return fakeClaude(prompt); };
    const r = await runOutreach({ ...job, pitch_keywords: ['hair fall'], expert: { name: 'Client Co', website_url: 'https://client.example/' } },
      { dfsFn, claudeFn, fetchFn, hookFn: async () => ({}) });
    const pitches = r.prospects.filter(p => p.kind === 'article_pitch');
    expect(pitches).toHaveLength(5);
    expect(pitches[0]).toMatchObject({ published_at: '2026-11-20' });
    expect(prompts.filter(p => p.includes('offering Client Co as an expert source'))).toHaveLength(5);
    expect(r.stats.pitch_candidates).toBe(8);
  });

  it('drafts each quote request, and reports one Claude could not answer as failed', async () => {
    const sent = [];
    const req = (id) => ({ id, expert: { name: 'Dr X', website_url: 'https://client.example/', compliance_profile: 'healthcare' }, request_text: 'Why does hair fall rise in winter?', source: 'qwoted' });
    let n = 0;
    const claudeFn = async (prompt) => {
      expect(prompt).toMatch(/No outcome or cure claims/);
      n++;
      return n === 1
        ? { out: `<json>${JSON.stringify({ relevant: true, reason: 'fits', our_url: 'https://client.example/guide', email_subject: 'Re: hair fall', email_body: 'Answer\nThanks,' })}</json>`, err: '' }
        : { out: 'no json here', err: 'rate limited' };
    };
    const r = await draftQuotes([req(1), req(2)], { claudeFn, fetchFn: fakeFetch, hookFn: async (e, p) => sent.push([e, p]) });
    expect(r.drafts).toEqual([{ id: 1, relevant: true, reason: 'fits', our_url: 'https://client.example/guide', email_subject: 'Re: hair fall', email_body: 'Answer\nThanks,' }]);
    expect(r.failed[0]).toMatchObject({ id: 2 });
    expect(r.failed[0].error).toMatch(/rate limited/);
    expect(sent[0][0]).toBe('submit_quote_drafts');
  });
});
