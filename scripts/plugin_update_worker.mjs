#!/usr/bin/env node
/**
 * Plugin update worker: keeps the Ops Center's view of claude-seo,
 * claude-blog, claude-ads and marketing-skills current, and carries out the Update & test
 * button in the SEO and Ads Monitors (src/services/plugins.js).
 *
 * Each pass:
 *   1. claim_plugin_updates. The server holds jobs during the night runs and
 *      while any SEO, ads, blog or fix run is in flight.
 *   2. If the server says the status is due (hourly), or after an update,
 *      report_plugin_status: installed (Claude Code's installed_plugins.json,
 *      the version that runs) and latest (the GitHub release).
 *   3. For each job:
 *      a. Back up installed_plugins.json.
 *      b. claude plugin marketplace update, then claude plugin update.
 *      c. Check that every skill and script our workers call that the old
 *         version had is still there.
 *      d. claude-seo: rebuild the Python runtime for the new version.
 *      e. Smoke check: one real run on Hyphening's own site or a fixed input.
 *      f. claude-seo: re-capture the drift baselines.
 *      Any failure after (b) restores the old version, rebuilds its runtime
 *      and reports rolled_back.
 *
 * Never passes -y to `claude plugin update`: a release that declares a
 * command to run asks a person, so the job fails with nothing changed.
 *
 * instagram-agent (plugins/instagram-agent) is a copy inside this repo, not a
 * Claude Code install, tracked by commit. Its status is the commit in
 * UPSTREAM.json vs upstream's newest commit. Its job never touches the live
 * copy (updateVendored):
 *   a. A worktree from origin/main on a local ig-skills/<sha>-<id> branch.
 *   b. Fetch upstream at exactly the commit Q reviewed, into its own folder.
 *   c. Re-copy skills/, templates/ and LICENSE, leaving out ig-dm and keeping
 *      our README, healthcare.json and UPSTREAM.json (which gets the new commit).
 *   d. Check the skills and tools the Reel Lab uses are still there.
 *   e. Run the Reel Lab tests in the worktree, on a throwaway database.
 *   f. Commit on the branch, report branch_ready. Nothing is pushed: pushing,
 *      merging and deploying stay a person's call.
 *
 *   PLUGIN_WORKER_ID   name in the logs (default hostname)
 *   SEO_PYTHON         Python for the claude-seo runtime (default ~/.local/bin/python3.12;
 *                      this Intel Mac's system python3 is 3.9, below the plugin's floor)
 *   SEO_SETUP_MINUTES  hard cap on the claude-seo runtime setup (default 240)
 *   SEO_SETUP_STALL_MINUTES  stop the setup sooner only if its downloads make no
 *                      progress for this long (default 20)
 *   BLOG_PYTHON        Python the blog worker scores with (same default as blog_worker.mjs)
 *   GITHUB_TOKEN       optional, raises the GitHub API rate limit
 *
 * Usage: node scripts/plugin_update_worker.mjs --once
 */

import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import dotenv from 'dotenv';
import { hook } from './lib/hook.mjs';
import { run, runClaude, tail, git } from './lib/proc.mjs';
import { linkNodeModules } from './lib/worktree.mjs';
import { installedPlugin, INSTALLED_FILE, SEO_PYTHON, SEO_DATA } from './lib/plugins.mjs';
import { recaptureDriftBaseline } from './lib/drift.mjs';
import { appendNightReport } from './lib/nightReport.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
dotenv.config({ path: path.resolve(HERE, '../.env') });

const HOME = os.homedir();
const WORKER = process.env.PLUGIN_WORKER_ID || os.hostname();
const CLAUDE_BIN = process.env.SEO_CLAUDE_BIN || 'claude';
const MODEL = process.env.SEO_MODEL || 'claude-sonnet-5-5';
const BLOG_PYTHON = process.env.BLOG_PYTHON || path.join(HOME, '.openmausbot/workspaces/3ee73451-c9f3-402f-9f9a-2677050c11e5/blogvenv/bin/python');
const MIN = 60 * 1000;
const SETUP_MINUTES = Number(process.env.SEO_SETUP_MINUTES) || 240;
const STALL_MINUTES = Number(process.env.SEO_SETUP_STALL_MINUTES) || 20;

// ------------------------------------------------------------ status

