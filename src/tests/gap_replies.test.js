import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import db from '../../database.js';
import { addGapsFromRun, listGaps } from '../services/audienceGaps.js';
import { askForReply, listReplies, removeReply, replyPace, updateReply } from '../services/gapReplies.js';
import { askGapReply, cardsFor, claimGrowthRuns, failGrowthRun, queueGrowthRun, submitGrowthResult } from '../services/growth.js';
import { buildPrompt, checkResult } from '../../scripts/lib/growthPrompts.mjs';

beforeAll(() => { db.exec('BEGIN'); db.exec("UPDATE growth_runs SET status = 'cancelled' WHERE status IN ('queued', 'running')"); });
afterAll(() => db.exec('ROLLBACK'));

const POST = 'https://www.quora.com/how-to-track';
let n = 0;
function setup({ verdict = 'solved', group = 'b2b_saas' } = {}) {
  const name = `Acme${++n}`;
  const id = Number(db.prepare("INSERT INTO crm_clients (name, client_type, is_active, website_url, client_group, brand_taboo_phrases) VALUES (?, 'marketing', 1, ?, ?, '[\"game changer\"]')")
    .run(name, `https://www.${name.toLowerCase()}.test`, group).lastInsertRowid);
  addGapsFromRun(id, null, [{ question: 'How do I track it?', urls: [POST], verdict, why: 'w', proof: 'Live tracking', proof_url: `https://${name.toLowerCase()}.test/tracking`, angle: 'a' }]);
  return { id, name, gap: listGaps(id)[0].id };
}
const claim = (id) => claimGrowthRuns('test', 5).find((j) => j.client.id === id);
const answer = (job, more = {}) => submitGrowthResult({ run_id: job.run_id, result: { replies: job.posts.map((p) => ({ reply_id: p.reply_id, read: true, body: 'Use the tracking number.', ...more })) } });
/** Ask, let the worker answer, and give back the reply. */
function drafted(c, more) {
  expect(askForReply(c.id, c.gap, { url: POST }).status).toBe(200);
  answer(claim(c.id), more);
  return listReplies(c.id)[0];
}

