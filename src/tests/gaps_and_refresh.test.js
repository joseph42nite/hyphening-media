import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import db from '../../database.js';
import { addGapsFromRun, decideGap, gapFacts, listGaps } from '../services/audienceGaps.js';
import { saveBrain } from '../services/clientBrain.js';
import { handleQueueBlogRuns } from '../webhooks/agentPipelines.js';
import { queueRefresh, queueNightRefreshes } from '../services/blogRefresh.js';
import * as runs from '../services/blogRuns.js';
import { setMode } from '../services/automationMode.js';
import { listByHand } from '../services/siteChanges.js';
import { cardsFor } from '../services/growth.js';
import { buildPrompt, checkResult } from '../../scripts/lib/growthPrompts.mjs';
import { htmlToMarkdown, postFromPage, refreshSection } from '../../scripts/lib/blogRefresh.mjs';
import { replaceArticle } from '../../scripts/lib/repoBlog.mjs';

beforeAll(() => { db.exec('BEGIN'); db.exec('UPDATE crm_clients SET blog_enabled = 0'); });
afterAll(() => db.exec('ROLLBACK'));

const actor = { id: null, email: 'test@example.com' };
const makeClient = (target = 'hyphening_webhook', blog = 1) => Number(db.prepare(`
  INSERT INTO crm_clients (name, client_type, is_active, website_url, blog_enabled, blog_posts_per_month, blog_publish_target) VALUES (?, 'marketing', 1, 'https://www.example.test', ?, 4, ?)
`).run(`Gap client ${Math.random()}`, blog, target).lastInsertRowid);
const fell = (id, slug, drop = 50) => Number(db.prepare(`
  INSERT INTO blog_decay_pages (client_id, path, url, severity, drop_pct, numbers_json, suggestion, checked_at)
  VALUES (?, ?, ?, 'high', ?, '{"28":{"clicks":[40,20],"views":[900,500]}}', 'Refresh it.', datetime('now'))
`).run(id, `/blog/${slug}`, `https://www.example.test/blog/${slug}`, drop).lastInsertRowid);
const draft = (run_id, more = {}) => ({ run_id, title: 'New title', slug: 'a-new-slug', excerpt: 'e', content: '# New title\n\nNew text', category: 'Other', quality_score: 90, blockers: [], ...more });
const job = (id) => { const j = runs.claimBlogRuns('test', 50).find((x) => x.run_id === id); expect(j).toBeTruthy(); return j; };
const gap = (question, more = {}) => ({ question, urls: ['https://www.quora.com/x'], verdict: 'could_solve', why: 'w', angle: 'a', ...more });

describe('gaps', () => {
  it('keeps "we solve this" only with an approved claim or a page on the client\'s site', () => {
    const id = makeClient();
    saveBrain(id, { claims: [{ claim: 'Tracks every shipment live', source: 'https://www.example.test/' }] }, { by: 't' });
    const r = addGapsFromRun(id, null, [
      gap('Can I track it?', { verdict: 'solved', proof: 'Tracks every shipment live.' }),
      gap('Is there an app?', { verdict: 'solved', proof: 'We have an app', proof_url: 'https://example.test/app' }),
      gap('Do you insure it?', { verdict: 'solved', proof: 'Yes', proof_url: 'https://other.test/page' }),
      gap('Can you teleport it?', { verdict: 'solved' }),
      gap('can I TRACK it'), gap('No page', { urls: [] }), gap('Bad link', { urls: ['javascript:alert(1)'] }), gap('Odd', { verdict: 'maybe' }),
    ]);
    expect(r).toEqual({ added: 4, skipped: 4 });
    const by = Object.fromEntries(listGaps(id).map((g) => [g.question, g]));
    expect(by['Can I track it?'].verdict).toBe('solved');
    expect(by['Is there an app?'].verdict).toBe('solved');
    expect(by['Do you insure it?']).toMatchObject({ verdict: 'could_solve', proof: null, proof_url: null });
    expect(by['Do you insure it?'].why).toMatch(/No proof was found/);
    expect(by['Can you teleport it?'].verdict).toBe('could_solve');
  });

  it('gives the run the questions blog research found, less those already listed', () => {
    const id = makeClient();
    db.prepare("INSERT INTO blog_agent_runs (client_id, status, evidence) VALUES (?, 'ready', ?)")
      .run(id, JSON.stringify({ audience_questions: [{ question: 'Known one?', urls: ['https://a.test'] }, { question: 'Listed one?', urls: ['https://a.test'] }] }));
    addGapsFromRun(id, null, [gap('Listed one?')]);
    expect(gapFacts(id).known_questions.map((q) => q.question)).toEqual(['Known one?']);
    expect(gapFacts(id).already_listed).toHaveLength(1);
  });

  it('becomes a topic that never claims what we don\'t offer, an idea, or goes away', () => {
    const id = makeClient();
    addGapsFromRun(id, null, [gap('Idea?', { post_title: 'A post' }), gap('Other?')]);
    const [other, idea] = listGaps(id);
    expect(decideGap(id, idea.id, 'post', 'me').gap).toMatchObject({ status: 'post' });
    expect(db.prepare('SELECT topic, notes FROM blog_topics WHERE client_id = ?').get(id)).toMatchObject({ topic: 'A post', notes: expect.stringContaining('do NOT offer this') });
    expect(decideGap(id, idea.id, 'open', 'me').status).toBe(409);
    expect(decideGap(id, other.id, 'dismissed', 'me').status).toBe(200);
    expect(decideGap(id, other.id, 'open', 'me').gap.status).toBe('open');
    expect(decideGap(makeClient(), other.id, 'saved', 'me').status).toBe(404);
    const off = makeClient('handoff', 0);
    addGapsFromRun(off, null, [gap('Q?')]);
    expect(decideGap(off, listGaps(off)[0].id, 'post', 'me')).toMatchObject({ status: 409 });
  });

  it('says what a client still needs before it can run', () => {
    const [card] = cardsFor(makeClient(), 'gaps');
    expect(card.key).toBe('audience_gaps');
    expect(card.missing.map((m) => m.key)).toEqual(expect.arrayContaining(['brain:product_overview', 'brain:target_audience']));
  });

  it('has a prompt and a check', () => {
    expect(buildPrompt({ card_key: 'audience_gaps', client: { name: 'X' } })).toMatch(/No proof, no "solved"/);
    expect(checkResult('audience_gaps', {})).toMatch(/gaps/);
    expect(checkResult('audience_gaps', { gaps: [] })).toBeNull();
  });
});

