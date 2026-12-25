/**
 * One holder at a time per name on this Mac (deploy_worker.mjs uses one name for
 * every site, since two builds at once are too much for it). The connector starts the
 * deploy worker and the blog publish worker together at 00:55, and both push
 * to the same repo and upload the same site (Dr. Divya's): the second push was
 * refused on 2026-12-20. The later one now waits for the first to finish.
 *
 * A lock is a folder holding its owner's process id; one left by a process
 * that is gone (a crash, a restart) is taken over.
 */

import os from 'os';
import path from 'path';
import { createHash } from 'crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'fs/promises';

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// Two locks for one name inside one process wait for each other too.
const held = new Set();

/** Whether the lock's owner is gone. Without a readable id it gets 10 s to write one. */
async function abandoned(dir) {
  const pid = parseInt(await readFile(path.join(dir, 'pid'), 'utf8').catch(() => ''), 10);
  if (pid === process.pid) return !held.has(dir);
  if (pid) return !alive(pid);
  const s = await stat(dir).catch(() => null);
  return !!s && Date.now() - s.mtimeMs > 10_000;
}

/** Runs fn while holding the lock. Throws when it is still taken after maxWaitMs. */
export async function withRepoLock(repo, fn, { log = () => {}, pollMs = 5000, maxWaitMs = 90 * 60_000, root = os.tmpdir() } = {}) {
  const dir = path.join(root, `hyphening-deploy-${createHash('sha1').update(path.resolve(repo)).digest('hex').slice(0, 12)}.lock`);
  const start = Date.now();
  for (let waited = false; ; waited = true) {
    try {
      await mkdir(dir);
      held.add(dir);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    if (await abandoned(dir)) { await rm(dir, { recursive: true, force: true }); continue; }
    if (Date.now() - start > maxWaitMs) throw new Error('another deploy is still running. Nothing was pushed. Try again.');
    if (!waited) log('another deploy is running; waiting for it');
    await new Promise((r) => setTimeout(r, pollMs));
  }
  try {
    await writeFile(path.join(dir, 'pid'), String(process.pid));
    return await fn();
  } finally {
    held.delete(dir);
    await rm(dir, { recursive: true, force: true });
  }
}
