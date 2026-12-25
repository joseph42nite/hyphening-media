/**
 * The open-source Claude Code plugins our monitors run on (claude-seo,
 * claude-blog, claude-ads, and marketing-skills for the planned monitors),
 * and the Update button for them.
 *
 *   Mac plugin_update_worker → report_plugin_status (installed + latest, hourly)
 *   Q's weekly routine       → report_plugin_review  (safe / test first / wait / breaks)
 *   Today, then its monitor  → Update & test → requestPluginUpdate() → queued
 *   Mac plugin_update_worker → claim_plugin_updates → update, check skills,
 *                              rebuild, smoke check → finish_plugin_update
 *                              (updated, or rolled_back to the old version)
 *
 * The button is refused until Q has reviewed the exact release it would
 * install, and when Q said it breaks something.
 *
 * instagram-agent is different: a copy inside our repo (plugins/instagram-agent,
 * pinned in UPSTREAM.json), tracked by commit because upstream tags no
 * releases. Its Update & test never touches the live copy: the Mac re-copies
 * upstream on a local branch, checks the skills and tools the Reel Lab uses
 * are still there, runs the Reel Lab tests and ends 'branch_ready'. Pushing
 * and merging that branch stay a person's call. The worker never runs during
 * the night pipelines, or while any SEO, ads, blog or fix run is in flight,
 * because those read the plugin files it replaces.
 */

import db from '../../database.js';

export const PLUGINS = {
  'claude-seo': {
    repo: 'AgriciDaniel/claude-seo',
    install_id: 'claude-seo@agricidaniel-claude-seo',
    marketplace: 'agricidaniel-claude-seo',
    label: 'SEO Monitor',
    monitors: ['seo'],
  },
  'claude-blog': {
    repo: 'AgriciDaniel/claude-blog',
    install_id: 'claude-blog@agricidaniel-blog',
    marketplace: 'agricidaniel-blog',
    label: 'Blog drafts',
    monitors: ['blog'],
  },
  // 3.0.0 renamed the plugin to paid-ads. The key stays claude-ads: it is the
  // plugin_status primary key, and the repo and marketplace kept the old name.
  'claude-ads': {
    repo: 'AgriciDaniel/claude-ads',
    display_name: 'paid-ads',
    install_id: 'paid-ads@ai-marketing-hub-claude-ads',
    marketplace: 'ai-marketing-hub-claude-ads',
    label: 'Ads Monitor',
    monitors: ['ads'],
  },
  // coreyhaines31/marketingskills: the skills behind the planned Client Brain
  // and the Outbound, Conversion and Lifecycle monitors. Tracked (and reviewed
  // by Q) before it is installed, so a release is safety-checked before first use.
  'marketing-skills': {
    repo: 'coreyhaines31/marketingskills',
    install_id: 'marketing-skills@marketingskills',
    marketplace: 'marketingskills',
    label: 'Marketing skills',
    monitors: ['outbound'],
  },
  // Vendored, not installed: see the note at the top and plugins/instagram-agent/README.md.
  'instagram-agent': {
    repo: 'Jakeschincariol/instagram-agent-skill',
    vendored: true,
    path: 'plugins/instagram-agent',
    left_out: ['ig-dm'],
    label: 'Reel Lab skills',
    monitors: ['reels'],
  },
};

const isVendored = (p) => !!PLUGINS[p]?.vendored;
const short = (sha) => (sha ? String(sha).slice(0, 7) : null);

const VERDICTS = ['safe', 'test_first', 'wait', 'breaks'];
export const STATUS_STALE_MINUTES = 60;
// The night pipelines (queued 01:00-03:30, deploys from 00:30, the 06:30
// draft review) read plugin files; an update in that window would swap them
// mid-run.
export const NIGHT_HOLD_IST = { start: '00:30', end: '06:45' };
const DEFAULT_SMOKE_URL = 'https://hypheningmedia.com/';

