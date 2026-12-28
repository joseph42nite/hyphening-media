import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const month = new Date().toISOString().slice(0, 7);
const camp = (campaignId, name, platform, spend) => ({ campaignId, name, platform, spend, month, impressions: 100, clicks: 10, conversions: 1 });
const group = (campaignId) => ({ campaignId, adGroupId: `g${campaignId}`, name: 'g', status: 'ENABLED', month, spend: 1, impressions: 1, clicks: 1, conversions: 0 });
const term = (campaignId) => ({ campaignId, month, term: `term ${campaignId}`, status: 'NONE', impressions: 1, clicks: 1, spend: 1, conversions: 0 });

vi.mock('../services/googleAdsClient.js', async (orig) => ({
  ...(await orig()),
  getAccountInfo: async () => ({ id: '1', name: 'Shared', currency: 'INR', timeZone: 'Asia/Kolkata' }),
  getCampaignMonths: async () => [camp('1', 'Muse-ing | Rangmanch | Tickets | Dec', 'YouTube', 500), camp('2', 'Hyphening | SEO | Leads | Dec', 'Google', 700), camp('3', 'Old video', 'YouTube', 50)],
  getAdGroupMonths: async () => [group('1'), group('2')],
  getConversionActions: async () => [],
  getConversionMonths: async () => [],
  getSearchShareMonths: async () => [],
  getSearchTermMonths: async () => [term('1'), term('2')],
  getKeywordMonths: async () => [],
  getNegativeKeywords: async () => [],
}));

const { default: db } = await import('../../database.js');
const { syncClient } = await import('../services/adsSyncWorker.js');
const { allUnsorted } = await import('../services/campaignNames.js');

beforeEach(() => { db.exec('BEGIN'); db.prepare('UPDATE crm_clients SET ads_name_prefix = NULL').run(); });
afterEach(() => { db.exec('ROLLBACK'); });

describe('one Google Ads account shared by name', () => {
  it('gives each client only its own campaigns, YouTube included', async () => {
    const add = (name, prefix) => db.prepare("INSERT INTO crm_clients (name, client_type, ads_enabled, google_ads_customer_id, ads_name_prefix) VALUES (?, 'marketing', 1, '555-555-5555', ?)").run(name, prefix).lastInsertRowid;
    const muse = add('T Muse', 'Muse-ing');
    const hyph = add('T Hyph', 'Hyphening');
    expect((await syncClient(muse)).ok).toBe(true);
    expect((await syncClient(hyph)).ok).toBe(true);

    const rows = (id) => db.prepare('SELECT external_campaign_id AS c, platform AS p FROM marketing_ad_campaigns WHERE client_id = ?').all(id);
    expect(rows(muse)).toEqual([{ c: '1', p: 'YouTube' }]);
    expect(rows(hyph)).toEqual([{ c: '2', p: 'Google' }]);
    const one = (table, id) => db.prepare(`SELECT external_campaign_id AS c FROM ${table} WHERE client_id = ?`).all(id).map(r => r.c);
    expect(one('marketing_ad_groups', muse)).toEqual(['1']);
    expect(one('ads_search_terms', muse)).toEqual(['1']);
    expect(allUnsorted().filter(u => u.accountId === '5555555555').map(u => u.name)).toEqual(['Old video']);
  });
});
