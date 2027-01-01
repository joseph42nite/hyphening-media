/**
 * Reads campaign results from Meta's Marketing API. Read-only: every call here
 * is a GET, and the token should hold `ads_read` and nothing more.
 *
 * Leads from Meta's own forms use a second token, META_LEADS_ACCESS_TOKEN.
 *
 * META_ADS_ACCESS_TOKEN lives in the server's .env. It goes in a header, never
 * in the address, and is stripped from any error that is logged or shown.
 */

import { accountDigits } from './campaignNames.js';

const VERSION = process.env.META_API_VERSION || 'v27.0';
const TIMEOUT_MS = 30_000;

const token = () => (process.env.META_ADS_ACCESS_TOKEN || '').trim();
export const metaConfigured = () => !!token();

// A second token, so the one above can go on reading numbers only.
const leadsToken = () => (process.env.META_LEADS_ACCESS_TOKEN || '').trim();
export const metaLeadsConfigured = () => !!leadsToken();

/** Meta's error code, as the setup step that is actually missing. */
export function explainMetaError(status, body) {
  const code = body?.error?.code;
  if (code === 190) return 'Meta rejected the token: it is wrong, expired or was withdrawn. Generate a new one and update META_ADS_ACCESS_TOKEN.';
  if ([10, 200, 272, 294].includes(code)) return "The Meta token can't read this ad account. Give its system user view access to the account, and the ads_read permission.";
  if (code === 100) return "Meta didn't accept the ad account ID, or the token can't see that account. Check both.";
  if ([4, 17, 32, 613].includes(code) || (code >= 80000 && code <= 80014)) return 'Meta is limiting requests for now. The next daily update will try again.';
  if (status >= 500) return 'Meta had a problem at its end. Try again later.';
  return null;
}

