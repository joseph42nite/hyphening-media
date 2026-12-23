/**
 * Builds the fact pack an ads agent runs on.
 *
 * This module is the reason the Ads Monitor is cheap to run and hard to
 * fabricate against. Three things follow from doing the work here rather than
 * in the skill:
 *
 * 1. Every number is computed in SQL/JS. The model is handed CTR, CPC, CPL,
 *    qualification rate, pacing and ROAS already calculated and is asked to
 *    explain them, not to derive them. LLM arithmetic over a hundred campaign
 *    rows is both the slowest and the least reliable part of an audit.
 * 2. One database pass per run instead of a conversation. The worker receives
 *    the whole pack in the claim response, so a run is a single model call with
 *    no tool round-trips — which is most of the wall-clock difference between
 *    an ads audit and an SEO audit that has to crawl.
 * 3. A section that has no data is ABSENT and named in `gaps`, never present
 *    and empty. An agent whose required section is missing does not run at all.
 *    The SEO fleet learned this the expensive way: a skill with no data source
 *    does not fail, it writes a plausible audit from training knowledge, and a
 *    fabricated "cut Meta by 40%" is indistinguishable from a real one until
 *    someone acts on it.
 *
 * Everything here is read-only and pure with respect to the database: the same
 * rows always produce the same pack, which is what makes `facts_hash` a usable
 * check on whether two runs disagreed about the account or about the numbers.
 */

import crypto from 'crypto';
import db from '../../database.js';
import { isSalesCampaign, parseCampaignName } from './campaignNames.js';
import { countableLeadSql } from './leadFilters.js';
import { ONBOARDING_FIELDS, ONBOARDING_JSON_FIELDS } from './onboardingFields.js';

/** Rounds to `dp` places, or null when the input is not a finite number. */
function round(value, dp = 2) {
  if (value == null || !Number.isFinite(value)) return null;
  const f = 10 ** dp;
  return Math.round(value * f) / f;
}

/** a/b as a percentage, null when the denominator cannot support one. */
function pct(numerator, denominator, dp = 2) {
  if (!denominator) return null;
  return round((numerator / denominator) * 100, dp);
}

/** a/b, null when the denominator is zero — a divide-by-zero here becomes
 *  Infinity, and Infinity serialised into a prompt reads as a real number. */
function ratio(numerator, denominator, dp = 2) {
  if (!denominator) return null;
  return round(numerator / denominator, dp);
}

/** Percentage change from `from` to `to`. Null when `from` is zero: growth
 *  from nothing is not a percentage, and reporting it as one is how "CPL up
 *  ∞%" reaches a client report. */
function delta(to, from, dp = 1) {
  if (from == null || to == null || from === 0) return null;
  return round(((to - from) / Math.abs(from)) * 100, dp);
}

/** 'YYYY-MM' for today, in the same shape the campaign rows store. */
export function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}

/** The month before `month`. */
function previousMonth(month) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

/** Campaign rows carry `month`, but older ones were written before that column
 *  existed; fall back to the creation date so they are not silently dropped. */
const CAMPAIGN_MONTH = `COALESCE(month, strftime('%Y-%m', created_at))`;

/**
 * Derived efficiency metrics for one campaign row.
 *
 * Recomputed from the raw counters rather than read from ctr_pct/cpc_inr/
 * cpl_inr. Those columns are maintained by the backend on write, so a row
 * edited by an import or a direct update carries stale derivations — and a
 * report explaining a CPL that no longer follows from the spend and leads
 * beside it is worse than no report. Where the stored value disagrees, both
 * are passed through so the discrepancy is visible rather than resolved
 * silently in the model's favour.
 */
function deriveCampaign(row) {
  const spend = row.total_ad_spend_inr || 0;
  const leads = row.resolved_leads;
  const derived = {
    ctr_pct: pct(row.clicks, row.impressions),
    cpc_inr: ratio(spend, row.clicks),
    // A ticket campaign wasn't bought to get enquiries, so it has no cost per lead.
    cpl_inr: row.is_sales ? null : ratio(spend, leads),
    cpm_inr: ratio(spend * 1000, row.impressions),
    lead_rate_pct: pct(leads, row.clicks),
  };

  const drift = [];
  const compare = [['ctr_pct', row.ctr_pct], ['cpc_inr', row.cpc_inr], ['cpl_inr', row.cpl_inr]];
  for (const [key, stored] of compare) {
    const live = derived[key];
    if (stored == null || live == null) continue;
    // 1% tolerance: the stored columns are rounded on write, so an exact
    // comparison would flag every row.
    if (Math.abs(stored - live) > Math.abs(live) * 0.01) {
      drift.push({ metric: key, stored, recomputed: live });
    }
  }

  return {
    campaign: row.ad_campaign_name,
    platform: row.platform,
    month: row.month,
    spend_inr: round(spend),
    impressions: row.impressions || 0,
    clicks: row.clicks || 0,
    leads,
    lead_source: row.lead_source,
    leads_reported: row.leads_reported,
    leads_captured: row.leads_captured,
    // Below 100, leads the spend bought never reached the CRM — so they cannot
    // be called, qualified or booked, and every outcome rate below is measured
    // against the fraction that did arrive.
    lead_capture_pct: row.lead_capture_pct,
    ...derived,
    // Google Search only, from the sync. Absent for other rows rather than null,
    // so a model does not reason about a share that was never measured.
    ...(row.search_impression_share_pct != null || row.search_lost_to_budget_pct != null ? {
      search_impression_share_pct: row.search_impression_share_pct,
      search_lost_to_budget_pct: row.search_lost_to_budget_pct,
      search_lost_to_rank_pct: row.search_lost_to_rank_pct,
    } : {}),
    ...(row.is_sales || row.platform_purchases ? {
      sells_tickets: !!row.is_sales,
      purchases: row.platform_purchases || 0,
      purchase_value_inr: round(row.platform_purchase_value_inr || 0),
      cost_per_purchase_inr: ratio(spend, row.platform_purchases),
    } : {}),
    ...(row.bidding_strategy ? { bidding_strategy: row.bidding_strategy } : {}),
    ...(row.daily_budget != null ? { daily_budget_inr: round(row.daily_budget) } : {}),
    // Present only when the stored and recomputed values genuinely disagree,
    // so its absence is not something the model has to reason about.
    ...(drift.length ? { stored_value_drift: drift } : {}),
  };
}

/** Sums a set of campaign rows into one account-level line with its own
 *  derivations — totals of ratios are not ratios of totals, and a weighted CTR
 *  computed by averaging per-campaign CTRs is simply wrong. */
