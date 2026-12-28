/**
 * Leads from Meta's own ad forms, the ones that open inside Facebook and
 * Instagram. Nobody visits a website, so no form of ours ever sees them: we
 * read them from Meta and file them as CRM leads. Muse-ing's also go to
 * Muse-ing, where the team and the artist follow them up.
 *
 * Runs when an admin presses "Get Meta leads", or every 10 minutes for a client
 * whose switch is on. It only reads from Meta and messages nobody.
 */

import db from '../../database.js';
import { getAdLeads, getMetaFormAds, metaLeadsConfigured } from './metaAdsClient.js';
import { accountSharing, nameBelongsTo } from './campaignNames.js';

const DAY = 86_400_000;
const FIRST_LOOK_DAYS = 90;
const busy = new Set();

const isMuseing = (client) => /^muse-ing/i.test(client.name);
const museing = () => ({ url: (process.env.MUSEING_LEADS_URL || '').trim(), key: (process.env.MUSEING_LEADS_KEY || '').trim() });
const sqlTime = (v) => {
  const t = new Date(v);
  return (Number.isNaN(t.getTime()) ? new Date() : t).toISOString().slice(0, 19).replace('T', ' ');
};

/** Meta's answers ([{ name, values }]) as the fields both CRMs use. Everything else stays in `answers`. */
export function readAnswers(fieldData) {
  const list = (fieldData || [])
    .map(f => ({ q: String(f?.name || ''), a: (f?.values || []).map(String).join(', ').trim() }))
    .filter(f => f.a);
  const exact = (...names) => list.find(f => names.includes(f.q.toLowerCase()))?.a || null;
  const like = (re, not) => list.find(f => re.test(f.q) && !not?.test(f.q))?.a || null;
  const name = exact('full_name') || [exact('first_name'), exact('last_name')].filter(Boolean).join(' ') || like(/^(your[_ ])?name\??$/i);
  return {
    name: name || null,
    phone: exact('phone_number', 'work_phone_number') || like(/phone|mobile|whatsapp/i),
    email: exact('email', 'work_email') || like(/e-?mail/i),
    city: exact('city') || like(/\b(city|town)\b|_city|city_/i),
    event_date: like(/date/i, /birth/i),
    booking_type: like(/event.?type|type.?of.?event|kind.?of.?event|occasion/i),
    guests: like(/guest/i),
    budget: like(/budget/i),
    venue: like(/venue/i),
    answers: list.map(f => `${f.q.replace(/_/g, ' ')}: ${f.a}`).join('\n'),
    // Meta's form testing tool fills every answer with "<test lead: dummy data for ...>".
    test: list.some(f => /^<test lead/i.test(f.a)),
  };
}

function saveLead(client, ad, lead) {
  const a = readAnswers(lead.field_data);
  const known = db.prepare(`
    SELECT ad_campaign_name AS name FROM marketing_ad_campaigns
    WHERE client_id = ? AND external_campaign_id = ? ORDER BY month DESC, id DESC LIMIT 1
  `).get(client.id, ad.campaignId)?.name;
  return db.transaction(() => {
    const fresh = db.prepare('INSERT OR IGNORE INTO meta_form_leads (meta_lead_id, client_id, muse_status) VALUES (?, ?, ?)')
      .run(lead.id, client.id, isMuseing(client) && !a.test ? 'pending' : 'none').changes;
    if (!fresh) return false;
    const id = db.prepare(`
      INSERT INTO campaign_leads (client_id, name, email, phone, platform, source, campaign_name, treatment_type, additional_data,
                                  source_label, external_campaign_id, is_test, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'Meta', 'form', ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `).run(client.id, a.name || 'Name not given', a.email, a.phone, known || ad.campaignName, a.booking_type,
      JSON.stringify({ form: 'meta-ad-form', ad: ad.name, city: a.city, event_date: a.event_date, guests: a.guests, budget: a.budget, venue: a.venue, answers: a.answers }),
      ad.campaignName, ad.campaignId, a.test ? 1 : 0, sqlTime(lead.created_time)).lastInsertRowid;
    db.prepare('UPDATE meta_form_leads SET campaign_lead_id = ? WHERE meta_lead_id = ?').run(id, lead.id);
    return true;
  })();
}

/** Sends Muse-ing the leads it doesn't have yet. A failure leaves them waiting for the next check. */
async function sendToMuseing(client) {
  const waiting = db.prepare(`
    SELECT m.meta_lead_id, l.* FROM meta_form_leads m JOIN campaign_leads l ON l.id = m.campaign_lead_id
    WHERE m.client_id = ? AND m.muse_status = 'pending' ORDER BY l.created_at
  `).all(client.id);
  if (!waiting.length) return { sent: 0, error: null };
  const { url, key } = museing();
  if (!url || !key) return { sent: 0, error: 'Muse-ing is not connected: add MUSEING_LEADS_URL and MUSEING_LEADS_KEY to .env and restart.' };

  const mark = db.prepare('UPDATE meta_form_leads SET muse_status = ?, muse_error = ? WHERE meta_lead_id = ?');
  let sent = 0;
  let refused = null;
  for (const l of waiting) {
    const { form, ad, ...extra } = JSON.parse(l.additional_data || '{}');
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          ...extra, meta_lead_id: l.meta_lead_id, name: l.name, phone: l.phone, email: l.email, booking_type: l.treatment_type,
          campaign: l.source_label, ad, created_at: `${l.created_at.replace(' ', 'T')}Z`,
        }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      return { sent, error: "Muse-ing didn't answer. The leads are safe here and will be sent on the next check." };
    }
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.ok) { mark.run('sent', null, l.meta_lead_id); sent += 1; continue; }
    const why = String(body.error || `HTTP ${res.status}`).slice(0, 200);
    if (res.status !== 400) return { sent, error: `Muse-ing refused the leads: ${why}` };
    // This one lead is the problem, so the rest still go.
    mark.run('refused', why, l.meta_lead_id);
    refused = `Muse-ing refused a lead: ${why} It is saved here only.`;
  }
  return { sent, error: refused };
}

