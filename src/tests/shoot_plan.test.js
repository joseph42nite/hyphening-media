import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import db from '../../database.js';
import * as sp from '../services/shootPlan.js';
import router from '../routes/shootPlans.js';
import { KNOWN_EVENTS, executeEvent } from '../routes/webhooks.js';
import { buildPlanPrompt, parsePlan } from '../../scripts/lib/shootPlan.mjs';

const healthcare = JSON.parse(readFileSync(new URL('../../plugins/instagram-agent/healthcare.json', import.meta.url), 'utf8'));
const TODAY = '2026-12-23';

// One transaction, rolled back at the end: the local database is left as it was.
beforeAll(() => { db.exec('BEGIN'); db.prepare("UPDATE shoot_plans SET status = 'failed' WHERE status IN ('queued', 'running')").run(); });
afterAll(() => db.exec('ROLLBACK'));

const client = (over = {}) => {
  const c = { profile: 'general', group: null, active: 1, ...over };
  return Number(db.prepare("INSERT INTO crm_clients (name, client_type, is_active, blog_compliance_profile, client_group) VALUES (?, 'marketing', ?, ?, ?)")
    .run(`Shoot ${Math.random()}`, c.active, c.profile, c.group).lastInsertRowid);
};
const video = (clientId, v) => Number(db.prepare(`
  INSERT INTO marketing_content_tracker (client_id, platform, date, post_type, title, status, views, saves, skip_rate_pct, avg_watch_time_sec, metrics_synced_at, instagram_media_id)
  VALUES (?, 'instagram', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  .run(clientId, v.date, v.type || 'Reel', v.title, v.status || 'Posted', v.views ?? 0, v.saves ?? 0, v.skip ?? null, v.watch ?? null, v.views ? '2026-12-23' : null, v.media || null).lastInsertRowid);
const script = (clientId, title, status = 'Client Approved', month = '2026-06') => Number(db.prepare("INSERT INTO marketing_scripts (client_id, month, title, script_text, status) VALUES (?, ?, ?, 'words', ?)")
  .run(clientId, month, title, status).lastInsertRowid);

describe('performance', () => {
  it('compares with the usual, and flags what is too new to judge', () => {
    const c = client();
    video(c, { date: '2026-12-01', title: 'Hit', views: 4000, saves: 40 });
    video(c, { date: '2026-12-05', title: 'Normal', views: 1000 });
    video(c, { date: '2026-12-08', title: 'Flop', views: 200 });
    video(c, { date: '2026-12-22', title: 'Yesterday', views: 50 });
    const p = sp.videoPerformance(c, TODAY);
    expect(p.usual.views).toBe(1000);
    const by = Object.fromEntries(p.videos.map((v) => [v.title, v]));
    expect(by.Hit.times_usual).toBe(4);
    expect(by.Hit.saves_per_1000).toBe(10);
    expect(by.Yesterday.too_new).toBe(true);
    expect(p.recent_count).toBe(3);
  });

  it('leaves out rows that share one Instagram post, and says so', () => {
    const c = client();
    video(c, { date: '2026-10-25', title: 'Side Hustle', views: 1258, media: 'm1' });
    video(c, { date: '2026-10-26', title: 'Festive Sweets', views: 1258, media: 'm1' });
    video(c, { date: '2026-12-01', title: 'Clean', views: 500, media: 'm2' });
    video(c, { date: '2026-11-16', title: 'Bridge', views: 956, media: 'm3' });
    video(c, { date: '2026-10-21', title: 'Bridge ', views: 948, media: 'm3' });
    const p = sp.videoPerformance(c, TODAY);
    expect(p.videos.map((v) => v.title)).toEqual(['Clean', 'Bridge']); // one video logged twice counts once
    expect(p.data_notes[0]).toContain('Side Hustle');
  });
});

describe('dates', () => {
  it('starts after what is booked, on the weekdays already used', () => {
    const booked = ['2026-12-28', '2026-12-31', '2027-01-04', '2027-01-07', '2027-02-25']; // Mondays and Thursdays
    expect(sp.openDates('2027-01', booked, []).slice(0, 3)).toEqual(['2027-03-01', '2027-03-04', '2027-03-08']);
  });
  it('leaves a week to edit when nothing is booked', () => {
    expect(sp.openDates('2027-01', [], [])[0]).toBe('2027-01-08');
  });
  it('every listed day is real, in order, and in a listed year', () => {
    const d = JSON.parse(readFileSync(new URL('../data/contentDays.json', import.meta.url), 'utf8'));
    expect(d.days.map((x) => x.date)).toEqual([...d.days.map((x) => x.date)].sort());
    for (const x of d.days) {
      expect(new Date(`${x.date}T00:00:00Z`).toISOString().slice(0, 10)).toBe(x.date);
      expect(d.years).toContain(Number(x.date.slice(0, 4)));
      expect(d.sources[x.source], x.name).toBeTruthy();
    }
  });
});

describe('checking the result', () => {
  let facts; let hit; let waiting; let unused;
  beforeAll(() => {
    const c = client();
    hit = video(c, { date: '2026-12-01', title: 'Toothpaste tier list', views: 3000 });
    waiting = video(c, { date: '2026-12-28', title: 'Tearing chips packet with teeth', status: 'Client Approved' });
    unused = script(c, 'Wisdom teeth myths');
    script(c, 'Oral signs of diabetes', 'Client Rejected', '2026-12');
    facts = sp.shootFacts(c, '2027-01', TODAY);
  });
  const idea = (over) => ({ title: 'Mouthwash ranked by a dentist', hook: 'Your mouthwash is probably C tier.', formula_id: 7, based_on: [hit], date: facts.open_dates[1], ...over });
  const check = (raw, opts) => sp.normalizePlan(raw, facts, opts);

  it('sorts scripts into what can be reused and what the client refused', () => {
    expect(facts.approved_unused.map((s) => s.script_id)).toEqual([unused]);
    expect(facts.rejected.map((s) => s.title)).toEqual(['Oral signs of diabetes']);
    expect(facts.upcoming.map((u) => u.content_id)).toEqual([waiting]);
  });

  it('keeps a good idea with its date', () => {
    const { ideas } = check({ ideas: [idea()] });
    expect(ideas[0]).toMatchObject({ based_on: [hit], date: facts.open_dates[1], format: 'Reel' });
  });

  it('drops repeats, refused topics and ideas with nothing behind them', () => {
    const { ideas, result } = check({ ideas: [
      idea(), idea({ title: 'Toothpaste Tier List!' }), idea({ title: 'Oral signs of diabetes' }),
      idea({ title: 'Floss picks tested', based_on: [999999] }),
    ] });
    expect(ideas).toHaveLength(1);
    expect(result.dropped).toHaveLength(3);
  });

  it('reuses an approved script, but only a real one', () => {
    expect(check({ ideas: [idea({ title: 'Wisdom teeth myths', based_on: [], reuse_script_id: unused })] }).ideas[0].reuse_script.script_id).toBe(unused);
    expect(check({ ideas: [idea({ title: 'Braces for adults', based_on: [], reuse_script_id: 999999 })] })).toBeNull();
  });

  it('never books a taken or invented date, or the same date twice', () => {
    const { ideas } = check({ ideas: [
      idea({ date: '2026-12-28' }), idea({ title: 'Electric brush settings', date: '2027-01-02' }), idea({ title: 'Snacks ranked', date: 'soon' }),
    ] });
    const dates = ideas.map((i) => i.date);
    expect(new Set(dates).size).toBe(3);
    for (const d of dates) expect(facts.open_dates).toContain(d);
  });

  it('allows the run-up to a real holiday and ignores one we did not list', () => {
    const d = check({ ideas: [idea({ day: '2027-01-26', date: '2027-01-24', based_on: [] })] }).ideas[0];
    expect(d.day.name).toBe('Republic Day');
    expect(d.date).toBe('2027-01-24');
    expect(check({ ideas: [idea({ day: '2027-01-27' })] }).ideas[0].day).toBeNull();
  });

  it('drops hook types a clinic cannot use', () => {
    expect(check({ ideas: [idea({ formula_id: 26 })] }, { clinic: true })).toBeNull();
    expect(check({ ideas: [idea({ formula_id: 26 })] }).ideas).toHaveLength(1);
  });

  it('keeps cut notes only for videos waiting to be posted', () => {
    const { result } = check({ ideas: [idea()], cuts: [{ content_id: waiting, fix: 'Open on the bite' }, { content_id: hit, fix: 'x' }] });
    expect(result.cuts.map((c) => c.content_id)).toEqual([waiting]);
  });
});

describe('a run, from click to ideas', () => {
  it('queues once, claims with facts, stores ideas and remembers a dismissal', () => {
    const c = client({ group: 'healthcare' });
    const v = video(c, { date: '2026-12-01', title: 'Yes or no', views: 900 });
    expect(sp.queueShootPlan({ clientId: c, month: '2020-01' }).status).toBe(400);
    expect(sp.queueShootPlan({ clientId: client({ active: 0 }), month: '2099-01' }).status).toBe(400);
    const { plan } = sp.queueShootPlan({ clientId: c, month: '2099-01', notes: 'Push lasers' });
    expect(sp.queueShootPlan({ clientId: c, month: '2099-01' }).status).toBe(409);

    const job = executeEvent('claim_shoot_plans', { worker_id: 't', limit: 3 }).data.plans.find((p) => p.plan_id === plan.id);
    expect(job.compliance_profile).toBe('healthcare'); // from the client group, though the blog profile says general
    expect(job.facts.data_notes.join(' ')).toMatch(/No client voice/);

    // Dates move with the clock, so give the idea a script to stand on.
    const row = sp.getShootPlanRow(plan.id);
    const facts = JSON.parse(row.facts_json);
    facts.videos = [{ content_id: v, title: 'Yes or no', script: 'secret script' }];
    db.prepare('UPDATE shoot_plans SET facts_json = ? WHERE id = ?').run(JSON.stringify(facts), plan.id);
    const sent = executeEvent('submit_shoot_plan', { plan_id: plan.id, model: 'm', result: { summary: 's', ideas: [{ title: 'Hair loss quick fire', hook: 'Oil does not regrow hair.', based_on: [v] }] } });
    expect(sent.success).toBe(true);

    const done = sp.serializeShootPlan(sp.getShootPlanRow(plan.id));
    expect(done.status).toBe('ready');
    expect(JSON.stringify(done.facts)).not.toContain('secret script');
    sp.setIdeaStatus(done.ideas[0].id, 'dismissed');
    expect(sp.shootFacts(c, '2099-01').turned_down).toContain('Hair loss quick fire');
    expect(executeEvent('submit_shoot_plan', { plan_id: plan.id, result: {} }).success).toBe(false);
  });

  it('is signed in for staff and known to the webhook', () => {
    expect(router.stack.map((l) => l.name)).toContain('authenticate');
    for (const e of ['claim_shoot_plans', 'submit_shoot_plan', 'fail_shoot_plan', 'shoot_plan_log']) expect(KNOWN_EVENTS).toContain(e);
  });
});

describe('the prompt', () => {
  const job = (profile) => ({
    month: '2027-01', notes: 'Push lasers', client: { name: 'Clinic' }, compliance_profile: profile, onboarding: {},
    facts: { month: '2027-01', usual: {}, videos: [], upcoming: [], open_dates: [], days: [], approved_unused: [], rejected: [], other_scripts: [], turned_down: [], already_suggested: [], data_notes: [] },
  });
  it('carries clinic rules only for clinics', () => {
    expect(buildPlanPrompt(job('healthcare'), { healthcare })).toContain(healthcare.rules[0]);
    expect(buildPlanPrompt(job('general'), { healthcare })).not.toContain('Healthcare rules');
    expect(buildPlanPrompt(job('general'), { healthcare })).toContain('Push lasers');
  });
  it('refuses a draft with no ideas', () => {
    expect(parsePlan('nope').error).toBeTruthy();
    expect(parsePlan('{"ideas":[{"title":"x"}]}').error).toBeTruthy();
    expect(parsePlan('{"ideas":[{"title":"x","hook":"a\\nb"}]}').plan.ideas[0].hook).toBe('a b');
  });
});
