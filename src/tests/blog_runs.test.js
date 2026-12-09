import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import db from '../../database.js';
import * as runs from '../services/blogRuns.js';
import { setMode, getMode } from '../services/automationMode.js';
import { markdownToHtml } from '../services/markdown.js';
import crypto from 'crypto';
import { saveCredential } from '../services/blogPipeline.js';
import blogRunsRouter from '../routes/blogRuns.js';

// These tests queue, draft, approve and publish. Everything runs inside one
// transaction that's rolled back at the end, so the local database the
// dashboard reads is left exactly as it was (the services' own transactions
// nest as savepoints). Audio goes to a temp folder.
let savedMode;
beforeAll(() => {
  process.env.AUDIO_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-runs-audio-'));
  process.env.BLOG_COVER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-runs-covers-'));
  savedMode = getMode('blog');
  db.exec('BEGIN');
  // Claims take the oldest queued run in the whole database; park any real
  // ones (inside the rolled-back transaction) so only this file's runs count.
  db.prepare("UPDATE blog_agent_runs SET status = 'failed' WHERE status IN ('queued', 'running')").run();
});
afterAll(() => {
  db.exec('ROLLBACK');
  setMode('blog', savedMode);
});

let clientId;

function makeClient(overrides = {}) {
  const res = db.prepare(`
    INSERT INTO crm_clients (name, client_type, is_active, blog_enabled, blog_posts_per_month, blog_publish_target, blog_review_required, blog_compliance_profile)
    VALUES (?, 'marketing', 1, 1, ?, ?, ?, ?)
  `).run(overrides.name || `Test client ${Date.now()}${Math.random()}`, overrides.ppm ?? 4, overrides.target || 'hyphening_webhook',
    overrides.review || 'none', overrides.profile || 'general');
  return res.lastInsertRowid;
}

const draft = (run_id, extra = {}) => ({
  run_id, title: 'A test post', slug: 'a-test-post', excerpt: 'Short.', content: '# A test post\n\nBody text.\n\n## FAQ\n\nQ?\n\nA.',
  meta_title: 'A test post', meta_description: 'About testing.', tags: ['test'], quality_score: 75, blockers: [],
  cover_image_url: `/blog-covers/blog-run-${run_id}.webp`, ...extra,
});

beforeAll(() => {
  clientId = makeClient();
  runs.addBlogTopics(clientId, [{ topic: 'First topic' }, { topic: 'Second topic', planned_for: '2026-01-01' }]);
});

describe('router', () => {
  it('authenticates every route', () => {
    expect(blogRunsRouter.stack.map(l => l.name)).toContain('authenticate');
  });
});

describe('outlook', () => {
  it('shows each client\'s next topic and whether tonight drafts it, read-only', () => {
    const id = makeClient({ name: `Outlook client ${Math.random()}` });
    runs.addBlogTopics(id, [{ topic: 'Later', planned_for: '2026-12-01' }, { topic: 'Sooner', planned_for: '2026-11-10' }]);
    setMode('blog', 'manual');
    let row = runs.blogOutlook().find(c => c.client_id === id);
    expect(row).toMatchObject({ tonight: false, blocked: 'Blog is on Manual', planned_count: 2 });
    expect(row.next_topic.topic).toBe('Sooner');
    setMode('blog', 'auto');
    row = runs.blogOutlook().find(c => c.client_id === id);
    expect(row).toMatchObject({ tonight: true, blocked: null });
    expect(db.prepare("SELECT COUNT(*) AS n FROM blog_agent_runs WHERE client_id = ?").get(id).n).toBe(0);
    db.prepare('UPDATE crm_clients SET blog_enabled = 0 WHERE id = ?').run(id);
  });
});

