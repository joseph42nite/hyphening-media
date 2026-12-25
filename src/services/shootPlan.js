/**
 * Shoot plan: once a month, what worked, what to film, which cuts to fix.
 *
 * Staff queue it from the Script Tracker; scripts/ig_worker.mjs claims it over
 * the signed webhook (claim_shoot_plans), writes it with the instagram-agent
 * skills and posts it back (submit_shoot_plan). Same pull model as reelLab.js.
 *
 * The model is not trusted with facts: it may point at a video, a script or a
 * holiday by id or date, and normalizePlan drops anything we did not give it.
 * Suggestions only: nothing here writes to the calendar, portal or Instagram.
 */

import { readFileSync } from 'fs';
import db from '../../database.js';
import { buildBlogConfig } from './blogPipeline.js';
import { getBrain, renderBrainMarkdown } from './clientBrain.js';

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const CONTENT_DAYS = readJson('../data/contentDays.json');
const HEALTHCARE = readJson('../../plugins/instagram-agent/healthcare.json');

export const STALE_MINUTES = 30;
const RECENT_DAYS = 31;    // "the last month"
const BASELINE_DAYS = 120; // what is normal for this account
const SETTLE_DAYS = 3;     // a newer reel is still collecting views
const EDIT_DAYS = 7;       // a video filmed on day 1 is not posted before this
const MAX_IDEAS = 10;
const MAX_LOG_CHARS = 8000;
const VIDEO_TYPES = "('reel', 'short', 'youtube')";

const parse = (s, fallback) => { if (s == null) return fallback; try { return JSON.parse(s); } catch { return fallback; } };
const clean = (v, max) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null; };
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (day, n) => iso(new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000));
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const weekday = (day) => new Date(`${day}T00:00:00Z`).getUTCDay();
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && iso(new Date(`${v}T00:00:00Z`)) === v;
// The team works in India: "today" is the IST date.
const todayIst = () => iso(new Date(Date.now() + 330 * 60000));

const median = (xs) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// ------------------------------------------------------------ the facts

/** Posted videos with synced numbers, and the rows left out because their numbers can't be trusted. */
export function videoPerformance(clientId, today = todayIst()) {
  const all = db.prepare(`
    SELECT t.id, t.title, t.date, t.post_type, t.instagram_media_id, t.views, t.saves, t.shares, t.avg_watch_time_sec, t.skip_rate_pct,
           t.youtube_views, t.youtube_avg_view_pct, s.hook_formula, s.script_text
    FROM marketing_content_tracker t
    LEFT JOIN marketing_content_script_relation r ON r.content_id = t.id
    LEFT JOIN marketing_scripts s ON s.id = r.script_id
    WHERE t.client_id = ? AND t.status = 'Posted' AND t.metrics_synced_at IS NOT NULL
      AND (t.views > 0 OR t.youtube_views > 0) AND LOWER(COALESCE(t.post_type, '')) IN ${VIDEO_TYPES}
      AND t.date >= ? AND t.date <= ?
    GROUP BY t.id ORDER BY t.date DESC, t.id DESC
  `).all(clientId, addDays(today, -BASELINE_DAYS), today);

  // Two rows on one Instagram post carry the same numbers, and we can't tell which title they belong to.
  const byMedia = new Map();
  for (const r of all) if (r.instagram_media_id) byMedia.set(r.instagram_media_id, [...(byMedia.get(r.instagram_media_id) || []), r]);
  // The same title twice is one video logged twice: keep the newest row.
  const groups = [...byMedia.values()].filter((g) => g.length > 1);
  const oneTitle = (g) => new Set(g.map((r) => (r.title || '').trim().toLowerCase())).size === 1;
  const shared = groups.filter((g) => !oneTitle(g));
  const left = new Set([...shared.flat(), ...groups.filter(oneTitle).flatMap((g) => g.slice(1))].map((r) => r.id));
  const rows = all.filter((r) => !left.has(r.id));

  const settled = rows.filter((r) => daysBetween(r.date, today) >= SETTLE_DAYS);
  const usual = {
    views: median(settled.map((r) => r.views).filter((v) => v > 0)),
    skip_rate_pct: median(settled.map((r) => r.skip_rate_pct).filter((v) => v != null)),
    avg_watch_sec: median(settled.map((r) => r.avg_watch_time_sec).filter((v) => v != null)),
  };
  const per1000 = (n, v) => (v > 0 ? Math.round(((n || 0) / v) * 10000) / 10 : null);
  const videos = rows.map((r) => ({
    content_id: r.id, title: (r.title || '').trim(), date: r.date, format: r.post_type,
    views: r.views || null, times_usual: usual.views && r.views ? Math.round((r.views / usual.views) * 10) / 10 : null,
    skip_rate_pct: r.skip_rate_pct, avg_watch_sec: r.avg_watch_time_sec,
    saves_per_1000: per1000(r.saves, r.views), shares_per_1000: per1000(r.shares, r.views),
    youtube_views: r.youtube_views || null, youtube_watched_pct: r.youtube_avg_view_pct,
    recent: daysBetween(r.date, today) <= RECENT_DAYS, too_new: daysBetween(r.date, today) < SETTLE_DAYS,
    hook_formula: r.hook_formula || null, script: (r.script_text || '').replace(/\s+/g, ' ').trim().slice(0, 700),
  }));
  return {
    usual, videos,
    recent_count: videos.filter((v) => v.recent && !v.too_new).length,
    data_notes: shared.map((g) => `${g.map((r) => `"${(r.title || '').trim()}" (${r.date})`).join(' and ')} point at the same Instagram post, so their numbers were left out. Correct the link on the wrong one.`),
  };
}

