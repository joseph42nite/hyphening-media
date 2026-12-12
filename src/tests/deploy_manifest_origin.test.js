/**
 * loadManifest reads hyphening.deploy.json from origin/<branch>, not from
 * whatever branch the Mac's checkout has open (F16s, Dec 2026: a checkout left
 * on a feature branch kept the night fixes on a stale check for days).
 */

import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { loadManifest, MANIFEST_FILE } from '../../scripts/lib/deployManifest.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-origin-'));
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const manifest = (checks) => ({
  client_id: 8,
  branch: 'main',
  checks,
  deploy: { type: 'ssh_upload_files', host_alias: 'site', dir: '/var/www/site' },
  health_check: ['https://example.com/'],
});

const remote = path.join(tmp, 'remote.git');
const repo = path.join(tmp, 'repo');

beforeAll(() => {
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['clone', '--quiet', remote, repo]);
  sh(repo, 'config', 'user.email', 'test@example.com');
  sh(repo, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(repo, MANIFEST_FILE), JSON.stringify(manifest(['old check'])));
  sh(repo, 'add', '.');
  sh(repo, 'commit', '--quiet', '-m', 'old manifest');
  sh(repo, 'push', '--quiet', 'origin', 'main');
  // A feature branch keeps the old manifest; main moves on.
  sh(repo, 'checkout', '--quiet', '-b', 'feature');
  const other = path.join(tmp, 'other');
  execFileSync('git', ['clone', '--quiet', remote, other]);
  sh(other, 'config', 'user.email', 'test@example.com');
  sh(other, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(other, MANIFEST_FILE), JSON.stringify(manifest(['new check'])));
  sh(other, 'commit', '--quiet', '-am', 'new manifest');
  sh(other, 'push', '--quiet', 'origin', 'main');
});

describe('loadManifest', () => {
  it('reads origin/<branch> even when the checkout is on another branch', async () => {
    const { manifest: m, errors, source } = await loadManifest(repo);
    expect(errors).toEqual([]);
    expect(source).toBe('origin/main');
    expect(m.checks).toEqual(['new check']);
  });

  it('reads only the working tree with { local: true }', async () => {
    const { manifest: m, source } = await loadManifest(repo, { local: true });
    expect(source).toBe('local');
    expect(m.checks).toEqual(['old check']);
  });

  it('falls back to the local file when the repo has no origin', async () => {
    const lone = path.join(tmp, 'lone');
    fs.mkdirSync(lone);
    fs.writeFileSync(path.join(lone, MANIFEST_FILE), JSON.stringify(manifest(['local only'])));
    const { manifest: m, source } = await loadManifest(lone);
    expect(source).toBe('local');
    expect(m.checks).toEqual(['local only']);
  });

  it('reports a missing manifest', async () => {
    const empty = path.join(tmp, 'empty');
    fs.mkdirSync(empty);
    const { manifest: m, errors } = await loadManifest(empty);
    expect(m).toBeNull();
    expect(errors[0]).toMatch(/no hyphening\.deploy\.json/);
  });
});