// Scripts our workers call directly, beyond the skills.
const REQUIRED_SCRIPTS = {
  'claude-seo': ['scripts/gsc_query.py', 'scripts/ga4_report.py', 'scripts/commoncrawl_graph.py', 'scripts/verify_backlinks.py', 'scripts/drift_baseline.py', 'scripts/claude-seo'],
  'claude-blog': ['scripts/quality_gate.py'],
  'claude-ads': [],
  'marketing-skills': [],
  // What scripts/ig_worker.mjs reads and runs on every Reel Lab run.
  'instagram-agent': [
    'skills/ig-reel/hooks.json', 'skills/ig-reel/hookscore.py', 'skills/ig-reel/beats.py',
    'skills/ig-caption/caption.py',
    'skills/ig-human/humanize.py', 'skills/ig-human/detect.py', 'skills/ig-human/slop.json',
  ],
};
// The skills the Reel Lab prompt hands the model (scripts/ig_worker.mjs).
const IG_SKILLS = ['ig-reel', 'ig-caption', 'ig-human'];
// The blog worker's prompt names these (scripts/blog_worker.mjs).
const BLOG_SKILLS = ['blog-write', 'blog-brief', 'blog-outline', 'blog-seo-check', 'blog-factcheck', 'blog-geo', 'blog-schema', 'blog-cannibalization'];
// What the Client Brain and the Outbound monitor will call first. Grows as the
// Conversion and Lifecycle monitors get cards.
const MARKETING_SKILLS = ['product-marketing', 'customer-research', 'competitor-profiling', 'prospecting', 'cold-email', 'revops', 'sales-enablement'];

const str = (v, n) => (v == null || v === '' ? null : String(v).slice(0, n));
const sha = (v) => (typeof v === 'string' && /^[0-9a-f]{7,64}$/i.test(v) ? v.toLowerCase() : null);
const isPlugin = (p) => Object.prototype.hasOwnProperty.call(PLUGINS, p);
const semver = (v) => (typeof v === 'string' && /^v?\d+\.\d+\.\d+/.test(v) ? v.replace(/^v/, '').match(/^\d+\.\d+\.\d+/)[0] : null);

/** a < b for x.y.z versions. */
export function olderThan(a, b) {
  const x = semver(a); const y = semver(b);
  if (!x || !y) return false;
  const pa = x.split('.').map(Number); const pb = y.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i];
  return false;
}

/** Skills our workers invoke from this plugin: what an update must not lose. */
export function requiredSkills(plugin) {
  if (plugin === 'claude-seo') {
    const types = db.prepare('SELECT audit_type FROM agent_run_config').all().map((r) => r.audit_type);
    const names = types.map((t) => (t === 'full' ? 'seo-audit' : t === 'backlink_gap' ? 'seo-backlinks' : `seo-${t.replace(/_/g, '-')}`));
    return [...new Set(['seo', ...names])].sort();
  }
  if (plugin === 'claude-ads') {
    return db.prepare("SELECT DISTINCT skill_name FROM ads_agent_config WHERE skill_name IS NOT NULL AND skill_name != ''").all().map((r) => r.skill_name).sort();
  }
  if (plugin === 'claude-blog') return [...BLOG_SKILLS];
  if (plugin === 'marketing-skills') return [...MARKETING_SKILLS];
  if (plugin === 'instagram-agent') return [...IG_SKILLS];
  return [];
}

function istMinutes(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}
const hm = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };

export function inNightHold(now = new Date()) {
  const m = istMinutes(now);
  return m >= hm(NIGHT_HOLD_IST.start) && m < hm(NIGHT_HOLD_IST.end);
}

/** Runs that read plugin files right now, by kind; empty when an update is safe to start. */
export function busyRuns() {
  const count = (sql) => { try { return db.prepare(sql).get().n; } catch { return 0; } };
  const busy = {
    seo: count("SELECT COUNT(*) n FROM seo_agent_runs WHERE status = 'running'"),
    ads: count("SELECT COUNT(*) n FROM ads_agent_runs WHERE status = 'running'"),
    blog: count("SELECT COUNT(*) n FROM blog_agent_runs WHERE status = 'running'"),
    fixes: count("SELECT COUNT(*) n FROM seo_fix_batches WHERE status IN ('running', 'deploying')"),
    outreach: count("SELECT COUNT(*) n FROM outreach_runs WHERE status = 'running'"),
    // Not here: Reel Lab runs. An instagram-agent update works on a separate
    // branch and never swaps the files a run reads.
  };
  return Object.fromEntries(Object.entries(busy).filter(([, n]) => n > 0));
}

