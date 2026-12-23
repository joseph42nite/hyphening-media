import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const jobs = [];
const syncAll = vi.fn(async () => []);
vi.mock('node-cron', () => ({ default: { schedule: (when, fn) => { jobs.push({ when, fn }); } } }));
vi.mock('../services/adsSyncWorker.js', async (orig) => ({ ...(await orig()), syncAllClients: syncAll }));

// scheduler.js and server.js import each other; loading the server first is the
// order the app uses, and the other way round its startup finds no scheduler.
await import('../../server.js');
const { default: db } = await import('../../database.js');
const { initScheduler } = await import('../services/scheduler.js');
const { setMode } = await import('../services/automationMode.js');

beforeEach(() => { db.exec('BEGIN'); });
afterEach(() => { db.exec('ROLLBACK'); });

describe('daily ads numbers', () => {
  it('update by themselves on Auto, and never on Manual', () => {
    jobs.length = 0;
    initScheduler();
    const run = () => jobs.filter(j => j.when === '0 6 * * *').forEach(j => j.fn());
    setMode('ads', 'manual');
    run();
    expect(syncAll).not.toHaveBeenCalled();
    setMode('ads', 'auto');
    run();
    expect(syncAll).toHaveBeenCalledTimes(1);
  });
});
