#!/usr/bin/env node
/**
 * Deploy worker: deploys the batches 007 pressed Deploy on in the SEO
 * Monitor's "Last night" section. Deploy only queues them; the server hands
 * them out from 00:30 to 03:00 IST, so this runs at night. A plain script,
 * no AI; it does exactly what the repo's deploy manifest says, in this order:
 *
 *   1. Fresh worktree at origin/<branch>; replay the night's fix commits on it.
 *      A fix that clashes with newer work on <branch> is left out and handed
 *      back to be written again on the latest code (job.can_redo; it needs the
 *      user's Deploy again). A blog post's clash stops here; nothing is pushed.
 *   2. Run the manifest's checks.
 *   3. ssh_pull_build and ssh_rsync_static: the server must be at
 *      origin/<branch> (its git HEAD, or the .deployed-commit file an upload
 *      leaves), so a Deploy never takes other, unapproved commits live along
 *      with the fixes. The one exception: the server is behind <branch> only
 *      by commits under the manifest's tooling_paths (scripts, tests), which
 *      the site never runs; they ride along and the log names them.
 *      ssh_upload_files instead checks each file the fixes change: its live
 *      copy must be the one on origin/<branch>, and only those files go up.
 *   4. Push to <branch>, run the deploy (ssh commands; a local build uploaded
 *      with rsync; or nothing for git_push, where the host deploys on push),
 *      then check every health URL.
 *   5. Health check fails → revert the fixes, push, deploy again, check again:
 *      "rolled_back". If even that fails the result says so loudly.
 *
 * The SSH host is an alias in ~/.ssh/config; the manifest never holds keys.
 *
 *   node scripts/deploy_worker.mjs --once
 */

import os from 'os';
import path from 'path';
import { existsSync } from 'fs';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { execFile } from 'child_process';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { appendNightReport } from './lib/nightReport.mjs';
import { hook } from './lib/hook.mjs';
import { run, git, sh, tail, healthCheck } from './lib/proc.mjs';
import { loadManifest, siteFiles, fixMayTouch, NIGHT_DEPLOY_TYPES, DEPLOYED_COMMIT_FILE } from './lib/deployManifest.mjs';
import { withRepoLock } from './lib/repoLock.mjs';
import { prepareWorktree } from './lib/worktree.mjs';

const WORKER = os.hostname();


const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15'];

/** How the worker reaches a server; tests swap it for a local folder. */
export const transport = {
  ssh: (alias, command) => run('ssh', [...SSH_OPTS, alias, command], { timeoutMs: 15 * 60 * 1000 }),
  rsync: (args) => run('rsync', args, { timeoutMs: 15 * 60 * 1000 }),
};

// Every site shares one lock, so only one builds, tests and uploads at a time:
// on 2026-12-25 F16s's tests timed out while Dr. Divya's site was building.
const ALL_SITES = '/hyphening-all-sites';

const RETRY_WAITS_MS = [20_000, 60_000];
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
// rsync's exit codes for a lost connection (255 is ssh's own). Its other codes are real errors.
const RSYNC_DROPPED = [10, 12, 30, 35, 255];
// ssh never got in, so the command did not start and is safe to send again.
const SSH_NOT_IN = /kex_exchange_identification|banner exchange|ssh: connect to host/i;

/** Do it again, up to twice, while the server drops the connection. */
async function again(what, act, dropped, log, net) {
  for (const ms of net.retryWaitsMs || RETRY_WAITS_MS) {
    const res = await act();
    if (!dropped(res)) return res;
    log(`the server dropped the connection (${what}); trying again in ${Math.round(ms / 1000)} s`);
    await pause(ms);
  }
  return act();
}

/** The transport, with dropped connections tried again. An upload sent twice ends the same: rsync sends what's missing. */
const steady = (net, log) => ({
  ssh: (alias, command) => again('command', () => net.ssh(alias, command), (r) => r.code === 255 && SSH_NOT_IN.test(r.err), log, net),
  rsync: (args) => again('upload', () => net.rsync(args), (r) => RSYNC_DROPPED.includes(r.code), log, net),
});