/** Free posting days after what is already booked, on the weekdays this client posts. */
export function openDates(month, booked, posted, count = 14) {
  const tally = (days) => {
    const n = Array(7).fill(0);
    for (const d of days) n[weekday(d)]++;
    return n.map((c, i) => [c, i]).filter(([c]) => c > 0).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, 2).map(([, i]) => i);
  };
  let days = tally(booked.length >= 4 ? booked : posted);
  if (days.length < 2) days = [2, 5];
  const taken = new Set(booked);
  const last = booked.length ? [...booked].sort().pop() : null;
  let day = addDays(`${month}-01`, EDIT_DAYS);
  if (last && last >= day) day = addDays(last, 1);
  const out = [];
  for (; out.length < count; day = addDays(day, 1)) if (days.includes(weekday(day)) && !taken.has(day)) out.push(day);
  return out;
}

export function contentDays(from, to) {
  return CONTENT_DAYS.days.filter((d) => d.date >= from && d.date <= to).map(({ date, name, kind, note }) => ({ date, name, kind: kind || 'holiday', note: note || null }));
}

/** Everything a plan is written from. */
export function shootFacts(clientId, month, today = todayIst()) {
  const perf = videoPerformance(clientId, today);
  const upcoming = db.prepare(`
    SELECT t.id AS content_id, t.title, t.date, t.post_type AS format, t.status, COALESCE(s.script_text, t.script) AS script
    FROM marketing_content_tracker t
    LEFT JOIN marketing_content_script_relation r ON r.content_id = t.id
    LEFT JOIN marketing_scripts s ON s.id = r.script_id
    WHERE t.client_id = ? AND t.status NOT IN ('Posted', 'Client Rejected') AND t.date >= ? AND LOWER(COALESCE(t.post_type, '')) IN ${VIDEO_TYPES}
    GROUP BY t.id ORDER BY t.date
  `).all(clientId, today).map((r) => ({ ...r, title: (r.title || '').trim(), script: (r.script || '').replace(/\s+/g, ' ').trim().slice(0, 900) }));

  const scripts = db.prepare(`
    SELECT s.id AS script_id, s.title, s.month, COALESCE(t.status, s.status) AS status, COALESCE(t.client_comments, s.client_comments) AS comments, t.id AS content_id
    FROM marketing_scripts s
    LEFT JOIN marketing_content_script_relation r ON r.script_id = s.id
    LEFT JOIN marketing_content_tracker t ON t.id = r.content_id
    WHERE s.client_id = ? GROUP BY s.id ORDER BY s.id DESC LIMIT 200
  `).all(clientId).map((s) => ({ ...s, title: (s.title || '').trim() }));
  const pick = (s) => ({ script_id: s.script_id, title: s.title, month: s.month });
  const ideas = db.prepare("SELECT title, status FROM shoot_plan_ideas WHERE client_id = ? AND (status != 'open' OR plan_id = (SELECT MAX(id) FROM shoot_plans WHERE client_id = ? AND status = 'ready')) ORDER BY id DESC LIMIT 100").all(clientId, clientId);

  const booked = [...new Set(upcoming.map((u) => u.date))];
  const dates = openDates(month, booked, perf.videos.map((v) => v.date));
  const end = addDays(dates[dates.length - 1], 7);
  const notes = [...perf.data_notes];
  if (perf.recent_count < 6) notes.push(`Only ${perf.recent_count} video${perf.recent_count === 1 ? '' : 's'} from the last month ha${perf.recent_count === 1 ? 's' : 've'} settled numbers. Treat the patterns as leads.`);
  if (!CONTENT_DAYS.years.includes(Number(end.slice(0, 4)))) notes.push(`The holiday list has no ${end.slice(0, 4)} dates yet (src/data/contentDays.json).`);

  return {
    today, month, usual: perf.usual, videos: perf.videos, upcoming,
    open_dates: dates, days: contentDays(`${month}-01`, end),
    approved_unused: scripts.filter((s) => !s.content_id && s.status === 'Client Approved').map(pick),
    rejected: scripts.filter((s) => s.status === 'Client Rejected').map((s) => ({ title: s.title, comments: s.comments || null })),
    other_scripts: scripts.filter((s) => !['Client Rejected'].includes(s.status) && !(!s.content_id && s.status === 'Client Approved')).map((s) => s.title),
    turned_down: ideas.filter((i) => i.status === 'dismissed').map((i) => i.title),
    already_suggested: ideas.filter((i) => i.status !== 'dismissed').map((i) => i.title),
    data_notes: notes,
  };
}

