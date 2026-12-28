import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import db from '../../database.js';
import adsRouter from '../routes/ads.js';
import { importMetaLeads, metaLeadsState, readAnswers, runMetaLeadsTick, setMetaLeadsAuto } from '../services/metaLeads.js';

const ACCOUNT = '999000222';
const TOKEN = 'test-leads-token';
const KEY = 'k'.repeat(64);
const CAMPAIGN = 'Muse-ing | TEST | AKASH RAJWANSHI LIVE';
let muse, calls, ads, leads, museReply;

const lead = (id, extra = {}) => ({
  id, created_time: '2026-12-28T05:00:00+0000',
  field_data: [
    { name: 'full_name', values: ['Riya Sen'] }, { name: 'phone_number', values: ['+919800000001'] }, { name: 'email', values: ['riya@example.com'] },
    { name: 'city', values: ['Pune'] }, { name: 'what_is_your_event_type?', values: ['Wedding'] },
  ], ...extra,
});
const ad = (id, name, campaign, destination = 'ON_AD', status = 'ACTIVE', updated = new Date().toISOString()) =>
  ({ id, name, effective_status: status, updated_time: updated, campaign: { id: `c${id}`, name: campaign }, adset: { destination_type: destination } });
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const saved = () => db.prepare('SELECT * FROM campaign_leads WHERE client_id = ? ORDER BY id').all(muse);
const leadCalls = () => calls.filter(c => c.url.includes('/leads?')).map(c => c.url.match(/v[\d.]+\/(\w+)\/leads/)[1]);
const toMuse = () => calls.filter(c => c.url.startsWith('https://muse.test'));

beforeEach(() => {
  db.exec('BEGIN');
  db.prepare('UPDATE crm_clients SET meta_leads_auto = 0').run();
  muse = db.prepare("INSERT INTO crm_clients (name, client_type, meta_ads_account_id, ads_name_prefix) VALUES ('Muse-ing Test', 'marketing', ?, 'Muse-ing')").run(`act_${ACCOUNT}`).lastInsertRowid;
  Object.assign(process.env, { META_LEADS_ACCESS_TOKEN: TOKEN, MUSEING_LEADS_URL: 'https://muse.test/leads', MUSEING_LEADS_KEY: KEY });
  calls = [];
  ads = [ad('1', 'Main ad', CAMPAIGN), ad('2', 'Site ad', CAMPAIGN, 'WEBSITE'), ad('3', 'Other client', 'Hyphening | Web | Leads')];
  leads = { 1: [lead('5001')], 2: [lead('5002')], 3: [lead('5003')] };
  museReply = () => reply({ ok: true });
  vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    if (String(url).startsWith('https://muse.test')) return museReply(JSON.parse(opts.body));
    const id = String(url).match(/\/(\w+)\/leads\?/)?.[1];
    return reply({ data: id ? leads[id] : ads });
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ['META_LEADS_ACCESS_TOKEN', 'MUSEING_LEADS_URL', 'MUSEING_LEADS_KEY']) delete process.env[k];
  db.exec('ROLLBACK');
});

describe('reading the answers', () => {
  it('maps the common questions and keeps every answer', () => {
    const a = readAnswers([
      { name: 'first_name', values: ['Riya'] }, { name: 'last_name', values: ['Sen'] }, { name: 'whatsapp_number', values: ['98'] },
      { name: 'date_of_birth', values: ['1990-01-01'] }, { name: 'event_date?', values: ['12 Jan'] },
      { name: 'your_budget', values: ['50,000'] }, { name: 'number_of_guests', values: ['80'] }, { name: 'favourite_song', values: ['Kesariya'] },
    ]);
    expect(a).toMatchObject({ name: 'Riya Sen', phone: '98', event_date: '12 Jan', budget: '50,000', guests: '80', city: null, test: false });
    expect(a.answers).toContain('favourite song: Kesariya');
  });
});