describe('queueing', () => {
  it('does nothing while the Blog fleet is on manual, unless forced', () => {
    setMode('blog', 'manual');
    expect(runs.queueBlogRuns({ clientId })).toEqual([]);
  });

  it('queues one run per client per night, dated topics first', () => {
    setMode('blog', 'auto');
    const q = runs.queueBlogRuns({ clientId });
    expect(q).toHaveLength(1);
    const topic = db.prepare('SELECT topic, status FROM blog_topics WHERE id = ?').get(q[0].topic_id);
    expect(topic).toEqual({ topic: 'Second topic', status: 'queued' });
    expect(runs.queueBlogRuns({ clientId })).toEqual([]);
  });

  it('respects posts per month', () => {
    const capped = makeClient({ ppm: 0 });
    runs.addBlogTopics(capped, [{ topic: 'x' }]);
    expect(runs.queueBlogRuns({ clientId: capped, force: true })).toEqual([]);
  });

  it('counts "today" as the IST day, so last evening\'s draft doesn\'t block the 01:00 run', () => {
    const id = makeClient();
    runs.addBlogTopics(id, [{ topic: 'Tonight' }]);
    const at = (shift) => db.prepare(`SELECT datetime('now', '+330 minutes', 'start of day', '-330 minutes', '${shift}') AS t`).get().t;
    const add = (shift) => db.prepare("INSERT INTO blog_agent_runs (client_id, status, requested_by, created_at) VALUES (?, 'published', 'test', ?)").run(id, at(shift));
    add('-1 minute'); // 23:59 IST yesterday
    expect(runs.queueBlogRuns({ clientId: id })).toHaveLength(1);
    db.prepare("UPDATE blog_agent_runs SET status = 'failed' WHERE client_id = ? AND status = 'queued'").run(id);
    db.prepare("UPDATE blog_topics SET status = 'planned' WHERE client_id = ?").run(id);
    add('+1 minute'); // 00:01 IST today
    expect(runs.queueBlogRuns({ clientId: id })).toEqual([]);
  });
});

describe('a run from claim to published', () => {
  it('claims with the client config and stores the draft as ready', () => {
    const [job] = runs.claimBlogRuns('test', 1);
    expect(job.config.client.id).toBe(clientId);
    expect(job.topic.topic).toBe('Second topic');
    expect(runs.submitBlogDraft(draft(job.run_id)).success).toBe(true);
    const run = runs.serializeRun(runs.getRunRow(job.run_id));
    expect(run.status).toBe('ready');
    expect(run.quality_bar).toBe(71);
    expect(run.passes_bar).toBe(true);
  });

  it('publishes to Hyphening\'s own blog on approve', async () => {
    const id = db.prepare("SELECT id FROM blog_agent_runs WHERE status = 'ready' AND client_id = ?").get(clientId).id;
    const r = await runs.approveBlogRun(id, { id: 1, email: 'test@example.com' });
    expect(r.status).toBe(200);
    expect(r.run.status).toBe('published');
    const post = db.prepare('SELECT status, title FROM blog_posts WHERE id = ?').get(r.run.blog_post_id);
    expect(post).toEqual({ status: 'published', title: 'A test post' });
    expect(db.prepare('SELECT status FROM blog_topics WHERE id = ?').get(r.run.topic_id).status).toBe('published');
  });

  it('won\'t approve twice', async () => {
    const id = db.prepare("SELECT id FROM blog_agent_runs WHERE status = 'published' AND client_id = ?").get(clientId).id;
    expect((await runs.approveBlogRun(id, null)).status).toBe(409);
  });
});

describe('no stock photos: a post needs its own cover', () => {
  const readyWith = (cover) => {
    const c = makeClient();
    runs.addBlogTopics(c, [{ topic: 'Cover topic' }]);
    const [q] = runs.queueBlogRuns({ clientId: c, force: true });
    runs.claimBlogRuns('test', 1);
    runs.submitBlogDraft(draft(q.run_id, { cover_image_url: cover }));
    return q.run_id;
  };

  it('refuses to approve a post with no cover yet', async () => {
    const id = readyWith(null);
    const r = await runs.approveBlogRun(id, null);
    expect(r.status).toBe(409);
    expect(r.error).toMatch(/no cover of its own/);
    expect(runs.getRunRow(id).status).toBe('ready');
  });

  it('refuses an Unsplash cover', async () => {
    const id = readyWith('https://images.unsplash.com/photo-1?w=1200&q=80');
    expect((await runs.approveBlogRun(id, null)).status).toBe(409);
  });

  it('approves once the drawn cover is attached', async () => {
    const id = readyWith(null);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(2048)]);
    expect(runs.attachBlogCover({ run_id: id, image_base64: png.toString('base64'), source: 'antigravity' }).success).toBe(true);
    expect((await runs.approveBlogRun(id, null)).status).toBe(200);
  });
});