async function graph(path, params, secret = token()) {
  if (!secret) throw new Error('No Meta token on the server. Add META_ADS_ACCESS_TOKEN to .env and restart.');
  const res = await fetch(`https://graph.facebook.com/${VERSION}/${path}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.error) {
    const detail = String(body?.error?.message || `HTTP ${res.status}`).replaceAll(secret, '[token]').slice(0, 200);
    const hint = explainMetaError(res.status, body);
    throw Object.assign(new Error(hint ? `${hint} (${detail})` : `Meta Ads API ${res.status}: ${detail}`), { code: body?.error?.code });
  }
  return body;
}

const act = (accountId) => {
  const id = accountDigits(accountId);
  if (!id) throw new Error('A Meta ad account ID is required.');
  return `act_${id}`;
};

export async function getMetaAccount(accountId) {
  const a = await graph(act(accountId), { fields: 'account_id,name,currency,timezone_name' });
  return { id: a.account_id, name: a.name, currency: a.currency, timeZone: a.timezone_name };
}

const num = (v) => Number(v) || 0;

/**
 * One count from Meta's action list. The same sale is listed under several
 * types, some of them totals of the others, so the first type present is used
 * and they are never added up.
 */
export function actionValue(list, types) {
  for (const t of types) {
    const hit = (list || []).find(a => a.action_type === t);
    if (hit) return num(hit.value);
  }
  return 0;
}

const LEAD_TYPES = ['lead', 'offsite_conversion.fb_pixel_lead', 'onsite_conversion.lead_grouped'];
const PURCHASE_TYPES = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'];

const NO_LEADS_TOKEN = 'No Meta leads token on the server. Add META_LEADS_ACCESS_TOKEN to .env and restart.';

/** Every page of a list, read with the leads token. */
async function leadPages(path, params) {
  const secret = leadsToken();
  if (!secret) throw new Error(NO_LEADS_TOKEN);
  const rows = [];
  let after = null;
  do {
    let page;
    try {
      page = await graph(path, { ...params, ...(after ? { after } : {}) }, secret);
    } catch (err) {
      // The shared hints name the other token and its one permission.
      throw new Error(err.message
        .replace('update META_ADS_ACCESS_TOKEN', 'update META_LEADS_ACCESS_TOKEN')
        .replace(/^.*?(ads_read permission\.|Check both\.)/, "The Meta leads token can't read these leads. Check its ad account, Page and lead permissions (docs/META_ADS_SETUP.md)."));
    }
    rows.push(...(page.data || []));
    const next = page.paging?.next ? page.paging.cursors?.after : null;
    after = next && next !== after ? next : null;
  } while (after);
  return rows;
}

/** Ads that collect leads in Meta's own form, rather than on a website. */
export async function getMetaFormAds(accountId) {
  const rows = await leadPages(`${act(accountId)}/ads`, {
    fields: 'id,name,effective_status,updated_time,campaign{id,name},adset{destination_type}', limit: '100',
  });
  return rows.filter(r => /ON_AD|LEAD/.test(r.adset?.destination_type || '')).map(r => ({
    id: String(r.id),
    name: r.name || null,
    active: r.effective_status === 'ACTIVE',
    updated: r.updated_time,
    campaignId: String(r.campaign?.id || ''),
    campaignName: r.campaign?.name || '',
  }));
}

/** One ad's leads since a Unix time: [{ id, created_time, field_data }]. */
export function getAdLeads(adId, since) {
  return leadPages(`${adId}/leads`, {
    fields: 'id,created_time,field_data', limit: '100',
    filtering: JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: since }]),
  });
}

const STATUSES = ['ACTIVE', 'PAUSED', 'DELETED', 'ARCHIVED', 'IN_PROCESS', 'WITH_ISSUES'];

/**
 * Meta's status for each campaign: Map of id to ACTIVE, PAUSED, ARCHIVED, DELETED...
 * Reads the account's list, then asks one by one for any it left out: Meta can
 * hide deleted campaigns from lists. (Asking for many by ID at once ended in v26.)
 * An ID Meta won't read is left out, never assumed deleted.
 */
export async function getMetaCampaignStatuses(accountId, ids) {
  const wanted = new Set(ids.map(String));
  const found = new Map();
  if (!wanted.size) return found;
  let after = null;
  do {
    const page = await graph(`${act(accountId)}/campaigns`, {
      fields: 'id,effective_status', limit: '200',
      filtering: JSON.stringify([{ field: 'effective_status', operator: 'IN', value: STATUSES }]),
      ...(after ? { after } : {}),
    });
    for (const c of page.data || []) if (wanted.has(String(c.id)) && c.effective_status) found.set(String(c.id), c.effective_status);
    const next = page.paging?.next ? page.paging.cursors?.after : null;
    after = next && next !== after ? next : null;
  } while (after);

  for (const id of wanted) {
    if (found.has(id)) continue;
    try {
      const c = await graph(id, { fields: 'id,effective_status' });
      if (c.effective_status) found.set(id, c.effective_status);
    } catch (err) {
      if (![100, 803].includes(err.code)) throw err;
    }
  }
  return found;
}

/** One row per campaign per calendar month. Clicks are link clicks, so they compare with Google's. */
export async function getMetaCampaignMonths(accountId, { since, until }) {
  const rows = [];
  let after = null;
  do {
    const page = await graph(`${act(accountId)}/insights`, {
      level: 'campaign',
      time_increment: 'monthly',
      time_range: JSON.stringify({ since, until }),
      fields: 'campaign_id,campaign_name,spend,impressions,inline_link_clicks,actions,action_values',
      limit: '200',
      ...(after ? { after } : {}),
    });
    for (const r of page.data || []) {
      rows.push({
        campaignId: String(r.campaign_id),
        name: r.campaign_name || String(r.campaign_id),
        platform: 'Meta',
        month: String(r.date_start).slice(0, 7),
        spend: num(r.spend),
        impressions: num(r.impressions),
        clicks: num(r.inline_link_clicks),
        leads: actionValue(r.actions, LEAD_TYPES),
        purchases: actionValue(r.actions, PURCHASE_TYPES),
        purchaseValue: actionValue(r.action_values, PURCHASE_TYPES),
      });
    }
    // The cursor, not paging.next: that address has the token in it.
    const next = page.paging?.next ? page.paging.cursors?.after : null;
    after = next && next !== after ? next : null;
  } while (after);
  return rows;
}
