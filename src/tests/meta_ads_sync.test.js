import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import db from '../../database.js';
import { syncMetaClient } from '../services/metaAdsSync.js';
import { syncClient } from '../services/adsSyncWorker.js';
import { actionValue } from '../services/metaAdsClient.js';
import { isSalesCampaign, nameBelongsTo, parseCampaignName, allUnsorted, withCampaignStatus } from '../services/campaignNames.js';
import adsRouter from '../routes/ads.js';
import { buildFactPack, currentMonth } from '../services/adsFacts.js';

const TOKEN = 'test-meta-token';
const ACCOUNT = '999000111';
const month = currentMonth();
let muse, hyph, calls, pages, account, statuses, unlisted;

const row = (id, name, spend, extra = {}) => ({
  campaign_id: id, campaign_name: name, spend: String(spend), impressions: '1000', inline_link_clicks: '50', date_start: `${month}-01`, ...extra,
});
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const rowsOf = (id) => db.prepare('SELECT * FROM marketing_ad_campaigns WHERE client_id = ? ORDER BY external_campaign_id').all(id);
const addClient = (name, prefix, on = 1) => db.prepare(
  "INSERT INTO crm_clients (name, client_type, ads_enabled, meta_ads_account_id, ads_name_prefix) VALUES (?, 'marketing', ?, ?, ?)",
).run(name, on, `act_${ACCOUNT}`, prefix).lastInsertRowid;

beforeEach(() => {
  db.exec('BEGIN');
  db.prepare('UPDATE crm_clients SET ads_name_prefix = NULL').run();
  muse = addClient('T Muse', 'Muse-ing');
  hyph = addClient('T Hyph', 'Hyphening', 0);
  process.env.META_ADS_ACCESS_TOKEN = TOKEN;
  calls = [];
  statuses = { 11: 'ACTIVE', 12: 'DELETED', 13: 'PAUSED', 14: 'PAUSED' };
  unlisted = [];
  account = { account_id: ACCOUNT, name: 'Shared', currency: 'INR', timezone_name: 'Asia/Kolkata' };
  pages = [{ data: [
    row('11', 'Muse-ing | Anish Ahuja | Booking | Jan 2027', 3000, { actions: [{ action_type: 'lead', value: '6' }, { action_type: 'offsite_conversion.fb_pixel_lead', value: '6' }] }),
    row('12', 'muse–ing | Rangmanch | Tickets | 26 Dec', 2000, {
      actions: [{ action_type: 'purchase', value: '10' }, { action_type: 'omni_purchase', value: '10' }],
      action_values: [{ action_type: 'omni_purchase', value: '2490' }],
    }),
    row('13', 'Hyphening | Web Development | Leads | Jan 2027', 900),
    row('14', 'Boosted post', 100),
  ] }];
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    calls.push({ url: String(url), opts });
    const { pathname, searchParams } = new URL(url);
    // As Meta does since v26.
    if (searchParams.has('ids')) return reply({ error: { code: 100, message: 'The ids query parameter is deprecated in v26.0+.' } }, 400);
    if (pathname.endsWith('/campaigns')) return reply({ data: Object.entries(statuses).filter(([id]) => !unlisted.includes(id)).map(([id, s]) => ({ id, effective_status: s })) });
    const one = pathname.match(/\/(\d+)$/)?.[1];
    if (one) return statuses[one] ? reply({ id: one, effective_status: statuses[one] }) : reply({ error: { code: 100, message: 'Unsupported get request' } }, 400);
    if (!String(url).includes('/insights')) return reply(account);
    const after = new URL(url).searchParams.get('after');
    return reply(pages[after ? Number(after) : 0]);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.META_ADS_ACCESS_TOKEN; db.exec('ROLLBACK'); });