/** Push; when the repo's own push check only ran out of time on a busy Mac, run it once more. It runs in full, so a real failure still stops the push. */
async function pushTo(wt, target, log) {
  const args = ['push', '--quiet', 'origin', `HEAD:${target}`];
  const res = await git(wt, args, { allowFail: true });
  if (res.code === 0 || !/Exceeded timeout of \d+ ms/.test(res.err)) return res;
  log("the site's tests ran out of time before the push; running them once more");
  return git(wt, args, { allowFail: true });
}

const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

function serverCommand(d, commands) {
  const prefix = d.path_prefix ? `export PATH="${d.path_prefix}:$PATH" && ` : '';
  return `${prefix}cd ${q(d.dir)} && ${commands.join(' && ')}`;
}

/** The commit the server says is live, or { error }. */
async function serverCommit(d, net) {
  const cmd = d.type === 'ssh_rsync_static'
    ? `cat ${q(`${d.remote_dir}/${DEPLOYED_COMMIT_FILE}`)}`
    : serverCommand(d, ['git rev-parse HEAD']);
  const res = await net.ssh(d.host_alias, cmd);
  if (res.code !== 0) {
    const why = tail(res.err || res.out, 200);
    if (d.type === 'ssh_rsync_static' && /No such file/i.test(why)) {
      return { error: `the server has no ${d.remote_dir}/${DEPLOYED_COMMIT_FILE}, so which commit is live is unknown. Deploy once by hand (the repo's deploy script writes it), then press Deploy again.` };
    }
    return { error: `can't reach the server over SSH (alias "${d.host_alias}"): ${why}` };
  }
  return { commit: res.out.trim().split('\n').pop() };
}

/**
 * Whether the only commits between the live server and <branch> touch the
 * manifest's tooling_paths, so a Deploy carrying them along changes nothing on
 * the site. { ok, files } or { ok: false, why }. The server must be behind
 * <branch> (an ancestor of it), never on a commit of its own.
 */
export async function toolingOnlyGap(repo, manifest, serverHead, remoteHead) {
  if (!(manifest.tooling_paths || []).length) return { ok: false, why: '' };
  const anc = await git(repo, ['merge-base', '--is-ancestor', serverHead, remoteHead], { allowFail: true });
  if (anc.code !== 0) return { ok: false, why: ' (the live commit is not on the branch)' };
  const files = (await git(repo, ['diff', '--name-only', serverHead, remoteHead])).split('\n').filter(Boolean);
  const site = siteFiles(manifest, files);
  if (site.length) return { ok: false, why: ` (site files: ${site.slice(0, 3).join(', ')}${site.length > 3 ? ` and ${site.length - 3} more` : ''})` };
  return { ok: true, files };
}

/** rsync arguments for uploading <wt>/<local_dir> to <alias>:<remote_dir>. */
export function rsyncArgs(d, wt) {
  // --checksum: by default rsync skips a file whose size and modified time (to
  // the second) match the server's, so a rollback built within a second of the
  // deploy left the old .deployed-commit, and any same-sized page, live.
  const args = ['-az', '--checksum', '--delete', '--itemize-changes', '-e', `ssh ${SSH_OPTS.join(' ')}`];
  // Protected paths on the server are neither deleted nor replaced: folders and files that aren't the site's.
  for (const p of d.protect || []) args.push('--filter', `P ${p}`);
  for (const p of d.exclude || []) args.push('--exclude', p);
  args.push(`${path.join(wt, d.local_dir)}/`, `${d.host_alias}:${d.remote_dir}/`);
  return args;
}

