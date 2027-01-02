import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import db from '../../database.js';
import * as o from '../services/outreach.js';
import outreachRouter from '../routes/outreach.js';
import { gmailComposeUrl, sentBy } from '../../frontend/src/components/dashboard/outreachShared.js';

// One transaction, rolled back at the end: the local database is left as it was.
beforeAll(() => {
  db.exec('BEGIN');
  db.prepare("UPDATE outreach_runs SET status = 'done' WHERE status IN ('queued', 'running')").run();
  db.prepare('UPDATE crm_clients SET seo_enabled = 0').run();
});
afterAll(() => db.exec('ROLLBACK'));

const admin = { id: 900001, role: 'admin', email: 'jo@test' };
let clientId;
let staffA;
let staffB;

function user(name, role = 'ops_social_media_manager') {
  return db.prepare("INSERT INTO users (email, password_hash, name, role) VALUES (?, 'x', ?, ?)").run(`${name}-${Math.random()}@test`, name, role).lastInsertRowid;
}

const prospect = (n, extra = {}) => ({
  kind: 'broken_link', page_url: `https://blog${n}.example/resources`, site_domain: `blog${n}.example`, dead_url: 'https://rival.example/old',
  competitor_domain: 'rival.example', domain_rank: 300 + n, our_url: 'https://client.example/guide', reason: 'Resource list in our field',
  contact_email: `editor@blog${n}.example`, email_subject: 'A dead link on your resources page', email_body: 'Hi,\n...\nThanks,', ...extra,
});

describe('router', () => {
  it('authenticates every route', () => {
    expect(outreachRouter.stack.map(l => l.name)).toContain('authenticate');
  });
});

describe('a run, from queue to prospects', () => {
  let runId;

  it('queues one run per SEO-on client, never twice', () => {
    clientId = db.prepare("INSERT INTO crm_clients (name, client_type, is_active, seo_enabled, website_url) VALUES (?, 'marketing', 1, 1, 'https://client.example/')")
      .run(`Outreach client ${Math.random()}`).lastInsertRowid;
    const q = o.queueOutreachRuns({ clientId, by: 'Boothroyd' });
    expect(q.queued).toHaveLength(1);
    runId = q.queued[0].run_id;
    expect(o.queueOutreachRuns({ clientId }).skipped[0].reason).toMatch(/already queued/);
  });

  it('hands the worker its competitors and known pages', () => {
    db.prepare("INSERT INTO client_competitors (client_id, domain, url, status) VALUES (?, 'rival.example', 'https://rival.example', 'approved')").run(clientId);
    db.prepare("INSERT INTO client_competitors (client_id, domain, url, status) VALUES (?, 'maybe.example', 'https://maybe.example', 'discovered')").run(clientId);
    const job = o.claimOutreachRuns('test').find(j => j.run_id === runId);
    expect(job.competitors.map(c => c.domain)).toEqual(['rival.example']);
    expect(job.max_prospects).toBe(o.PROSPECTS_PER_RUN);
  });

  it('stores prospects with nobody on CC, adds a blog topic when we have no page, and files own dead pages as internal fixes', () => {
    o.setSetting('outreach_cc', 'deepanjan@hyphening.test, not-an-email, jo@hyphening.test', 'test');
    const r = o.submitOutreachResults({
      run_id: runId,
      prospects: [prospect(1), prospect(1), prospect(2, { our_url: null, proposed_topic: 'How to pick a creative agency' }), { kind: 'mention', page_url: 'nope' }],
      own_broken: [{ dead_url: 'https://client.example/old-page', linking_pages: ['https://a.example/x'] }],
      stats: { candidates: 9 }, cost_usd: 0.42,
    });
    expect(r.success).toBe(true);
    const rows = db.prepare('SELECT * FROM outreach_prospects WHERE client_id = ? ORDER BY id').all(clientId);
    expect(rows).toHaveLength(2); // the duplicate and the malformed one are dropped
    expect(rows[0]).toMatchObject({ status: 'to_approve', email_cc: null });
    expect(o.outreachCc()).toEqual(['deepanjan@hyphening.test', 'jo@hyphening.test']);
    expect(rows[1].blog_topic_id).toBeTruthy();
    expect(db.prepare('SELECT topic FROM blog_topics WHERE id = ?').get(rows[1].blog_topic_id).topic).toBe('How to pick a creative agency');
    const fix = db.prepare("SELECT * FROM seo_recommendations WHERE client_id = ? AND metric = 'Broken backlink target'").get(clientId);
    expect(fix.action_required).toMatch(/301 redirect from \/old-page/);
    expect(o.dataForSeoStatus().state).toBe('ok');
  });
});