function totalise(rows) {
  const sales = rows.filter(r => r.is_sales);
  const salesSpend = sales.reduce((n, r) => n + (r.total_ad_spend_inr || 0), 0);
  const purchases = sales.reduce((n, r) => n + (r.platform_purchases || 0), 0);
  const t = rows.reduce((acc, r) => ({
    spend_inr: acc.spend_inr + (r.total_ad_spend_inr || 0),
    impressions: acc.impressions + (r.impressions || 0),
    clicks: acc.clicks + (r.clicks || 0),
    leads: acc.leads + (r.resolved_leads || 0),
    leads_reported: acc.leads_reported + (r.leads_reported || 0),
    leads_captured: acc.leads_captured + (r.leads_captured || 0),
  }), { spend_inr: 0, impressions: 0, clicks: 0, leads: 0, leads_reported: 0, leads_captured: 0 });

  return {
    ...t,
    spend_inr: round(t.spend_inr),
    lead_capture_pct: t.leads_reported > 0 ? pct(t.leads_captured, t.leads_reported) : null,
    ctr_pct: pct(t.clicks, t.impressions),
    cpc_inr: ratio(t.spend_inr, t.clicks),
    cpl_inr: ratio(t.spend_inr - salesSpend, t.leads),
    cpm_inr: ratio(t.spend_inr * 1000, t.impressions),
    // Only where ticket campaigns ran. Their spend is inside spend_inr but left
    // out of every cost per lead, qualified lead and booking.
    ...(sales.length ? {
      ticket_spend_inr: round(salesSpend),
      ticket_purchases: purchases,
      ticket_purchase_value_inr: round(sales.reduce((n, r) => n + (r.platform_purchase_value_inr || 0), 0)),
      cost_per_ticket_purchase_inr: ratio(salesSpend, purchases),
    } : {}),
  };
}

/** What was spent to get enquiries: the total less ticket campaigns. */
const enquirySpend = (t) => t.spend_inr - (t.ticket_spend_inr || 0);

/**
 * Rolls every lead of the month into an account or platform total.
 *
 * Three kinds arrive here and all three count towards cost per lead:
 *
 *   attributed   — named a campaign that exists. Already in `totals`.
 *   unattributed — reached the CRM naming no campaign we hold. The spend bought
 *                  them; we just cannot say which campaign did.
 *   walk_in      — logged by hand in the client portal: someone who walked in
 *                  or phoned directly.
 *
 * Including walk-ins is the agency's decision (2026-09-21), on the reasoning
 * that someone who walks in has usually seen the advertising first. It also
 * keeps this figure equal to the Marketing Data tab's, which counts the same
 * way — two screens showing a different cost per lead for one month is worse
 * than either definition being imperfect.
 *
 * They stay counted separately in `walk_in_leads` so an agent can still reason
 * about ad-only efficiency, and must say which basis it is using when it does.
 *
 * Per-campaign CPL is untouched and stays null where a campaign has no
 * attributable leads: no campaign may claim a lead that named none.
 */
function withOrphans(totals, orphanLeads, walkInLeads = 0) {
  const ads = adLeads(totals, orphanLeads);
  const leads = ads + walkInLeads;
  return {
    ...totals,
    leads,
    leads_captured: totals.leads_captured + orphanLeads + walkInLeads,
    leads_unattributed: orphanLeads,
    walk_in_leads: walkInLeads,
    // Ad-driven only, for an agent that wants to separate the two. The headline
    // `cpl_inr` above deliberately does not use it.
    cpl_excluding_walk_ins_inr: ratio(enquirySpend(totals), ads),
    cpl_inr: ratio(enquirySpend(totals), leads),
  };
}

/**
 * Ad-driven lead volume: the larger of what the platform reported and what
 * reached the CRM, never their sum.
 *
 * Unattributed CRM leads are ad leads whose campaign is unknown, so they are
 * the same people as the platform's reported count, not extra ones. Adding the
 * two counted DentAlchemy's September twice once Google's own count was read
 * (26 reported + 18 unattributed). `totals.leads` is already the per-campaign
 * larger figure; the unattributed ones join the captured side here.
 */
function adLeads(totals, orphanLeads) {
  return Math.max(totals.leads, totals.leads_captured + orphanLeads);
}

// ---------------------------------------------------------------------------
// Sections
//
// Each returns its data, or null when the client has nothing to say on it.
// Null is what puts the section in `gaps` and blocks the agents that need it.
// ---------------------------------------------------------------------------

/** One line per artist or gig and goal, for clients whose campaigns follow the agreed name. */
function bySubject(rows) {
  const groups = new Map();
  for (const r of rows) {
    const { subject, goal } = parseCampaignName(r.ad_campaign_name);
    const k = `${(subject || '').toLowerCase()}|${(goal || '').toLowerCase()}`;
    if (!groups.has(k)) groups.set(k, { subject, goal, rows: [] });
    groups.get(k).rows.push(r);
  }
  return [...groups.values()].map(({ subject, goal, rows: rs }) => {
    const t = totalise(rs);
    const sells = rs.every(r => r.is_sales);
    return {
      subject, goal, campaigns: rs.length, sells_tickets: sells,
      spend_inr: t.spend_inr, clicks: t.clicks,
      ...(sells
        ? { purchases: t.ticket_purchases, purchase_value_inr: t.ticket_purchase_value_inr, cost_per_purchase_inr: t.cost_per_ticket_purchase_inr }
        : { leads: t.leads, cpl_inr: t.cpl_inr }),
    };
  }).sort((a, b) => b.spend_inr - a.spend_inr);
}