/** Reads a client's new form leads. `full` looks back 90 days; otherwise since the last good check, with a day to spare. */
export async function importMetaLeads(clientId, { full = true } = {}) {
  const client = db.prepare('SELECT id, name, is_active, meta_ads_account_id, ads_name_prefix, meta_leads_checked_at FROM crm_clients WHERE id = ?').get(clientId);
  if (!client?.is_active) return { ok: false, message: 'Client not found, or no longer active.' };
  if (!String(client.meta_ads_account_id || '').trim()) return { ok: false, message: 'No Meta Ads account ID is set on this client. Add it on the client record.' };
  const sharing = accountSharing('Meta', client.meta_ads_account_id, client.id);
  if (sharing.conflict) return { ok: false, message: sharing.message };
  if (busy.has(client.id)) return { ok: false, busy: true, message: 'Already checking Meta for this client.' };

  busy.add(client.id);
  const save = (error, checked) => db.prepare(
    `UPDATE crm_clients SET meta_leads_error = ?${checked ? ", meta_leads_checked_at = datetime('now')" : ''} WHERE id = ?`,
  ).run(error ? error.slice(0, 500) : null, client.id);
  try {
    let added = 0;
    let readError = null;
    try {
      const last = client.meta_leads_checked_at ? Date.parse(`${client.meta_leads_checked_at.replace(' ', 'T')}Z`) : null;
      const since = full || !last ? Date.now() - FIRST_LOOK_DAYS * DAY : last - DAY;
      const ads = (await getMetaFormAds(client.meta_ads_account_id))
        .filter(ad => nameBelongsTo(client.ads_name_prefix, ad.campaignName))
        // An ad untouched for a month has stopped; the button still looks at it.
        .filter(ad => full || !last || ad.active || Date.parse(ad.updated) > Date.now() - 30 * DAY);
      for (const ad of ads) {
        for (const lead of await getAdLeads(ad.id, Math.floor(since / 1000))) if (saveLead(client, ad, lead)) added += 1;
      }
    } catch (err) {
      readError = err.message;
    }
    // Even when Meta fails, leads already saved here still go to Muse-ing.
    const muse = await sendToMuseing(client);
    save(readError || muse.error, !readError);
    const { waiting } = metaLeadsState(client.id);
    if (added || muse.sent) console.log(`[META LEADS] ${client.name}: ${added} new, ${muse.sent} sent to Muse-ing, ${waiting} waiting.`);
    return { ok: !readError, added, sent: muse.sent, waiting, message: readError || muse.error };
  } finally {
    busy.delete(client.id);
  }
}

/** The 10-minute check, for clients whose switch is on. */
export async function runMetaLeadsTick() {
  if (!metaLeadsConfigured()) return;
  const clients = db.prepare("SELECT id, name FROM crm_clients WHERE meta_leads_auto = 1 AND is_active = 1 AND TRIM(COALESCE(meta_ads_account_id, '')) != ''").all();
  for (const c of clients) {
    try {
      const r = await importMetaLeads(c.id, { full: false });
      if (r.message && !r.busy) console.error(`[META LEADS] ${c.name}: ${r.message}`);
    } catch (err) {
      console.error(`[META LEADS] ${c.name}: ${err.message}`);
    }
  }
}

export const setMetaLeadsAuto = (clientId, on) =>
  db.prepare('UPDATE crm_clients SET meta_leads_auto = ? WHERE id = ?').run(on ? 1 : 0, clientId).changes > 0;

/** What the Ads Monitor shows. */
export function metaLeadsState(clientId) {
  const c = db.prepare('SELECT name, meta_leads_auto, meta_leads_checked_at, meta_leads_error FROM crm_clients WHERE id = ?').get(clientId);
  const n = db.prepare(`
    SELECT COUNT(*) AS total, COALESCE(SUM(muse_status = 'pending' AND campaign_lead_id IS NOT NULL), 0) AS waiting
    FROM meta_form_leads WHERE client_id = ?
  `).get(clientId);
  return {
    tokenSet: metaLeadsConfigured(),
    toMuseing: !!c && isMuseing(c),
    auto: !!c?.meta_leads_auto,
    lastCheckedAt: c?.meta_leads_checked_at || null,
    lastError: c?.meta_leads_error || null,
    total: n.total,
    waiting: n.waiting,
  };
}