describe('campaign names', () => {
  it('matches the first part exactly, whatever the case, spacing or dash', () => {
    for (const n of ['Muse-ing | A', 'muse-ing|A', 'MUSE–ING  | A']) expect(nameBelongsTo('Muse-ing', n)).toBe(true);
    for (const n of ['Musing | A', 'Muse-ing', 'Muse-ing A | B', 'X | Muse-ing', '']) expect(nameBelongsTo('Muse-ing', n)).toBe(false);
    expect(nameBelongsTo(null, 'anything')).toBe(true);
  });
  it('reads the parts, and knows a ticket campaign', () => {
    expect(parseCampaignName('Muse-ing | Rangmanch | Tickets | 26 Dec')).toEqual({ client: 'Muse-ing', subject: 'Rangmanch', goal: 'Tickets', period: '26 Dec' });
    expect(isSalesCampaign('Muse-ing | Rangmanch | Tickets | 26 Dec')).toBe(true);
    expect(isSalesCampaign('Search | Generic Local | DentAlchemy')).toBe(false);
  });
  it('never adds up action types that repeat the same result', () => {
    expect(actionValue([{ action_type: 'purchase', value: '3' }, { action_type: 'omni_purchase', value: '4' }], ['omni_purchase', 'purchase'])).toBe(4);
  });
});