describe('gap replies', () => {
  it('drafts a reply with a tagged link where we solve it', () => {
    const c = setup();
    const r = drafted(c, { body: `Ask for the number. I work with ${c.name}, which shows it live.\n\n{{link}}`, link_allowed: true, link_url: 'https://evil.test/x', post_title: 'T', post_date: '2026-11' });
    expect(r).toMatchObject({ status: 'draft', can_post: true, post_title: 'T', post_date: '2026-11', checks: [] });
    expect(r.body).toContain(`https://${c.name.toLowerCase()}.test/tracking?utm_source=quora.com&utm_medium=community&utm_campaign=gap-${c.gap}`);
    expect(r.body).not.toContain('evil');
  });

  it('adds no link where it is not allowed or not offered', () => {
    expect(drafted(setup(), { body: 'Help.\n\n{{link}}' }).body).toBe('Help.');
    expect(drafted(setup({ verdict: 'could_solve' }), { body: 'Help.\n\n{{link}}', link_allowed: true }).body).toBe('Help.');
  });

  it('always says who we are when it names the client', () => {
    const c = setup();
    const r = drafted(c, { body: `Try ${c.name}, it is great.` });
    expect(r.body).toContain(`Disclosure: I work with ${c.name}`);
    const bad = updateReply(c.id, r.id, { body: `Try ${c.name}, it is great.` }).reply;
    expect(bad.can_post).toBe(false);
    expect(bad.checks[0]).toMatchObject({ stop: true, text: expect.stringContaining('who we are') });
    expect(updateReply(c.id, r.id, { body: `I'm part of the team at ${c.name}.` }).reply.can_post).toBe(true);
    expect(updateReply(c.id, r.id, { body: 'It is a game changer.' }).reply.can_post).toBe(false);
  });

  it('asks for the post when it could not be read, and uses a pasted one', () => {
    const c = setup();
    const r = drafted(c, { read: false, body: 'A guess' });
    expect(r).toMatchObject({ status: 'needs_post', body: null, can_post: false });
    askForReply(c.id, c.gap, { url: POST, post_text: 'Where is my parcel?' });
    const job = claim(c.id);
    expect(job.posts[0].pasted_text).toBe('Where is my parcel?');
    answer(job, { read: false });
    expect(listReplies(c.id)).toHaveLength(1);
    expect(listReplies(c.id)[0].status).toBe('draft');
  });

  it('puts waiting posts in one run, and the ones that came later in the next', () => {
    const c = setup();
    askForReply(c.id, c.gap, { url: POST });
    expect(askForReply(c.id, c.gap, { url: 'https://reddit.com/r/x/1' }).status).toBe(200);
    const job = claim(c.id);
    expect(job.posts).toHaveLength(2);
    expect(askForReply(c.id, c.gap, { url: POST }).status).toBe(409);
    askForReply(c.id, c.gap, { url: 'https://reddit.com/r/x/2' });
    failGrowthRun({ run_id: job.run_id, error: 'boom' });
    expect(listReplies(c.id).map((r) => r.status)).toEqual(['failed', 'failed', 'queued']);
    const next = claim(c.id);
    expect(next.posts.map((p) => p.url)).toEqual(['https://reddit.com/r/x/2']);
    submitGrowthResult({ run_id: next.run_id, result: { replies: [] } });
    expect(listReplies(c.id)[2].status).toBe('failed');
    expect(claim(c.id)).toBeUndefined();
  });

  it('ignores answers for posts the run was not given', () => {
    const a = setup();
    const r = drafted(a);
    const b = setup();
    askForReply(b.id, b.gap, { url: POST });
    const job = claim(b.id);
    submitGrowthResult({ run_id: job.run_id, result: { replies: [{ reply_id: r.id, read: true, body: 'Overwritten' }] } });
    expect(listReplies(a.id)[0].body).toBe('Use the tracking number.');
  });

  it('records what a person posted, and counts the week', () => {
    const c = setup();
    const r = drafted(c);
    expect(updateReply(c.id, r.id, { posted: true, posted_url: 'javascript:alert(1)' }).status).toBe(400);
    expect(updateReply(c.id, r.id, { posted: true, posted_url: 'https://quora.com/a/1' }, 'me').reply).toMatchObject({ status: 'posted', posted_by: 'me' });
    expect(replyPace(c.id).posted_this_week).toBe(1);
    expect(askForReply(c.id, c.gap, { url: POST }).status).toBe(409);
    expect(removeReply(c.id, r.id).status).toBe(409);
    expect(updateReply(c.id, r.id, { posted: false }).reply.status).toBe('draft');
    expect(updateReply(setup().id, r.id, { body: 'x' }).status).toBe(404);
  });

  it('removing the last waiting one cancels its run', () => {
    const c = setup();
    const r = askForReply(c.id, c.gap, { url: POST }).reply;
    expect(removeReply(c.id, r.id).status).toBe(200);
    expect(claim(c.id)).toBeUndefined();
  });

  it('refuses bad links, questions not for us, clinics and clients not set up', () => {
    const c = setup();
    expect(askForReply(c.id, c.gap, { url: 'javascript:alert(1)' }).status).toBe(400);
    expect(askForReply(c.id, c.gap, { url: `https://${c.name.toLowerCase()}.test/a` }).status).toBe(400);
    const not = setup({ verdict: 'not_for_us' });
    expect(askForReply(not.id, not.gap, { url: POST }).status).toBe(409);
    const clinic = setup({ group: 'healthcare' });
    expect(askGapReply(clinic.id, clinic.gap, { url: POST }, 'me').error).toMatch(/healthcare/);
    expect(askGapReply(c.id, c.gap, { url: POST }, 'me').missing.map((m) => m.key)).toContain('brain:product_overview');
    expect(cardsFor(c.id, 'gaps').map((x) => x.key)).toEqual(['audience_gaps']);
    expect(queueGrowthRun(c.id, 'gap_replies').status).toBe(404);
  });

  it('has a prompt and a check', () => {
    expect(buildPrompt({ card_key: 'gap_replies', client: { name: 'X' } })).toMatch(/I work with X/);
    expect(checkResult('gap_replies', {})).toMatch(/replies/);
    expect(checkResult('gap_replies', { replies: [] })).toBeNull();
  });
});
