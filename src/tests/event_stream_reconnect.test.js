import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { openEventStream } from '../../frontend/src/api.js';

/** Stands in for the browser: it retries dropped connections, but not refused ones. */
class FakeEventSource {
  static CLOSED = 2;
  static all = [];
  constructor(url) { this.url = url; this.readyState = 0; this.handlers = {}; FakeEventSource.all.push(this); }
  addEventListener(name, fn) { this.handlers[name] = fn; }
  open() { this.readyState = 1; this.onopen(); }
  drop() { this.readyState = 0; this.onerror(); }
  refuse() { this.readyState = 2; this.onerror(); }
  close() { this.readyState = 2; }
}
const all = FakeEventSource.all;

beforeEach(() => {
  all.length = 0;
  vi.useFakeTimers();
  vi.stubGlobal('EventSource', FakeEventSource);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('live updates after a drop', () => {
  it('renews the login and reconnects with the same handlers', async () => {
    const onTask = vi.fn();
    const onStatus = vi.fn();
    const renew = vi.fn(async () => true);
    openEventStream('/api/events', { task_updated: onTask }, { renew, onStatus });
    all[0].open();
    all[0].refuse();
    await vi.advanceTimersByTimeAsync(2000);
    expect(renew).toHaveBeenCalledTimes(1);
    expect(all).toHaveLength(2);
    all[1].open();
    all[1].handlers.task_updated({ data: '{}' });
    expect(onTask).toHaveBeenCalledTimes(1);
    expect(onStatus.mock.calls.flat()).toEqual([true, false, true]);
  });

  it('by default renews through refreshSession', async () => {
    const fetchMock = vi.fn(async (url) => ({ ok: url.endsWith('/api/auth/refresh') }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('navigator', {});
    openEventStream('/api/events', {});
    all[0].refuse();
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/auth/me', '/api/auth/refresh']);
    expect(all).toHaveLength(2);
  });

  it('leaves a dropped connection to the browser', async () => {
    const renew = vi.fn(async () => true);
    openEventStream('/api/events', {}, { renew });
    all[0].open();
    all[0].drop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(renew).not.toHaveBeenCalled();
    expect(all).toHaveLength(1);
  });

  it('waits longer each time, up to a minute, and asks for a refused renewal only once', async () => {
    const renew = vi.fn(async () => false);
    openEventStream('/api/events', {}, { renew });
    for (const wait of [2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
      const n = all.length;
      all.at(-1).refuse();
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(all).toHaveLength(n);
      await vi.advanceTimersByTimeAsync(1);
      expect(all).toHaveLength(n + 1);
    }
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('stays closed once the page closes it, even mid-renewal', async () => {
    let finish;
    const stream = openEventStream('/api/events', {}, { renew: () => new Promise(r => { finish = r; }) });
    all[0].refuse();
    await vi.advanceTimersByTimeAsync(2000);
    stream.close();
    finish(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(all).toHaveLength(1);
  });
});