describe('signed publishing to a client site (F16s)', () => {
  const SECRET = 'test-shared-secret-123';
  let realFetch;
  beforeAll(() => {
    process.env.CLIENT_CREDENTIALS_KEY = process.env.CLIENT_CREDENTIALS_KEY || 'a'.repeat(64);
    realFetch = globalThis.fetch;
  });
  afterAll(() => { globalThis.fetch = realFetch; });

  // The site's own check (VerifyHypheningSignature), in JS.
  const siteAccepts = (opts) => {
    const ts = opts.headers['X-Hyphening-Timestamp'];
    const want = `sha256=${crypto.createHmac('sha256', SECRET).update(`${ts}.${opts.body}`).digest('hex')}`;
    return opts.headers['X-Hyphening-Signature'] === want && Math.abs(Date.now() / 1000 - Number(ts)) <= 300;
  };
  const readyRun = () => {
    const c = makeClient({ target: 'cms_api' });
    saveCredential(c, { kind: 'signed', endpoint_url: 'https://f16s.example/api/hyphening/blog', secret: SECRET }, 'test');
    runs.addBlogTopics(c, [{ topic: 'Signed topic' }]);
    const [q] = runs.queueBlogRuns({ clientId: c, force: true });
    runs.claimBlogRuns('test', 1);
    runs.submitBlogDraft(draft(q.run_id, { slug: 'air-cargo-basics', title: 'Air Cargo Basics', cover_alt: 'A cargo hold', category: 'Air Freight' }));
    db.prepare("UPDATE blog_agent_runs SET audio_url = '/audio/x.mp3' WHERE id = ?").run(q.run_id);
    return q;
  };

  it('approve sends it signed and live; the run is published with the site\'s link', async () => {
    const q = readyRun();
    let sent;
    globalThis.fetch = async (url, opts) => {
      sent = { url, opts, body: JSON.parse(opts.body), ok: siteAccepts(opts) };
      return { ok: true, status: 201, json: async () => ({ url: 'https://f16s.example/blog/air-cargo-basics', published: true }) };
    };
    const r = await runs.approveBlogRun(q.run_id, null);
    expect(r.status).toBe(200);
    expect(sent.ok).toBe(true);
    expect(sent.url).toBe('https://f16s.example/api/hyphening/blog');
    expect(sent.body).toMatchObject({
      title: 'Air Cargo Basics', slug: 'air-cargo-basics', publish: true, cover_alt: 'A cargo hold', category: 'Air Freight',
      cover_image_url: `https://hypheningmedia.com/blog-covers/blog-run-${q.run_id}.webp`, audio_url: 'https://hypheningmedia.com/audio/x.mp3',
    });
    expect(sent.body.content).not.toMatch(/<h1>/);
    expect(sent.body.content).toMatch(/Body text/);
    expect(r.run.status).toBe('published');
    expect(r.run.published_url).toBe('https://f16s.example/blog/air-cargo-basics');
  });

  it('a refusal keeps the approval with the site\'s reason, for Retry publish', async () => {
    const q = readyRun();
    globalThis.fetch = async () => ({ ok: false, status: 422, json: async () => ({ errors: { cover_image_url: ['The cover image could not be fetched.'] } }) });
    const r = await runs.approveBlogRun(q.run_id, null);
    expect(r.status).toBe(502);
    expect(r.error).toMatch(/cover image could not be fetched/);
    expect(runs.getRunRow(q.run_id).status).toBe('approved');
  });

  it('builds a valid slug from the title when the draft\'s is unusable', () => {
    expect(runs.signedPayload({ title: 'Freight & Cargo: 2026', slug: 'Bad Slug!', content: '# T\n\nx' }, true).slug).toBe('freight-cargo-2026');
  });
});

