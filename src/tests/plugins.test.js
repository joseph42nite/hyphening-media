import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import os from 'os';
import path from 'path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import db from '../../database.js';
import * as p from '../services/plugins.js';
import { todayFor } from '../services/today.js';
import pluginRouter from '../routes/plugins.js';
import { executeEvent } from '../routes/webhooks.js';
import { lostPieces, lastJson, latestRelease, skillNames, clearSetupLeftovers, setupKB, latestCommit, vendoredInstalled, copyUpstream, pinUpstream, updatePlugin, vitestVerdict } from '../../scripts/plugin_update_worker.mjs';
import { readFileSync } from 'fs';
import { run } from '../../scripts/lib/proc.mjs';
import { existsSync } from 'fs';
import { installedPlugin } from '../../scripts/lib/plugins.mjs';

// One transaction, rolled back at the end: the local database is left as it was.
beforeAll(() => {
  db.exec('BEGIN');
  for (const t of ['seo_agent_runs', 'ads_agent_runs', 'blog_agent_runs', 'outreach_runs']) {
    db.prepare(`UPDATE ${t} SET status = 'failed' WHERE status = 'running'`).run();
  }
  db.prepare("UPDATE seo_fix_batches SET status = 'failed' WHERE status IN ('running', 'deploying')").run();
  db.prepare('DELETE FROM plugin_updates').run();
  db.prepare('UPDATE plugin_status SET installed_version = NULL, latest_version = NULL, reviewed_version = NULL, review_verdict = NULL, status_reported_at = NULL').run();
});
afterAll(() => db.exec('ROLLBACK'));

const admin = { id: 900001, role: 'admin', email: 'jo@test' };
const DAY = new Date('2026-11-21T08:00:00Z'); // 13:30 IST
const NIGHT = new Date('2026-11-21T21:00:00Z'); // 02:30 IST

describe('router', () => {
  it('authenticates every route', () => {
    expect(pluginRouter.stack.map(l => l.name)).toContain('authenticate');
  });
});

describe('versions', () => {
  it('compares x.y.z numerically', () => {
    expect(p.olderThan('2.4.2', '2.6.2')).toBe(true);
    expect(p.olderThan('2.10.0', '2.9.9')).toBe(false);
    expect(p.olderThan('v2.6.2', '2.6.2')).toBe(false);
    expect(p.olderThan(null, '2.6.2')).toBe(false);
  });

  it('holds updates during the night runs, in IST', () => {
    expect(p.inNightHold(NIGHT)).toBe(true);
    expect(p.inNightHold(DAY)).toBe(false);
  });
});

describe('the paid-ads rename', () => {
  it('tracks the installed paid-ads plugin under the claude-ads key', () => {
    expect(p.PLUGINS['claude-ads'].install_id).toBe('paid-ads@ai-marketing-hub-claude-ads');
    expect(p.listPlugins({ monitor: 'ads' }).plugins[0]).toMatchObject({ plugin: 'claude-ads', display_name: 'paid-ads' });
  });
});