/** The latest GitHub release: { version, sha, published_at } or nulls. */
export async function latestRelease(repo, { fetchFn = fetch } = {}) {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'hyphening-plugin-worker' };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  try {
    const rel = await fetchFn(`https://api.github.com/repos/${repo}/releases/latest`, { headers, signal: AbortSignal.timeout(20000) });
    if (!rel.ok) return { version: null, sha: null, published_at: null, error: `releases HTTP ${rel.status}` };
    const r = await rel.json();
    const version = String(r.tag_name || '').replace(/^v/, '');
    let sha = null;
    const c = await fetchFn(`https://api.github.com/repos/${repo}/commits/${encodeURIComponent(r.tag_name)}`, { headers, signal: AbortSignal.timeout(20000) });
    if (c.ok) sha = (await c.json()).sha || null;
    return { version: /^\d+\.\d+\.\d+/.test(version) ? version : null, sha, published_at: r.published_at || null };
  } catch (err) {
    return { version: null, sha: null, published_at: null, error: err.message };
  }
}

const ghHeaders = () => {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'hyphening-plugin-worker' };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return headers;
};

/**
 * Upstream's newest commit on its default branch, for a repo with no releases:
 * { version (its .claude-plugin/plugin.json at that commit), sha, published_at } or nulls.
 */
export async function latestCommit(repo, { fetchFn = fetch } = {}) {
  const headers = ghHeaders();
  try {
    const c = await fetchFn(`https://api.github.com/repos/${repo}/commits?per_page=1`, { headers, signal: AbortSignal.timeout(20000) });
    if (!c.ok) return { version: null, sha: null, published_at: null, error: `commits HTTP ${c.status}` };
    const top = (await c.json())?.[0];
    if (!top?.sha) return { version: null, sha: null, published_at: null, error: 'no commits' };
    let version = null;
    const m = await fetchFn(`https://api.github.com/repos/${repo}/contents/.claude-plugin/plugin.json?ref=${top.sha}`, { headers, signal: AbortSignal.timeout(20000) });
    if (m.ok) {
      try {
        const v = JSON.parse(Buffer.from((await m.json()).content || '', 'base64').toString('utf8'))?.version;
        if (/^\d+\.\d+\.\d+/.test(String(v || ''))) version = String(v);
      } catch { /* a malformed manifest only loses the version label */ }
    }
    return { version, sha: top.sha, published_at: top.commit?.committer?.date || null };
  } catch (err) {
    return { version: null, sha: null, published_at: null, error: err.message };
  }
}

/** The vendored copy this checkout runs: UPSTREAM.json's { version, sha }, or null. */
export function vendoredInstalled(p, repo = REPO) {
  try {
    const u = JSON.parse(readFileSync(path.join(repo, p.path, 'UPSTREAM.json'), 'utf8'));
    return { version: u.version || null, sha: u.commit || null };
  } catch { return null; }
}

async function reportStatus(plugins) {
  const items = [];
  for (const p of plugins) {
    if (p.vendored) {
      const inst = vendoredInstalled(p);
      const latest = await latestCommit(p.repo);
      if (latest.error) console.warn(`[plugins] ${p.plugin}: latest unknown (${latest.error})`);
      items.push({
        plugin: p.plugin, installed_version: inst?.version || null, installed_sha: inst?.sha || null,
        latest_version: latest.version, latest_sha: latest.sha, latest_published_at: latest.published_at,
      });
      continue;
    }
    const inst = installedPlugin(p.install_id);
    const latest = await latestRelease(p.repo);
    if (latest.error) console.warn(`[plugins] ${p.plugin}: latest unknown (${latest.error})`);
    items.push({
      plugin: p.plugin, installed_version: inst?.version || null, installed_sha: inst?.sha || null,
      latest_version: latest.version, latest_sha: latest.sha, latest_published_at: latest.published_at,
    });
  }
  const res = await hook('report_plugin_status', { plugins: items });
  console.log(`[plugins] status: ${res.message || 'reported'}`);
}

// ------------------------------------------------------------ checks