describe('Meta form leads', () => {
  it("saves this client's form leads in both places, matched to the campaign", async () => {
    expect(await importMetaLeads(muse)).toMatchObject({ ok: true, added: 1, sent: 1, waiting: 0, message: null });
    expect(leadCalls()).toEqual(['1']);
    expect(saved()).toHaveLength(1);
    expect(saved()[0]).toMatchObject({
      name: 'Riya Sen', phone: '+919800000001', platform: 'Meta', source: 'form', campaign_name: CAMPAIGN,
      external_campaign_id: 'c1', treatment_type: 'Wedding', created_at: '2026-12-28 05:00:00', is_test: 0,
    });
    expect(JSON.parse(toMuse()[0].opts.body)).toMatchObject({
      meta_lead_id: '5001', name: 'Riya Sen', phone: '+919800000001', city: 'Pune', booking_type: 'Wedding', campaign: CAMPAIGN, ad: 'Main ad', created_at: '2026-12-28T05:00:00Z',
    });
    expect(toMuse()[0].opts.headers.Authorization).toBe(`Bearer ${KEY}`);
  });

  it('uses the name we already hold for the campaign, even if it was renamed in Meta', async () => {
    db.prepare("INSERT INTO marketing_ad_campaigns (client_id, platform, ad_campaign_name, month, external_campaign_id) VALUES (?, 'Meta', 'Stored name', '2026-12', 'c1')").run(muse);
    await importMetaLeads(muse);
    expect(saved()[0]).toMatchObject({ campaign_name: 'Stored name', source_label: CAMPAIGN });
  });

  it('adds a lead once, and not again after it is deleted', async () => {
    await importMetaLeads(muse);
    expect(await importMetaLeads(muse)).toMatchObject({ added: 0, sent: 0 });
    db.prepare('DELETE FROM campaign_leads WHERE client_id = ?').run(muse);
    expect(await importMetaLeads(muse)).toMatchObject({ added: 0, sent: 0, waiting: 0 });
    expect(saved()).toEqual([]);
  });

  it('keeps a lead while Muse-ing is down and sends it next time', async () => {
    museReply = () => { throw new Error('down'); };
    expect(await importMetaLeads(muse)).toMatchObject({ ok: true, added: 1, sent: 0, waiting: 1 });
    expect(metaLeadsState(muse).lastError).toMatch(/didn't answer/);
    museReply = () => reply({ ok: true, duplicate: true });
    expect(await importMetaLeads(muse)).toMatchObject({ added: 0, sent: 1, waiting: 0 });
    expect(metaLeadsState(muse).lastError).toBeNull();
  });

  it('holds everything on a wrong key, but lets one bad lead past the rest', async () => {
    leads[1] = [lead('5001'), lead('5004', { created_time: '2026-12-28T06:00:00+0000' })];
    museReply = () => reply({ error: 'Wrong key.' }, 401);
    expect(await importMetaLeads(muse)).toMatchObject({ sent: 0, waiting: 2 });
    museReply = (b) => (b.meta_lead_id === '5001' ? reply({ ok: false, error: 'No phone.' }, 400) : reply({ ok: true }));
    const r = await importMetaLeads(muse);
    expect(r).toMatchObject({ sent: 1, waiting: 0 });
    expect(r.message).toMatch(/No phone/);
  });

  it("marks Meta's dummy leads as tests and doesn't send them on", async () => {
    leads[1] = [lead('5005', { field_data: [{ name: 'full_name', values: ['<test lead: dummy data for full_name>'] }] })];
    await importMetaLeads(muse);
    expect(saved()[0].is_test).toBe(1);
    expect(toMuse()).toEqual([]);
  });

  it('explains a refused token without repeating it, and does not count as checked', async () => {
    vi.stubGlobal('fetch', async () => reply({ error: { code: 100, message: `Requires leads_retrieval ${TOKEN}` } }, 400));
    const r = await importMetaLeads(muse);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/leads token can't read these leads/);
    expect(r.message).not.toContain(TOKEN);
    expect(metaLeadsState(muse)).toMatchObject({ lastCheckedAt: null, lastError: r.message });
  });

  it('only reads from Meta, with the token out of the address', async () => {
    await importMetaLeads(muse);
    for (const c of calls.filter(x => x.url.includes('graph.facebook.com'))) {
      expect(c.opts.method ?? 'GET').toBe('GET');
      expect(c.url).not.toContain(TOKEN);
      expect(c.opts.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    }
  });
});

describe('the 10-minute switch', () => {
  it('is off until turned on', async () => {
    await runMetaLeadsTick();
    expect(calls).toEqual([]);
    setMetaLeadsAuto(muse, true);
    await runMetaLeadsTick();
    expect(saved()).toHaveLength(1);
  });

  it('skips ads that stopped long ago; the button still reads them', async () => {
    setMetaLeadsAuto(muse, true);
    await runMetaLeadsTick();
    ads.push(ad('4', 'Old ad', CAMPAIGN, 'ON_AD', 'PAUSED', '2026-01-01T00:00:00+0000'));
    leads[4] = [];
    calls = [];
    await runMetaLeadsTick();
    expect(leadCalls()).toEqual(['1']);
    calls = [];
    await importMetaLeads(muse);
    expect(leadCalls()).toEqual(['1', '4']);
  });

  it('is for admins, like the button', async () => {
    const call = async (method, path, role, body) => {
      const { route } = adsRouter.stack.find(l => l.route?.path === path && l.route.methods[method]);
      const out = { code: 200 };
      const res = { status: (c) => { out.code = c; return res; }, json: (b) => { out.body = b; } };
      await route.stack.at(-1).handle({ params: { id: String(muse) }, body, user: { id: null, role } }, res);
      return out;
    };
    expect((await call('post', '/:id/ads/meta-leads', 'viewer', {})).code).toBe(403);
    expect((await call('put', '/:id/ads/meta-leads/auto', 'viewer', { on: true })).code).toBe(403);
    expect((await call('put', '/:id/ads/meta-leads/auto', 'admin', { on: 'yes' })).code).toBe(400);
    expect((await call('put', '/:id/ads/meta-leads/auto', 'admin', { on: true })).body.state.auto).toBe(true);
    expect((await call('post', '/:id/ads/meta-leads', 'admin', {})).body).toMatchObject({ added: 1, state: { total: 1, auto: true } });
  });
});