describe('review, rejection and failure', () => {
  it('sends a post to the client first when review is required, then to 007', () => {
    const c = makeClient({ review: 'clinician', profile: 'healthcare' });
    runs.addBlogTopics(c, [{ topic: 'Clinic topic' }]);
    const [q] = runs.queueBlogRuns({ clientId: c, force: true });
    runs.claimBlogRuns('test', 1);
    runs.submitBlogDraft(draft(q.run_id, { quality_score: 75 }));
    const run = runs.serializeRun(runs.getRunRow(q.run_id));
    expect(run.status).toBe('client_review');
    expect(run.quality_bar).toBe(80);
    expect(run.passes_bar).toBe(false);
    expect(runs.clientApproveBlogRun(q.run_id, c + 1, 'ok').status).toBe(404);
    expect(runs.clientApproveBlogRun(q.run_id, c, 'Looks right').status).toBe(200);
    expect(runs.getRunRow(q.run_id).status).toBe('ready');
  });

  it('a rejection needs a reason and puts the topic back with it', () => {
    const c = makeClient();
    runs.addBlogTopics(c, [{ topic: 'Redo me' }]);
    const [q] = runs.queueBlogRuns({ clientId: c, force: true });
    runs.claimBlogRuns('test', 1);
    runs.submitBlogDraft(draft(q.run_id));
    expect(runs.rejectBlogRun(q.run_id, '', null).status).toBe(400);
    expect(runs.rejectBlogRun(q.run_id, 'Too generic', null).status).toBe(200);
    expect(db.prepare('SELECT status FROM blog_topics WHERE id = ?').get(q.topic_id).status).toBe('planned');
    db.prepare("UPDATE blog_agent_runs SET created_at = datetime('now', '-2 days') WHERE id = ?").run(q.run_id);
    const [again] = runs.queueBlogRuns({ clientId: c, force: true });
    const [job] = runs.claimBlogRuns('test', 1);
    expect(job.run_id).toBe(again.run_id);
    expect(job.previous_rejections).toEqual(['007: Too generic']);
  });

  it('a failed run frees its topic for the next night', () => {
    const c = makeClient();
    runs.addBlogTopics(c, [{ topic: 'Fails once' }]);
    const [q] = runs.queueBlogRuns({ clientId: c, force: true });
    expect(runs.failBlogRun({ run_id: q.run_id, error: 'health check BLOCKED' }).success).toBe(true);
    expect(db.prepare('SELECT status FROM blog_topics WHERE id = ?').get(q.topic_id).status).toBe('planned');
  });

  it('handoff targets stop at approved with a note', async () => {
    const c = makeClient({ target: 'handoff' });
    runs.addBlogTopics(c, [{ topic: 'Send it' }]);
    const [q] = runs.queueBlogRuns({ clientId: c, force: true });
    runs.claimBlogRuns('test', 1);
    runs.submitBlogDraft(draft(q.run_id));
    const r = await runs.approveBlogRun(q.run_id, null);
    expect(r.run.status).toBe('approved');
    expect(r.note).toMatch(/Download/);
  });

  it('a handoff post is marked sent, with or without its live link', async () => {
    const approved = async (topic) => {
      const c = makeClient({ target: 'handoff' });
      runs.addBlogTopics(c, [{ topic }]);
      const [q] = runs.queueBlogRuns({ clientId: c, force: true });
      runs.claimBlogRuns('test', 1);
      runs.submitBlogDraft(draft(q.run_id));
      await runs.approveBlogRun(q.run_id, null);
      return q;
    };
    const q = await approved('Sent by hand');
    expect(runs.markBlogRunSent(q.run_id, null, 'not a link').status).toBe(400);
    const r = runs.markBlogRunSent(q.run_id, null);
    expect(r.status).toBe(200);
    expect(r.run.status).toBe('published');
    expect(r.run.published_url).toBe(null);
    expect(db.prepare('SELECT status FROM blog_topics WHERE id = ?').get(q.topic_id).status).toBe('published');
    expect(runs.markBlogRunSent(q.run_id, null).status).toBe(409);
    const q2 = await approved('Sent with link');
    expect(runs.markBlogRunSent(q2.run_id, null, 'https://f16s.example/blog/x').run.published_url).toBe('https://f16s.example/blog/x');
  });

  it('marks handoff posts sent once their slug is in the client sitemap', async () => {
    const c = makeClient({ target: 'handoff' });
    db.prepare("UPDATE crm_clients SET website_url = 'https://handoff.example' WHERE id = ?").run(c);
    runs.addBlogTopics(c, [{ topic: 'Live soon' }]);
    const [q] = runs.queueBlogRuns({ clientId: c, force: true });
    runs.claimBlogRuns('test', 1);
    runs.submitBlogDraft(draft(q.run_id, { slug: 'cargo-guide' }));
    await runs.approveBlogRun(q.run_id, null);
    const xml = (locs, index = false) => ({ ok: true, text: async () => (index
      ? `<sitemapindex>${locs.map((l) => `<sitemap><loc>${l}</loc></sitemap>`).join('')}</sitemapindex>`
      : `<urlset>${locs.map((l) => `<url><loc>${l}</loc></url>`).join('')}</urlset>`) });
    // Not up yet (and a "-1" copy doesn't count).
    let r = await runs.checkHandoffPublished({ fetchFn: async () => xml(['https://handoff.example/blog/cargo-guide-1']) });
    expect(r.marked.filter((m) => m.run_id === q.run_id)).toEqual([]);
    expect(runs.getRunRow(q.run_id).status).toBe('approved');
    // Up, behind a sitemap index.
    const fetchFn = async (url) => (url.endsWith('/sitemap.xml')
      ? xml(['https://handoff.example/sitemap-posts.xml'], true)
      : xml(['https://handoff.example/blog/cargo-guide/']));
    r = await runs.checkHandoffPublished({ fetchFn });
    expect(r.marked).toContainEqual({ run_id: q.run_id, url: 'https://handoff.example/blog/cargo-guide/' });
    expect(runs.getRunRow(q.run_id).status).toBe('published');
  });

  it('also finds a post the client pasted into their admin, by the address its title makes', async () => {
    expect(runs.titleSlug("Air Freight in 2026: What's Driving Rates Higher—and How")).toBe('air-freight-in-2026-whats-driving-rates-higher-and-how');
    const c = makeClient({ target: 'handoff' });
    db.prepare("UPDATE crm_clients SET website_url = 'https://pasted.example' WHERE id = ?").run(c);
    runs.addBlogTopics(c, [{ topic: 'Pasted' }]);
    const [q] = runs.queueBlogRuns({ clientId: c, force: true });
    runs.claimBlogRuns('test', 1);
    runs.submitBlogDraft(draft(q.run_id, { slug: 'freight-means', title: "Freight Means Goods: India's Guide" }));
    await runs.approveBlogRun(q.run_id, null);
    const fetchFn = async () => ({ ok: true, text: async () => '<urlset><url><loc>https://pasted.example/blog/freight-means-goods-indias-guide-2</loc></url></urlset>' });
    const r = await runs.checkHandoffPublished({ fetchFn });
    expect(r.marked).toContainEqual({ run_id: q.run_id, url: 'https://pasted.example/blog/freight-means-goods-indias-guide-2' });
  });

  it('reports a sitemap that will not load instead of throwing', async () => {
    const c = makeClient({ target: 'handoff' });
    db.prepare("UPDATE crm_clients SET website_url = 'https://down.example' WHERE id = ?").run(c);
    runs.addBlogTopics(c, [{ topic: 'Down site' }]);
    const [q] = runs.queueBlogRuns({ clientId: c, force: true });
    runs.claimBlogRuns('test', 1);
    runs.submitBlogDraft(draft(q.run_id, { slug: 'down-post' }));
    await runs.approveBlogRun(q.run_id, null);
    const r = await runs.checkHandoffPublished({ fetchFn: async () => ({ ok: false, status: 503 }) });
    expect(r.problems.some((p) => p.client_id === c && /503/.test(p.error))).toBe(true);
  });

  it('won\'t mark sent a post that publishes by itself', async () => {
    const c = makeClient({ target: 'repo_file' });
    runs.addBlogTopics(c, [{ topic: 'Repo post' }]);
    const [q] = runs.queueBlogRuns({ clientId: c, force: true });
    runs.claimBlogRuns('test', 1);
    runs.submitBlogDraft(draft(q.run_id));
    await runs.approveBlogRun(q.run_id, null);
    expect(runs.markBlogRunSent(q.run_id, null).status).toBe(409);
  });
});