// ------------------------------------------------------------ the queue

export const getShootPlanRow = (id) => db.prepare('SELECT * FROM shoot_plans WHERE id = ?').get(id);

export function serializeShootPlan(row) {
  if (!row) return null;
  const facts = parse(row.facts_json, null);
  const ideas = db.prepare('SELECT id, title, idea_json, status FROM shoot_plan_ideas WHERE plan_id = ? ORDER BY id').all(row.id)
    .map((i) => ({ ...parse(i.idea_json, {}), id: i.id, title: i.title, status: i.status }));
  return {
    id: row.id, client_id: row.client_id, month: row.month, notes: row.notes, status: row.status, model: row.model, error: row.error,
    log: row.log ? row.log.split('\n').filter(Boolean) : [], result: parse(row.result_json, null), ideas,
    // The numbers on screen come from here, never from the model's text.
    facts: facts && {
      usual: facts.usual, days: facts.days, data_notes: facts.data_notes,
      videos: facts.videos.map(({ script, ...v }) => v), upcoming: facts.upcoming.map(({ script, ...u }) => u),
    },
    created_at: row.created_at, started_at: row.started_at, finished_at: row.finished_at,
  };
}

export function failStaleShootPlans() {
  return db.prepare(`
    UPDATE shoot_plans SET status = 'failed', error = 'The worker stopped before finishing (timed out). Try again.',
      finished_at = datetime('now'), updated_at = datetime('now')
    WHERE status = 'running' AND started_at < datetime('now', ?)
  `).run(`-${STALE_MINUTES} minutes`).changes;
}