/** Spend, reach and cost per lead: per campaign, per platform, per month. */
function spendSection(clientId, month) {
  const prefix = db.prepare('SELECT ads_name_prefix AS p FROM crm_clients WHERE id = ?').get(clientId)?.p;
  // actual_leads is counted from campaign_leads by the SAME rule the marketing
  // routes and the client portal use, because all three are expected to agree.
  //
  // The stored `leads` column cannot be trusted on its own: the Add Campaign
  // form does not collect it, so every campaign entered through the dashboard
  // carries 0 while its leads sit in campaign_leads. Reading the column alone
  // reported "0 leads, CPL unavailable" for a campaign that was working.
  const rows = db.prepare(`
    SELECT a.id, a.platform, a.ad_campaign_name, a.leads, a.total_ad_spend_inr,
           a.impressions, a.clicks, a.ctr_pct, a.cpc_inr, a.cpl_inr,
           a.revenue_generated, a.roas, ${CAMPAIGN_MONTH.replace(/\b(month|created_at)\b/g, 'a.$1')} AS month,
           a.source, a.platform_conversions, a.platform_lead_conversions,
           a.platform_purchases, a.platform_purchase_value_inr,
           a.search_impression_share_pct, a.search_lost_to_budget_pct, a.search_lost_to_rank_pct,
           a.bidding_strategy, a.daily_budget,
           (
             SELECT COUNT(l.id) FROM campaign_leads l
             WHERE l.client_id = a.client_id
               -- Name match ONLY. The platform fallback that used to live here
               -- assigned every unattributed lead to every campaign on that
               -- platform: correct while a client had one campaign per platform,
               -- and silently multiplying the moment they had two. Verified on
               -- DentAlchemy's real Google account, which runs four campaigns —
               -- one lead was counted as two, halving cost per lead.
               --
               -- Leads that carry no campaign name are counted once per
               -- platform in unattributedLeads() below, never per campaign.
               AND l.campaign_name IS NOT NULL AND TRIM(l.campaign_name) != ''
               AND LOWER(TRIM(l.campaign_name)) = LOWER(TRIM(a.ad_campaign_name))
               AND ${countableLeadSql('l')}
               AND SUBSTR(l.created_at, 1, 7) = COALESCE(NULLIF(a.month, ''), SUBSTR(a.created_at, 1, 7))
           ) AS actual_leads
    FROM marketing_ad_campaigns a
    WHERE a.client_id = ?
    ORDER BY month DESC, a.total_ad_spend_inr DESC
  `).all(clientId);

  if (!rows.length) return null;

  // Two lead counts exist and they measure different things.
  //
  //   `leads`        — what the ad platform reported, typed in from the ad
  //                    account's own reporting. Total volume.
  //   `actual_leads` — rows in campaign_leads: the leads that actually reached
  //                    the CRM and can be qualified, called and booked.
  //
  // The second is a SUBSET of the first. A form submission that never fired the
  // webhook, a phone call nobody logged, a lead the platform counted and the
  // landing page never posted — each widens the gap. Janya's August is 48
  // reported against 2 captured.
  //
  // Neither is "the" number, so neither is silently chosen. Volume comes from
  // the larger source, outcome rates come from what was captured, and the gap
  // between them is published as `lead_capture_pct` — because a 96% capture
  // failure is not a footnote about data quality, it is the most expensive
  // thing wrong with the account and nothing else in this system reports it.
  // Leads that reached the CRM but name no campaign split into two kinds, and
  // the difference decides whether ad spend bought them.
  //
  //   campaign_name = 'Manual Entry'  — the portal writes this when the CLIENT
  //     adds a lead by hand (routes/portal.js). A walk-in or a direct call.
  //     No ad bought it, so it must not appear in any ad lead count: including
  //     it credits spend with a customer who arrived on their own and makes
  //     cost per lead look better than it is.
  //
  //   campaign_name IS NULL           — the public landing-page capture writes
  //     this when the page posts no campaign. Ad-driven, but which campaign is
  //     unknown, so it counts at platform level and never at campaign level.
  //
  // A name matching no campaign row is treated as the second kind: something
  // sent a campaign through, we just have no row for it.
  const leadOrigin = db.prepare(`
    SELECT strftime('%Y-%m', l.created_at) AS month, l.platform,
           CASE WHEN LOWER(TRIM(COALESCE(l.campaign_name, ''))) = 'manual entry'
                THEN 'walk_in' ELSE 'unattributed' END AS kind,
           COUNT(*) AS n
    FROM campaign_leads l
    WHERE l.client_id = ? AND ${countableLeadSql('l')}
      AND (
        l.campaign_name IS NULL OR TRIM(l.campaign_name) = ''
        OR LOWER(TRIM(l.campaign_name)) = 'manual entry'
        OR NOT EXISTS (
          SELECT 1 FROM marketing_ad_campaigns a
          WHERE a.client_id = l.client_id
            AND LOWER(TRIM(a.ad_campaign_name)) = LOWER(TRIM(l.campaign_name))
        )
      )
    GROUP BY month, l.platform, kind
  `).all(clientId);

  const countOf = (kind) => (month, platform = null) => leadOrigin
    .filter(r => r.kind === kind && r.month === month && (!platform || r.platform === platform))
    .reduce((n, r) => n + r.n, 0);

  const unattributedFor = countOf('unattributed');
  const walkInFor = countOf('walk_in');

  for (const row of rows) {
    row.is_sales = isSalesCampaign(row.ad_campaign_name);
    // What the platform reported. For a synced Google row that is Google's own
    // count of lead conversions (src/services/adsSyncWorker.js); `leads` stays
    // 0 on those rows by design, and reading it said "Google reports 0 leads"
    // for an account Google credited with 21 lead-form conversions in October.
    // A hand-entered row has its reported leads typed into `leads`.
    const reported = row.platform_lead_conversions != null ? Math.round(row.platform_lead_conversions) : (row.leads || 0);
    const captured = row.actual_leads || 0;
    row.leads_reported = reported;
    row.leads_captured = captured;
    // Volume for cost-per-lead: the platform's count where it has one, since
    // the spend bought those leads whether or not the CRM received them.
    row.resolved_leads = Math.max(reported, captured);
    row.lead_source = reported >= captured && reported > 0 ? 'platform_reported' : 'campaign_leads';
    row.lead_capture_pct = reported > 0 ? pct(captured, reported) : null;
  }

  const months = [...new Set(rows.map(r => r.month).filter(Boolean))].sort().reverse();
  const focus = month && months.includes(month) ? month : months[0];
  const prior = previousMonth(focus);

  const inFocus = rows.filter(r => r.month === focus);
  const inPrior = rows.filter(r => r.month === prior);

  const focusTotals = totalise(inFocus);
  const priorTotals = inPrior.length ? totalise(inPrior) : null;

  // Platform rollups, each derived from its own totals for the same reason the
  // account line is.
  const byPlatform = {};
  for (const row of inFocus) {
    (byPlatform[row.platform] ||= []).push(row);
  }
  const platforms = Object.entries(byPlatform).map(([platform, rs]) => {
    const priorRs = inPrior.filter(r => r.platform === platform);
    const now = totalise(rs);
    const before = priorRs.length ? totalise(priorRs) : null;
    const orphan = unattributedFor(focus, platform);
    return {
      platform,
      campaigns: rs.length,
      // Unattributed leads and walk-ins are folded in here, never into a
      // campaign — no campaign may claim a lead that named none.
      ...withOrphans(now, orphan, walkInFor(focus, platform)),
      share_of_spend_pct: pct(now.spend_inr, focusTotals.spend_inr),
      mom: before && {
        spend_pct: delta(now.spend_inr, before.spend_inr),
        cpl_pct: delta(now.cpl_inr, before.cpl_inr),
        ctr_pct: delta(now.ctr_pct, before.ctr_pct),
        leads_pct: delta(now.leads, before.leads),
      },
    };
  }).sort((a, b) => b.spend_inr - a.spend_inr);

  // A per-month account series so trend questions ("is CPL drifting up?") are
  // answered from the series rather than from two points the model picked.
  const series = months.map(m => {
    const t = withOrphans(totalise(rows.filter(r => r.month === m)), unattributedFor(m), walkInFor(m));
    return { month: m, spend_inr: t.spend_inr, leads: t.leads, cpl_inr: t.cpl_inr, ctr_pct: t.ctr_pct, cpc_inr: t.cpc_inr, leads_unattributed: t.leads_unattributed, walk_in_leads: t.walk_in_leads };
  }).reverse();

  return {
    focus_month: focus,
    prior_month: priorTotals ? prior : null,
    months_available: months,
    // How much of the focus month's reported lead volume reached the CRM.
    // Every outcome rate in the `leads` section is measured against the
    // captured fraction, so a report quoting a qualification rate without this
    // number beside it is describing a sample and calling it the account.
    lead_capture_pct: focusTotals.leads_reported > 0
      ? pct(focusTotals.leads_captured + unattributedFor(focus), focusTotals.leads_reported)
      : null,
    account: {
      ...withOrphans(focusTotals, unattributedFor(focus), walkInFor(focus)),
      // Walk-ins and direct calls the client logged by hand. Excluded from
      // every figure above and from cost per lead — reported because they are
      // real business, but they are not what the ads bought.
      walk_in_leads: walkInFor(focus),
      mom: priorTotals && {
        spend_pct: delta(focusTotals.spend_inr, priorTotals.spend_inr),
        // Both sides counted the same way — every lead of that month — so a
        // month where attribution improved does not read as a collapse in
        // volume, and a quiet month for walk-ins does not read as ad failure.
        leads_pct: delta(
          adLeads(focusTotals, unattributedFor(focus)) + walkInFor(focus),
          adLeads(priorTotals, unattributedFor(prior)) + walkInFor(prior),
        ),
        cpl_pct: delta(
          ratio(enquirySpend(focusTotals), adLeads(focusTotals, unattributedFor(focus)) + walkInFor(focus)),
          ratio(enquirySpend(priorTotals), adLeads(priorTotals, unattributedFor(prior)) + walkInFor(prior)),
        ),
        ctr_pct: delta(focusTotals.ctr_pct, priorTotals.ctr_pct),
        cpc_pct: delta(focusTotals.cpc_inr, priorTotals.cpc_inr),
      },
    },
    platforms,
    campaigns: inFocus.map(deriveCampaign),
    ...(prefix ? { by_name: bySubject(inFocus) } : {}),
    monthly_series: series,
  };
}