describe('the bots\' side and send to client', () => {
  const readyRun = () => {
    const c = makeClient();
    runs.addBlogTopics(c, [{ topic: 'Bot topic' }]);
    const [q] = runs.queueBlogRuns({ clientId: c, force: true });
    runs.claimBlogRuns('test', 1);
    runs.submitBlogDraft(draft(q.run_id));
    return { c, q };
  };

  it('stores Vesper\'s review without changing the status', () => {
    const { q } = readyRun();
    expect(runs.reviewBlogRun({ run_id: q.run_id, recommendation: 'approve' }).success).toBe(false);
    expect(runs.reviewBlogRun({ run_id: q.run_id, recommendation: 'publish', note: 'x' }).success).toBe(false);
    expect(runs.reviewBlogRun({ run_id: q.run_id, recommendation: 'needs-007', note: 'Check the tax claim', by: 'Vesper' }).success).toBe(true);
    const run = runs.getRunRow(q.run_id);
    expect([run.status, run.agent_recommendation, run.agent_reviewed_by]).toEqual(['ready', 'needs_007', 'Vesper']);
    expect(runs.listBlogRunsForAgents(['ready']).some(r => r.id === q.run_id && !('content' in r))).toBe(true);
    expect(runs.getBlogRunForAgent(q.run_id).content).toMatch(/A test post/);
  });

  it('sends a ready post to the client only when they have a portal', () => {
    const { c, q } = readyRun();
    expect(runs.sendBlogRunToClient(q.run_id, null).status).toBe(409);
    db.prepare("UPDATE crm_clients SET portal_token = 'test-token' WHERE id = ?").run(c);
    expect(runs.sendBlogRunToClient(q.run_id, null).status).toBe(200);
    expect(runs.getRunRow(q.run_id).status).toBe('client_review');
  });

  it('retries a failed run on the same topic', () => {
    const c = makeClient();
    runs.addBlogTopics(c, [{ topic: 'Retry me' }, { topic: 'Not this one' }]);
    const [q] = runs.queueBlogRuns({ clientId: c, force: true });
    runs.failBlogRun({ run_id: q.run_id, error: 'boom' });
    const r = runs.retryBlogRun({ run_id: q.run_id, by: 'Q' });
    expect(r.success).toBe(true);
    expect(r.data.queued[0].topic_id).toBe(q.topic_id);
    runs.failBlogRun({ run_id: r.data.queued[0].run_id, error: 'test cleanup' });
  });
});

describe('audio and markdown', () => {
  it('only accepts an mp3', () => {
    const c = makeClient();
    runs.addBlogTopics(c, [{ topic: 'Narrated' }]);
    const [q] = runs.queueBlogRuns({ clientId: c, force: true });
    runs.claimBlogRuns('test', 1);
    expect(runs.attachBlogAudio({ run_id: q.run_id, mp3_base64: Buffer.from('<html>').toString('base64') }).success).toBe(false);
    const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2048)]);
    expect(runs.attachBlogAudio({ run_id: q.run_id, mp3_base64: mp3.toString('base64') }).success).toBe(true);
    expect(runs.getRunRow(q.run_id).audio_url).toBe(`/audio/blog-run-${q.run_id}.mp3`);
  });

  it('escapes model output instead of passing markup through', () => {
    const html = markdownToHtml('# Hi\n\n<img src=x onerror=alert(1)> and [x](javascript:alert(1))');
    expect(html).not.toMatch(/<img src=x|javascript:/);
    expect(html).toMatch(/<h1>Hi<\/h1>/);
  });

  it('summarises for the health check', () => {
    const s = runs.blogRunSummary();
    expect(s).toHaveProperty('ready');
    expect(s).toHaveProperty('failed_last_24h');
  });
});