function smokeUrl() {
  try {
    const v = db.prepare("SELECT value FROM app_settings WHERE key = 'plugin_smoke_url'").get()?.value;
    if (v && /^https?:\/\//.test(v)) return v;
  } catch { /* no settings table in an old db */ }
  return DEFAULT_SMOKE_URL;
}

function driftUrls() {
  try {
    return db.prepare("SELECT DISTINCT website_url u FROM crm_clients WHERE is_active = 1 AND seo_enabled = 1 AND website_url LIKE 'http%'").all().map((r) => r.u);
  } catch { return []; }
}

/** Whether upstream has something we don't: by version, or by commit for a vendored copy. */
export function isBehind(row) {
  if (isVendored(row.plugin)) return !!row.installed_sha && !!row.latest_sha && row.installed_sha !== row.latest_sha;
  return olderThan(row.installed_version, row.latest_version);
}

/** Whether Q's review is of the exact upstream state the button would bring in. */
export function reviewCurrent(row) {
  if (isVendored(row.plugin)) return !!row.reviewed_sha && row.reviewed_sha === row.latest_sha;
  return !!row.reviewed_version && semver(row.reviewed_version) === semver(row.latest_version);
}

/** Version text for people: 1.0.0, or 1.0.0 @ d03c56b for a vendored copy. */
function versionLabel(row, which) {
  const v = row[`${which}_version`]; const sha = row[`${which}_sha`];
  if (!isVendored(row.plugin)) return v;
  return [v, short(sha) && `@ ${short(sha)}`].filter(Boolean).join(' ') || null;
}

function vendoredBlocker(row) {
  if (!row.installed_sha) return 'The Mac has not reported the copied commit yet';
  if (!row.latest_sha) return 'The newest upstream commit is not known yet';
  if (!isBehind(row)) return 'Up to date';
  if (!reviewCurrent(row)) return `Q has not reviewed upstream ${short(row.latest_sha)} yet (Mondays 09:00 IST)`;
  if (row.review_verdict === 'breaks') return `Q's review says upstream ${short(row.latest_sha)} breaks the Reel Lab`;
  return null;
}

/** Why the button is off, or null when it may be pressed. */
export function updateBlocker(row, liveJob) {
  if (liveJob) return liveJob.status === 'queued' ? 'An update is already queued' : 'An update is running';
  if (isVendored(row.plugin)) return vendoredBlocker(row);
  if (!row.installed_version && row.status_reported_at) return 'Not installed on the Mac yet';
  if (!row.installed_version) return 'The Mac has not reported the installed version yet';
  if (!row.latest_version) return 'The latest release is not known yet';
  if (!olderThan(row.installed_version, row.latest_version)) return 'Up to date';
  if (!row.reviewed_version || semver(row.reviewed_version) !== semver(row.latest_version)) {
    return `Q has not reviewed ${row.latest_version} yet (Mondays 09:00 IST)`;
  }
  if (row.review_verdict === 'breaks') return `Q's review says ${row.latest_version} breaks our pipeline`;
  return null;
}

/** Minutes since an SQLite datetime('now') value (UTC), or null. */
function minutesSince(t) {
  if (!t) return null;
  const ms = Date.parse(`${String(t).replace(' ', 'T')}Z`);
  return Number.isFinite(ms) ? (Date.now() - ms) / 60000 : null;
}

const parseList = (s) => { try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };

/**
 * What the monitor's line says about a plugin, or null when there is nothing
 * to do or see: up to date, or a release Q says breaks us. 'review' is a newer
 * release Q has not reviewed: the monitor says so, Today does not list it.
 */
function stateOf({ behind, blocker, reviewed, latest, live, last }) {
  if (live) return 'updating';
  if (!behind) return null;
  if (last?.status === 'branch_ready' && last.target_version === latest) return 'branch_ready';
  if (['failed', 'rolled_back'].includes(last?.status)) return 'failed';
  if (!reviewed) return 'review';
  return blocker ? null : 'approve';
}

function shape(row) {
  const jobs = db.prepare('SELECT * FROM plugin_updates WHERE plugin = ? ORDER BY id DESC LIMIT 5').all(row.plugin);
  const live = jobs.find((j) => j.status === 'queued' || j.status === 'running') || null;
  const last = jobs.find((j) => j !== live) || null;
  const blocker = updateBlocker(row, live);
  const latest = isVendored(row.plugin) ? short(row.latest_sha) : row.latest_version;
  return {
    ...row,
    ...PLUGINS[row.plugin],
    new_skills: parseList(row.new_skills),
    installed_label: versionLabel(row, 'installed'),
    latest_label: versionLabel(row, 'latest'),
    behind: isBehind(row),
    // The Mac has reported, and Claude Code has no install of it.
    not_installed: !isVendored(row.plugin) && !row.installed_version && !!row.status_reported_at,
    review_current: reviewCurrent(row),
    blocker,
    state: stateOf({ behind: isBehind(row), blocker, reviewed: reviewCurrent(row), latest, live, last }),
    live_job: live,
    last_job: last,
  };
}

/** The monitor pages plugins show in. */
export const MONITORS = [...new Set(Object.values(PLUGINS).flatMap((p) => p.monitors))];

/** Every plugin, or the ones a monitor (MONITORS) shows. */
export function listPlugins({ monitor } = {}) {
  const rows = db.prepare('SELECT * FROM plugin_status ORDER BY plugin').all()
    .filter((r) => isPlugin(r.plugin) && (!monitor || PLUGINS[r.plugin].monitors.includes(monitor)));
  return {
    plugins: rows.map(shape),
    hold: inNightHold() ? `Updates wait until ${NIGHT_HOLD_IST.end} IST while the night runs` : null,
    busy: busyRuns(),
  };
}

/** Updates the admin can approve now, for the Today page. A failed one can be tried again. */
export function updatesToApprove() {
  return listPlugins().plugins.filter((p) => !p.blocker && ['approve', 'failed'].includes(p.state));
}

// ------------------------------------------------------------ operator

export function requestPluginUpdate(plugin, user) {
  if (!isPlugin(plugin)) return { status: 404, error: 'Unknown plugin' };
  const row = db.prepare('SELECT * FROM plugin_status WHERE plugin = ?').get(plugin);
  const live = db.prepare("SELECT * FROM plugin_updates WHERE plugin = ? AND status IN ('queued', 'running')").get(plugin);
  const blocker = updateBlocker(row, live);
  if (blocker) return { status: 409, error: blocker };
  // A vendored copy is tracked by commit; its from/target are short SHAs.
  const from = isVendored(plugin) ? short(row.installed_sha) : row.installed_version;
  const target = isVendored(plugin) ? short(row.latest_sha) : row.latest_version;
  const r = db.prepare('INSERT INTO plugin_updates (plugin, from_version, target_version, requested_by) VALUES (?, ?, ?, ?)')
    .run(plugin, from, target, user?.email || user?.name || 'admin');
  return { status: 200, job: db.prepare('SELECT * FROM plugin_updates WHERE id = ?').get(r.lastInsertRowid) };
}

export function cancelPluginUpdate(id) {
  const job = db.prepare('SELECT * FROM plugin_updates WHERE id = ?').get(id);
  if (!job) return { status: 404, error: 'Update not found' };
  if (job.status !== 'queued') return { status: 409, error: `The update is ${job.status}; only a queued one can be cancelled` };
  db.prepare("UPDATE plugin_updates SET status = 'cancelled', finished_at = datetime('now') WHERE id = ?").run(id);
  return { status: 200 };
}

// ------------------------------------------------------------ Mac worker

/** Whether the Mac should report installed/latest on this pass. */
export function statusDue() {
  const rows = db.prepare('SELECT status_reported_at t FROM plugin_status').all();
  return rows.some((r) => { const age = minutesSince(r.t); return age == null || age > STATUS_STALE_MINUTES; });
}

/**
 * Queued updates, or none with the reason they wait. Each job carries the
 * install ids, the skills and scripts it must keep, and the smoke URL.
 */
export function claimPluginUpdates(worker = 'mac', { now = new Date() } = {}) {
  const base = { status_due: statusDue(), plugins: Object.entries(PLUGINS).map(([plugin, p]) => ({ plugin, ...p })) };
  const queued = db.prepare("SELECT COUNT(*) n FROM plugin_updates WHERE status = 'queued'").get().n;
  if (!queued) return { ...base, jobs: [] };
  if (inNightHold(now)) return { ...base, jobs: [], held: `night runs (until ${NIGHT_HOLD_IST.end} IST)` };
  const busy = busyRuns();
  if (Object.keys(busy).length) return { ...base, jobs: [], held: `runs in flight: ${Object.entries(busy).map(([k, n]) => `${n} ${k}`).join(', ')}` };

  const claim = db.transaction(() => {
    const jobs = db.prepare("SELECT * FROM plugin_updates WHERE status = 'queued' ORDER BY id").all();
    for (const j of jobs) {
      db.prepare("UPDATE plugin_updates SET status = 'running', started_at = datetime('now'), log = ? WHERE id = ?")
        .run(`claimed by ${String(worker).slice(0, 80)}`, j.id);
    }
    return jobs;
  });
  const smoke = smokeUrl();
  const status = Object.fromEntries(db.prepare('SELECT plugin, installed_sha, latest_sha, latest_version FROM plugin_status').all().map((r) => [r.plugin, r]));
  return {
    ...base,
    jobs: claim().map((j) => ({
      update_id: j.id,
      plugin: j.plugin,
      ...PLUGINS[j.plugin],
      from_version: j.from_version,
      target_version: j.target_version,
      required_skills: requiredSkills(j.plugin),
      required_scripts: REQUIRED_SCRIPTS[j.plugin] || [],
      smoke_url: smoke,
      // claude-seo parser fixes change stored drift values once; these get a fresh baseline.
      drift_urls: j.plugin === 'claude-seo' ? driftUrls() : [],
      // Vendored: the exact upstream commit Q reviewed, which the branch must copy.
      ...(isVendored(j.plugin) ? { from_sha: status[j.plugin]?.installed_sha || null, target_sha: status[j.plugin]?.latest_sha || null, target_upstream_version: status[j.plugin]?.latest_version || null } : {}),
    })),
  };
}

/** { plugins: [{ plugin, installed_version, installed_sha, latest_version, latest_sha, latest_published_at }] } */
export function reportPluginStatus(payload) {
  const items = Array.isArray(payload?.plugins) ? payload.plugins.filter((p) => isPlugin(p?.plugin)) : [];
  if (!items.length) return { success: false, summary: 'No known plugins in the report' };
  const apply = db.transaction(() => {
    for (const p of items) {
      // A failed GitHub lookup reports latest as null: keep what we knew.
      db.prepare(`
        UPDATE plugin_status SET
          installed_version = coalesce(?, installed_version), installed_sha = coalesce(?, installed_sha),
          latest_version = coalesce(?, latest_version), latest_sha = coalesce(?, latest_sha),
          latest_published_at = coalesce(?, latest_published_at),
          status_reported_at = datetime('now'), updated_at = datetime('now')
        WHERE plugin = ?
      `).run(semver(p.installed_version), sha(p.installed_sha), semver(p.latest_version), sha(p.latest_sha), str(p.latest_published_at, 40), p.plugin);
    }
  });
  apply();
  const behind = db.prepare('SELECT * FROM plugin_status').all().filter(isBehind);
  return {
    success: true,
    summary: behind.length ? `Behind: ${behind.map((r) => `${r.plugin} ${versionLabel(r, 'installed')} → ${versionLabel(r, 'latest')}`).join(', ')}` : 'All plugins up to date',
  };
}

/** Q's review: { plugin, version, sha, verdict, summary, impact, new_skills, reviewed_by } */
export function reportPluginReview(payload) {
  if (!isPlugin(payload?.plugin)) return { success: false, summary: `Unknown plugin: ${payload?.plugin}` };
  const vendored = isVendored(payload.plugin);
  // A vendored copy is reviewed by commit: the SHA is what the button checks.
  if (vendored && !/^[0-9a-f]{40}$/i.test(String(payload.sha || ''))) return { success: false, summary: 'sha must be the full 40-character upstream commit' };
  if (!vendored && !semver(payload.version)) return { success: false, summary: 'version must be x.y.z' };
  if (!VERDICTS.includes(payload.verdict)) return { success: false, summary: `verdict must be one of ${VERDICTS.join(', ')}` };
  const skills = (Array.isArray(payload.new_skills) ? payload.new_skills : [])
    .map((s) => String(s).trim()).filter((s) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(s)).slice(0, 30);
  db.prepare(`
    UPDATE plugin_status SET reviewed_version = ?, reviewed_sha = ?, review_verdict = ?, review_summary = ?, review_impact = ?,
      new_skills = ?, reviewed_by = ?, reviewed_at = datetime('now'), updated_at = datetime('now')
    WHERE plugin = ?
  `).run(semver(payload.version), vendored ? String(payload.sha).toLowerCase() : str(payload.sha, 64), payload.verdict, str(payload.summary, 2000), str(payload.impact, 1000),
    JSON.stringify(skills), str(payload.reviewed_by, 80) || 'Q', payload.plugin);
  return { success: true, summary: `${payload.plugin} ${vendored ? short(payload.sha) : semver(payload.version)} reviewed: ${payload.verdict}` };
}

/** A progress line from the worker: { update_id, log } */
export function pluginUpdateLog(payload) {
  const job = db.prepare('SELECT id, status FROM plugin_updates WHERE id = ?').get(payload?.update_id);
  if (!job) return { success: false, summary: `Plugin update #${payload?.update_id} not found` };
  if (job.status !== 'running') return { success: false, summary: `Plugin update #${job.id} is ${job.status}` };
  db.prepare("UPDATE plugin_updates SET log = substr(coalesce(log, '') || char(10) || ?, -20000) WHERE id = ?").run(str(payload.log, 2000) || '', job.id);
  return { success: true, summary: 'logged' };
}

/**
 * { update_id, status: updated | branch_ready | failed | rolled_back, to_version, branch, log, error }
 * branch_ready is a vendored copy's success: the tested branch exists on the
 * Mac and nothing live changed, so installed stays as it was.
 */
export function finishPluginUpdate(payload) {
  const job = db.prepare('SELECT * FROM plugin_updates WHERE id = ?').get(payload?.update_id);
  if (!job) return { success: false, summary: `Plugin update #${payload?.update_id} not found` };
  if (job.status !== 'running') return { success: false, summary: `Plugin update #${job.id} is ${job.status}, not running` };
  const vendored = isVendored(job.plugin);
  const allowed = vendored ? ['branch_ready', 'failed'] : ['updated', 'failed', 'rolled_back'];
  const status = allowed.includes(payload.status) ? payload.status : 'failed';
  const ok = status === 'updated' || status === 'branch_ready';
  const branch = vendored && /^[A-Za-z0-9._/-]{1,120}$/.test(String(payload.branch || '')) ? payload.branch : null;
  if (status === 'branch_ready' && !branch) return { success: false, summary: 'branch_ready needs the branch name' };
  db.prepare(`
    UPDATE plugin_updates SET status = ?, to_version = ?, branch = ?, log = coalesce(?, log), error = ?, finished_at = datetime('now') WHERE id = ?
  `).run(status, vendored ? sha(payload.to_version)?.slice(0, 7) ?? null : semver(payload.to_version), branch, str(payload.log, 20000), ok ? null : (str(payload.error, 1000) || 'unknown error'), job.id);
  if (!vendored && semver(payload.to_version)) {
    db.prepare("UPDATE plugin_status SET installed_version = ?, updated_at = datetime('now') WHERE plugin = ?").run(semver(payload.to_version), job.plugin);
  }
  if (vendored) return { success: true, summary: `${job.plugin} update #${job.id}: ${status}${branch ? ` (branch ${branch}, not pushed)` : ''}` };
  return { success: true, summary: `${job.plugin} update #${job.id}: ${status}${payload.to_version ? ` (now ${semver(payload.to_version)})` : ''}` };
}

/** One line per plugin that is behind, for the morning brief and the night summary. */
export function pluginSummaryLines() {
  return db.prepare('SELECT * FROM plugin_status ORDER BY plugin').all()
    .filter((r) => isPlugin(r.plugin) && isBehind(r))
    .map((r) => `${r.plugin}: ${versionLabel(r, 'installed')} ${isVendored(r.plugin) ? 'copied' : 'installed'}, ${versionLabel(r, 'latest')} out${r.review_verdict && reviewCurrent(r) ? ` (Q: ${r.review_verdict.replace('_', ' ')})` : ' (not reviewed yet)'}`);
}