/**
 * The outcome side: what the leads a campaign bought actually did.
 *
 * Test leads are excluded everywhere. They exist to exercise the form, and a
 * qualification rate computed over them describes the test, not the campaign.
 */
function leadsSection(clientId, month) {
  const total = db.prepare(
    'SELECT COUNT(*) AS n FROM campaign_leads WHERE client_id = ? AND is_test = 0'
  ).get(clientId).n;
  if (!total) return null;

  const rows = db.prepare(`
    SELECT platform, campaign_name, qualification_status, lead_status, call_outcome,
           appointment_status, treatment_type, rejection_reason,
           strftime('%Y-%m', created_at) AS month,
           CASE WHEN LOWER(TRIM(COALESCE(campaign_name, ''))) = 'manual entry'
                THEN 1 ELSE 0 END AS is_walk_in
    FROM campaign_leads
    WHERE client_id = ? AND is_test = 0
  `).all(clientId);

  const months = [...new Set(rows.map(r => r.month).filter(Boolean))].sort().reverse();
  const focus = month && months.includes(month) ? month : months[0];
  // Every lead of the month, walk-ins included — the same basis as cost per
  // lead and as the Marketing Data tab's qualified and booking totals. Walk-ins
  // are also broken out below so the split stays visible.
  const inFocus = rows.filter(r => r.month === focus);
  const walkIns = inFocus.filter(r => r.is_walk_in);

  const stageCounts = (set) => ({
    leads: set.length,
    qualified: set.filter(r => r.qualification_status === 'Qualified').length,
    disqualified: set.filter(r => r.qualification_status === 'Disqualified').length,
    pending_qualification: set.filter(r => r.qualification_status === 'Pending').length,
    reached: set.filter(r => r.call_outcome === 'Picked Up').length,
    unreachable: set.filter(r => r.call_outcome === 'No Answer').length,
    booked: set.filter(r => r.appointment_status === 'Booked').length,
    not_booked: set.filter(r => r.appointment_status === 'Not Booked').length,
    following_up: set.filter(r => r.appointment_status === 'Follow Up').length,
  });

  /** Stage counts plus the conversion rates between them. The rates are what
   *  the funnel agent reads; computing them here keeps every agent's version
   *  of "qualification rate" the same number. */
  const withRates = (set) => {
    const c = stageCounts(set);
    return {
      ...c,
      qualification_rate_pct: pct(c.qualified, c.leads),
      contact_rate_pct: pct(c.reached, c.leads),
      booking_rate_pct: pct(c.booked, c.leads),
      // Booked out of qualified, which is the rate the clinic controls, as
      // distinct from booked out of everything, which the campaign controls.
      qualified_to_booked_pct: pct(c.booked, c.qualified),
    };
  };

  const byCampaign = {};
  for (const r of inFocus) (byCampaign[r.campaign_name || '(unnamed)'] ||= []).push(r);

  const byPlatform = {};
  for (const r of inFocus) (byPlatform[r.platform || '(unknown)'] ||= []).push(r);

  // Why leads are being thrown out, most common first. A single dominant
  // reason is usually a targeting fault rather than a lead-quality one.
  const rejections = {};
  for (const r of inFocus) {
    if (r.qualification_status !== 'Disqualified') continue;
    const reason = (r.rejection_reason || '(no reason recorded)').trim();
    rejections[reason] = (rejections[reason] || 0) + 1;
  }

  return {
    focus_month: focus,
    months_available: months,
    account: withRates(inFocus),
    // A subset of `account` above, not a separate population. Broken out so the
    // clinic's own conversion on walk-ins stays visible and so an agent can
    // discuss ad-only efficiency when it wants to.
    walk_ins: walkIns.length ? withRates(walkIns) : null,
    walk_in_note: 'Leads the client logged by hand in their portal: walk-ins and direct calls. INCLUDED in every count and rate above, by the agency\'s decision that a walk-in has usually seen the advertising. Subtract these for an ads-only view.',
    by_platform: Object.entries(byPlatform)
      .map(([platform, set]) => ({ platform, ...withRates(set) }))
      .sort((a, b) => b.leads - a.leads),
    by_campaign: Object.entries(byCampaign)
      .map(([campaign, set]) => ({ campaign, ...withRates(set) }))
      .sort((a, b) => b.leads - a.leads),
    rejection_reasons: Object.entries(rejections)
      .map(([reason, count]) => ({ reason, count, share_pct: pct(count, inFocus.filter(r => r.qualification_status === 'Disqualified').length) }))
      .sort((a, b) => b.count - a.count),
    treatments_booked: Object.entries(
      inFocus.filter(r => r.appointment_status === 'Booked')
        .reduce((acc, r) => { const k = r.treatment_type || '(unspecified)'; acc[k] = (acc[k] || 0) + 1; return acc; }, {})
    ).map(([treatment, count]) => ({ treatment, count })).sort((a, b) => b.count - a.count),
    // Lead rows carry no cost, so cost-per-qualified-lead is joined in
    // factPack() once both sections are known — a section computes only what
    // its own tables can support.
  };
}