describe('what shows, and where', () => {
  const plugin = 'claude-blog';
  const set = (v) => db.prepare('UPDATE plugin_status SET installed_version = ?, latest_version = ?, reviewed_version = ?, review_verdict = ? WHERE plugin = ?').run(v.installed, v.latest, v.reviewed, v.verdict, plugin);
  const job = (status, target = '2.0.0') => db.prepare("INSERT INTO plugin_updates (plugin, from_version, target_version, status, requested_by) VALUES (?, '1.0.0', ?, ?, 'jo@test')").run(plugin, target, status);
  const now = () => p.listPlugins({ monitor: 'blog' }).plugins[0].state;
  const today = () => todayFor(admin).sections.find((s) => s.key === 'plugin_updates');

  it('puts each plugin in its own monitor', () => {
    const at = (monitor) => p.listPlugins({ monitor }).plugins.map((x) => x.plugin);
    expect([at('seo'), at('blog'), at('outbound')]).toEqual([['claude-seo'], ['claude-blog'], ['marketing-skills']]);
  });

  it('shows what can be approved, waits for Q, is running or failed, and hides it once updated', () => {
    set({ installed: '1.0.0', latest: '2.0.0', reviewed: null, verdict: null });
    expect(now()).toBe('review');
    expect(today().count).toBe(0); // nothing to approve yet
    set({ installed: '1.0.0', latest: '2.0.1', reviewed: '2.0.0', verdict: 'safe' });
    expect(now()).toBe('review'); // a release that came out after the review
    expect(today().count).toBe(0);
    set({ installed: '1.0.0', latest: '2.0.0', reviewed: '2.0.0', verdict: 'breaks' });
    expect(now()).toBe(null);
    expect(today().count).toBe(0);

    set({ installed: '1.0.0', latest: '2.0.0', reviewed: '2.0.0', verdict: 'safe' });
    expect(now()).toBe('approve');
    expect(today()).toMatchObject({ count: 1, page: 'blogmonitor', items: [{ page: 'blogmonitor', go: { item: 'plugin-claude-blog' }, label: 'claude-blog 1.0.0 → 2.0.0', detail: 'Q: safe' }] });

    job('queued');
    expect(now()).toBe('updating');
    expect(today().count).toBe(0);
    db.prepare("UPDATE plugin_updates SET status = 'rolled_back' WHERE plugin = ?").run(plugin);
    expect(now()).toBe('failed');
    expect(today().items[0].detail).toBe('Q: safe · the last try failed');

    job('updated');
    set({ installed: '2.0.0', latest: '2.0.0', reviewed: '2.0.0', verdict: 'safe' });
    expect(now()).toBe(null);
    expect(today().count).toBe(0);
    db.prepare('DELETE FROM plugin_updates').run();
    set({ installed: null, latest: null, reviewed: null, verdict: null });
  });
});

