import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import os from 'os';
import path from 'path';
import { mkdtempSync, rmSync, readdirSync, writeFileSync, mkdirSync } from 'fs';
import { withRepoLock } from '../../scripts/lib/repoLock.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

describe('one deploy at a time per repo', () => {
  let root;
  beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'lock-')); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const opts = () => ({ root, pollMs: 5 });

  it('makes the second wait for the first, but not another repo', async () => {
    const seen = [];
    const job = (n, ms) => async () => { seen.push(`${n} in`); await wait(ms); seen.push(`${n} out`); };
    await Promise.all([withRepoLock('/a', job('a1', 60), opts()), withRepoLock('/a', job('a2', 1), opts()), withRepoLock('/b', job('b', 1), opts())]);
    const a = seen.filter((s) => s.startsWith('a'));
    expect([a[0].slice(0, 2), a[1].slice(0, 2)]).toEqual([a[0].slice(0, 2), a[0].slice(0, 2)]);
    expect(seen.indexOf('b out')).toBeLessThan(seen.indexOf('a1 out'));
    expect(readdirSync(root)).toEqual([]);
  });

  it('frees the lock when the deploy throws, and takes over one left by a dead process', async () => {
    await expect(withRepoLock('/a', async () => { throw new Error('x'); }, opts())).rejects.toThrow('x');
    let dir;
    await withRepoLock('/a', async () => { [dir] = readdirSync(root); }, opts());
    mkdirSync(path.join(root, dir));
    writeFileSync(path.join(root, dir, 'pid'), '999999');
    expect(await withRepoLock('/a', async () => 'ran', opts())).toBe('ran');
  });

  it('gives up with a clear reason', async () => {
    const long = withRepoLock('/a', () => wait(80), opts());
    await wait(10);
    await expect(withRepoLock('/a', async () => 1, { ...opts(), maxWaitMs: 20 })).rejects.toThrow(/still running/);
    await long;
  });
});

describe('a worker reporting while the server restarts', () => {
  it('tries again on no answer and on 502, not on a refusal', async () => {
    vi.stubEnv('HYPHENING_API_URL', 'https://ops.test');
    vi.stubEnv('HYPHENING_HMAC_SECRET', 'x');
    vi.resetModules();
    const { hook } = await import('../../scripts/lib/hook.mjs');
    const reply = (status, body = {}) => ({ status, ok: status < 400, json: async () => body });
    const f = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(502)).mockResolvedValueOnce(reply(200, { success: true }))
      .mockResolvedValue(reply(500, { error: 'no' }));
    vi.stubGlobal('fetch', f);
    expect(await hook('finish', {}, 0, 0, 1)).toEqual({ success: true });
    expect(f).toHaveBeenCalledTimes(3);
    await expect(hook('finish', {}, 0, 0, 1)).rejects.toThrow(/HTTP 500: no/);
    expect(f).toHaveBeenCalledTimes(4);
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  });
});