/** The client's own price list, which is what turns a booking into revenue. */
function pricesSection(clientId) {
  const rows = db.prepare(
    'SELECT treatment_type, price_inr FROM client_treatment_prices WHERE client_id = ? ORDER BY price_inr DESC'
  ).all(clientId);
  if (!rows.length) return null;
  return {
    treatments: rows.map(r => ({ treatment: r.treatment_type, price_inr: round(r.price_inr) })),
    // Stated explicitly so a report cannot describe a first-treatment value as
    // a lifetime one. Nothing in this database records repeat visits.
    basis: 'First booked treatment only. No repeat-visit or lifetime value is recorded anywhere in this system.',
  };
}

/** Organic content performance — the cheapest available read on which creative
 *  angles hold attention before any of them is paid for. */
function contentSection(clientId) {
  const rows = db.prepare(`
    SELECT platform, post_type, title, date, views, likes, comments, shares, saves,
           avg_watch_time_pct, avg_watch_time_sec, skip_rate_pct, engagement_rate_pct, save_rate_pct, content_score, boosted
    FROM marketing_content_tracker
    WHERE client_id = ? AND is_tracked = 1 AND status = 'Posted' AND views > 0
    ORDER BY date DESC
    LIMIT 120
  `).all(clientId);
  if (!rows.length) return null;

  const scored = rows.map(r => ({
    title: r.title,
    platform: r.platform,
    post_type: r.post_type,
    date: r.date,
    views: r.views || 0,
    engagement_rate_pct: r.engagement_rate_pct ?? pct((r.likes || 0) + (r.comments || 0) + (r.shares || 0) + (r.saves || 0), r.views),
    save_rate_pct: r.save_rate_pct ?? pct(r.saves, r.views),
    avg_watch_time_pct: r.avg_watch_time_pct,
    avg_watch_time_sec: r.avg_watch_time_sec,
    skip_rate_pct: r.skip_rate_pct,
    boosted: r.boosted === 'Yes',
  }));

  const byViews = [...scored].sort((a, b) => b.views - a.views);
  const median = byViews.length ? byViews[Math.floor(byViews.length / 2)].views : 0;

  return {
    posts_analysed: scored.length,
    median_views: median,
    // Top and bottom only. The whole tracker is a large prompt for a question
    // answered by its extremes, and the median above is what makes them
    // interpretable without the middle.
    top_performers: byViews.slice(0, 10),
    weakest: byViews.slice(-5).reverse(),
    // Organic winners that were never put behind spend: the creative agent's
    // actual output is drawn from here.
    unboosted_winners: byViews.filter(p => !p.boosted && p.views > median * 1.5).slice(0, 10),
  };
}

/** What paid traffic does after the click, as far as this system can see it. */
function landingSection(clientId, client) {
  // Grouped by campaign, not by page URL: every ad click carries its own click
  // ID in the URL, so grouping by URL made each click its own row. The campaign
  // is resolved from the URL at capture (src/services/attribution.js).
  const landing = db.prepare(`
    SELECT channel, campaign_name, COUNT(*) AS clicks,
           SUM(CASE WHEN click_id IS NOT NULL THEN 1 ELSE 0 END) AS with_ad_click_id,
           strftime('%Y-%m', created_at) AS month
    FROM landing_contact_clicks WHERE client_id = ?
    GROUP BY channel, campaign_name, month
    ORDER BY month DESC, clicks DESC
  `).all(clientId);

  const fromLeads = db.prepare(`
    SELECT channel, COUNT(*) AS clicks FROM lead_contact_clicks
    WHERE client_id = ? GROUP BY channel
  `).all(clientId);

  const seo = db.prepare(`
    SELECT audit_type, url, health_score, audit_score, summary, created_at
    FROM seo_audits
    WHERE client_id = ? AND is_competitor = 0
    ORDER BY created_at DESC LIMIT 3
  `).all(clientId);

  // The page the ads point at is the client's website. Its presence alone is
  // enough to build this section: the landing skill fetches and audits the page
  // itself, so a URL is something to work with before a single contact click
  // has been recorded. Without one there is nothing to look at, however much
  // click data exists — a click count with no page is not an audit.
  const landingUrl = client.website_url || null;
  if (!landingUrl && !landing.length && !fromLeads.length && !seo.length) return null;

  // GA4 sessions on the landing host, by channel and month — the denominator
  // contact clicks never had. A property often holds several sites, so the
  // hosts it does track are listed when the landing host is not among them.
  let landingHost = null;
  try { landingHost = landingUrl ? new URL(landingUrl).hostname.replace(/^www\./, '') : null; } catch { /* leave null */ }
  const ga4Hosts = db.prepare('SELECT DISTINCT host FROM ga4_session_months WHERE client_id = ?').all(clientId).map(r => r.host);
  const ga4 = landingHost ? db.prepare(`
    SELECT month, channel, SUM(sessions) AS sessions, SUM(engaged_sessions) AS engaged_sessions, ROUND(SUM(key_events), 2) AS key_events
    FROM ga4_session_months WHERE client_id = ? AND REPLACE(host, 'www.', '') = ?
    GROUP BY month, channel ORDER BY month DESC, sessions DESC
  `).all(clientId, landingHost) : [];

  return {
    // The ads and the site share one URL. Named `landing_url` rather than
    // `website_url` so a skill reading this section does not have to know that,
    // and reported once rather than as two fields holding the same string.
    landing_url: landingUrl,
    landing_contact_clicks: landing,
    lead_contact_clicks: fromLeads,
    ...(ga4.length ? { ga4_sessions: ga4 } : {}),
    ...(!ga4.length && ga4Hosts.length ? {
      ga4_note: `The client's GA4 property tracks ${ga4Hosts.join(', ')}, not ${landingHost}. The landing page is not tagged, so there is no sessions figure for it.`,
    } : {}),
    // Borrowed from the SEO fleet rather than re-audited. A landing page's
    // technical health is the same fact whichever monitor asks, and running a
    // second crawl to learn it would be the expensive way to be consistent.
    recent_seo_audits: seo.map(a => ({
      type: a.audit_type, url: a.url,
      score: a.health_score ?? a.audit_score,
      summary: (a.summary || '').slice(0, 400),
      at: a.created_at,
    })),
  };
}

/**
 * Google Ads account evidence for one month, from the sync's evidence tables:
 * how conversions are set up and counted, the search terms report, keywords
 * and negatives. What claude-ads' Google audit checks, summarised so the pack
 * stays small: totals, and the rows that carry the spend.
 */
