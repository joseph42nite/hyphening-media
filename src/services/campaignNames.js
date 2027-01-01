/**
 * Reads the agreed campaign name: `Client | Artist, gig or page | Goal | When`.
 *
 * One ad account holds several clients' campaigns, so the name is the only
 * thing that says whose spend it is. Matching is exact on the first part
 * (ignoring case, spacing and dash style): a near miss goes to the unsorted
 * list, because guessing puts one client's money in another's report.
 */

import db from '../../database.js';

const clean = (s) => String(s ?? '').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ').trim();
const key = (s) => clean(s).toLowerCase();

export const accountDigits = (v) => String(v ?? '').replace(/\D/g, '');

export function parseCampaignName(name) {
  const parts = clean(name).split('|').map(p => p.trim());
  return { client: parts[0] || null, subject: parts[1] || null, goal: parts[2] || null, period: parts[3] || null };
}

/** Whether a campaign belongs to a client. No prefix set: the whole account is theirs. */
export function nameBelongsTo(prefix, name) {
  if (!key(prefix)) return true;
  return String(name ?? '').includes('|') && key(parseCampaignName(name).client) === key(prefix);
}

/** Adds Meta's status to each artist or gig, when all its campaigns that month share one. */
export function withCampaignStatus(clientId, month, groups) {
  const same = (a, b) => key(a) === key(b);
  const rows = db.prepare(`
    SELECT ad_campaign_name AS name, platform_status AS status FROM marketing_ad_campaigns
    WHERE client_id = ? AND COALESCE(NULLIF(month, ''), SUBSTR(created_at, 1, 7)) = ?
  `).all(clientId, month).map(r => ({ ...parseCampaignName(r.name), status: r.status }));
  return groups.map(g => {
    const found = new Set(rows.filter(r => same(r.subject, g.subject) && same(r.goal, g.goal)).map(r => r.status));
    return { ...g, status: found.size === 1 ? [...found][0] : null };
  });
}

/** Sells something (tickets) rather than collecting enquiries, so it has no cost per lead. */
export function isSalesCampaign(name) {
  return clean(name).split('|').slice(1).some(p => /^(tickets?|sales?)$/i.test(p.trim()));
}

const ACCOUNT_COLUMN = { Meta: 'meta_ads_account_id', Google: 'google_ads_customer_id' };

/**
 * The clients set to one ad account, or why it can't be shared safely.
 *
 * Two clients on one account is fine only when every one of them has its own
 * name in front of its campaigns. Otherwise one client's spend would be filed
 * under another, with every number looking plausible.
 */
export function accountSharing(platform, accountId, clientId) {
  const column = ACCOUNT_COLUMN[platform];
  const id = accountDigits(accountId);
  const clients = db.prepare(`SELECT id, name, ads_name_prefix, ads_enabled, is_active FROM crm_clients WHERE TRIM(COALESCE(${column}, '')) != ''`)
    .all().filter(c => accountDigits(db.prepare(`SELECT ${column} AS v FROM crm_clients WHERE id = ?`).get(c.id).v) === id);
  const others = clients.filter(c => c.id !== clientId);
  if (others.length) {
    const prefixes = clients.map(c => key(c.ads_name_prefix));
    if (prefixes.some(p => !p) || new Set(prefixes).size !== prefixes.length) {
      return {
        conflict: others.map(({ id: cid, name }) => ({ id: cid, name })),
        message:
          `Ad account ${accountId} is also set on ${others.map(c => c.name).join(', ')}. ` +
          'Clients can share an account only when each has its own Campaign name prefix. ' +
          "Set those on the client records, or correct the account ID on whichever client is wrong.",
      };
    }
  }
  return { clients };
}

/** The account's campaigns that no client received: [{ campaignId, name, spend, lastMonth, reason, ownerId }]. */
export function findUnsorted(rows, linkedClients) {
  if (linkedClients.some(c => !key(c.ads_name_prefix))) return [];
  const linked = new Set(linkedClients.map(c => c.id));
  const named = db.prepare("SELECT id, name, ads_name_prefix, ads_enabled, is_active FROM crm_clients WHERE TRIM(COALESCE(ads_name_prefix, '')) != ''").all();
  const out = new Map();
  for (const r of rows) {
    const owner = named.find(c => nameBelongsTo(c.ads_name_prefix, r.name));
    if (owner && linked.has(owner.id) && owner.ads_enabled && owner.is_active) continue;
    const reason = !owner ? 'no_match' : !linked.has(owner.id) ? 'not_linked' : 'client_off';
    const seen = out.get(r.campaignId);
    if (seen) {
      seen.spend += r.spend;
      if (r.month > seen.lastMonth) { seen.lastMonth = r.month; seen.name = r.name; }
    } else {
      out.set(r.campaignId, { campaignId: r.campaignId, name: r.name, spend: r.spend, lastMonth: r.month, reason, ownerId: owner?.id ?? null, ownerName: owner?.name ?? null });
    }
  }
  return [...out.values()].sort((a, b) => b.spend - a.spend);
}

export function saveUnsorted(platform, accountId, unsorted) {
  const id = accountDigits(accountId);
  db.prepare('DELETE FROM ads_unsorted_campaigns WHERE platform = ? AND account_id = ?').run(platform, id);
  const ins = db.prepare(`
    INSERT INTO ads_unsorted_campaigns (platform, account_id, external_campaign_id, name, spend, last_month, reason, owner_client_id, platform_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const u of unsorted) ins.run(platform, id, u.campaignId, u.name, u.spend, u.lastMonth, u.reason, u.ownerId, u.status ?? null);
}

/** Removes synced rows for campaigns since renamed to another client, so their spend isn't counted twice. */
export function dropMovedRows(clientId, source, months, notMine) {
  const del = db.prepare(`
    DELETE FROM marketing_ad_campaigns
    WHERE client_id = ? AND source = ? AND external_campaign_id = ? AND month IN (SELECT value FROM json_each(?))
  `);
  let removed = 0;
  for (const id of new Set(notMine.map(r => r.campaignId))) removed += del.run(clientId, source, id, JSON.stringify(months)).changes;
  return removed;
}

/** Hyphening runs the shared accounts, so the unsorted list shows on its page and no other client's. */
export function showsUnsorted(clientId) {
  return !!db.prepare("SELECT 1 FROM crm_clients WHERE id = ? AND name LIKE 'Hyphening Media%'").get(clientId);
}

/** Unsorted campaigns in every ad account still set on a client. */
export function allUnsorted() {
  const inUse = new Set(Object.entries(ACCOUNT_COLUMN).flatMap(([platform, column]) =>
    db.prepare(`SELECT ${column} AS v FROM crm_clients`).all().map(r => `${platform}:${accountDigits(r.v)}`)));
  return db.prepare(`
    SELECT u.platform, u.account_id AS accountId, u.external_campaign_id AS campaignId, u.name, u.spend, u.last_month AS lastMonth, u.reason, u.platform_status AS status, c.name AS ownerName
    FROM ads_unsorted_campaigns u LEFT JOIN crm_clients c ON c.id = u.owner_client_id
    ORDER BY u.platform DESC, u.spend DESC
  `).all().filter(u => inUse.has(`${u.platform}:${u.accountId}`));
}