/** Skill folder names (with a SKILL.md) in an install. */
export function skillNames(root) {
  try {
    return readdirSync(path.join(root, 'skills'), { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(path.join(root, 'skills', d.name, 'SKILL.md')))
      .map((d) => d.name).sort();
  } catch { return []; }
}

/**
 * What the update lost that we use. Only counts what the old version had, so a
 * card configured for a skill the plugin never shipped doesn't block every update.
 */
export function lostPieces({ oldRoot, newRoot, skills, scripts }) {
  const before = new Set(skillNames(oldRoot));
  const after = new Set(skillNames(newRoot));
  const lostSkills = skills.filter((s) => before.has(s) && !after.has(s));
  const lostScripts = scripts.filter((s) => existsSync(path.join(oldRoot, s)) && !existsSync(path.join(newRoot, s)));
  const added = [...after].filter((s) => !before.has(s));
  return { lostSkills, lostScripts, added };
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };

/** Whether any running process still has this path on its command line (an orphaned pip, say). */
async function inUse(dir) {
  const res = await run('pgrep', ['-f', dir]);
  return res.code === 0 && res.out.trim() !== '';
}

/**
 * What a killed claude-seo setup leaves behind: its .setup.lock (refuses the
 * next setup for a while) and its .venv.next-<pid> staging folder. Only what
 * no running process owns is removed; the live .venv is never touched.
 */
export async function clearSetupLeftovers(dataDir = SEO_DATA) {
  const removed = [];
  let entries = [];
  try { entries = readdirSync(dataDir); } catch { return removed; }
  for (const name of entries) {
    const m = name.match(/^\.venv\.next-(\d+)$/);
    if (!m) continue;
    const dir = path.join(dataDir, name);
    if (alive(Number(m[1])) || await inUse(dir)) continue;
    await rm(dir, { recursive: true, force: true });
    removed.push(name);
  }
  const lock = path.join(dataDir, '.setup.lock');
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, 'utf8').split('\n')[0]);
    const staging = path.join(dataDir, `.venv.next-${pid}`);
    if (!(pid && alive(pid)) && !(existsSync(staging) && await inUse(staging))) {
      await rm(lock, { force: true });
      removed.push('.setup.lock');
    }
  }
  return removed;
}

/** Packages pip has installed so far into the newest staging venv, for the progress line. */
function stagedPackages(dataDir = SEO_DATA) {
  try {
    const staged = readdirSync(dataDir).filter((n) => n.startsWith('.venv.next-')).sort().pop();
    if (!staged) return null;
    const lib = path.join(dataDir, staged, 'lib');
    const py = readdirSync(lib).find((n) => n.startsWith('python'));
    return readdirSync(path.join(lib, py, 'site-packages')).filter((n) => n.endsWith('.dist-info')).length;
  } catch { return null; }
}

/**
 * KB the setup has on disk so far: its staging venvs, the Chromium folder, and
 * the half-finished downloads pip and Playwright keep in the temp folder. It grows while anything downloads or installs, so a flat number
 * means the setup is stuck rather than slow.
 */
export async function setupKB(dataDir = SEO_DATA, tmp = os.tmpdir()) {
  const paths = [];
  const add = (dir, keep) => {
    try { for (const n of readdirSync(dir)) if (keep(n)) paths.push(path.join(dir, n)); } catch { /* missing */ }
  };
  add(dataDir, (n) => n.startsWith('.venv.next-') || n === 'ms-playwright');
  add(tmp, (n) => n.startsWith('pip-') || n.startsWith('playwright'));
  if (!paths.length) return 0;
  const res = await run('du', ['-sk', ...paths], { timeoutMs: 60000 });
  return res.out.split('\n').reduce((sum, l) => sum + (Number(l.split('\t')[0]) || 0), 0);
}

/**
 * The claude-seo Python runtime, built for one install (memory: python3.12 +
 * prebuilt cryptography). It builds in a staging folder and only replaces the
 * live .venv on success, so a failure here leaves the old runtime as it was.
 *
 * No fixed short limit: on 2026-11-21 PyPI ran at 34-43 KB/s and 2.6.2 also
 * needed a new Chromium (playwright 1.65), so even 90 minutes was too little
 * for a setup that was downloading the whole time. It is stopped only when
 * nothing has grown for SEO_SETUP_STALL_MINUTES, or at the SEO_SETUP_MINUTES cap.
 */