describe('refreshing a live post', () => {
  const post = (slug) => Number(db.prepare("INSERT INTO blog_posts (title, slug, content, status, cover_image_url, category, published_at) VALUES ('Old title', ?, 'Old text', 'published', '/x.jpg', 'Kept', '2026-01-01')").run(slug).lastInsertRowid);

  it('changes our own post in place, only after approval', async () => {
    const id = makeClient();
    const slug = `old-${Date.now()}`;
    const postId = post(slug);
    const page = fell(id, slug);
    const q = queueRefresh(page, 'me');
    expect(q).toMatchObject({ status: 200, by_hand: false });
    expect(queueRefresh(page, 'me').status).toBe(409);
    expect(job(q.run_id).refresh).toMatchObject({ slug, title: 'Old title', content: 'Old text' });
    runs.submitBlogDraft(draft(q.run_id));
    expect(db.prepare('SELECT content FROM blog_posts WHERE id = ?').get(postId).content).toBe('Old text');
    expect(runs.serializeRun(runs.getRunRow(q.run_id))).toMatchObject({ slug, category: null, refresh: { content: 'Old text' } });
    expect((await runs.approveBlogRun(q.run_id, actor)).status).toBe(200);
    expect(db.prepare('SELECT title, slug, content, category, cover_image_url, published_at FROM blog_posts WHERE id = ?').get(postId))
      .toEqual({ title: 'New title', slug, content: '# New title\n\nNew text', category: 'Kept', cover_image_url: '/x.jpg', published_at: '2026-01-01' });
    expect(db.prepare('SELECT status FROM blog_decay_pages WHERE id = ?').get(page).status).toBe('handled');
  });

  it('waits for the night run when asked for tonight, on Manual too', () => {
    const id = makeClient();
    const slug = `tonight-${Date.now()}`;
    post(slug);
    const page = fell(id, slug);
    const q = queueRefresh(page, 'me', { tonight: true });
    const listed = () => listByHand().find((c) => c.client_id === id).posts_losing_traffic[0].refresh;
    expect(listed()).toMatchObject({ status: 'queued', tonight: 1 });
    expect(runs.claimBlogRuns('t', 50).map((r) => r.run_id)).not.toContain(q.run_id);
    setMode('blog', 'manual');
    expect(handleQueueBlogRuns({ by: 't' }).data.queued.map((r) => r.run_id)).toEqual([q.run_id]);
    expect(listed()).toMatchObject({ status: 'queued', tonight: null });
    const mine = runs.claimBlogRuns('t', 50).find((r) => r.run_id === q.run_id);
    expect(mine.refresh.slug).toBe(slug);
    expect(mine.refresh.tonight).toBeUndefined();
  });

  it('is written again with the note when sent back', () => {
    const id = makeClient();
    const slug = `back-${Date.now()}`;
    post(slug);
    const q = queueRefresh(fell(id, slug), 'me');
    job(q.run_id);
    runs.submitBlogDraft(draft(q.run_id));
    expect(runs.rejectBlogRun(q.run_id, 'Too long', actor).status).toBe(200);
    const again = db.prepare("SELECT id FROM blog_agent_runs WHERE client_id = ? AND status = 'queued'").get(id);
    expect(job(again.id).previous_rejections).toEqual(['007: Too long']);
  });

  it('is pasted in by hand where the site refuses, and shows on Site changes until done', async () => {
    const id = makeClient('cms_api');
    const page = fell(id, 'theirs');
    const q = queueRefresh(page, 'me');
    expect(q.by_hand).toBe(true);
    job(q.run_id);
    runs.submitBlogDraft(draft(q.run_id, { refresh_before: { title: 'Theirs', content: 'Their text' } }));
    expect(runs.serializeRun(runs.getRunRow(q.run_id)).refresh.content).toBe('Their text');
    const a = await runs.approveBlogRun(q.run_id, actor);
    expect(a).toMatchObject({ status: 200, run: { status: 'approved' } });
    const waiting = () => listByHand().find((c) => c.client_id === id)?.posts_to_send || [];
    expect(waiting().map((p) => p.id)).toEqual([q.run_id]);
    expect(runs.markBlogRunSent(q.run_id, actor).run.published_url).toBe('https://www.example.test/blog/theirs');
    expect(waiting()).toEqual([]);
    expect(db.prepare('SELECT status FROM blog_decay_pages WHERE id = ?').get(page).status).toBe('handled');
  });

  it('updates a signed site only for a post we published', () => {
    const id = makeClient('cms_api');
    db.prepare("INSERT INTO client_publish_credentials (client_id, kind, endpoint_url, secret_enc, last4) VALUES (?, 'signed', 'https://www.example.test/api', 'x', 'x')").run(id);
    db.prepare("INSERT INTO blog_agent_runs (client_id, status, title, content, cover_image_url, published_url) VALUES (?, 'published', 'Ours', 'Our text', '/blog-covers/a.webp', 'https://www.example.test/blog/ours')").run(id);
    const ours = queueRefresh(fell(id, 'ours'), 'me');
    expect(ours.by_hand).toBe(false);
    job(ours.run_id);
    runs.submitBlogDraft(draft(ours.run_id));
    const sent = runs.signedPayload(runs.getRunRow(ours.run_id), true);
    expect(sent).toMatchObject({ slug: 'ours', category: null });
    expect(sent.cover_image_url).toMatch(/\/blog-covers\/a\.webp$/);
    expect(queueRefresh(fell(id, 'theirs'), 'me').by_hand).toBe(true);
  });

  it('does not use up the month, and at night takes one per client on Auto', () => {
    db.exec("UPDATE blog_decay_pages SET status = 'handled'");
    const id = makeClient();
    const a = `a-${Date.now()}`;
    const b = `b-${Date.now()}`;
    post(a); post(b);
    fell(id, a, 30); fell(id, b, 70);
    setMode('blog', 'manual');
    expect(queueNightRefreshes('t')).toEqual([]);
    setMode('blog', 'auto');
    const q = queueNightRefreshes('t');
    expect(q).toHaveLength(1);
    expect(runs.getRunRow(q[0].run_id).slug).toBe(b);
    expect(queueNightRefreshes('t')).toEqual([]);
    expect(runs.blogOutlook().find((c) => c.client_id === id).used_this_month).toBe(0);
  });
});