function googleEvidenceSection(clientId, month) {
  if (!month) return null;
  const actions = db.prepare(`
    SELECT name, status, category, type, primary_for_goal, in_conversions
    FROM ads_conversion_actions WHERE client_id = ? AND platform = 'Google'
    ORDER BY in_conversions DESC, name
  `).all(clientId);
  const termCount = db.prepare('SELECT COUNT(*) AS n FROM ads_search_terms WHERE client_id = ? AND month = ?').get(clientId, month).n;
  if (!actions.length && !termCount) return null;

  const campaignName = new Map(db.prepare(`
    SELECT external_campaign_id AS id, ad_campaign_name AS name FROM marketing_ad_campaigns
    WHERE client_id = ? AND external_campaign_id IS NOT NULL ORDER BY id
  `).all(clientId).map(r => [r.id, r.name]));
  const named = (r) => ({ ...r, campaign: campaignName.get(r.campaign) || r.campaign });

  const byAction = db.prepare(`
    SELECT action_name, category, ROUND(SUM(conversions), 2) AS counted, ROUND(SUM(all_conversions), 2) AS recorded
    FROM ads_conversion_months WHERE client_id = ? AND month = ?
    GROUP BY action_name, category ORDER BY recorded DESC
  `).all(clientId, month);

  const termTotals = db.prepare(`
    SELECT ROUND(SUM(spend), 2) AS spend_inr, SUM(clicks) AS clicks, ROUND(SUM(conversions), 2) AS conversions,
           ROUND(SUM(CASE WHEN conversions = 0 THEN spend ELSE 0 END), 2) AS spend_on_zero_conversion_terms_inr
    FROM ads_search_terms WHERE client_id = ? AND month = ?
  `).get(clientId, month);
  const topTerms = db.prepare(`
    SELECT term, external_campaign_id AS campaign, status, clicks, ROUND(spend, 2) AS spend_inr, ROUND(conversions, 2) AS conversions
    FROM ads_search_terms WHERE client_id = ? AND month = ?
    ORDER BY spend DESC LIMIT 25
  `).all(clientId, month).map(named);
  const zeroConvTerms = db.prepare(`
    SELECT term, external_campaign_id AS campaign, clicks, ROUND(spend, 2) AS spend_inr
    FROM ads_search_terms WHERE client_id = ? AND month = ? AND conversions = 0 AND spend > 0
    ORDER BY spend DESC LIMIT 20
  `).all(clientId, month).map(named);

  const keywordsByMatch = db.prepare(`
    SELECT match_type, COUNT(*) AS keywords, ROUND(SUM(spend), 2) AS spend_inr, ROUND(SUM(conversions), 2) AS conversions
    FROM ads_keywords WHERE client_id = ? AND month = ? GROUP BY match_type ORDER BY spend_inr DESC
  `).all(clientId, month);
  const lowQuality = db.prepare(`
    SELECT text, match_type, external_campaign_id AS campaign, quality_score, clicks, ROUND(spend, 2) AS spend_inr
    FROM ads_keywords WHERE client_id = ? AND month = ? AND quality_score IS NOT NULL AND quality_score <= 4 AND spend > 0
    ORDER BY spend DESC LIMIT 15
  `).all(clientId, month).map(named);
  const negatives = db.prepare(`
    SELECT level, external_campaign_id AS campaign, COUNT(*) AS negatives
    FROM ads_negative_keywords WHERE client_id = ? GROUP BY level, external_campaign_id
  `).all(clientId).map(named);

  return {
    month,
    conversion_actions: actions.map(a => ({
      name: a.name, status: a.status, category: a.category, type: a.type,
      primary_for_goal: !!a.primary_for_goal,
      // Whether it lands in "Conversions" — what bidding optimises toward and
      // what leads_reported counts (lead categories only).
      counted_in_conversions: !!a.in_conversions,
    })),
    conversions_by_action: byAction,
    conversions_note: '`counted` is what Google includes in Conversions (and bids toward); `recorded` includes actions it tracks but does not count. leads_reported in the spend section is `counted` for lead categories only (lead form, call, contact).',
    search_terms: {
      terms: termCount,
      ...termTotals,
      top_by_spend: topTerms,
      top_zero_conversion_by_spend: zeroConvTerms,
    },
    keywords_by_match_type: keywordsByMatch,
    low_quality_score_keywords: lowQuality,
    negative_keywords: negatives,
  };
}

/**
 * The client's brand and voice, from the onboarding the blog skills already
 * use (src/services/onboardingFields.js) — one profile, filled once, read by
 * both fleets. Without it the brand and concept cards had nothing but a
 * campaign name to build from.
 */
function brandSection(clientId) {
  const row = db.prepare(`SELECT ${ONBOARDING_FIELDS.join(', ')}, brand_onboarded_at FROM crm_clients WHERE id = ?`).get(clientId);
  if (!row) return null;
  const profile = {};
  for (const field of ONBOARDING_FIELDS) {
    let v = row[field];
    if (v == null || v === '') continue;
    if (ONBOARDING_JSON_FIELDS.includes(field)) {
      try { v = JSON.parse(v); } catch { /* keep the stored text */ }
      if (Array.isArray(v) && !v.length) continue;
    }
    profile[field] = v;
  }
  if (!Object.keys(profile).length) return null;
  return {
    ...profile,
    onboarded_at: row.brand_onboarded_at || null,
    note: 'Filled by the agency or the client in brand onboarding. Treat as the client\'s stated position, not as verified fact.',
  };
}

/**
 * Competitors the SEO fleet discovered or the agency added
 * (client_competitors). Shared with the SEO Monitor rather than kept twice.
 * Rejected ones are left out; `status` says which are approved.
 */
function competitorsSection(clientId) {
  const rows = db.prepare(`
    SELECT domain, url, label, status, discovered_for_query, notes
    FROM client_competitors
    WHERE client_id = ? AND COALESCE(status, '') != 'rejected'
    ORDER BY CASE status WHEN 'approved' THEN 0 ELSE 1 END, domain
  `).all(clientId);
  if (!rows.length) return null;
  return { competitors: rows };
}

// ---------------------------------------------------------------------------

/**
 * The pack, plus what could not be built and why.
 *
 * `available` is the set of section keys an agent's `requires` is checked
 * against. The three synthetic keys — spend_multi_platform, spend_multi_month,
 * spend_current_month — exist because some agents need a shape of data rather
 * than a table: a platform-split audit over one platform, or a pacing audit
 * with no spend in the current month, would both produce confident prose about
 * nothing.
 */