/** Validate and queue. One in flight per client. Returns { plan } or { status, error }. */
export function queueShootPlan({ clientId, month, notes = null, requestedBy = null }) {
  const client = db.prepare('SELECT id, is_active FROM crm_clients WHERE id = ?').get(clientId);
  if (!client) return { status: 404, error: 'Client not found' };
  if (!client.is_active) return { status: 400, error: 'This client is not active' };
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) return { status: 400, error: 'month must be YYYY-MM' };
  if (month < todayIst().slice(0, 7)) return { status: 400, error: 'Pick this month or a later one' };
  failStaleShootPlans();
  const open = db.prepare("SELECT id FROM shoot_plans WHERE client_id = ? AND status IN ('queued', 'running')").get(clientId);
  if (open) return { status: 409, error: `Shoot plan #${open.id} is already in progress for this client` };
  const id = db.prepare('INSERT INTO shoot_plans (client_id, month, notes, requested_by) VALUES (?, ?, ?, ?)')
    .run(clientId, month, clean(notes, 2000), clean(requestedBy, 200)).lastInsertRowid;
  return { plan: serializeShootPlan(getShootPlanRow(id)) };
}

export function listShootPlans(clientId, limit = 6) {
  return db.prepare('SELECT * FROM shoot_plans WHERE client_id = ? ORDER BY id DESC LIMIT ?')
    .all(clientId, Math.min(Math.max(parseInt(limit, 10) || 6, 1), 24)).map(serializeShootPlan);
}

/** A clinic by either setting: a dental client left on 'general' still gets the healthcare rules. */
export function isClinic(clientId) {
  const c = db.prepare('SELECT blog_compliance_profile AS p, client_group AS g FROM crm_clients WHERE id = ?').get(clientId);
  return c?.p === 'healthcare' || c?.g === 'healthcare';
}

function buildJob(plan) {
  const config = buildBlogConfig(plan.client_id);
  const ig = db.prepare('SELECT ig_on_camera_style, ig_signature_phrases FROM crm_clients WHERE id = ?').get(plan.client_id) || {};
  const brain = getBrain(plan.client_id);
  const facts = shootFacts(plan.client_id, plan.month);
  const voiceSet = ['brand_audience_primary', 'brand_positioning', 'brand_editorial_do', 'brand_editorial_dont']
    .some((f) => { const v = config?.onboarding?.[f]; return Array.isArray(v) ? v.length : !!v; });
  if (!voiceSet && !brain?.version) facts.data_notes.push('No client voice on file (Onboarding and Client Brain are empty), so ideas lean only on past videos.');
  db.prepare('UPDATE shoot_plans SET facts_json = ? WHERE id = ?').run(JSON.stringify(facts), plan.id);
  return {
    plan_id: plan.id, month: plan.month, notes: plan.notes, facts,
    client: { id: plan.client_id, name: config?.client.name ?? null, is_active: config?.client.is_active ?? false },
    compliance_profile: isClinic(plan.client_id) ? 'healthcare' : 'general',
    onboarding: config?.onboarding || {},
    instagram_voice: { on_camera_style: ig.ig_on_camera_style || null, signature_phrases: ig.ig_signature_phrases || null },
    brain: brain?.version ? String(renderBrainMarkdown(plan.client_id) || '').slice(0, 12000) : null,
  };
}

export function claimShootPlans(worker = 'local', limit = 1) {
  failStaleShootPlans();
  const ids = db.transaction(() => db.prepare("SELECT id FROM shoot_plans WHERE status = 'queued' ORDER BY id LIMIT ?").all(limit)
    .filter((r) => db.prepare("UPDATE shoot_plans SET status = 'running', worker = ?, started_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status = 'queued'")
      .run(String(worker).slice(0, 100), r.id).changes === 1).map((r) => r.id))();
  return ids.map((id) => buildJob(getShootPlanRow(id)));
}