async function seoSetup(root, log = async () => {}) {
  const env = { CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: SEO_DATA, CLAUDE_SEO_DATA_DIR: SEO_DATA, PIP_ONLY_BINARY: 'cryptography' };
  if (existsSync(SEO_PYTHON)) env.CLAUDE_SEO_PYTHON = SEO_PYTHON;
  const cleared = await clearSetupLeftovers();
  if (cleared.length) await log(`cleared a killed setup's leftovers: ${cleared.join(', ')}`);
  const started = Date.now();
  const startKB = await setupKB();
  let lastKB = startKB;
  let lastAt = started;
  const progress = setInterval(() => {
    const n = stagedPackages();
    const kb = lastKB;
    const rate = Math.max(0, kb - startKB) / Math.max(1, (lastAt - started) / 1000);
    log(`runtime setup ${Math.round((Date.now() - started) / MIN)} min in, ${Math.round((kb - startKB) / 1024)} MB fetched (~${Math.round(rate)} KB/s)${n == null ? '' : `, ${n} packages installed so far`}`).catch(() => {});
  }, 5 * MIN);
  const measure = async () => { lastKB = await setupKB(); lastAt = Date.now(); return lastKB; };
  let res;
  try {
    res = await run(path.join(root, 'scripts/claude-seo'), ['setup'], {
      env, cwd: os.tmpdir(), timeoutMs: SETUP_MINUTES * MIN, killTree: true,
      stallMs: STALL_MINUTES * MIN, progress: measure,
    });
  } finally {
    clearInterval(progress);
  }
  if (res.code !== 0) {
    // A timeout stops the whole tree; give it a moment, then clear what it left.
    await new Promise((r) => setTimeout(r, 12000));
    await clearSetupLeftovers();
    return { ok: false, reason: tail(res.err || res.out, 400) };
  }
  // Ready means a tool actually runs, not just that setup exited 0.
  const probe = await run(path.join(root, 'scripts/claude-seo'), ['run', 'drift_history.py', 'https://example.com/'], { env, cwd: os.tmpdir(), timeoutMs: 2 * MIN });
  const out = `${probe.out}\n${probe.err}`;
  // Setup exited 0, so the new runtime is live either way.
  if (/not ready/i.test(out)) return { ok: false, replaced: true, reason: 'setup finished but the runtime still reports not ready' };
  return { ok: true, replaced: true };
}

/** Last JSON object in some text. */
export function lastJson(text) {
  const lines = String(text || '').trim().split('\n').reverse();
  for (const l of lines) {
    const s = l.indexOf('{');
    if (s < 0) continue;
    try { return JSON.parse(l.slice(s, l.lastIndexOf('}') + 1)); } catch { /* keep looking */ }
  }
  return null;
}

const SMOKE_POST = `---
title: "How often should a small business post on Instagram"
description: "A practical posting rhythm for small business Instagram accounts, with what to post and how to measure it."
date: 2026-11-01
author: "Hyphening Media"
---

# How often should a small business post on Instagram

Most small businesses do best with three to five feed posts a week and a few stories each day. That rhythm is enough to stay visible without running out of ideas.

## Why consistency beats volume

An account that posts four times a week, every week, usually grows faster than one that posts daily for a month and then stops. People follow accounts they can rely on.

## What to post

- Behind the scenes of how the work gets done
- Answers to questions customers ask
- Results, with permission from the customer

## How to measure it

Look at saves and shares per post, not just likes. A post people save is one they found useful. Check the numbers monthly and keep what works.

## Summary

Pick a rhythm you can keep, post useful things, and measure saves and shares. Read our [guide to content calendars](/blog/content-calendar) for a template.
`;

