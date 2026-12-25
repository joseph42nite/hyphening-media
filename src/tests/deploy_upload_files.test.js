/**
 * The ssh_upload_files deploy type (a server folder that isn't a git checkout
 * and is kept up to date by uploading files, e.g. F16s), against a throwaway
 * repo and a local folder standing in for the server's app folder. SSH runs
 * the command locally; git, rsync and the worktrees are real.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { execFileSync } from 'child_process';
import { validateManifest } from '../../scripts/lib/deployManifest.mjs';
import { run } from '../../scripts/lib/proc.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-upload-'));
process.env.TMPDIR = tmp; // its own deploy lock, not the real one
process.env.VAULT_DIR = path.join(tmp, 'vault');

const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const remote = path.join(tmp, 'origin.git');
const repo = path.join(tmp, 'site');
const server = path.join(tmp, 'server', 'app');
const ALIAS = 'upload-test';

const deploy = { type: 'ssh_upload_files', host_alias: ALIAS, dir: server, commands: ['touch .views-cached'], release_log: 'RELEASE' };

// The fake server: ssh runs the command here; rsync's "<alias>:" is the local folder.
const net = {
  ssh: async (alias, command) => { expect(alias).toBe(ALIAS); return run('bash', ['-c', command]); },
  rsync: (args) => run('rsync', args.filter((a, i) => a !== '-e' && args[i - 1] !== '-e').map((a) => a.replace(`${ALIAS}:`, ''))),
};

const fakeHook = (calls) => async (event, payload) => { calls.push([event, payload]); return { data: {} }; };
const client = () => ({ id: 97, name: 'Upload site', website_url: 'https://upload.test/', repo_path: repo });
const onServer = (f) => (fs.existsSync(path.join(server, f)) ? fs.readFileSync(path.join(server, f), 'utf8') : null);
const ok = async () => ({ ok: true });

/** A night fix on its own branch from origin/main: { file: text | null (delete) }. */
function nightFix(name, files, rec) {
  sh(repo, 'fetch', '--quiet', 'origin');
  const base = sh(repo, 'rev-parse', 'origin/main');
  const wt = path.join(tmp, `wt-${name.replace('/', '-')}`);
  sh(repo, 'worktree', 'add', '--quiet', '-b', name, wt, base);
  for (const [f, text] of Object.entries(files)) {
    if (text === null) fs.rmSync(path.join(wt, f));
    else { fs.mkdirSync(path.dirname(path.join(wt, f)), { recursive: true }); fs.writeFileSync(path.join(wt, f), text); }
  }
  sh(wt, 'add', '-A');
  sh(wt, 'commit', '--quiet', '-m', `SEO: ${name} (#${rec})`);
  const sha = sh(wt, 'rev-parse', 'HEAD');
  sh(repo, 'worktree', 'remove', '--force', wt);
  return { batch_id: rec, branch: name, base_commit: base, client: client(), commits: [{ rec_id: rec, commit_sha: sha, metric: name }] };
}

let deployWorker;

beforeAll(async () => {
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['clone', '--quiet', remote, repo]);
  sh(repo, 'config', 'user.name', 'Test');
  sh(repo, 'config', 'user.email', 'test@example.test');
  fs.mkdirSync(path.join(repo, 'public'));
  fs.writeFileSync(path.join(repo, 'public', 'robots.txt'), 'User-agent: *\n');
  fs.writeFileSync(path.join(repo, 'welcome.blade.php'), '<title>Old</title>\n');
  fs.writeFileSync(path.join(repo, 'app.php'), 'v1\n');
  fs.writeFileSync(path.join(repo, 'hyphening.deploy.json'), JSON.stringify({
    client_id: 97, branch: 'main', checks: ['test -s public/robots.txt'], deploy,
    health_check: ['https://upload.test/'], rollback: 'git_revert',
    seo_fixes: { enabled: true, paths: ['public/robots.txt', 'public/llm.txt', 'public/llm-full.txt', 'welcome.blade.php'] },
  }, null, 2));
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '--quiet', '-m', 'site');
  sh(repo, 'push', '--quiet', 'origin', 'main');

  // The server as hand uploads left it: the site files, plus its own .env and log.
  fs.mkdirSync(path.join(server, 'public'), { recursive: true });
  for (const f of ['public/robots.txt', 'welcome.blade.php', 'app.php']) fs.copyFileSync(path.join(repo, f), path.join(server, f));
  fs.writeFileSync(path.join(server, '.env'), 'APP_KEY=x\n');
  fs.writeFileSync(path.join(server, 'RELEASE'), 'a97bcbff hand upload\n');

  // main moves on with app work that isn't live yet: it must not go up with a fix.
  fs.writeFileSync(path.join(repo, 'app.php'), 'v2\n');
  sh(repo, 'commit', '--quiet', '-am', 'app work, not deployed');
  sh(repo, 'push', '--quiet', 'origin', 'main');

  deployWorker = await import('../../scripts/deploy_worker.mjs');
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('ssh_upload_files manifest', () => {
  const base = { client_id: 1, branch: 'main', health_check: ['https://x.test/'], deploy };

  it('accepts a complete manifest, with night fixes on', () => {
    expect(validateManifest({ ...base, seo_fixes: { enabled: true, paths: ['public/robots.txt'] } })).toEqual([]);
    expect(validateManifest({ ...base, deploy: { type: 'ssh_upload_files', host_alias: 'f16s', dir: '/var/www/x' } })).toEqual([]);
  });

  it('rejects a relative folder, a release log outside it and commands that are not a list', () => {
    const errors = validateManifest({ ...base, deploy: { ...deploy, dir: 'www/x', release_log: '../RELEASE', commands: 'php artisan view:cache' } }).join('\n');
    expect(errors).toMatch(/deploy.dir/);
    expect(errors).toMatch(/deploy.release_log/);
    expect(errors).toMatch(/deploy.commands/);
  });

  it('uploads by file list, keeping owners and never deleting', () => {
    const args = deployWorker.uploadArgs(deploy, '/wt', '/tmp/list');
    expect(args).toEqual(expect.arrayContaining(['--inplace', '--checksum', '--files-from=/tmp/list']));
    expect(args.some((a) => a.startsWith('--delete'))).toBe(false);
    // Dates can't be set in a folder another account owns: it fails the whole upload.
    expect(args.filter((a) => /^-[a-z]*[ta]/.test(a) || a === '--times')).toEqual([]);
    expect(args.slice(-2)).toEqual(['/wt/', `${ALIAS}:${server}/`]);
  });
});