export function buildFactPack(clientId, { month = null } = {}) {
  const client = db.prepare(`
    SELECT id, name, client_type, website_url, contact_phone,
           google_ads_customer_id, meta_ads_account_id,
           monthly_ad_budget_inr, target_cost_per_qualified_lead_inr, target_cost_per_booking_inr
    FROM crm_clients WHERE id = ?
  `).get(clientId);
  if (!client) return null;

  const sections = {};
  const gaps = [];

  const add = (key, value, reason) => {
    if (value) sections[key] = value;
    else gaps.push({ section: key, reason });
  };

  add('spend', spendSection(clientId, month),
    'No campaigns recorded in marketing_ad_campaigns for this client.');
  add('leads', leadsSection(clientId, month),
    'No non-test leads recorded in campaign_leads for this client.');
  add('prices', pricesSection(clientId),
    'No treatment prices recorded, so booked appointments cannot be valued.');
  add('content', contentSection(clientId),
    'No posted, tracked content with views recorded for this client.');
  add('landing', landingSection(clientId, client),
    'No website URL is set on the client record, and no contact clicks or SEO audits exist. Add the Website URL on the client to unblock this.');
  add('google_evidence', googleEvidenceSection(clientId, sections.spend?.focus_month || month),
    'No Google Ads account evidence synced yet (conversion actions, search terms, keywords). It arrives with the next Google Ads sync for a client with a customer ID.');
  add('brand', brandSection(clientId),
    'Brand onboarding has not been filled in for this client (audience, positioning, differentiation, voice). Fill it in on the client record or in the client portal.');
  add('competitors', competitorsSection(clientId),
    'No competitors recorded. Add them in the SEO Monitor\'s competitor list, or run its competitor discovery; both fleets read the same list.');

  const available = new Set(Object.keys(sections));
  const spend = sections.spend;

  if (spend) {
    if (spend.platforms.length > 1) available.add('spend_multi_platform');
    else gaps.push({ section: 'spend_multi_platform', reason: `Only one platform (${spend.platforms[0]?.platform}) ran in ${spend.focus_month}; there is nothing to split.` });

    if (spend.months_available.length > 1) available.add('spend_multi_month');
    else gaps.push({ section: 'spend_multi_month', reason: 'Only one month of spend exists, so no month-on-month change can be measured.' });

    if (spend.months_available.includes(currentMonth())) available.add('spend_current_month');
    else gaps.push({ section: 'spend_current_month', reason: `No spend recorded for the current month (${currentMonth()}); the latest is ${spend.focus_month}.` });
  }

  // The join no single section could make: leads carry no cost, campaigns carry
  // no outcome. Cost per qualified lead is the number most of these agents are
  // really being asked about, so it is computed once, here, and every agent
  // reads the same value.
  if (sections.spend && sections.leads && sections.spend.focus_month === sections.leads.focus_month) {
    const spendByCampaign = new Map(sections.spend.campaigns.map(c => [c.campaign, c]));
    sections.cost_per_outcome = {
      basis_month: sections.spend.focus_month,
      account: {
        cost_per_qualified_lead_inr: ratio(enquirySpend(sections.spend.account), sections.leads.account.qualified),
        cost_per_booked_appointment_inr: ratio(enquirySpend(sections.spend.account), sections.leads.account.booked),
        // The client's agreed targets, where set, and how far off them the
        // month is. Positive = over target (worse).
        ...(client.target_cost_per_qualified_lead_inr != null ? {
          target_cost_per_qualified_lead_inr: round(client.target_cost_per_qualified_lead_inr),
          vs_target_qualified_pct: delta(ratio(enquirySpend(sections.spend.account), sections.leads.account.qualified), client.target_cost_per_qualified_lead_inr),
        } : {}),
        ...(client.target_cost_per_booking_inr != null ? {
          target_cost_per_booking_inr: round(client.target_cost_per_booking_inr),
          vs_target_booking_pct: delta(ratio(enquirySpend(sections.spend.account), sections.leads.account.booked), client.target_cost_per_booking_inr),
        } : {}),
      },
      by_campaign: sections.leads.by_campaign.map(lc => {
        const sc = spendByCampaign.get(lc.campaign);
        return {
          campaign: lc.campaign,
          // Null rather than omitted: a campaign whose leads exist but whose
          // spend row is named differently is a data problem worth seeing, not
          // a campaign to leave out of the ranking.
          spend_inr: sc ? sc.spend_inr : null,
          matched_spend_row: !!sc,
          leads: lc.leads,
          qualified: lc.qualified,
          booked: lc.booked,
          cpl_inr: sc ? ratio(sc.spend_inr, lc.leads) : null,
          cost_per_qualified_lead_inr: sc ? ratio(sc.spend_inr, lc.qualified) : null,
          cost_per_booked_inr: sc ? ratio(sc.spend_inr, lc.booked) : null,
        };
      }).sort((a, b) => (a.cost_per_qualified_lead_inr ?? Infinity) - (b.cost_per_qualified_lead_inr ?? Infinity)),
    };
    available.add('cost_per_outcome');

    // Revenue, but only where every booked treatment has a price. A partial
    // price list produces a revenue figure that silently excludes treatments,
    // which reads as underperformance rather than as missing data.
    if (sections.prices) {
      const priceOf = new Map(sections.prices.treatments.map(t => [t.treatment, t.price_inr]));
      const priced = [];
      const unpriced = [];
      for (const t of sections.leads.treatments_booked) {
        const price = priceOf.get(t.treatment);
        if (price == null) unpriced.push(t);
        else priced.push({ ...t, price_inr: price, revenue_inr: round(price * t.count) });
      }
      const revenue = priced.reduce((sum, p) => sum + p.revenue_inr, 0);
      sections.revenue = {
        basis_month: sections.spend.focus_month,
        priced_bookings: priced,
        unpriced_bookings: unpriced,
        revenue_inr: round(revenue),
        spend_inr: sections.spend.account.spend_inr,
        roas: ratio(revenue, sections.spend.account.spend_inr),
        // The completeness of the revenue figure, stated as a number so a
        // report can qualify itself instead of implying the total is whole.
        coverage_pct: pct(
          priced.reduce((n, p) => n + p.count, 0),
          sections.leads.account.booked,
        ),
      };
      available.add('revenue');
    }
  } else if (sections.spend && sections.leads) {
    gaps.push({
      section: 'cost_per_outcome',
      reason: `Spend data is for ${sections.spend.focus_month} but lead data is for ${sections.leads.focus_month}; cost per qualified lead would mix two periods.`,
    });
  }

  // Pacing: the one thing that depends on today's date rather than on the data.
  if (sections.spend?.months_available.includes(currentMonth())) {
    const now = new Date();
    const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
    const dayOfMonth = now.getUTCDate();
    const thisMonth = totalise(db.prepare(`
      SELECT total_ad_spend_inr, impressions, clicks, leads FROM marketing_ad_campaigns
      WHERE client_id = ? AND ${CAMPAIGN_MONTH} = ?
    `).all(clientId, currentMonth()));
    const priorMonths = sections.spend.monthly_series.filter(m => m.month !== currentMonth());
    const typicalSpend = priorMonths.length
      ? round(priorMonths.reduce((s, m) => s + m.spend_inr, 0) / priorMonths.length)
      : null;

    sections.pacing = {
      month: currentMonth(),
      day_of_month: dayOfMonth,
      days_in_month: daysInMonth,
      month_elapsed_pct: pct(dayOfMonth, daysInMonth),
      spend_to_date_inr: thisMonth.spend_inr,
      projected_month_end_inr: round((thisMonth.spend_inr / dayOfMonth) * daysInMonth),
      // The comparison point is this account's own recent average, not a
      // budget — no budget is stored anywhere in this system, and inventing
      // one to compare against is exactly the kind of confident fiction the
      // fact pack exists to prevent.
      prior_month_average_inr: typicalSpend,
      projected_vs_prior_average_pct: typicalSpend
        ? delta(round((thisMonth.spend_inr / dayOfMonth) * daysInMonth), typicalSpend)
        : null,
      ...(client.monthly_ad_budget_inr != null ? {
        budget_inr: round(client.monthly_ad_budget_inr),
        spent_of_budget_pct: pct(thisMonth.spend_inr, client.monthly_ad_budget_inr),
        projected_vs_budget_pct: delta(round((thisMonth.spend_inr / dayOfMonth) * daysInMonth), client.monthly_ad_budget_inr),
        note: 'Pacing is against the client\'s agreed monthly budget (budget_inr), with the account\'s own prior-month average alongside.',
      } : {
        note: 'No monthly budget is set for this client. Pacing is measured against this account\'s own prior-month average spend, not against a plan. Set one beside the procedure prices in Marketing Data.',
      }),
    };
    available.add('pacing');
  }

  const pack = {
    client: {
      id: client.id,
      name: client.name,
      type: client.client_type,
      website: client.website_url,
      // Which account the spend was run from. Carried so a client report can
      // state it rather than leaving the reader to assume the client's own.
      google_ads_customer_id: client.google_ads_customer_id || null,
      meta_ads_account_id: client.meta_ads_account_id || null,
    },
    generated_at: new Date().toISOString(),
    focus_month: sections.spend?.focus_month || month || currentMonth(),
    sections,
    gaps,
  };

  // Hash the sections only. generated_at changes every call and would make
  // every pack unique, which is the opposite of what the hash is for.
  const hash = crypto.createHash('sha256')
    .update(JSON.stringify(sections))
    .digest('hex')
    .slice(0, 16);

  return { pack: { ...pack, facts_hash: hash }, available, gaps, hash };
}