// ------------------------------------------------------------ the result

const words = (t) => new Set(String(t || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/)
  .filter((w) => w.length > 2 && !['the', 'and', 'for', 'you', 'your', 'with', 'reel', 'does', 'why', 'how', 'what'].includes(w)));
/** Same title in other words. Short titles need an exact match of their words. */
export function sameIdea(a, b) {
  const x = words(a); const y = words(b);
  if (!x.size || !y.size) return false;
  const both = [...x].filter((w) => y.has(w)).length;
  return both / (x.size + y.size - both) >= 0.7;
}

/** Keep what the facts support; say what was dropped and why. Returns { result, ideas } or null. */
export function normalizePlan(raw, facts, { clinic = false } = {}) {
  if (!raw || typeof raw !== 'object' || !facts) return null;
  const videoIds = new Set(facts.videos.map((v) => v.content_id));
  const upcoming = new Map(facts.upcoming.map((u) => [u.content_id, u]));
  const unused = new Map(facts.approved_unused.map((s) => [s.script_id, s]));
  const dayByDate = new Map(facts.days.map((d) => [d.date, d]));
  const list = (v) => (Array.isArray(v) ? v : []);
  const dropped = [];

  const lessons = (v) => list(v).filter((l) => videoIds.has(l?.content_id) && str(l?.lesson, 1)).slice(0, 5)
    .map((l) => ({ content_id: l.content_id, lesson: str(l.lesson, 400) }));

  const known = [...facts.videos, ...facts.upcoming, ...facts.rejected].map((x) => x.title)
    .concat(facts.other_scripts, facts.turned_down, facts.already_suggested);
  const free = [...facts.open_dates];
  const used = new Set(facts.upcoming.map((u) => u.date));
  const earliest = addDays(`${facts.month}-01`, EDIT_DAYS);
  const ideas = [];
  for (const i of list(raw.ideas)) {
    const title = str(i?.title, 160);
    const hook = str(i?.hook, 300);
    if (!title || !hook) continue;
    const formula = Number(i.formula_id);
    if (clinic && HEALTHCARE.excluded_formulas[formula]) { dropped.push(`"${title}": that hook type is not used for clinics.`); continue; }
    const reuse = unused.get(i.reuse_script_id) || null;
    const repeats = [...(reuse ? [] : known.concat(facts.approved_unused.map((s) => s.title))), ...ideas.map((x) => x.title)];
    const clash = repeats.find((t) => sameIdea(t, title));
    if (clash) { dropped.push(`"${title}": too close to "${clash}".`); continue; }
    const basis = [...new Set(list(i.based_on))].filter((id) => videoIds.has(id)).slice(0, 3);
    const day = dayByDate.get(i.day) || null;
    if (!basis.length && !day && !reuse) { dropped.push(`"${title}": no past video, holiday or script behind it.`); continue; }

    // A date we offered, or the run-up to the holiday it is about; otherwise the next free one.
    const wanted = isDay(i.date) ? i.date : null;
    const timely = wanted && day && wanted >= earliest && wanted <= day.date && daysBetween(wanted, day.date) <= 7;
    let date = wanted && !used.has(wanted) && (facts.open_dates.includes(wanted) || timely) ? wanted : null;
    if (!date) date = free.find((d) => !used.has(d)) || null;
    if (date) used.add(date);

    ideas.push({
      title, hook, date, format: ['Reel', 'Youtube'].includes(i.format) ? i.format : 'Reel', style: str(i.style, 60),
      formula_id: Number.isFinite(formula) && formula > 0 ? formula : null, formula_name: str(i.formula_name, 80),
      hook_score: Number.isFinite(i.hook_score) ? Math.round(i.hook_score) : null, hook_verdict: str(i.hook_verdict, 20),
      why: str(i.why, 500), shoot: list(i.shoot).map((s) => str(s, 240)).filter(Boolean).slice(0, 6), cut: str(i.cut, 400),
      based_on: basis, day: day && { date: day.date, name: day.name }, reuse_script: reuse,
    });
    if (ideas.length >= MAX_IDEAS) break;
  }
  if (!ideas.length) return null;

  const cuts = [];
  for (const c of list(raw.cuts)) {
    const u = upcoming.get(c?.content_id);
    const fix = str(c?.fix, 500);
    if (!u || !fix || cuts.some((x) => x.content_id === u.content_id)) continue;
    cuts.push({ content_id: u.content_id, problem: str(c.problem, 400), fix, based_on: list(c.based_on).filter((id) => videoIds.has(id)).slice(0, 3) });
  }
  cuts.sort((a, b) => (upcoming.get(a.content_id).date < upcoming.get(b.content_id).date ? -1 : 1));
  return {
    ideas,
    result: { summary: str(raw.summary, 800), worked: lessons(raw.worked), weak: lessons(raw.weak), cuts: cuts.slice(0, 12), dropped: dropped.slice(0, 12) },
  };
}