describe('Meta sync', () => {
  it("imports only this client's campaigns and lists the rest", async () => {
    const r = await syncMetaClient(muse);
    expect(r).toMatchObject({ ok: true, toInsert: 2, totalSpend: 5000 });
    expect(rowsOf(muse).map(x => [x.external_campaign_id, x.platform_lead_conversions, x.platform_purchases, x.platform_purchase_value_inr])).toEqual([['11', 6, 0, 0], ['12', 0, 10, 2490]]);
    expect(rowsOf(hyph)).toEqual([]);
    const u = allUnsorted().filter(x => x.accountId === ACCOUNT);
    expect(u.map(x => [x.campaignId, x.reason])).toEqual([['13', 'client_off'], ['14', 'no_match']]);
  });

  it('only reads, and never puts the token in an address', async () => {
    await syncMetaClient(muse);
    expect(calls.length).toBe(3);
    for (const c of calls) {
      expect(c.opts.method ?? 'GET').toBe('GET');
      expect(c.url).not.toContain(TOKEN);
      expect(c.opts.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    }
  });

  it('writes no campaigns on a preview', async () => {
    const r = await syncMetaClient(muse, { dryRun: true });
    expect(r).toMatchObject({ ok: true, dryRun: true, toInsert: 2 });
    expect(r.unsorted.length).toBe(2);
    expect(rowsOf(muse)).toEqual([]);
  });

  it('can run again without duplicates, and keeps revenue typed onto a row', async () => {
    await syncMetaClient(muse);
    db.prepare("UPDATE marketing_ad_campaigns SET revenue_generated = 5000 WHERE client_id = ? AND external_campaign_id = '11'").run(muse);
    pages[0].data[0].spend = '3500';
    expect(await syncMetaClient(muse)).toMatchObject({ toInsert: 0, toUpdate: 2 });
    const rows = rowsOf(muse);
    expect(rows.length).toBe(2);
    expect(rows[0]).toMatchObject({ total_ad_spend_inr: 3500, revenue_generated: 5000 });
  });

  it('survives two campaigns swapping names', async () => {
    await syncMetaClient(muse);
    const [a, b] = pages[0].data;
    [a.campaign_name, b.campaign_name] = [b.campaign_name, a.campaign_name];
    expect((await syncMetaClient(muse)).ok).toBe(true);
    expect(rowsOf(muse)[0].ad_campaign_name).toContain('Rangmanch');
  });

  it('moves a campaign renamed to another client instead of counting it twice', async () => {
    await syncMetaClient(muse);
    pages[0].data[0].campaign_name = 'Hyphening | Anish | Leads | Jan';
    await syncMetaClient(muse);
    expect(rowsOf(muse).map(x => x.external_campaign_id)).toEqual(['12']);
  });

  it('keeps both when two campaigns share a name', async () => {
    pages[0].data.push(row('15', 'Muse-ing | Anish Ahuja | Booking | Jan 2027', 700));
    expect((await syncMetaClient(muse)).ok).toBe(true);
    const names = rowsOf(muse).map(x => x.ad_campaign_name);
    expect(names).toContain('Muse-ing | Anish Ahuja | Booking | Jan 2027 [15]');
    expect(new Set(names).size).toBe(3);
  });

  it('leaves a hand-entered row alone', async () => {
    db.prepare("INSERT INTO marketing_ad_campaigns (client_id, platform, ad_campaign_name, month, total_ad_spend_inr) VALUES (?, 'Meta', 'Muse-ing | Anish Ahuja | Booking | Jan 2027', ?, 1)").run(muse, month);
    expect(await syncMetaClient(muse)).toMatchObject({ ok: true, skippedManual: 1, toInsert: 1 });
    expect(db.prepare("SELECT total_ad_spend_inr AS s FROM marketing_ad_campaigns WHERE client_id = ? AND source = 'manual'").get(muse).s).toBe(1);
  });

  it('reads every page', async () => {
    const all = pages[0].data;
    pages = [{ data: all.slice(0, 1), paging: { next: 'https://x', cursors: { after: '1' } } }, { data: all.slice(1), paging: { cursors: { after: '9' } } }];
    expect((await syncMetaClient(muse)).toInsert).toBe(2);
  });

  it('refuses an account shared without a prefix on every client', async () => {
    db.prepare('UPDATE crm_clients SET ads_name_prefix = NULL WHERE id = ?').run(hyph);
    expect(await syncMetaClient(muse)).toMatchObject({ ok: false, error: 'duplicate_customer_id' });
    expect(calls).toEqual([]);
  });

  it('gives a client with its own account everything in it', async () => {
    db.prepare("UPDATE crm_clients SET meta_ads_account_id = '' WHERE id = ?").run(hyph);
    db.prepare('UPDATE crm_clients SET ads_name_prefix = NULL WHERE id = ?').run(muse);
    expect(await syncMetaClient(muse)).toMatchObject({ toInsert: 4, unsorted: [] });
  });

  it('refuses another currency, a switched-off client and a missing token', async () => {
    account.currency = 'USD';
    expect((await syncMetaClient(muse)).message).toMatch(/USD, not INR/);
    expect(rowsOf(muse)).toEqual([]);
    expect((await syncMetaClient(hyph)).error).toBe('ads_disabled');
    delete process.env.META_ADS_ACCESS_TOKEN;
    expect((await syncMetaClient(muse)).message).toMatch(/No Meta token/);
  });

  it('explains a bad token without repeating it', async () => {
    vi.stubGlobal('fetch', async () => reply({ error: { code: 190, message: `Bad token ${TOKEN}` } }, 400));
    const r = await syncMetaClient(muse);
    expect(r.message).toMatch(/Meta rejected the token/);
    expect(r.message).not.toContain(TOKEN);
    expect(db.prepare('SELECT meta_last_sync_error AS e FROM crm_clients WHERE id = ?').get(muse).e).toBe(r.message);
  });
});

describe('campaign status', () => {
  const saved = () => Object.fromEntries(rowsOf(muse).map(x => [x.external_campaign_id, x.platform_status]));

  it('marks a deleted campaign in the preview and keeps its spend', async () => {
    const r = await syncMetaClient(muse, { dryRun: true });
    expect(Object.fromEntries(r.plan.insert.map(c => [c.campaignId, c.status]))).toEqual({ 11: 'ACTIVE', 12: 'DELETED' });
    expect(r.totalSpend).toBe(5000);
    await syncMetaClient(muse);
    expect(saved()).toEqual({ 11: 'ACTIVE', 12: 'DELETED' });
  });

  it('marks a saved campaign that Meta no longer lists', async () => {
    statuses[12] = 'ACTIVE';
    await syncMetaClient(muse);
    statuses[12] = 'DELETED';
    pages[0].data.splice(1, 1);
    await syncMetaClient(muse);
    expect(saved()).toEqual({ 11: 'ACTIVE', 12: 'DELETED' });
    expect(rowsOf(muse)[1].total_ad_spend_inr).toBe(2000);
  });

  it('asks by ID for a campaign the list leaves out', async () => {
    unlisted = ['12'];
    await syncMetaClient(muse);
    expect(saved()).toEqual({ 11: 'ACTIVE', 12: 'DELETED' });
  });

  it('marks unsorted campaigns too', async () => {
    const r = await syncMetaClient(muse);
    expect(r.unsorted.map(u => u.status)).toEqual(['PAUSED', 'PAUSED']);
    expect(allUnsorted().filter(u => u.accountId === ACCOUNT).map(u => u.status)).toEqual(['PAUSED', 'PAUSED']);
  });

  it("doesn't call a campaign deleted because its ID can't be read", async () => {
    delete statuses[12];
    expect((await syncMetaClient(muse)).statusError).toBe(null);
    expect(saved()).toEqual({ 11: 'ACTIVE', 12: null });
  });

  it('still imports, and keeps the last known status, when the check fails', async () => {
    await syncMetaClient(muse);
    const real = fetch;
    vi.stubGlobal('fetch', async (url, o) => String(url).includes('/campaigns') ? reply({ error: { code: 17, message: 'slow down' } }, 400) : real(url, o));
    pages[0].data[1].spend = '2100';
    const r = await syncMetaClient(muse);
    expect(r).toMatchObject({ ok: true, toUpdate: 2 });
    expect(r.statusError).toMatch(/limiting requests/);
    expect(saved()).toEqual({ 11: 'ACTIVE', 12: 'DELETED' });
  });

  it('labels an artist or gig only when all its campaigns agree', async () => {
    await syncMetaClient(muse);
    const label = () => withCampaignStatus(muse, month, [{ subject: 'Rangmanch', goal: 'Tickets' }])[0].status;
    expect(label()).toBe('DELETED');
    pages[0].data.push(row('15', 'Muse-ing | Rangmanch | Tickets | Jan 2027', 10));
    statuses[15] = 'ACTIVE';
    await syncMetaClient(muse);
    expect(label()).toBe(null);
  });
});

describe('who sees the unsorted list', () => {
  // The route's own handler, past the sign-in check.
  const call = async (method, path, id, role = 'admin', body = {}, query = {}) => {
    const { route } = adsRouter.stack.find(l => l.route?.path === path && l.route.methods[method]);
    let out;
    const res = { status: () => res, json: (b) => { out = b; } };
    await route.stack.at(-1).handle({ params: { id: String(id) }, query, body, user: { id: null, role } }, res);
    return out;
  };
  const listed = async (id, role) => (await call('get', '/:id/ads/agents/status', id, role)).unsortedCampaigns
    .filter(u => u.accountId === ACCOUNT).map(u => u.campaignId);
  const previewed = async (id) => (await call('post', '/:id/ads/sync', id, 'admin', { platform: 'Meta' }, { dryRun: 'true' })).unsorted.length;

  it("is Hyphening's page only, even with its own account ID blank", async () => {
    db.prepare("UPDATE crm_clients SET name = 'Hyphening Media Test' WHERE id = ?").run(hyph);
    await syncMetaClient(muse);
    expect(await listed(muse)).toEqual([]);
    expect(await listed(hyph)).toEqual(['13', '14']);
    expect(await listed(hyph, 'viewer')).toEqual([]);
    db.prepare("UPDATE crm_clients SET meta_ads_account_id = '' WHERE id = ?").run(hyph);
    expect(await listed(hyph)).toEqual(['13', '14']);
    db.prepare("UPDATE crm_clients SET meta_ads_account_id = '' WHERE id = ?").run(muse);
    expect(await listed(hyph)).toEqual([]);
  });

  it("is in Hyphening's sync preview and not Muse-ing's", async () => {
    db.prepare("UPDATE crm_clients SET name = 'Hyphening Media Test', ads_enabled = 1 WHERE id = ?").run(hyph);
    expect(await previewed(muse)).toBe(0);
    expect(await previewed(hyph)).toBe(1);
  });
});

describe('ticket campaigns in the facts', () => {
  it('stay out of cost per lead and show their own cost per order', async () => {
    await syncMetaClient(muse);
    const { spend } = buildFactPack(muse, { month }).pack.sections;
    expect(spend.account).toMatchObject({ spend_inr: 5000, leads: 6, cpl_inr: 500, ticket_spend_inr: 2000, ticket_purchases: 10, cost_per_ticket_purchase_inr: 200 });
    expect(spend.by_name).toEqual([
      { subject: 'Anish Ahuja', goal: 'Booking', campaigns: 1, sells_tickets: false, spend_inr: 3000, clicks: 50, leads: 6, cpl_inr: 500 },
      { subject: 'Rangmanch', goal: 'Tickets', campaigns: 1, sells_tickets: true, spend_inr: 2000, clicks: 50, purchases: 10, purchase_value_inr: 2490, cost_per_purchase_inr: 200 },
    ]);
  });
});

describe('Google sync on a shared account', () => {
  it('still refuses when a client has no prefix', async () => {
    db.prepare("UPDATE crm_clients SET google_ads_customer_id = '123-456-7890' WHERE id IN (?, ?)").run(muse, hyph);
    db.prepare('UPDATE crm_clients SET ads_name_prefix = NULL WHERE id = ?').run(hyph);
    expect(await syncClient(muse)).toMatchObject({ ok: false, error: 'duplicate_customer_id' });
  });
});