/**
 * Whether this agent can run for this client, and what is missing if not.
 *
 * Called before a run is queued, so a blocked agent costs a disabled button
 * rather than a fabricated audit and the tokens that produced it.
 */
export function checkRequirements(agentConfig, available) {
  let required;
  try {
    required = JSON.parse(agentConfig.requires);
  } catch {
    // A malformed `requires` must not read as "needs nothing". Blocking is the
    // safe direction: the cost is a card that will not run until the row is
    // fixed, against an agent that runs on data it was never given.
    return { ok: false, missing: ['(unreadable requirements)'] };
  }
  const missing = required.filter(key => !available.has(key));
  return { ok: missing.length === 0, missing };
}

/**
 * Sections a card reads when the client has them, without being blocked when
 * it does not. `requires` decides whether a card may run at all; this decides
 * what else it is shown once it does.
 *
 * Trimmed to `requires` alone, the fleet ran blind: the monitor was handed
 * spend only and reported leads and pacing missing for a client that had both,
 * and seven cards that require nothing (tracking, setup, concepts, brand,
 * competitor, research, validate) got cost per outcome and nothing else
 * (DentAlchemy, 2026-11-07). Each list is what that card's skill is asked to
 * judge, not everything that exists.
 */
const PAID = ['spend', 'leads', 'pacing', 'revenue', 'landing', 'google_evidence'];
const OPTIONAL_SECTIONS = {
  monitor: PAID,
  google: PAID,
  meta: PAID,
  youtube: PAID,
  optimize: PAID,
  budget: ['spend', 'leads', 'pacing', 'revenue', 'google_evidence'],
  math: ['spend', 'leads', 'prices', 'revenue', 'pacing'],
  report: [...PAID, 'prices', 'content'],
  plan: [...PAID, 'prices', 'content', 'brand', 'competitors'],
  test: ['spend', 'leads', 'landing', 'content', 'google_evidence'],
  attribution: ['spend', 'leads', 'landing', 'google_evidence'],
  server_side_tracking: ['spend', 'leads', 'landing', 'google_evidence'],
  landing: ['spend', 'leads', 'brand'],
  creative: ['spend', 'leads', 'content', 'brand'],
  create: ['spend', 'leads', 'prices', 'content', 'brand', 'competitors'],
  dna: ['landing', 'content', 'brand', 'competitors'],
  competitor: ['spend', 'landing', 'brand', 'competitors'],
  setup: ['spend', 'leads', 'prices', 'landing', 'brand', 'competitors'],
  research: ['brand', 'competitors'],
};

/** Cards that read the whole pack by definition. 'full' is the name the audit
 *  card had before migration 076; validate checks the pack itself. */
const WHOLE_PACK = new Set(['audit', 'full', 'validate']);

/** The fact pack trimmed to what one agent needs, for the claim response.
 *  Sending the whole pack to every agent would put a creative section in a
 *  pacing prompt — tokens spent on context that cannot change the answer. */
export function packForAgent(pack, agentConfig) {
  let required;
  try { required = JSON.parse(agentConfig.requires); } catch { required = []; }

  // Whole-pack cards read everything; every other card gets its own sections
  // plus the two joins that are meaningless to compute twice.
  const keys = WHOLE_PACK.has(agentConfig.agent_type)
    ? Object.keys(pack.sections)
    : [...new Set([
        ...required.map(k => k.replace(/^spend_.*/, 'spend')),
        ...(pack.sections.cost_per_outcome ? ['cost_per_outcome'] : []),
        ...(required.includes('spend_current_month') && pack.sections.pacing ? ['pacing'] : []),
        ...(required.includes('prices') && pack.sections.revenue ? ['revenue'] : []),
        // Absent sections are dropped by the loop below, so an optional one
        // the client lacks is simply not sent.
        ...(OPTIONAL_SECTIONS[agentConfig.agent_type] || []),
      ])];

  const sections = {};
  for (const k of keys) if (pack.sections[k]) sections[k] = pack.sections[k];

  // Sections this client HAS but this card was not sent. Listed so a card does
  // not report them as missing data: `gaps` is what the client lacks, this is
  // what was left out for focus. The validate card failed the pack for
  // conflating the two.
  const withheld = Object.keys(pack.sections).filter(k => !(k in sections));

  return {
    ...pack,
    sections,
    sections_included: Object.keys(sections),
    sections_withheld: withheld,
    ...(withheld.length ? {
      sections_note: 'sections_withheld exist for this client but were not sent to this card. They are not missing data: do not list them as gaps or ask for them. Only `gaps` names data this client does not have.',
    } : {}),
  };
}