describe('approval, sending and the outcome', () => {
  let id;
  beforeAll(() => {
    staffA = user('Asha');
    staffB = user('Bilal');
    id = db.prepare('SELECT id FROM outreach_prospects WHERE client_id = ? ORDER BY id LIMIT 1').get(clientId).id;
  });

  it('the social media manager rewords it while it waits, and it still waits', () => {
    const smm = { id: staffA, role: 'ops_social_media_manager', email: 'asha@test' };
    const before = db.prepare('SELECT * FROM outreach_prospects WHERE id = ?').get(id);
    const r = o.editProspect(id, { email_subject: 'Better subject', email_body: 'Hello there', contact_email: 'new@blog1.example', email_cc: 'x@evil.example', assigned_to: staffB, status: 'to_send' }, smm);
    expect(r.prospect).toMatchObject({ status: 'to_approve', email_subject: 'Better subject', email_body: 'Hello there', contact_email: 'new@blog1.example', email_cc: before.email_cc, assigned_to: before.assigned_to, approved_by: null });
    expect(o.editProspect(id, { email_body: '  ' }, smm).status).toBe(400);
    expect(o.editProspect(id, { contact_email: 'nope' }, smm).status).toBe(400);
    expect(o.editProspect(id, { email_body: 'x' }, { ...smm, role: 'cinematographer' }).status).toBe(403);
    expect(o.outreachReport(smm)).toMatchObject({ can_edit: true, admin: false });
  });

  it('nobody saves or approves over a version they have not seen', () => {
    expect(o.editProspect(id, { email_body: 'x', seen_at: '2020-01-01 00:00:00' }, admin).status).toBe(409);
    expect(o.approveProspect(id, { seen_at: '2020-01-01 00:00:00' }, admin).status).toBe(409);
  });

  it('the routes let the social media manager edit but not approve or reject', () => {
    const allowed = (method, path, role) => {
      const guard = outreachRouter.stack.find(l => l.route?.path === path && l.route.methods[method]).route.stack[0].handle;
      let ok = false;
      const res = { status: () => res, json: () => res };
      guard({ user: { id: 1, role } }, res, () => { ok = true; });
      return ok;
    };
    expect(allowed('patch', '/:id', 'ops_social_media_manager')).toBe(true);
    expect(allowed('patch', '/:id', 'cinematographer')).toBe(false);
    expect(allowed('patch', '/:id', 'ops_video_editor')).toBe(false);
    expect(allowed('post', '/:id/approve', 'ops_social_media_manager')).toBe(false);
    expect(allowed('post', '/:id/reject', 'ops_social_media_manager')).toBe(false);
  });

  it('is approved without picking a sender or a CC, and keeps 007\'s edits', () => {
    // A page opened before this change may still send both: they are ignored.
    const r = o.approveProspect(id, { assigned_to: staffA, email_cc: 'boss@main.test', email_subject: 'Edited subject' }, admin);
    expect(r.status).toBe(200);
    expect(r.prospect).toMatchObject({ status: 'to_send', email_subject: 'Edited subject', assigned_to: null, email_cc: null, approved_by: 'jo@test' });
    expect(o.editProspect(id, { email_body: 'Too late' }, { id: staffA, role: 'ops_social_media_manager' }).status).toBe(409);
  });

  it('opens in Gmail with no CC, even for an email stored with one', () => {
    const url = new URL(gmailComposeUrl({ contact_email: 'editor@blog.example', email_subject: 'Hi', email_body: 'Hello', email_cc: 'boss@main.test' }));
    expect(url.searchParams.get('to')).toBe('editor@blog.example');
    expect(url.searchParams.has('cc')).toBe(false);
    expect(url.href).not.toContain('main.test');
  });

  it('only the sender, an admin or the social media manager sees it and marks it sent', () => {
    const editor = { id: staffB, role: 'ops_video_editor' };
    expect(o.outreachReport(editor).prospects.map(p => p.id)).not.toContain(id);
    expect(o.markSent(id, editor).status).toBe(403);
    // Omkar's role sees and can act on every prospect, assigned to him or not.
    expect(o.outreachReport({ id: staffB, role: 'ops_social_media_manager' }).prospects.map(p => p.id)).toContain(id);
    expect(o.outreachReport({ id: staffB, role: 'ops_social_media_manager' }).admin).toBe(false);
    expect(o.markSent(id, { id: staffA, role: 'ops_social_media_manager' }).status).toBe(200);
    // Whoever marks it sent is recorded as the sender.
    const sent = o.outreachReport({ id: staffA, role: 'ops_video_editor' }).prospects.find(p => p.id === id);
    expect(sent).toMatchObject({ status: 'sent', assigned_to: staffA });
    expect(sentBy(sent)).toBe('Asha');
    expect(sentBy({ ...sent, sent_at: null })).toBeNull();
    expect(sentBy({ ...sent, mailbox_id: 1 })).toBeNull();
  });

  it('drafts a follow-up after 5 days, which needs approval again', () => {
    db.prepare("UPDATE outreach_prospects SET sent_at = datetime('now', '-6 days') WHERE id = ?").run(id);
    const run = o.queueOutreachRuns({ clientId }).queued[0].run_id;
    const job = o.claimOutreachRuns('test').find(j => j.run_id === run);
    expect(job.follow_ups.map(f => f.id)).toContain(id);
    o.submitOutreachResults({ run_id: run, follow_ups: [{ id, subject: 'Re: Edited subject', body: 'Just checking in.\nThanks,' }] });
    expect(db.prepare('SELECT status FROM outreach_prospects WHERE id = ?').get(id).status).toBe('follow_up_to_approve');
    o.approveProspect(id, {}, admin);
    o.markSent(id, admin);
    expect(db.prepare('SELECT status, follow_up_count FROM outreach_prospects WHERE id = ?').get(id)).toEqual({ status: 'sent', follow_up_count: 1 });
  });

  it('a win needs the live page', () => {
    expect(o.markOutcome(id, { outcome: 'won' }, admin).status).toBe(400);
    expect(o.markOutcome(id, { outcome: 'won', live_url: 'https://blog1.example/resources' }, admin).status).toBe(200);
    expect(o.outreachSummaryText()).toMatch(/1 won/);
  });
});