export function submitShootPlan(payload) {
  const plan = getShootPlanRow(payload?.plan_id);
  if (!plan) return { success: false, summary: `Shoot plan #${payload?.plan_id} not found` };
  if (plan.status !== 'running') return { success: false, summary: `Shoot plan #${plan.id} is ${plan.status}, not running` };
  const out = normalizePlan(payload.result, parse(plan.facts_json, null), { clinic: isClinic(plan.client_id) });
  if (!out) return { success: false, summary: 'No usable idea in the result: each needs a title, a hook and something real behind it' };
  db.transaction(() => {
    db.prepare("UPDATE shoot_plans SET status = 'ready', model = ?, result_json = ?, error = NULL, finished_at = datetime('now'), updated_at = datetime('now') WHERE id = ?")
      .run(clean(payload.model, 100), JSON.stringify(out.result), plan.id);
    const add = db.prepare('INSERT INTO shoot_plan_ideas (plan_id, client_id, title, idea_json) VALUES (?, ?, ?, ?)');
    for (const { title, ...rest } of out.ideas) add.run(plan.id, plan.client_id, title, JSON.stringify(rest));
  })();
  return { success: true, summary: `Shoot plan #${plan.id} ready: ${out.ideas.length} idea(s), ${out.result.cuts.length} cut note(s), ${out.result.dropped.length} dropped` };
}

export function failShootPlan(payload) {
  const n = db.prepare("UPDATE shoot_plans SET status = 'failed', error = ?, finished_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status IN ('queued', 'running')")
    .run(String(payload?.error || 'unknown error').slice(0, 2000), payload?.plan_id ?? null).changes;
  return n ? { success: true, summary: `Shoot plan #${payload.plan_id} marked failed` } : { success: false, summary: `Shoot plan #${payload?.plan_id} not found or already finished` };
}

export function appendShootPlanLog(payload) {
  const plan = getShootPlanRow(payload?.plan_id);
  if (!plan) return { success: false, summary: `Shoot plan #${payload?.plan_id} not found` };
  const at = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false });
  const line = `${at} ${String(payload.log || '').replace(/\s+/g, ' ').trim().slice(0, 300)}`;
  db.prepare("UPDATE shoot_plans SET log = ?, updated_at = datetime('now') WHERE id = ?").run(`${plan.log ? `${plan.log}\n` : ''}${line}`.slice(-MAX_LOG_CHARS), plan.id);
  return { success: true, summary: 'logged' };
}

export function setIdeaStatus(id, status) {
  if (!['open', 'used', 'dismissed'].includes(status)) return { status: 400, error: 'status must be open, used or dismissed' };
  const n = db.prepare("UPDATE shoot_plan_ideas SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, id).changes;
  if (!n) return { status: 404, error: 'Idea not found' };
  return { plan_id: db.prepare('SELECT plan_id FROM shoot_plan_ideas WHERE id = ?').get(id).plan_id };
}