/** Build in the worktree, stamp the commit, upload. */
async function rsyncStaticStep(d, wt, log, net) {
  for (const cmd of d.build) {
    const res = await sh(cmd, wt);
    if (res.code !== 0) return { ok: false, error: `build "${cmd}" failed: ${tail(res.err || res.out, 300)}` };
  }
  const out = path.join(wt, d.local_dir);
  const missing = ['index.html', ...(d.require || [])].filter((f) => !existsSync(path.join(out, f)));
  if (missing.length) return { ok: false, error: `the build didn't produce ${missing.map((f) => `${d.local_dir}/${f}`).join(', ')}; nothing uploaded` };
  await writeFile(path.join(out, DEPLOYED_COMMIT_FILE), `${await git(wt, ['rev-parse', 'HEAD'])}\n`);
  log(`built ${d.local_dir}/`);
  const res = await net.rsync(rsyncArgs(d, wt));
  const changed = res.out.split('\n').filter((l) => l && !l.startsWith('.')).length;
  log(`rsync: ${changed} change(s)${res.err.trim() ? `\n${tail(res.err, 400)}` : ''}`);
  return res.code === 0 ? { ok: true } : { ok: false, error: `upload failed (rsync exit ${res.code}): ${tail(res.err || res.out, 300)}` };
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** A file's bytes at a commit, or null when it isn't there. */
function fileAt(repo, commit, file) {
  return new Promise((resolve) => {
    execFile('git', ['cat-file', 'blob', `${commit}:${file}`], { cwd: repo, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
      (err, out) => resolve(err ? null : out));
  });
}

/** sha256 of each file in the server's app folder ('' when it isn't there), or { error }. */
export async function serverHashes(d, files, net) {
  const loop = `for f in ${files.map(q).join(' ')}; do if [ -f "$f" ]; then sha256sum -- "$f" | cut -d' ' -f1; else echo -; fi; done`;
  const res = await net.ssh(d.host_alias, serverCommand(d, [loop]));
  const lines = res.out.trim().split('\n');
  if (res.code !== 0 || lines.length !== files.length) {
    return { error: `can't read the live files over SSH (alias "${d.host_alias}", folder ${d.dir}): ${tail(res.err || res.out, 200)}` };
  }
  return { hashes: Object.fromEntries(files.map((f, i) => [f, lines[i] === '-' ? '' : lines[i].trim()])) };
}

/**
 * ssh_upload_files: whether every file the fixes change is, on the server,
 * exactly what it is at `base` (origin/<branch>), so uploading the fixed copy
 * takes only the fixes live. { ok } or { ok: false, error }.
 */
export async function liveMatchesBase(repo, d, files, base, net) {
  const live = await serverHashes(d, files, net);
  if (live.error) return { ok: false, error: live.error };
  const differ = [];
  for (const f of files) {
    const want = await fileAt(repo, base, f);
    if ((want ? sha256(want) : '') !== live.hashes[f]) differ.push(f);
  }
  if (!differ.length) return { ok: true };
  return { ok: false, error: `the live ${differ.join(', ')} ${differ.length > 1 ? 'differ' : 'differs'} from ${base.slice(0, 8)} on the branch: the server has a change that isn't on the branch, or the branch has one that isn't live yet. Nothing was pushed or uploaded. Deploy by hand so the two match, then press Deploy again.` };
}

/** rsync arguments for uploading the listed files (relative to wt) into <alias>:<dir>. */
export function uploadArgs(d, wt, listFile) {
  // --inplace keeps each live file's owner and group (www-data); no --delete, ever.
  // No -t: setting a date needs to own the folder, and F16s's resources/ is
  // root's, so every upload there ended in exit 23 and a rollback. --checksum
  // decides what to send, so dates aren't needed.
  return ['-r', '--checksum', '--inplace', '--itemize-changes', `--files-from=${listFile}`,
    '-e', `ssh ${SSH_OPTS.join(' ')}`, `${wt}/`, `${d.host_alias}:${d.dir}/`];
}

/**
 * Upload the files that exist in the worktree, remove the ones that don't
 * (a file a fix created, on rollback), run the commands, note it in the
 * release log.
 */
async function uploadFilesStep(d, wt, files, note, log, net) {
  const up = files.filter((f) => existsSync(path.join(wt, f)));
  const gone = files.filter((f) => !up.includes(f));
  if (up.length) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'seo-upload-'));
    try {
      const list = path.join(dir, 'files');
      await writeFile(list, `${up.join('\n')}\n`);
      const res = await net.rsync(uploadArgs(d, wt, list));
      if (res.code !== 0) return { ok: false, error: `upload failed (rsync exit ${res.code}): ${tail(res.err || res.out, 300)}` };
      log(`uploaded ${up.join(', ')}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const after = [...(gone.length ? [`rm -f -- ${gone.map(q).join(' ')}`] : []), ...(d.commands || [])];
  if (d.release_log) after.push(`printf '%s\\n' ${q(`${new Date().toISOString().slice(0, 19)}Z ${note}`)} >> ${q(d.release_log)}`);
  if (after.length) {
    const res = await net.ssh(d.host_alias, serverCommand(d, after));
    if (gone.length) log(`removed ${gone.join(', ')}`);
    log(`server: ${tail(res.out, 800)}${res.err.trim() ? `\n${tail(res.err, 400)}` : ''}`);
    if (res.code !== 0) return { ok: false, error: `server commands failed after the upload (exit ${res.code}): ${tail(res.err || res.out, 300)}` };
  }
  return { ok: true };
}

/** Run the deploy step for the manifest's type; { ok, error }. */
async function deployStep(manifest, wt, log, net, upload = {}) {
  const d = manifest.deploy;
  if (d.type === 'git_push') { log('git_push: the host deploys on push'); return { ok: true }; }
  if (d.type === 'ssh_rsync_static') return rsyncStaticStep(d, wt, log, net);
  if (d.type === 'ssh_upload_files') return uploadFilesStep(d, wt, upload.files || [], upload.note || '', log, net);
  const res = await net.ssh(d.host_alias, serverCommand(d, d.commands));
  log(`server: ${tail(res.out, 800)}${res.err.trim() ? `\n${tail(res.err, 400)}` : ''}`);
  return res.code === 0 ? { ok: true } : { ok: false, error: `server deploy failed (exit ${res.code}): ${tail(res.err || res.out, 300)}` };
}

/**
 * One Deploy. `job` is a claim_seo_deploys entry. Returns the result it
 * reported: { status: live|rolled_back|deploy_failed, live_commit?, error? }.
 */
/**
 * The fixes in the order they were made on the night branch. Each fix is made
 * on top of the one before it, often in the same file, but the server lists
 * them by recommendation id, which needn't match: on 2026-11-07 #1950 was
 * replayed before the #1983 it was made on, and clashed. Commits git can't
 * place keep their order, at the end.
 */
export async function inBranchOrder(repo, commits, baseCommit) {
  const args = ['rev-list', '--topo-order', '--reverse', ...commits.map(c => c.commit_sha)];
  if (baseCommit) args.push(`^${baseCommit}`);
  const res = await git(repo, args, { allowFail: true });
  const order = res.code === 0 ? res.out.trim().split('\n') : [];
  const at = (c) => { const i = order.indexOf(c.commit_sha); return i === -1 ? Infinity : i; };
  return commits.map((c, i) => ({ c, i })).sort((a, b) => (at(a.c) - at(b.c)) || (a.i - b.i)).map(x => x.c);
}

export async function deployBatch(job, { hookFn = hook, health = healthCheck, net = transport } = {}) {
  const lines = [];
  // Whether anything reached the remote. A failure before the push leaves the
  // fixes ready, so 007 can press Retry deploy once the cause is fixed.
  let pushed = false;
  const log = (s) => { const l = `${new Date().toISOString().slice(11, 19)} ${s}`; lines.push(l); console.log(`[deploy] ${l}`); };
  const finish = async (status, extra = {}) => {
    await hookFn('finish_seo_deploy', { batch_id: job.batch_id, status, pushed, log: lines.join('\n'), ...extra });
    await appendNightReport(`DEPLOY ${status.toUpperCase()} · ${job.client.name}${extra.error ? ` · ${extra.error}` : ''}`);
    return { status, ...extra };
  };

  const repo = job.client.repo_path;
  if (!repo || !existsSync(path.join(repo, '.git'))) return finish('deploy_failed', { error: `site repo ${repo || '(none)'} not found on this Mac` });
  const { manifest, errors, source } = await loadManifest(repo);
  if (errors.length) return finish('deploy_failed', { error: `manifest: ${errors.join('; ')}` });
  log(`manifest read from ${source}`);
  if (!NIGHT_DEPLOY_TYPES.includes(manifest.deploy.type)) return finish('deploy_failed', { error: `deploy type ${manifest.deploy.type} can't be deployed by the button` });
  if (!job.commits.length) return finish('deploy_failed', { error: 'no fixes to deploy' });

  try {
    return await withRepoLock(ALL_SITES, () => deployLocked(job, { repo, manifest, health, net: steady(net, log), log, finish, markPushed: () => { pushed = true; } }), { log });
  } catch (err) {
    if (/another deploy is still running/.test(err.message)) return finish('deploy_failed', { error: err.message });
    throw err;
  }
}

/** The deploy itself, from reading what is live to the health check, while no other worker deploys any site. */
async function deployLocked(job, { repo, manifest, health, net, log, finish, markPushed }) {
  const target = manifest.branch;
  await git(repo, ['fetch', '--quiet', 'origin', target]);
  const remoteHead = await git(repo, ['rev-parse', `origin/${target}`]);
  log(`origin/${target} is ${remoteHead.slice(0, 8)}; ${job.commits.length} fix(es) to deploy`);

  if (manifest.deploy.type === 'ssh_pull_build' || manifest.deploy.type === 'ssh_rsync_static') {
    const live = await serverCommit(manifest.deploy, net);
    if (live.error) return finish('deploy_failed', { error: live.error });
    const serverHead = live.commit;
    if (serverHead !== remoteHead) {
      const behind = await toolingOnlyGap(repo, manifest, serverHead, remoteHead);
      if (!behind.ok) {
        return finish('deploy_failed', { error: `the server is at ${serverHead.slice(0, 8)} but ${target} is at ${remoteHead.slice(0, 8)}: other changes are waiting to deploy${behind.why}. Deploy those first (normal approval), then press Deploy again.` });
      }
      log(`the server is at ${serverHead.slice(0, 8)}; going ahead, since ${target} only adds tooling the site doesn't use: ${behind.files.join(', ')}`);
    }
  }

  const wt = await mkdtemp(path.join(os.tmpdir(), 'seo-deploy-'));
  await git(repo, ['worktree', 'add', '--quiet', '--detach', wt, remoteHead]);
  try {
    // Without these the checks can't build (2026-11-03: "vite: command not found").
    try { await prepareWorktree(repo, wt, manifest); } catch (err) { return finish('deploy_failed', { error: err.message }); }
    // Fixes left out because newer code changed the same lines. One made on top
    // of a skipped fix in the same lines clashes too, and is left out with it.
    const skipped = [];
    const done = finish;
    finish = (status, extra = {}) => done(status, skipped.length ? { ...extra, skipped } : extra);
    for (const c of await inBranchOrder(repo, job.commits, job.base_commit)) {
      const pick = await git(wt, ['cherry-pick', c.commit_sha], { allowFail: true });
      if (pick.code !== 0) {
        await git(wt, ['cherry-pick', '--abort'], { allowFail: true });
        if (job.can_redo) {
          skipped.push({ rec_id: c.rec_id });
          log(`fix #${c.rec_id} (${c.metric}) clashes with newer changes on ${target}; left out, to be written again on the latest code`);
          continue;
        }
        return finish('deploy_failed', { error: `fix #${c.rec_id} (${c.metric}) clashes with newer changes on ${target}. Nothing was pushed. Discard, then press "Fix tonight" on the fixes you still want: discarded fixes go to Needs you and aren't redone on their own.` });
      }
    }
    if (skipped.length === job.commits.length) {
      return finish('deploy_failed', { error: `newer code on ${target} changed the same lines as ${skipped.length === 1 ? 'the fix' : `all ${skipped.length} fixes`}. Nothing was pushed. Written again on the latest code in the 03:30 run, for your Deploy.` });
    }
    log(`replayed ${job.commits.length - skipped.length} commit(s)`);

    for (const check of manifest.checks || []) {
      const res = await sh(check, wt);
      if (res.code !== 0) return finish('deploy_failed', { error: `check "${check}" failed: ${tail(res.err || res.out, 300)}` });
    }
    if ((manifest.checks || []).length) log('checks passed');

    // ssh_upload_files: only the files the fixes change go up, and only when
    // each live copy is the branch's, so nothing else rides along.
    let upload = {};
    if (manifest.deploy.type === 'ssh_upload_files') {
      const files = (await git(wt, ['diff', '--no-renames', '--name-only', remoteHead, 'HEAD'])).split('\n').filter(Boolean);
      if (!files.length) return finish('deploy_failed', { error: 'the fixes change no files; nothing to upload' });
      const off = files.filter((f) => !fixMayTouch(manifest, f));
      if (off.length) return finish('deploy_failed', { error: `the fixes change ${off.join(', ')}, which night fixes may not edit. Nothing was pushed or uploaded.` });
      const same = await liveMatchesBase(repo, manifest.deploy, files, remoteHead, net);
      if (!same.ok) return finish('deploy_failed', { error: same.error });
      log(`live copies of ${files.join(', ')} match ${target}`);
      const recs = job.commits.filter((c) => !skipped.some((s) => s.rec_id === c.rec_id)).map((c) => `#${c.rec_id}`).join(' ');
      upload = { files, note: `${(await git(wt, ['rev-parse', 'HEAD'])).slice(0, 8)} night SEO fixes ${recs} (deploy worker): ${files.join(', ')}` };
    }

    const push = await pushTo(wt, target, log);
    if (push.code !== 0) return finish('deploy_failed', { error: `push refused: ${tail(push.err, 300)}` });
    markPushed();
    const live = await git(wt, ['rev-parse', 'HEAD']);
    log(`pushed ${live.slice(0, 8)}`);

    let step = await deployStep(manifest, wt, log, net, upload);
    let checked = step.ok ? await health(manifest.health_check) : { ok: false };
    if (step.ok && checked.ok) {
      log('health check passed');
      await git(repo, ['branch', '-D', job.branch], { allowFail: true });
      return finish('live', { live_commit: live });
    }

    // Roll back: revert the fixes on top, push, deploy again.
    const why = step.ok ? `health check failed: ${checked.error}` : step.error;
    log(`${why}; rolling back`);
    await git(wt, ['revert', '--no-edit', `${remoteHead}..HEAD`]);
    const back = await pushTo(wt, target, log);
    if (back.code !== 0) return finish('deploy_failed', { error: `${why}. ROLLBACK PUSH FAILED (${tail(back.err, 200)}): the site may be broken, check it now.` });
    const undo = upload.files ? { files: upload.files, note: `${(await git(wt, ['rev-parse', 'HEAD'])).slice(0, 8)} ROLLED BACK night SEO fixes (deploy worker; ${why.slice(0, 120)}): ${upload.files.join(', ')}` } : {};
    step = await deployStep(manifest, wt, log, net, undo);
    checked = step.ok ? await health(manifest.health_check, { rolledBack: true }) : { ok: false, error: step.error };
    if (!checked.ok) return finish('deploy_failed', { error: `${why}. ROLLBACK DEPLOYED BUT THE SITE IS STILL FAILING (${checked.error}): check it now.` });
    log('rolled back; health check passed');
    return finish('rolled_back', { error: why, live_commit: await git(wt, ['rev-parse', 'HEAD']) });
  } finally {
    await git(repo, ['worktree', 'remove', '--force', wt], { allowFail: true });
    await rm(wt, { recursive: true, force: true });
  }
}

async function main() {
  const res = await hook('claim_seo_deploys', { worker: WORKER });
  const deploys = res?.data?.deploys || [];
  if (deploys.length === 0) return console.log('[deploy] Nothing to deploy.');
  for (const job of deploys) {
    try {
      const r = await deployBatch(job);
      console.log(`[deploy] ${job.client.name}: ${r.status}`);
    } catch (err) {
      console.error(`[deploy] ${job.client.name}: ${err.message}`);
      await hook('finish_seo_deploy', { batch_id: job.batch_id, status: 'deploy_failed', error: err.message.slice(0, 800) }).catch(() => {});
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error('[deploy] Fatal:', err); process.exit(1); });
}