describe('ssh_upload_files deploy', { timeout: 120000 }, () => {
  it('uploads only the fixed files, runs the commands and notes it in the release log', async () => {
    const job = nightFix('seo/night-a', { 'welcome.blade.php': '<title>New</title>\n', 'public/llm.txt': '# Site\n' }, 1);
    const calls = [];
    const r = await deployWorker.deployBatch(job, { hookFn: fakeHook(calls), health: ok, net });
    expect(r.status).toBe('live');
    expect(r.live_commit).toBe(sh(remote, 'rev-parse', 'main'));
    expect(onServer('welcome.blade.php')).toBe('<title>New</title>\n');
    expect(onServer('public/llm.txt')).toBe('# Site\n');
    expect(onServer('app.php')).toBe('v1\n'); // main's undeployed work stays off the server
    expect(onServer('.env')).toBe('APP_KEY=x\n');
    expect(onServer('.views-cached')).toBe('');
    const release = onServer('RELEASE').trim().split('\n');
    expect(release[0]).toBe('a97bcbff hand upload');
    expect(release[1]).toMatch(new RegExp(`Z ${r.live_commit.slice(0, 8)} night SEO fixes #1 \\(deploy worker\\): (public/llm.txt, welcome.blade.php|welcome.blade.php, public/llm.txt)$`));
  });

  it('refuses when a live file differs from the branch, pushing and uploading nothing', async () => {
    fs.writeFileSync(path.join(server, 'public', 'robots.txt'), 'User-agent: *\nDisallow: /hand-edit\n');
    const job = nightFix('seo/night-b', { 'public/robots.txt': 'User-agent: *\nSitemap: https://upload.test/sitemap.xml\n' }, 2);
    const head = sh(remote, 'rev-parse', 'main');
    const calls = [];
    const r = await deployWorker.deployBatch(job, { hookFn: fakeHook(calls), health: ok, net });
    expect(r.status).toBe('deploy_failed');
    expect(r.error).toMatch(/the live public\/robots\.txt differs from .* on the branch.*Nothing was pushed or uploaded/);
    expect(calls[0][1].pushed).toBe(false);
    expect(sh(remote, 'rev-parse', 'main')).toBe(head);
    expect(onServer('public/robots.txt')).toMatch(/hand-edit/);
    fs.copyFileSync(path.join(repo, 'public', 'robots.txt'), path.join(server, 'public', 'robots.txt')); // put it back
  });

  it('refuses a fix that changes a file night fixes may not edit', async () => {
    const job = nightFix('seo/night-c', { 'app.php': 'v3\n' }, 3);
    const head = sh(remote, 'rev-parse', 'main');
    const r = await deployWorker.deployBatch(job, { hookFn: fakeHook([]), health: ok, net });
    expect(r.status).toBe('deploy_failed');
    expect(r.error).toMatch(/the fixes change app\.php, which night fixes may not edit/);
    expect(sh(remote, 'rev-parse', 'main')).toBe(head);
    expect(onServer('app.php')).toBe('v1\n');
  });

  it('rolls back by putting the old files back and removing the ones the fixes added', async () => {
    const job = nightFix('seo/night-d', { 'welcome.blade.php': '<title>Broken</title>\n', 'public/llm.txt': null, 'public/llm-full.txt': 'full\n' }, 4);
    let n = 0;
    const health = async () => (n++ === 0 ? { ok: false, error: 'https://upload.test/ → 500' } : { ok: true });
    const r = await deployWorker.deployBatch(job, { hookFn: fakeHook([]), health, net });
    expect(r.status).toBe('rolled_back');
    expect(sh(remote, 'log', '-1', '--format=%s', 'main')).toMatch(/^Revert "SEO: seo\/night-d/);
    expect(onServer('welcome.blade.php')).toBe('<title>New</title>\n');
    expect(onServer('public/llm.txt')).toBe('# Site\n');
    expect(onServer('public/llm-full.txt')).toBe(null);
    expect(onServer('RELEASE').trim().split('\n').pop()).toMatch(/ROLLED BACK night SEO fixes \(deploy worker; health check failed: https:\/\/upload\.test\/ → 500\)/);
  });
});
