import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';

/**
 * A refresh token works once; using it twice signs the person out everywhere
 * (src/routes/auth.js). `server` stands in for that rule. Loading api.js afresh
 * gives a second tab: its own memory, the same cookies and the same locks.
 */
let server;
const reply = (status) => ({ status, ok: status >= 200 && status < 300 });
const newTab = async () => { vi.resetModules(); return import('../../frontend/src/api.js'); };

beforeEach(() => {
  server = { loggedIn: false, token: 1, refreshes: 0, revoked: false, offline: false };
  let queue = Promise.resolve();
  vi.stubGlobal('navigator', { locks: { request: (_name, fn) => {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  } } });
  vi.stubGlobal('localStorage', { removeItem: vi.fn() });
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (server.offline) throw new TypeError('Failed to fetch');
    const sent = server.token; // the cookie as it was when the request left
    await new Promise(r => setTimeout(r, 5));
    if (!url.endsWith('/api/auth/refresh')) return reply(server.loggedIn ? 200 : 401);
    server.refreshes++;
    if (sent !== server.token || server.revoked) { server.revoked = true; server.loggedIn = false; return reply(401); }
    server.token++;
    server.loggedIn = true;
    return reply(200);
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('renewing the login', () => {
  it('the session check and the panels, all at once, renew once', async () => {
    const tab = await newTab();
    const [check, ...panels] = await Promise.all([tab.refreshSession(), ...['/api/today', '/api/tasks', '/api/clients'].map(u => tab.authFetch(u))]);
    expect(check).toBe(true);
    expect(panels.map(r => r.status)).toEqual([200, 200, 200]);
    expect([server.refreshes, server.revoked]).toEqual([1, false]);
  });

  it('two tabs waking together renew once between them', async () => {
    const [a, b] = [await newTab(), await newTab()];
    const res = await Promise.all([a.authFetch('/api/today'), b.authFetch('/api/today')]);
    expect(res.map(r => r.status)).toEqual([200, 200]);
    expect([server.refreshes, server.revoked]).toEqual([1, false]);
  });

  it('renews again the next time the login runs out', async () => {
    const tab = await newTab();
    await tab.authFetch('/api/today');
    server.loggedIn = false;
    expect((await tab.authFetch('/api/today')).status).toBe(200);
    expect(server.refreshes).toBe(2);
  });

  it('a login that is really over still asks for a sign-in', async () => {
    server.revoked = true;
    const tab = await newTab();
    await expect(tab.authFetch('/api/today')).rejects.toThrow(/Session expired/);
    expect(localStorage.removeItem).toHaveBeenCalledWith('user');
  });

  it('works without Web Locks, and a lost connection is an error, not a sign-out', async () => {
    vi.stubGlobal('navigator', {});
    const tab = await newTab();
    server.offline = true;
    await expect(tab.refreshSession()).rejects.toThrow(/Failed to fetch/);
    server.offline = false;
    await expect(tab.refreshSession()).resolves.toBe(true);
  });

  it('nothing else in the dashboard calls the refresh route itself', () => {
    const callers = fs.readdirSync('frontend/src', { recursive: true }).map(String)
      .filter(f => /\.(jsx?|tsx?)$/.test(f) && fs.readFileSync(`frontend/src/${f}`, 'utf8').includes('/api/auth/refresh'));
    expect(callers).toEqual(['api.js']);
  });
});