describe('from report to update', () => {
  let jobId;

  it('reports a plugin as behind once the Mac says so, and asks for status again when it is stale', () => {
    expect(p.statusDue()).toBe(true);
    const r = executeEvent('report_plugin_status', { plugins: [
      { plugin: 'claude-seo', installed_version: '2.4.2', installed_sha: 'aaa', latest_version: 'v2.6.2', latest_sha: 'bbb' },
      { plugin: 'claude-blog', installed_version: '2.3.2', latest_version: '2.3.2' },
      { plugin: 'claude-ads', installed_version: '2.1.0', latest_version: null },
      { plugin: 'marketing-skills', installed_version: null, latest_version: '2.14.28' },
      { plugin: 'instagram-agent', installed_version: '1.0.0', installed_sha: 'd03c56bb598be770c60b201f94237e5d1a4268a6', latest_version: '1.0.0', latest_sha: 'd03c56bb598be770c60b201f94237e5d1a4268a6' },
      { plugin: 'not-ours', installed_version: '1.0.0' },
    ] });
    expect(r.success).toBe(true);
    expect(r.summary).toMatch(/claude-seo 2\.4\.2 → 2\.6\.2/);
    expect(p.statusDue()).toBe(false);
    const seo = p.listPlugins({ monitor: 'seo' }).plugins.find(x => x.plugin === 'claude-seo');
    expect(seo.behind).toBe(true);
    expect(seo.latest_version).toBe('2.6.2');
    expect(p.listPlugins({ monitor: 'ads' }).plugins.map(x => x.plugin)).toEqual(['claude-ads']);
  });

  it('tracks marketing-skills before it is installed, and never offers to update it', () => {
    const ms = p.listPlugins({ monitor: 'outbound' }).plugins.find(x => x.plugin === 'marketing-skills');
    expect(ms.repo).toBe('coreyhaines31/marketingskills');
    expect(ms.not_installed).toBe(true);
    expect(ms.behind).toBe(false);
    expect(ms.latest_version).toBe('2.14.28');
    expect(ms.blocker).toBe('Not installed on the Mac yet');
    expect(p.requestPluginUpdate('marketing-skills', admin).status).toBe(409);
    expect(p.requiredSkills('marketing-skills')).toContain('cold-email');
    const r = executeEvent('report_plugin_review', { plugin: 'marketing-skills', version: '2.14.28', verdict: 'safe', summary: 'first review' });
    expect(r.success).toBe(true);
  });

  it('keeps the button off until Q has reviewed that exact release', () => {
    expect(p.requestPluginUpdate('claude-seo', admin)).toMatchObject({ status: 409, error: expect.stringMatching(/not reviewed 2\.6\.2/) });
    executeEvent('report_plugin_review', { plugin: 'claude-seo', version: '2.6.1', verdict: 'safe' });
    expect(p.requestPluginUpdate('claude-seo', admin).status).toBe(409);
  });

  it('refuses a release Q says breaks our pipeline', () => {
    executeEvent('report_plugin_review', { plugin: 'claude-seo', version: '2.6.2', verdict: 'breaks', summary: 'drops seo-drift' });
    expect(p.requestPluginUpdate('claude-seo', admin)).toMatchObject({ status: 409, error: expect.stringMatching(/breaks/) });
  });

  it('rejects a review with a made-up verdict', () => {
    expect(executeEvent('report_plugin_review', { plugin: 'claude-seo', version: '2.6.2', verdict: 'yolo' }).success).toBe(false);
  });

  it('queues once Q says test first, never twice', () => {
    const r = executeEvent('report_plugin_review', { plugin: 'claude-seo', version: '2.6.2', sha: 'bbb', verdict: 'test_first', summary: 'Four releases', new_skills: ['seo-bing', 'Bad Name!', 'seo-shopify'] });
    expect(r.success).toBe(true);
    const seo = p.listPlugins().plugins.find(x => x.plugin === 'claude-seo');
    expect(seo.new_skills).toEqual(['seo-bing', 'seo-shopify']);
    expect(seo.blocker).toBe(null);
    const q = p.requestPluginUpdate('claude-seo', admin);
    expect(q.status).toBe(200);
    expect(q.job).toMatchObject({ plugin: 'claude-seo', status: 'queued', from_version: '2.4.2', target_version: '2.6.2', requested_by: 'jo@test' });
    jobId = q.job.id;
    expect(p.requestPluginUpdate('claude-seo', admin)).toMatchObject({ status: 409, error: 'An update is already queued' });
  });

  it('waits during the night and while a run reads the plugin', () => {
    expect(p.claimPluginUpdates('mac', { now: NIGHT })).toMatchObject({ jobs: [], held: expect.stringMatching(/night/) });
    const client = db.prepare('SELECT id FROM crm_clients LIMIT 1').get();
    if (client) {
      const run = db.prepare("INSERT INTO outreach_runs (client_id, status) VALUES (?, 'running')").run(client.id).lastInsertRowid;
      expect(p.claimPluginUpdates('mac', { now: DAY })).toMatchObject({ jobs: [], held: expect.stringMatching(/1 outreach/) });
      db.prepare("UPDATE outreach_runs SET status = 'done' WHERE id = ?").run(run);
    }
    expect(db.prepare('SELECT status FROM plugin_updates WHERE id = ?').get(jobId).status).toBe('queued');
  });

  it('hands the worker what it must keep, and marks the job running', () => {
    const r = p.claimPluginUpdates('mac', { now: DAY });
    expect(r.jobs).toHaveLength(1);
    const job = r.jobs[0];
    expect(job).toMatchObject({ update_id: jobId, install_id: 'claude-seo@agricidaniel-claude-seo', marketplace: 'agricidaniel-claude-seo' });
    expect(job.required_skills).toContain('seo');
    expect(job.required_scripts).toContain('scripts/drift_baseline.py');
    expect(job.smoke_url).toMatch(/^https:\/\//);
    expect(db.prepare('SELECT status FROM plugin_updates WHERE id = ?').get(jobId).status).toBe('running');
    expect(p.cancelPluginUpdate(jobId).status).toBe(409);
  });

  it('records the worker log and the new version', () => {
    expect(executeEvent('plugin_update_log', { update_id: jobId, log: 'now on 2.6.2' }).success).toBe(true);
    const f = executeEvent('finish_plugin_update', { update_id: jobId, status: 'updated', to_version: '2.6.2', log: 'all good' });
    expect(f.success).toBe(true);
    const seo = p.listPlugins().plugins.find(x => x.plugin === 'claude-seo');
    expect(seo).toMatchObject({ installed_version: '2.6.2', behind: false, blocker: 'Up to date' });
    expect(seo.last_job).toMatchObject({ status: 'updated', to_version: '2.6.2' });
    expect(executeEvent('finish_plugin_update', { update_id: jobId, status: 'updated' }).success).toBe(false);
  });

  it('a rolled-back update keeps the old version and the error', () => {
    db.prepare("UPDATE plugin_status SET installed_version = '2.3.1', latest_version = '2.3.2', reviewed_version = '2.3.2', review_verdict = 'safe' WHERE plugin = 'claude-blog'").run();
    const q = p.requestPluginUpdate('claude-blog', admin);
    expect(q.status).toBe(200);
    p.claimPluginUpdates('mac', { now: DAY });
    executeEvent('finish_plugin_update', { update_id: q.job.id, status: 'rolled_back', to_version: '2.3.1', error: 'smoke check failed: no score' });
    const blog = p.listPlugins().plugins.find(x => x.plugin === 'claude-blog');
    expect(blog).toMatchObject({ installed_version: '2.3.1', behind: true, blocker: null });
    expect(blog.last_job).toMatchObject({ status: 'rolled_back', error: 'smoke check failed: no score' });
    expect(p.pluginSummaryLines().join('\n')).toMatch(/claude-blog: 2\.3\.1 installed, 2\.3\.2 out \(Q: safe\)/);
  });

  it('cancels a queued update', () => {
    const q = p.requestPluginUpdate('claude-blog', admin);
    expect(p.cancelPluginUpdate(q.job.id).status).toBe(200);
    expect(p.requestPluginUpdate('claude-blog', admin).status).toBe(200);
  });
});

describe('the Mac worker', () => {
  let tmp;
  beforeAll(() => { tmp = mkdtempSync(path.join(os.tmpdir(), 'plugin-test-')); });
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  const install = (name, skills, scripts = []) => {
    const root = path.join(tmp, name);
    for (const s of skills) { mkdirSync(path.join(root, 'skills', s), { recursive: true }); writeFileSync(path.join(root, 'skills', s, 'SKILL.md'), '---\nname: x\n---'); }
    for (const s of scripts) { mkdirSync(path.dirname(path.join(root, s)), { recursive: true }); writeFileSync(path.join(root, s), ''); }
    return root;
  };

  it('flags a skill or script we call that the new version dropped, and lists new ones', () => {
    const oldRoot = install('old', ['seo', 'seo-drift', 'seo-geo'], ['scripts/gsc_query.py']);
    const newRoot = install('new', ['seo', 'seo-geo', 'seo-bing']);
    mkdirSync(path.join(newRoot, 'skills', 'not-a-skill'), { recursive: true });
    expect(skillNames(newRoot)).toEqual(['seo', 'seo-bing', 'seo-geo']);
    const r = lostPieces({ oldRoot, newRoot, skills: ['seo', 'seo-drift', 'seo-never-shipped'], scripts: ['scripts/gsc_query.py', 'scripts/never.py'] });
    expect(r).toEqual({ lostSkills: ['seo-drift'], lostScripts: ['scripts/gsc_query.py'], added: ['seo-bing'] });
  });

  it('reads the version Claude Code runs, not the newest cache folder', () => {
    const file = path.join(tmp, 'installed_plugins.json');
    writeFileSync(file, JSON.stringify({ version: 2, plugins: { 'claude-seo@m': [{ scope: 'user', installPath: '/x/2.4.2', version: '2.4.2', gitCommitSha: 'abc' }] } }));
    expect(installedPlugin('claude-seo@m', file)).toEqual({ version: '2.4.2', installPath: '/x/2.4.2', sha: 'abc' });
    expect(installedPlugin('nope@m', file)).toBe(null);
  });

  it('clears a killed setup\'s lock and staging folder, never the live runtime or a running setup', async () => {
    const data = path.join(tmp, 'seo-data');
    mkdirSync(path.join(data, '.venv'), { recursive: true });
    mkdirSync(path.join(data, '.venv.next-999999'), { recursive: true });
    mkdirSync(path.join(data, `.venv.next-${process.pid}`), { recursive: true });
    writeFileSync(path.join(data, '.setup.lock'), '999999\n1795250619\n');
    const removed = await clearSetupLeftovers(data);
    expect(removed.sort()).toEqual(['.setup.lock', '.venv.next-999999']);
    expect(existsSync(path.join(data, '.venv'))).toBe(true);
    expect(existsSync(path.join(data, `.venv.next-${process.pid}`))).toBe(true);
    writeFileSync(path.join(data, '.setup.lock'), `${process.pid}\n1\n`);
    expect(await clearSetupLeftovers(data)).toEqual([]);
  });

  it('stops the whole process tree on a timeout, not just the direct child', async () => {
    // Like pip under claude-seo's setup: a grandchild whose output is not ours.
    const tree = (marker, killTree) => run('/bin/sh', ['-c', `node -e "setTimeout(()=>{},5000)" ${marker} >/dev/null 2>&1 & wait`], { timeoutMs: 800, killTree });
    const survivor = async (marker) => { await new Promise((r) => setTimeout(r, 600)); return (await run('pgrep', ['-f', marker])).out.trim(); };

    const plain = `/tmp/plugin-test-plain-${process.pid}-${Date.now()}`;
    await tree(plain, false);
    const left = await survivor(plain);
    expect(left).not.toBe(''); // the bug: only the direct child was stopped
    await run('kill', [left]);

    const grouped = `/tmp/plugin-test-tree-${process.pid}-${Date.now()}`;
    const res = await tree(grouped, true);
    expect(res.err).toMatch(/timed out/);
    expect(await survivor(grouped)).toBe('');
  });

  it('stops a setup whose downloads stopped growing, but not a slow one that keeps going', async () => {
    const sleeper = (ms) => ['-e', `setTimeout(()=>{}, ${ms})`];
    // Nothing grows: stopped at the stall limit, well before the hard cap.
    const t0 = Date.now();
    const stuck = await run('node', sleeper(10000), { timeoutMs: 20000, killTree: true, stallMs: 400, checkMs: 100, progress: () => 7 });
    expect(stuck.err).toMatch(/stalled: no progress/);
    expect(Date.now() - t0).toBeLessThan(5000);
    // Always growing (a slow download): runs to the end and exits normally.
    let kb = 0;
    const slow = await run('node', sleeper(1200), { timeoutMs: 20000, killTree: true, stallMs: 400, checkMs: 100, progress: async () => ++kb });
    expect(slow.code).toBe(0);
    expect(slow.err).not.toMatch(/stalled|timed out/);
  });

  it('counts what a setup has fetched: staging venv, Chromium and temp downloads', async () => {
    const data = path.join(tmp, 'kb-data');
    const t = path.join(tmp, 'kb-tmp');
    for (const d of ['.venv', '.venv.next-1', 'ms-playwright']) mkdirSync(path.join(data, d), { recursive: true });
    for (const d of ['pip-unpack-x', 'playwright-download-y', 'unrelated']) mkdirSync(path.join(t, d), { recursive: true });
    const before = await setupKB(data, t);
    writeFileSync(path.join(t, 'pip-unpack-x', 'big.whl'), Buffer.alloc(512 * 1024));
    expect(await setupKB(data, t)).toBeGreaterThanOrEqual(before + 500);
    // The live .venv and unrelated temp files don't count.
    const mid = await setupKB(data, t);
    writeFileSync(path.join(data, '.venv', 'x'), Buffer.alloc(512 * 1024));
    writeFileSync(path.join(t, 'unrelated', 'x'), Buffer.alloc(512 * 1024));
    expect(await setupKB(data, t)).toBe(mid);
    expect(await setupKB(path.join(tmp, 'none'), path.join(tmp, 'none'))).toBe(0);
  });

  it('finds the JSON line a smoke run ends with', () => {
    expect(lastJson('The audit went fine.\n{"ok": true, "score": 72}\n')).toEqual({ ok: true, score: 72 });
    expect(lastJson('no json here')).toBe(null);
  });

  it('reads the latest release and its commit, and survives GitHub failing', async () => {
    const fake = async (url) => ({
      ok: true,
      json: async () => (url.includes('/releases/latest') ? { tag_name: 'v2.6.2', published_at: '2026-11-15T10:00:00Z' } : { sha: 'deadbeef' }),
    });
    expect(await latestRelease('AgriciDaniel/claude-seo', { fetchFn: fake })).toEqual({ version: '2.6.2', sha: 'deadbeef', published_at: '2026-11-15T10:00:00Z' });
    const down = async () => ({ ok: false, status: 403 });
    expect(await latestRelease('AgriciDaniel/claude-seo', { fetchFn: down })).toMatchObject({ version: null, error: 'releases HTTP 403' });
  });
});

describe('instagram-agent: the vendored Reel Lab skills, tracked by commit', () => {
  const OURS = 'd03c56bb598be770c60b201f94237e5d1a4268a6';
  const NEW = '1111111111111111111111111111111111111111';
  const ig = () => p.listPlugins({ monitor: 'reels' }).plugins.find((x) => x.plugin === 'instagram-agent');
  let jobId;

  beforeAll(() => {
    db.prepare("UPDATE plugin_status SET installed_version = '1.0.0', installed_sha = ?, latest_sha = NULL, latest_version = NULL WHERE plugin = 'instagram-agent'").run(OURS);
  });

  it('pins the commit our copy was taken at', () => {
    expect(vendoredInstalled({ path: 'plugins/instagram-agent' })).toEqual({ version: '1.0.0', sha: OURS });
    expect(p.listPlugins({ monitor: 'reels' }).plugins.map((x) => x.plugin)).toEqual(['instagram-agent']);
    expect(p.listPlugins({ monitor: 'seo' }).plugins.map((x) => x.plugin)).not.toContain('instagram-agent');
  });

  it('is up to date while upstream is on the same commit, whatever the version says', () => {
    executeEvent('report_plugin_status', { plugins: [{ plugin: 'instagram-agent', installed_version: '1.0.0', installed_sha: OURS, latest_version: '1.0.0', latest_sha: OURS }] });
    expect(ig()).toMatchObject({ behind: false, blocker: 'Up to date', installed_label: '1.0.0 @ d03c56b', not_installed: false });
  });

  it('is behind on a new upstream commit even when the version number did not move', () => {
    const r = executeEvent('report_plugin_status', { plugins: [{ plugin: 'instagram-agent', installed_version: '1.0.0', installed_sha: OURS, latest_version: '1.0.0', latest_sha: NEW }] });
    expect(r.summary).toMatch(/instagram-agent 1\.0\.0 @ d03c56b → 1\.0\.0 @ 1111111/);
    expect(ig()).toMatchObject({ behind: true, review_current: false, blocker: expect.stringMatching(/not reviewed upstream 1111111/) });
    expect(p.pluginSummaryLines().find((l) => l.startsWith('instagram-agent'))).toMatch(/copied.*not reviewed yet/);
  });

  it('takes a review only for a full commit, and only that commit opens the button', () => {
    expect(executeEvent('report_plugin_review', { plugin: 'instagram-agent', verdict: 'safe' }).success).toBe(false);
    expect(executeEvent('report_plugin_review', { plugin: 'instagram-agent', sha: '1111111', verdict: 'safe' }).success).toBe(false);
    executeEvent('report_plugin_review', { plugin: 'instagram-agent', sha: OURS, verdict: 'safe' });
    expect(p.requestPluginUpdate('instagram-agent', admin).status).toBe(409);
    executeEvent('report_plugin_review', { plugin: 'instagram-agent', sha: NEW, verdict: 'breaks', summary: 'drops hookscore.py' });
    expect(p.requestPluginUpdate('instagram-agent', admin)).toMatchObject({ status: 409, error: expect.stringMatching(/breaks the Reel Lab/) });
    const r = executeEvent('report_plugin_review', { plugin: 'instagram-agent', version: '1.0.0', sha: NEW.toUpperCase(), verdict: 'test_first', summary: 'New hook formula' });
    expect(r.summary).toMatch(/instagram-agent 1111111 reviewed: test_first/);
    expect(ig()).toMatchObject({ review_current: true, blocker: null });
  });

  it('queues with short commits and hands the worker the exact commit and what to keep', () => {
    const q = p.requestPluginUpdate('instagram-agent', admin);
    expect(q.status).toBe(200);
    expect(q.job).toMatchObject({ from_version: 'd03c56b', target_version: '1111111' });
    jobId = q.job.id;
    const job = p.claimPluginUpdates('mac', { now: DAY }).jobs.find((j) => j.plugin === 'instagram-agent');
    expect(job).toMatchObject({ vendored: true, path: 'plugins/instagram-agent', left_out: ['ig-dm'], from_sha: OURS, target_sha: NEW });
    expect(job.required_skills).toEqual(['ig-reel', 'ig-caption', 'ig-human']);
    expect(job.required_scripts).toContain('skills/ig-reel/hookscore.py');
    // Everything the Reel Lab needs is in today's copy.
    for (const f of job.required_scripts) expect(existsSync(path.join('plugins/instagram-agent', f)), f).toBe(true);
  });

  it('ends branch_ready with the branch, and the live copy still counts as behind', () => {
    expect(executeEvent('finish_plugin_update', { update_id: jobId, status: 'branch_ready' }).success).toBe(false);
    const f = executeEvent('finish_plugin_update', { update_id: jobId, status: 'branch_ready', to_version: NEW, branch: 'ig-skills/1111111-1' });
    expect(f.summary).toMatch(/branch ig-skills\/1111111-1, not pushed/);
    expect(ig()).toMatchObject({ installed_sha: OURS, behind: true, live_job: null });
    expect(ig().last_job).toMatchObject({ status: 'branch_ready', branch: 'ig-skills/1111111-1', to_version: '1111111' });
  });

  it('never reports a vendored job as updated or rolled back', () => {
    const q = p.requestPluginUpdate('instagram-agent', admin);
    p.claimPluginUpdates('mac', { now: DAY });
    executeEvent('finish_plugin_update', { update_id: q.job.id, status: 'updated', to_version: NEW });
    expect(db.prepare('SELECT status FROM plugin_updates WHERE id = ?').get(q.job.id).status).toBe('failed');
    expect(ig().installed_sha).toBe(OURS);
  });

  it('a failed vendored job reports failed without touching anything', async () => {
    const calls = [];
    const r = await updatePlugin({ update_id: 1, plugin: 'instagram-agent', vendored: true, path: 'plugins/instagram-agent', target_sha: 'nope' },
      { hookFn: async (e, b) => { calls.push([e, b]); return {}; } });
    expect(r).toMatchObject({ status: 'failed', error: expect.stringMatching(/no upstream commit/) });
    expect(calls.at(-1)[0]).toBe('finish_plugin_update');
  });
});

describe('the Mac worker: vendored copy', () => {
  it('reads upstream\'s newest commit and its plugin.json version', async () => {
    const fake = async (url) => ({
      ok: true,
      json: async () => (url.includes('/commits?') ? [{ sha: 'abc', commit: { committer: { date: '2026-12-01T00:00:00Z' } } }]
        : { content: Buffer.from(JSON.stringify({ version: '1.1.0' })).toString('base64') }),
    });
    expect(await latestCommit('Jakeschincariol/instagram-agent-skill', { fetchFn: fake })).toEqual({ version: '1.1.0', sha: 'abc', published_at: '2026-12-01T00:00:00Z' });
    expect(await latestCommit('x/y', { fetchFn: async () => ({ ok: false, status: 404 }) })).toMatchObject({ sha: null, error: 'commits HTTP 404' });
  });

  it('tells a failing Reel Lab test from a crashed test worker', () => {
    expect(vitestVerdict(0, ' Test Files  1 passed (1)\n      Tests  16 passed (16)\n')).toEqual({ verdict: 'passed', detail: 'Tests 16 passed (16)' });
    expect(vitestVerdict(1, ' Test Files  1 failed (1)\n      Tests  1 failed | 15 passed (16)\n').verdict).toBe('failed');
    expect(vitestVerdict(1, 'Error: Worker exited unexpectedly\n Test Files  no tests\n      Tests  no tests\n').verdict).toBe('crashed');
    // A crash after a real failure is still a failure.
    expect(vitestVerdict(1, 'Worker exited unexpectedly\n      Tests  2 failed (12)\n').verdict).toBe('failed');
    expect(vitestVerdict(1, 'SyntaxError: bad\n').verdict).toBe('failed');
  });

  it('re-copies skills, templates and LICENSE, leaves out ig-dm, keeps our files, and pins the new commit', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'ig-copy-'));
    try {
      const src = path.join(tmp, 'up'); const dest = path.join(tmp, 'ours');
      for (const s of ['ig-reel', 'ig-dm', 'ig-new']) { mkdirSync(path.join(src, 'skills', s), { recursive: true }); writeFileSync(path.join(src, 'skills', s, 'SKILL.md'), s); }
      mkdirSync(path.join(src, 'templates'), { recursive: true }); writeFileSync(path.join(src, 'templates/voice.md'), 'v2');
      writeFileSync(path.join(src, 'LICENSE'), 'MIT'); writeFileSync(path.join(src, 'README.md'), 'theirs');
      for (const s of ['ig-reel', 'ig-gone']) { mkdirSync(path.join(dest, 'skills', s), { recursive: true }); writeFileSync(path.join(dest, 'skills', s, 'SKILL.md'), 'old'); }
      writeFileSync(path.join(dest, 'healthcare.json'), '{}');
      writeFileSync(path.join(dest, 'README.md'), 'A fixed copy, taken at commit `d03c56bb598be770c60b201f94237e5d1a4268a6`\n(13 September 2026). Copied rather.');
      writeFileSync(path.join(dest, 'UPSTREAM.json'), JSON.stringify({ repo: 'x/y', commit: 'old', version: '1.0.0' }));

      expect(await copyUpstream(src, dest, { leftOut: ['ig-dm'] })).toEqual(['ig-new', 'ig-reel']);
      expect(readFileSync(path.join(dest, 'skills/ig-reel/SKILL.md'), 'utf8')).toBe('ig-reel');
      expect(readFileSync(path.join(dest, 'templates/voice.md'), 'utf8')).toBe('v2');
      expect(readFileSync(path.join(dest, 'healthcare.json'), 'utf8')).toBe('{}');
      expect(lostPieces({ oldRoot: src, newRoot: dest, skills: ['ig-dm'], scripts: [] }).lostSkills).toEqual(['ig-dm']);

      await pinUpstream(dest, { sha: 'f'.repeat(40), version: '1.1.0', committedAt: '2026-12-01T09:00:00Z' });
      expect(JSON.parse(readFileSync(path.join(dest, 'UPSTREAM.json'), 'utf8'))).toMatchObject({ repo: 'x/y', commit: 'f'.repeat(40), version: '1.1.0' });
      expect(readFileSync(path.join(dest, 'README.md'), 'utf8')).toBe(`A fixed copy, taken at commit \`${'f'.repeat(40)}\`\n(1 December 2026). Copied rather.`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
