/**
 * Git worktrees for the night workers: a separate copy of a client repo, so the
 * repo's own working folder (and anyone's uncommitted edits) is never touched.
 */

import os from 'os';
import path from 'path';
import { existsSync } from 'fs';
import { mkdir, mkdtemp, readdir, rm, rmdir, stat, symlink } from 'fs/promises';
import { run, tail } from './proc.mjs';

const MIN = 60 * 1000;
// Logs of installs that failed or stalled; npm itself keeps only its last 10.
const INSTALL_LOGS = path.join(os.homedir(), 'Library', 'Logs', 'hyphening-installs');
const KEEP_LOGS = 10;

/**
 * The real repo's node_modules (root and each first-level folder with a
 * package.json, e.g. frontend/), linked into the worktree so the manifest's
 * checks can build. Returns the linked paths, which callers leave out of
 * "changed files" and of git clean.
 */
export async function linkNodeModules(repo, wt) {
  const linked = [];
  const dirs = [''];
  for (const e of await readdir(repo, { withFileTypes: true })) {
    if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules' && existsSync(path.join(repo, e.name, 'package.json'))) dirs.push(e.name);
  }
  for (const d of dirs) {
    const from = path.join(repo, d, 'node_modules');
    const to = path.join(wt, d, 'node_modules');
    if (existsSync(from) && existsSync(path.join(wt, d)) && !existsSync(to)) {
      await symlink(from, to, 'dir');
      linked.push(path.join(d, 'node_modules'));
    }
  }
  return linked;
}

/** Grows while an install works: npm's log in bytes plus the worktree's size on disk. */
async function installProgress(wt, logDir) {
  let bytes = 0;
  for (const f of await readdir(logDir)) bytes += (await stat(path.join(logDir, f))).size;
  const du = await run('du', ['-sk', wt], { timeoutMs: 45 * 1000 });
  // Too slow to measure is not the same as stalled; the time limit still holds.
  if (du.stopped) return `unmeasured ${Date.now()}`;
  return `${bytes} ${parseInt(du.out, 10) || 0}`;
}

/** Removes the worktree's node_modules (root and first-level folders). */
async function clearInstall(wt) {
  const dirs = [''];
  for (const e of await readdir(wt, { withFileTypes: true })) {
    if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') dirs.push(e.name);
  }
  for (const d of dirs) await rm(path.join(wt, d, 'node_modules'), { recursive: true, force: true, maxRetries: 3 });
}

async function pruneLogs(logRoot) {
  const old = (await readdir(logRoot)).filter((n) => n.startsWith('install-')).sort().reverse().slice(KEEP_LOGS);
  for (const n of old) await rm(path.join(logRoot, n), { recursive: true, force: true });
}

/** Runs the install commands once. Resolves null, or { error, stopped } for the one that failed. */
async function installOnce(commands, wt, { timeoutMs, stallMs, checkMs, logRoot }) {
  await mkdir(logRoot, { recursive: true });
  const logDir = await mkdtemp(path.join(logRoot, `install-${new Date().toISOString().replace(/[:.]/g, '-')}-`));
  for (const cmd of commands) {
    const res = await run('/bin/sh', ['-c', cmd], {
      cwd: wt, env: { npm_config_logs_dir: logDir }, killTree: true,
      timeoutMs, stallMs, checkMs, progress: () => installProgress(wt, logDir),
    });
    if (res.code === 0 && !res.stopped) continue;
    // rmdir only removes an empty folder: the command wrote no npm log.
    const logged = await rmdir(logDir).then(() => false, () => true);
    await pruneLogs(logRoot);
    return { stopped: res.stopped, error: `install "${cmd}" failed: ${tail(res.err || res.out, 300)}${logged ? ` (npm log: ${logDir})` : ''}` };
  }
  await rm(logDir, { recursive: true, force: true });
  return null;
}

/**
 * Gets a worktree ready for the manifest's checks and build. With a manifest
 * `install` list, those commands install the packages inside the worktree (on
 * the internal disk, from npm's cache): needed where node_modules can't be a
 * link, as Turbopack refuses one that points outside the project ("Symlink
 * node_modules is invalid, it points out of the filesystem root"). Otherwise
 * the repo's node_modules are linked. Returns the linked paths; throws when an
 * install command fails.
 *
 * An install that stops moving for `stallMs`, or passes `timeoutMs`, is ended
 * and the list is run once more from a clean start: on 2027-01-01 an npm ci
 * that normally takes under a minute hung for its full 15 minutes at night. One
 * that fails by itself (a bad lockfile, say) is not repeated.
 */
export async function prepareWorktree(repo, wt, manifest, { timeoutMs = 15 * MIN, stallMs = 4 * MIN, checkMs = 30 * 1000, logRoot = INSTALL_LOGS } = {}) {
  if (!manifest.install?.length) return linkNodeModules(repo, wt);
  const limits = { timeoutMs, stallMs, checkMs, logRoot };
  const first = await installOnce(manifest.install, wt, limits);
  if (!first) return [];
  if (!first.stopped) throw new Error(first.error);
  console.log(`[worktree] ${first.error}; clearing it and trying once more`);
  await clearInstall(wt);
  const second = await installOnce(manifest.install, wt, limits);
  if (second) throw new Error(`${second.error} (second try; the first one hung too)`);
  console.log('[worktree] the second install worked');
  return [];
}