describe('when DataForSEO fails, it says so', () => {
  it('records the kind and shows it as a problem in the brief', () => {
    const run = o.queueOutreachRuns({ clientId }).queued[0].run_id;
    o.claimOutreachRuns('test');
    o.failOutreachRun({ run_id: run, failure_kind: 'dataforseo_funds' });
    const s = o.dataForSeoStatus();
    expect(s.state).toBe('funds');
    expect(s.message).toMatch(/top up/);
    expect(o.outreachSummaryText()).toMatch(/DataForSEO PROBLEM: .*top up/);
  });
});

describe('PR: quote requests and article pitches', () => {
  let prClient;
  let quoteId;
  const smm = { id: 900002, role: 'ops_social_media_manager', email: 'omkar@test' };
  beforeAll(() => {
    prClient = db.prepare(`INSERT INTO crm_clients (name, client_type, is_active, seo_enabled, website_url, blog_review_required, blog_compliance_profile, brand_audience_expertise, brand_niche_keywords)
      VALUES (?, 'marketing', 1, 1, 'https://derm.example/', 'clinician', 'healthcare', 'Dermatologist, hair loss and acne', '["hair fall", "acne scars"]')`)
      .run(`Derm client ${Math.random()}`).lastInsertRowid;
  });

  it('the video editor login is the only staff role left out', () => {
    expect(o.OUTREACH_ROLES).toEqual(expect.arrayContaining(['admin', 'super_admin', 'ops_social_media_manager', 'cinematographer']));
    expect(o.OUTREACH_ROLES).not.toContain('ops_video_editor');
  });

  it('a pasted request waits for the Mac, which gets the expert and the request', () => {
    expect(o.addQuoteRequest({ client_id: prClient, request_text: 'too short' }, smm).status).toBe(400);
    const r = o.addQuoteRequest({
      client_id: prClient, source: 'qwoted', url: 'https://qwoted.example/requests/1', outlet: 'Healthshots',
      contact_name: 'Priya', deadline: '2026-12-05',
      request_text: 'Looking for a dermatologist on why hair fall rises in winter and three things readers can do about it.',
    }, smm);
    expect(r.status).toBe(200);
    expect(r.prospect).toMatchObject({ kind: 'quote_request', status: 'drafting', site_domain: 'Healthshots', requested_by: 'omkar@test' });
    quoteId = r.prospect.id;
    // No link: it still gets a unique id.
    expect(o.addQuoteRequest({ client_id: prClient, source: 'email', request_text: 'A second request without any link, about acne scars in teenagers.' }, smm).prospect.page_url).toMatch(/^quote:/);

    const claimed = o.claimQuoteDrafts('test');
    const job = claimed.find(j => j.id === quoteId);
    expect(job.expert).toMatchObject({ compliance_profile: 'healthcare', expertise: 'Dermatologist, hair loss and acne' });
    expect(job.deadline).toBe('2026-12-05');
    expect(o.claimQuoteDrafts('test').map(j => j.id)).not.toContain(quoteId); // claimed: not handed out twice
  });

  it('a draft goes to To approve; a failure retries once, then goes there with the error', () => {
    o.submitQuoteDrafts({ drafts: [{ id: quoteId, relevant: true, reason: 'In her field', email_subject: 'Re: winter hair fall', email_body: 'Answer\nThanks,', our_url: 'https://derm.example/about' }] });
    expect(db.prepare('SELECT status, email_subject, our_url FROM outreach_prospects WHERE id = ?').get(quoteId))
      .toEqual({ status: 'to_approve', email_subject: 'Re: winter hair fall', our_url: 'https://derm.example/about' });

    const other = db.prepare("SELECT id FROM outreach_prospects WHERE client_id = ? AND page_url LIKE 'quote:%'").get(prClient).id;
    o.submitQuoteDrafts({ failed: [{ id: other, error: 'timeout' }] });
    expect(db.prepare('SELECT status FROM outreach_prospects WHERE id = ?').get(other).status).toBe('drafting');
    o.submitQuoteDrafts({ failed: [{ id: other, error: 'timeout again' }] });
    expect(db.prepare('SELECT status, draft_error FROM outreach_prospects WHERE id = ?').get(other)).toEqual({ status: 'to_approve', draft_error: 'timeout again' });
  });

  it('for a client who reviews, 007\'s approval sends it to the portal; changes come back to 007', () => {
    const r = o.approveProspect(quoteId, {}, admin);
    expect(r.prospect.status).toBe('client_review');
    expect(o.clientReviews(prClient).map(x => x.id)).toContain(quoteId);
    expect(o.clientReviews(clientId).map(x => x.id)).not.toContain(quoteId); // another client's portal never sees it

    expect(o.clientRequestChanges(quoteId, prClient, '').status).toBe(400);
    expect(o.clientRequestChanges(quoteId, prClient, 'Say "may help", not "will fix"').status).toBe(200);
    expect(db.prepare('SELECT status, client_note FROM outreach_prospects WHERE id = ?').get(quoteId))
      .toEqual({ status: 'to_approve', client_note: 'Say "may help", not "will fix"' });

    o.approveProspect(quoteId, {}, admin);
    expect(o.clientApproveProspect(quoteId, clientId, {}).status).toBe(404);
    expect(o.clientApproveProspect(quoteId, prClient, { email_body: 'Her own words\nThanks,' }).status).toBe(200);
    expect(db.prepare('SELECT status, email_body FROM outreach_prospects WHERE id = ?').get(quoteId)).toEqual({ status: 'to_send', email_body: 'Her own words\nThanks,' });
  });

  it('a run takes article pitches and hands the worker the topics; link asks skip the client', () => {
    const run = o.queueOutreachRuns({ clientId: prClient }).queued[0].run_id;
    const job = o.claimOutreachRuns('test').find(j => j.run_id === run);
    expect(job.pitch_keywords).toEqual(['hair fall', 'acne scars']);
    expect(job.expert.compliance_profile).toBe('healthcare');
    o.submitOutreachResults({ run_id: run, prospects: [
      prospect(7, { kind: 'article_pitch', page_url: 'https://mag.example/winter-hair', site_domain: 'mag.example', published_at: '2026-11-20', contact_name: 'Ria' }),
      prospect(8, { kind: 'quote_request', page_url: 'https://sneaky.example/' }), // never from a run
      prospect(9, { page_url: 'https://links.example/list' }),
    ] });
    const rows = db.prepare('SELECT kind, published_at, page_url FROM outreach_prospects WHERE client_id = ? AND run_id = ?').all(prClient, run);
    expect(rows.map(x => x.kind).sort()).toEqual(['article_pitch', 'broken_link']);
    expect(rows.find(x => x.kind === 'article_pitch').published_at).toBe('2026-11-20');
    expect(o.needsClientReview(prClient, 'broken_link')).toBe(false);
    expect(o.needsClientReview(prClient, 'article_pitch')).toBe(true);
    expect(o.needsClientReview(clientId, 'article_pitch')).toBe(false); // no review set for that client
  });

  it('the brief counts each kind from sent to won', () => {
    o.markSent(quoteId, admin);
    expect(o.outreachSummaryText()).toMatch(/quote_request 1 → 0 → 0/);
  });
});