describe('the Mac side', () => {
  it('reads a page as Markdown and refuses one with nothing on it', () => {
    expect(htmlToMarkdown('<h2>One &amp; two</h2><p>See <a href="/a">this <b>page</b></a>.</p><ul><li><p>x</p></li><li>y</li></ul><script>bad()</script>'))
      .toBe('## One & two\n\nSee [this page](/a).\n\n- x\n\n- y');
    expect(postFromPage(`<h1>T&#039;s</h1><nav>menu</nav><article><p>${'word '.repeat(300)}</p></article>`)).toMatchObject({ title: "T's" });
    expect(() => postFromPage('<main><p>Short</p></main>')).toThrow(/could not read/);
  });

  it('tells the writer to keep the address and fix what was sent back', () => {
    const s = refreshSection({ url: 'https://x.test/a', numbers: { 28: { clicks: [4, 2], views: [9, 5] } } }, ['Too long']).join('\n');
    expect(s).toMatch(/clicks 4 → 2/);
    expect(s).toMatch(/Too long/);
  });

  it('replaces one post in the site\'s file and leaves the rest alone', () => {
    const posts = [{ id: '1', title: 'A } "q" ]', slug: 'a', content: '<p>{</p>', date: 'd' }, { id: '2', title: 'B', slug: 'b', content: 'old', date: 'then', category: 'C', singleImage: '/b.jpg' }];
    const text = `import x from 'y';\nexport const posts: P[] = ${JSON.stringify(posts, null, 2)};\nexport const z = [];\n`;
    const out = replaceArticle(text, { array: 'posts', file: 'f' }, 'b', { title: 'B2', excerpt: 'e', readTime: '2 min read', content: 'new', internalLinks: [], date: 'now', category: 'X' });
    const back = JSON.parse(/= (\[[\s\S]*?\n\]);/.exec(out)[1]);
    expect(back[0]).toEqual(posts[0]);
    expect(back[1]).toEqual({ ...posts[1], title: 'B2', excerpt: 'e', readTime: '2 min read', content: 'new' });
    expect(out.endsWith('export const z = [];\n')).toBe(true);
    expect(() => replaceArticle(text, { array: 'posts', file: 'f' }, 'nope', {})).toThrow(/not in f/);
  });
});
