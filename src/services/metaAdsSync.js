/**
 * Copies Meta campaign results into this database. Same rules as the Google
 * sync (adsSyncWorker.js): it only touches rows it created, hand-entered rows
 * win, and an account that doesn't bill in rupees is refused.
 *
 * The ad account is shared between clients, so campaigns are sorted by name
 * (campaignNames.js) and anything unclaimed is listed, not guessed.
 */

import db from '../../database.js';
import { getMetaAccount, getMetaCampaignMonths, getMetaCampaignStatuses } from './metaAdsClient.js';
import { accountSharing, dropMovedRows, findUnsorted, nameBelongsTo, saveUnsorted } from './campaignNames.js';
import { computeAdMetrics } from './metrics.js';

const monthsBackList = (n) => {
  const d = new Date();
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
};

export async function syncMetaClient(clientId, { dryRun = false, monthsBack = 3, triggerSource = 'manual' } = {}) {
  const client = db.prepare('SELECT id, name, meta_ads_account_id, ads_name_prefix, ads_enabled FROM crm_clients WHERE id = ?').get(clientId);
  if (!client) return { ok: false, error: 'not_found', message: 'Client not found.' };
  if (!client.ads_enabled) {
    return { ok: false, error: 'ads_disabled', message: 'Ads execution is turned off for this client. Enable it in the client portal first.' };
  }
  if (!String(client.meta_ads_account_id || '').trim()) {
    return { ok: false, error: 'not_configured', message: 'No Meta Ads account ID is set on this client. Add it on the client record.' };
  }
  const sharing = accountSharing('Meta', client.meta_ads_account_id, client.id);
  if (sharing.conflict) return { ok: false, error: 'duplicate_customer_id', message: sharing.message, conflictsWith: sharing.conflict };

  const months = monthsBackList(monthsBack);
  let runId = null;
  if (!dryRun) {
    try {
      runId = db.prepare("INSERT INTO ads_sync_runs (client_id, platform, status, trigger_source, months_requested) VALUES (?, 'Meta', 'running', ?, ?)")
        .run(clientId, triggerSource, JSON.stringify(months)).lastInsertRowid;
    } catch (err) {
      if (/UNIQUE constraint failed/i.test(err.message)) return { ok: false, error: 'already_running', message: 'A Meta Ads sync is already running for this client.' };
      throw err;
    }
  }
  const fail = (message) => {
    if (runId) db.prepare("UPDATE ads_sync_runs SET status='failed', error=?, finished_at=datetime('now') WHERE id=?").run(message.slice(0, 1000), runId);
    db.prepare('UPDATE crm_clients SET meta_last_sync_error = ? WHERE id = ?').run(message.slice(0, 1000), clientId);
    return { ok: false, error: 'sync_failed', message };
  };

  try {
    const account = await getMetaAccount(client.meta_ads_account_id);
    if (account.currency !== 'INR') {
      return fail(`Meta account ${account.name || client.meta_ads_account_id} bills in ${account.currency || 'an unknown currency'}, not INR. Spend is stored in rupees, so nothing was imported.`);
    }

    const all = (await getMetaCampaignMonths(client.meta_ads_account_id, { since: `${[...months].sort()[0]}-01`, until: new Date().toISOString().slice(0, 10) }))
      .filter(r => months.includes(r.month));
    const mine = all.filter(r => nameBelongsTo(client.ads_name_prefix, r.name));
    const notMine = all.filter(r => !nameBelongsTo(client.ads_name_prefix, r.name));
    const unsorted = findUnsorted(all, sharing.clients);

    // Saved campaigns are asked about too: one deleted in Meta stops being listed there.
    const saved = db.prepare("SELECT external_campaign_id AS id, MAX(platform_status) AS status FROM marketing_ad_campaigns WHERE client_id = ? AND source = 'meta_ads' AND external_campaign_id IS NOT NULL GROUP BY 1").all(clientId);
    const statuses = new Map(saved.filter(s => s.status).map(s => [s.id, s.status]));
    let statusError = null;
    try {
      for (const [id, s] of await getMetaCampaignStatuses(client.meta_ads_account_id, [...mine, ...unsorted].map(c => c.campaignId).concat(saved.map(s => s.id)))) statuses.set(id, s);
    } catch (err) {
      // Only a label: the spend is still worth importing without it.
      statusError = err.message;
      console.error(`[META SYNC] ${client.name}: campaign status not read: ${err.message}`);
    }
    for (const c of [...mine, ...unsorted]) c.status = statuses.get(c.campaignId) || null;

    const manualRow = db.prepare(`
      SELECT id, total_ad_spend_inr FROM marketing_ad_campaigns
      WHERE client_id = ? AND platform = 'Meta' AND source = 'manual'
        AND COALESCE(NULLIF(month, ''), strftime('%Y-%m', created_at)) = ? AND LOWER(TRIM(ad_campaign_name)) = LOWER(TRIM(?))
    `);
    const ownRow = db.prepare("SELECT id, revenue_generated FROM marketing_ad_campaigns WHERE client_id = ? AND source = 'meta_ads' AND external_campaign_id = ? AND month = ?");

    const plan = { insert: [], update: [], skippedManual: [] };
    // Oldest campaign first, so when two share a name the same one always keeps it.
    for (const c of [...mine].sort((a, b) => a.campaignId.length - b.campaignId.length || a.campaignId.localeCompare(b.campaignId))) {
      const typed = manualRow.get(clientId, c.month, c.name);
      if (typed) { plan.skippedManual.push({ ...c, existingId: typed.id, existingSpend: typed.total_ad_spend_inr }); continue; }
      const own = ownRow.get(clientId, c.campaignId, c.month);
      if (own) plan.update.push({ ...c, existingId: own.id, revenue: own.revenue_generated || 0 });
      else plan.insert.push({ ...c, revenue: 0 });
    }

    const summary = {
      platform: 'Meta',
      account,
      months,
      campaignsSeen: mine.length,
      adGroupsSeen: 0,
      toInsert: plan.insert.length,
      toUpdate: plan.update.length,
      skippedManual: plan.skippedManual.length,
      totalSpend: Math.round(mine.reduce((n, c) => n + c.spend, 0)),
      unsorted,
      statusError,
    };
    if (dryRun) return { ok: true, dryRun: true, ...summary, plan };

    db.transaction(() => {
      dropMovedRows(clientId, 'meta_ads', months, notMine);

      // Our own rows are replaced rather than edited one by one: two campaigns
      // swapping names would otherwise collide halfway through.
      const drop = db.prepare('DELETE FROM marketing_ad_campaigns WHERE id = ?');
      for (const c of [...plan.update, ...plan.skippedManual]) {
        const own = ownRow.get(clientId, c.campaignId, c.month);
        if (own) drop.run(own.id);
      }
      const nameTaken = db.prepare("SELECT 1 FROM marketing_ad_campaigns WHERE client_id = ? AND platform = 'Meta' AND COALESCE(month, strftime('%Y-%m', created_at)) = ? AND ad_campaign_name = ?");
      const insert = db.prepare(`
        INSERT INTO marketing_ad_campaigns (
          client_id, month, platform, ad_campaign_name, leads, total_ad_spend_inr, impressions, clicks,
          ctr_pct, cpc_inr, cpl_inr, revenue_generated, roas, source, external_campaign_id, synced_at, source_currency,
          platform_conversions, platform_lead_conversions, platform_purchases, platform_purchase_value_inr
        ) VALUES (?, ?, 'Meta', ?, 0, ?, ?, ?, ?, ?, NULL, ?, ?, 'meta_ads', ?, datetime('now'), ?, ?, ?, ?, ?)
      `);
      const order = [...plan.insert, ...plan.update].sort((a, b) => a.campaignId.length - b.campaignId.length || a.campaignId.localeCompare(b.campaignId));
      for (const c of order) {
        const m = computeAdMetrics({ impressions: c.impressions, clicks: c.clicks, total_ad_spend_inr: c.spend, leads: 0, revenue_generated: c.revenue });
        const name = nameTaken.get(clientId, c.month, c.name) ? `${c.name} [${c.campaignId}]` : c.name;
        insert.run(clientId, c.month, name, c.spend, c.impressions, c.clicks, m.ctr_pct, m.cpc_inr, c.revenue, c.revenue ? m.roas : null,
          c.campaignId, account.currency, c.leads + c.purchases, c.leads, c.purchases, c.purchaseValue);
      }

      const setStatus = db.prepare("UPDATE marketing_ad_campaigns SET platform_status = ? WHERE client_id = ? AND source = 'meta_ads' AND external_campaign_id = ?");
      for (const [id, s] of statuses) setStatus.run(s, clientId, id);

      saveUnsorted('Meta', client.meta_ads_account_id, unsorted);
      db.prepare(`
        UPDATE ads_sync_runs SET status='completed', finished_at=datetime('now'), campaigns_seen=?, rows_inserted=?, rows_updated=?, rows_skipped_manual=?, currency=?
        WHERE id = ?
      `).run(mine.length, plan.insert.length, plan.update.length, plan.skippedManual.length, account.currency, runId);
      db.prepare("UPDATE crm_clients SET meta_last_synced_at = datetime('now'), meta_last_sync_error = NULL WHERE id = ?").run(clientId);
    })();

    console.log(`[META SYNC] ${client.name}: ${plan.insert.length} added, ${plan.update.length} updated, ${plan.skippedManual.length} kept as typed, ${unsorted.length} unsorted in the account.`);
    return { ok: true, dryRun: false, ...summary, plan };
  } catch (err) {
    return fail(err.message);
  }
}

/** Every active client with a Meta account and ads switched on. One failing doesn't stop the next. */
export async function syncAllMetaClients({ monthsBack = 3 } = {}) {
  const clients = db.prepare(`
    SELECT id, name FROM crm_clients WHERE is_active = 1 AND ads_enabled = 1 AND TRIM(COALESCE(meta_ads_account_id, '')) != ''
  `).all();
  const results = [];
  for (const c of clients) {
    const r = await syncMetaClient(c.id, { monthsBack, triggerSource: 'scheduled' });
    results.push({ client: c.name, platform: 'Meta', ...r });
    if (!r.ok) console.error(`[META SYNC] ${c.name} failed: ${r.message}`);
  }
  return results;
}