/** One real run of the new version. Resolves { ok, detail }. */
export async function smokeCheck(job, root) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'plugin-smoke-'));
  try {
    if (job.plugin === 'claude-blog') {
      if (!existsSync(BLOG_PYTHON)) return { ok: false, detail: `no blog Python at ${BLOG_PYTHON}` };
      const file = path.join(dir, 'post.md');
      await writeFile(file, SMOKE_POST, 'utf8');
      // Threshold 1: only the score matters here, and 2.3.2 refuses anything below 1.
      const res = await run(BLOG_PYTHON, ['-I', path.join(root, 'scripts/quality_gate.py'), '--format', 'json', '--threshold', '1', file], { cwd: dir, timeoutMs: 5 * MIN });
      try {
        const score = JSON.parse(res.out).checked?.[0]?.score;
        return Number.isFinite(score) ? { ok: true, detail: `quality gate scored the sample post ${Math.round(score)}` } : { ok: false, detail: 'quality gate returned no score' };
      } catch { return { ok: false, detail: `quality gate gave no JSON: ${tail(res.err || res.out, 300)}` }; }
    }
    if (job.plugin === 'claude-ads') {
      const out = await runClaude({
        bin: CLAUDE_BIN, model: MODEL, cwd: dir, allowedTools: 'Skill,Read,Glob,Grep', timeoutMs: 10 * MIN,
        prompt: 'Use the `paid-ads:ads-math` skill from the paid-ads plugin. A product sells for 100 at a 40% gross margin. '
          + 'What is the break-even CPA? Answer with one line of JSON as the last line: {"ok": true, "break_even_cpa": <number>, "skill_used": "<name>"}',
      });
      const j = lastJson(out);
      const v = Number(j?.break_even_cpa);
      return Math.abs(v - 40) < 1.01 ? { ok: true, detail: `ads-math gave break-even CPA ${v}` } : { ok: false, detail: `ads-math gave ${j ? JSON.stringify(j) : tail(out, 200)}` };
    }
    if (job.plugin === 'marketing-skills') {
      // Instructions only (no scripts): check the cold-email skill still loads
      // and still gives its subject-line rule (2.14.28: "2-4 words, lowercase").
      const out = await runClaude({
        bin: CLAUDE_BIN, model: MODEL, cwd: dir, allowedTools: 'Skill,Read,Glob,Grep', timeoutMs: 10 * MIN,
        prompt: 'Use the `cold-email` skill from the marketing-skills plugin. According to that skill, at most how many words '
          + 'should a cold email subject line have? Answer with one line of JSON as the last line: {"ok": true, "max_words": <number>, "skill_used": "<name>"}',
      });
      const j = lastJson(out);
      const n = Number(j?.max_words);
      return j?.skill_used === 'cold-email' && n >= 2 && n <= 8
        ? { ok: true, detail: `cold-email loaded (subject lines up to ${n} words)` }
        : { ok: false, detail: `cold-email gave ${j ? JSON.stringify(j) : tail(out, 200)}` };
    }
    // claude-seo: the technical card on our own site, with the runtime in use.
    const out = await runClaude({
      bin: CLAUDE_BIN, model: MODEL, cwd: dir, permissionMode: 'bypassPermissions', timeoutMs: 25 * MIN,
      prompt: `Run \`/seo technical ${job.smoke_url}\` with the claude-seo plugin. This is a smoke check of a plugin update, so keep it short. `
        + 'Use the plugin\'s own scripts (its launcher, scripts/claude-seo run ...) for at least one check. '
        + 'If any tool says the runtime is not ready, say so. '
        + 'End with one line of JSON as the last line: {"ok": true, "score": <0-100>, "runtime_ready": <true|false>, "scripts_run": ["<name>"]}',
    });
    const j = lastJson(out);
    if (!j || !Number.isFinite(Number(j.score))) return { ok: false, detail: `no score from /seo technical: ${tail(out, 200)}` };
    if (j.runtime_ready === false) return { ok: false, detail: 'the SEO runtime reported not ready during the run' };
    return { ok: true, detail: `/seo technical scored ${job.smoke_url} ${j.score}; scripts: ${(j.scripts_run || []).join(', ') || 'none listed'}` };
  } catch (err) {
    return { ok: false, detail: err.message.slice(0, 300) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------ vendored copy

const VENDORED_COPY = ['skills', 'templates', 'LICENSE'];

/**
 * Re-copy upstream into our plugin folder: skills/ (without left_out skills),
 * templates/ and LICENSE are replaced; everything else (our README,
 * healthcare.json, UPSTREAM.json) is ours and stays. Returns the skill names copied.
 */
export async function copyUpstream(srcDir, destDir, { leftOut = [] } = {}) {
  const skip = new Set(leftOut);
  for (const name of VENDORED_COPY) {
    await rm(path.join(destDir, name), { recursive: true, force: true });
    if (!existsSync(path.join(srcDir, name))) continue;
    await cp(path.join(srcDir, name), path.join(destDir, name), {
      recursive: true,
      filter: (from) => {
        const rel = path.relative(path.join(srcDir, 'skills'), from);
        return !(name === 'skills' && rel && !rel.startsWith('..') && skip.has(rel.split(path.sep)[0]));
      },
    });
  }
  return skillNames(destDir);
}

/** UPSTREAM.json and the README's "taken at commit" line, for the new commit. */
export async function pinUpstream(destDir, { sha, version, committedAt }) {
  const file = path.join(destDir, 'UPSTREAM.json');
  const u = JSON.parse(await readFile(file, 'utf8'));
  Object.assign(u, { commit: sha, version: version || u.version, committed_at: committedAt || null });
  await writeFile(file, `${JSON.stringify(u, null, 2)}\n`, 'utf8');
  const readme = path.join(destDir, 'README.md');
  if (existsSync(readme)) {
    const day = committedAt ? new Date(committedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : null;
    const text = (await readFile(readme, 'utf8')).replace(/taken at commit `[0-9a-f]{7,40}`(\s*\n?\s*\([^)]*\))?/,
      `taken at commit \`${sha}\`${day ? `\n(${day})` : ''}`);
    await writeFile(readme, text, 'utf8');
  }
}

/** Upstream at exactly one commit, into a new empty folder. */
async function fetchUpstream(repo, sha, dir) {
  await git(dir, ['init', '--quiet']);
  await git(dir, ['fetch', '--quiet', '--depth', '1', `https://github.com/${repo}.git`, sha]);
  await git(dir, ['checkout', '--quiet', 'FETCH_HEAD']);
  const got = await git(dir, ['rev-parse', 'HEAD']);
  if (got !== sha) throw new Error(`fetched ${got}, expected ${sha}`);
}

/**
 * One vitest file's verdict from its output. A failing test is a real
 * failure. A test worker that dies with no failed test ("Worker exited
 * unexpectedly": Node 24 sometimes crashes natively as a worker using
 * better-sqlite3 shuts down, on main too) is a crash, worth another try.
 */
export function vitestVerdict(code, out) {
  const text = String(out || '');
  const line = (re) => (text.match(re)?.[0] || '').replace(/\s+/g, ' ').trim();
  const tests = line(/Tests\s+[^\n]*/);
  if (/Tests\s+\d+ failed/.test(text) || /Test Files\s+\d+ failed/.test(text)) return { verdict: 'failed', detail: tests || 'failed' };
  if (code === 0 && /Tests\s+\d+ passed/.test(text)) return { verdict: 'passed', detail: tests };
  if (/Worker exited unexpectedly|Assertion failed: \(env\) != nullptr|heap out of memory/i.test(text)) return { verdict: 'crashed', detail: 'test worker crashed' };
  return { verdict: 'failed', detail: tests || tail(text, 300) || `exit ${code}` };
}

/** Runs one test file; a crash with no failed test is retried up to `tries` times. */
async function vitestFile(file, { cwd, env, log, tries = 3 }) {
  let last;
  for (let i = 1; i <= tries; i++) {
    const t = await run('npx', ['vitest', 'run', file], { cwd, env, timeoutMs: 10 * MIN });
    last = vitestVerdict(t.code, `${t.out}\n${t.err}`);
    if (last.verdict !== 'crashed') return { ok: last.verdict === 'passed', detail: last.detail };
    await log(`${file}: the test worker crashed before finishing (try ${i}/${tries})`);
  }
  return { ok: false, detail: `the test worker crashed ${tries} times` };
}

/** The Reel Lab tests our copy must pass. */
export const VENDORED_TESTS = { 'instagram-agent': ['src/tests/reel_lab_worker.test.js', 'src/tests/reel_lab.test.js'] };

export async function updateVendored(job, { hookFn = hook, repo = REPO } = {}) {
  const lines = [];
  const log = async (s) => {
    const l = `${new Date().toISOString().slice(11, 19)} ${s}`;
    lines.push(l);
    console.log(`[plugins] #${job.update_id} ${l}`);
    try { await hookFn('plugin_update_log', { update_id: job.update_id, log: l }); } catch { /* a lost line must not stop the job */ }
  };
  const finish = async (status, extra = {}) => {
    await hookFn('finish_plugin_update', { update_id: job.update_id, status, log: lines.join('\n'), ...extra });
    try { await appendNightReport(`PLUGIN ${job.plugin} ${status.toUpperCase()}${extra.branch ? ` · ${extra.branch}` : ''}${extra.error ? ` · ${extra.error}` : ''}`); } catch { /* vault offline */ }
    return { status, ...extra };
  };

  if (!/^[0-9a-f]{40}$/.test(job.target_sha || '')) return finish('failed', { error: 'the job has no upstream commit to copy' });
  const live = vendoredInstalled(job, repo);
  if (!live?.sha) return finish('failed', { error: `${job.path}/UPSTREAM.json is missing on this Mac` });
  if (live.sha === job.target_sha) return finish('failed', { error: `this checkout already has ${job.target_sha.slice(0, 7)}; pull it instead` });

  const tmp = await mkdtemp(path.join(os.tmpdir(), `plugin-${job.plugin}-`));
  const src = path.join(tmp, 'upstream');
  const wt = path.join(tmp, 'wt');
  const branch = `ig-skills/${job.target_sha.slice(0, 7)}-${job.update_id}`;
  let branchMade = false;
  try {
    await log(`copied ${live.sha.slice(0, 7)}; preparing upstream ${job.target_sha.slice(0, 7)} on a branch (the live copy is not touched)`);
    await git(repo, ['fetch', '--quiet', 'origin', 'main']);
    await git(repo, ['worktree', 'add', '--quiet', '-b', branch, wt, 'origin/main']);
    branchMade = true;

    await mkdir(src);
    await fetchUpstream(job.repo, job.target_sha, src);
    const committedAt = (await git(src, ['log', '-1', '--format=%cI'])).trim();
    let version = job.target_upstream_version || null;
    try { version = JSON.parse(readFileSync(path.join(src, '.claude-plugin/plugin.json'), 'utf8')).version || version; } catch { /* keep the reported one */ }
    await log(`fetched upstream ${job.target_sha.slice(0, 7)} (${version || 'no version'}, ${committedAt})`);

    const dest = path.join(wt, job.path);
    const oldRoot = path.join(repo, job.path);
    const skills = await copyUpstream(src, dest, { leftOut: job.left_out || [] });
    await pinUpstream(dest, { sha: job.target_sha, version, committedAt: new Date(committedAt).toISOString().replace('.000Z', 'Z') });
    await log(`re-copied ${skills.length} skills (left out: ${(job.left_out || []).join(', ') || 'none'})`);

    const lost = lostPieces({ oldRoot, newRoot: dest, skills: job.required_skills || [], scripts: job.required_scripts || [] });
    if (lost.added.length) await log(`new skills: ${lost.added.join(', ')}`);
    if (lost.lostSkills.length || lost.lostScripts.length) {
      throw new Error(`upstream drops what the Reel Lab uses: ${[...lost.lostSkills, ...lost.lostScripts].join(', ')}`);
    }
    await log(`all ${(job.required_skills || []).length} skills and ${(job.required_scripts || []).length} tools the Reel Lab uses are still there`);

    const changed = (await git(wt, ['status', '--porcelain', '--', job.path])).split('\n').filter(Boolean);
    if (!changed.length) throw new Error('upstream changed nothing in the files we copy');
    await log(`${changed.length} file(s) changed`);

    const tests = VENDORED_TESTS[job.plugin] || [];
    await linkNodeModules(repo, wt);
    for (const file of tests) {
      const t = await vitestFile(file, { cwd: wt, env: { ...process.env, DB_PATH: path.join(tmp, 'test.db') }, log });
      if (!t.ok) throw new Error(`Reel Lab tests failed (${file}): ${t.detail}`);
      await log(`${file} passed: ${t.detail}`);
    }

    await git(wt, ['add', '--', job.path]);
    await git(wt, ['commit', '--quiet', '-m', `Instagram agent skills: upstream ${job.target_sha.slice(0, 7)}`, '-m',
      `Re-copied from ${job.repo} at ${job.target_sha} (was ${live.sha}).\nReviewed by Q, Reel Lab tests passed. Update #${job.update_id}, prepared by the plugin update worker; not pushed.`]);
    const stat = await git(repo, ['diff', '--stat', `origin/main..${branch}`]);
    await log(`committed on ${branch}:\n${tail(stat, 1500)}`);
    await git(repo, ['worktree', 'remove', '--force', wt], { allowFail: true });
    return finish('branch_ready', { branch, to_version: job.target_sha });
  } catch (err) {
    await log(`stopped: ${err.message}`);
    await git(repo, ['worktree', 'remove', '--force', wt], { allowFail: true });
    if (branchMade) await git(repo, ['branch', '-D', branch], { allowFail: true });
    return finish('failed', { error: String(err.message).slice(0, 600) });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------ one update

export async function updatePlugin(job, { hookFn = hook } = {}) {
  if (job.vendored) return updateVendored(job, { hookFn });
  const lines = [];
  const log = async (s) => {
    const l = `${new Date().toISOString().slice(11, 19)} ${s}`;
    lines.push(l);
    console.log(`[plugins] #${job.update_id} ${l}`);
    try { await hookFn('plugin_update_log', { update_id: job.update_id, log: l }); } catch { /* a lost line must not stop the update */ }
  };
  const finish = async (status, extra = {}) => {
    await hookFn('finish_plugin_update', { update_id: job.update_id, status, log: lines.join('\n'), ...extra });
    try { await appendNightReport(`PLUGIN ${job.plugin} ${status.toUpperCase()}${extra.to_version ? ` · ${extra.to_version}` : ''}${extra.error ? ` · ${extra.error}` : ''}`); } catch { /* vault offline */ }
    return { status, ...extra };
  };

  const before = installedPlugin(job.install_id);
  if (!before) return finish('failed', { error: `${job.install_id} is not installed on this Mac` });
  await log(`installed ${before.version}; updating towards ${job.target_version}`);

  const backup = `${INSTALLED_FILE}.bak-update-${job.update_id}`;
  await copyFile(INSTALLED_FILE, backup);

  const mk = await run(CLAUDE_BIN, ['plugin', 'marketplace', 'update', job.marketplace], { timeoutMs: 5 * MIN });
  if (mk.code !== 0) return finish('failed', { error: `marketplace update failed: ${tail(mk.err || mk.out, 300)}` });
  const up = await run(CLAUDE_BIN, ['plugin', 'update', job.install_id, '--scope', 'user', '--json'], { timeoutMs: 10 * MIN });
  const upJson = lastJson(up.out);
  if (up.code !== 0) {
    // Refused before installing (e.g. a declared command a person must accept): nothing changed.
    const now = installedPlugin(job.install_id);
    if (!now || now.version === before.version) return finish('failed', { error: `claude plugin update refused: ${tail(upJson ? JSON.stringify(upJson) : (up.err || up.out), 300)}` });
  }

  const after = installedPlugin(job.install_id);
  if (!after || after.version === before.version) return finish('failed', { error: `still on ${before.version} after the update (the marketplace may not have the release yet)` });
  await log(`now on ${after.version}`);

  // Whether the new runtime replaced the live one. Setup builds in a staging
  // folder, so until it succeeds the old runtime is untouched and a rollback
  // has nothing to rebuild (rebuilding then only fought the killed setup's lock).
  let runtimeReplaced = false;
  const rollback = async (why) => {
    await log(`rolling back to ${before.version}: ${why}`);
    await copyFile(backup, INSTALLED_FILE);
    if (job.plugin === 'claude-seo' && !runtimeReplaced) {
      await log('the runtime was not replaced, so the old one is still in place');
    } else if (job.plugin === 'claude-seo') {
      const s = await seoSetup(before.installPath, log);
      await log(s.ok ? `runtime rebuilt for ${before.version}` : `runtime rebuild for ${before.version} failed: ${s.reason}`);
    }
    return finish('rolled_back', { to_version: before.version, error: why });
  };

  try {
    return await checkAndFinish();
  } catch (err) {
    return rollback(`crashed: ${err.message}`.slice(0, 400));
  }

  async function checkAndFinish() {
  const lost = lostPieces({ oldRoot: before.installPath, newRoot: after.installPath, skills: job.required_skills || [], scripts: job.required_scripts || [] });
  if (lost.added.length) await log(`new skills: ${lost.added.join(', ')}`);
  if (lost.lostSkills.length || lost.lostScripts.length) {
    return rollback(`the new version drops what our workers call: ${[...lost.lostSkills, ...lost.lostScripts].join(', ')}`);
  }
  await log(`all ${(job.required_skills || []).length} skills and ${(job.required_scripts || []).length} scripts our workers call are still there`);

  if (job.plugin === 'claude-seo') {
    await log(`rebuilding the claude-seo Python runtime (several minutes; on a slow link it keeps going while downloads progress, up to ${SETUP_MINUTES} min)`);
    const s = await seoSetup(after.installPath, log);
    runtimeReplaced = !!s.replaced;
    if (!s.ok) return rollback(`runtime setup failed: ${s.reason}`);
    await log('runtime ready');
  }

  await log('smoke check');
  const smoke = await smokeCheck(job, after.installPath);
  if (!smoke.ok) return rollback(`smoke check failed: ${smoke.detail}`);
  await log(`smoke check passed: ${smoke.detail}`);

  if (job.plugin === 'claude-seo' && job.drift_urls?.length) {
    let ok = 0;
    for (const url of job.drift_urls) {
      const r = await recaptureDriftBaseline(url, after.installPath);
      if (r.ok) ok++; else await log(`drift baseline for ${url} not captured: ${r.reason}`);
    }
    await log(`drift baselines re-captured: ${ok}/${job.drift_urls.length}`);
  }

  return finish('updated', { to_version: after.version });
  }
}

// ------------------------------------------------------------ main

async function main() {
  const res = await hook('claim_plugin_updates', { worker: WORKER });
  const data = res.data || {};
  if (data.held) console.log(`[plugins] updates held: ${data.held}`);
  const jobs = data.jobs || [];
  if (data.status_due && !jobs.length) await reportStatus(data.plugins || []);
  for (const job of jobs) {
    try {
      await updatePlugin(job);
    } catch (err) {
      console.error(`[plugins] #${job.update_id} crashed:`, err);
      try { await hook('finish_plugin_update', { update_id: job.update_id, status: 'failed', error: `worker crashed: ${err.message}`.slice(0, 900) }); } catch { /* server unreachable */ }
    }
  }
  if (jobs.length) await reportStatus(data.plugins || []);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error('[plugins] worker failed:', err.message); process.exit(1); });
}
