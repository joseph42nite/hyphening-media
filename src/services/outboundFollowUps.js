/**
 * Calling the best outbound leads: a follow-up for the person, and their phone
 * number from Apollo (8 credits for a mobile, on top of 1 for the match).
 *
 *   Approve with "follow up" ticked, or "Get phone" on a reply → startFollowUp
 *     Hyphening's own leads → a row in Leads, linked by outbound_lead_id
 *     any other client's    → its "To call" list in the Outbound tab
 *   → a number is looked up on the Mac (card outbound_phones) and filled in
 *
 * A number is only ever bought because someone clicked for that lead.
 */

import db from '../../database.js';
import { decideLead, getLead, getOutboundSettings, sendBlock, usesApollo } from './coldOutbound.js';

export const PHONES_PER_RUN = 5;
const FOLLOW_UP_DAYS = 3;
const WAITING = ['queued', 'looking'];
const istDate = (days = 0) => new Date(Date.now() + (330 * 60 + days * 86400) * 1000).toISOString().slice(0, 10);
const cut = (v, n) => (v == null ? null : String(v).trim().slice(0, n) || null);
const isAgency = (clientId) => db.prepare('SELECT name FROM crm_clients WHERE id = ?').get(clientId)?.name === 'Hyphening Media';

/** Whether following this lead up would buy a number. */
const needsPhone = (lead, settings) => !lead.phone && !WAITING.includes(lead.phone_status) && usesApollo(settings);

/** Phone lookups already asked for among the leads of one run (or, for imported leads, in the last day). */
function lookupsUsed(clientId, runId) {
  return runId
    ? db.prepare('SELECT COUNT(*) n FROM outbound_leads WHERE client_id = ? AND run_id = ? AND phone_requested_at IS NOT NULL').get(clientId, runId).n
    : db.prepare("SELECT COUNT(*) n FROM outbound_leads WHERE client_id = ? AND run_id IS NULL AND phone_requested_at > datetime('now', '-1 day')").get(clientId).n;
}

function queuePhone(clientId, leadId, by) {
  db.prepare("UPDATE outbound_leads SET phone_status = 'queued', phone_note = NULL, phone_requested_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(leadId);
  queueWaitingPhones(clientId, by);
}

/**
 * Make a run for the leads waiting for a number. A queued run takes them all, so
 * several approvals make one run. A client has one live run at a time and a running
 * one has already taken its leads, so growth.js calls this again when a run ends.
 */
export function queueWaitingPhones(clientId, by = 'follow-up') {
  const waiting = db.prepare("SELECT 1 FROM outbound_leads WHERE client_id = ? AND phone_status = 'queued'").get(clientId);
  const live = db.prepare("SELECT 1 FROM growth_runs WHERE client_id = ? AND card_key = 'outbound_phones' AND status IN ('queued', 'running')").get(clientId);
  if (waiting && !live) db.prepare("INSERT INTO growth_runs (client_id, card_key, monitor, requested_by) VALUES (?, 'outbound_phones', 'outbound', ?)").run(clientId, String(by).slice(0, 80));
}

function addToLeads(lead, date) {
  if (db.prepare('SELECT 1 FROM leads WHERE outbound_lead_id = ?').get(lead.id)) return;
  const notes = [lead.contact_title, lead.why_prospect && `Why them: ${lead.why_prospect}`, lead.signal && `Why now: ${lead.signal}`,
    lead.reply_note && `Their reply: ${lead.reply_note}`, 'Found by Outbound, which is also emailing them.'].filter(Boolean).join('\n');
  db.prepare(`INSERT INTO leads (client_name, company_name, location, phone, email, website, notes, follow_up_date, status, industry, source, outbound_lead_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'New', ?, 'outbound', ?)`)
    .run(lead.contact_name || lead.company, lead.company, [lead.city, lead.country].filter(Boolean).join(', ') || null, lead.phone, lead.contact_email,
      lead.domain ? `https://${lead.domain}` : null, notes, date, lead.industry, lead.id);
}

/** Add the follow-up, and queue the phone lookup when there is no number yet. */
export function startFollowUp(clientId, leadId, by = 'staff', { days = 0 } = {}) {
  const lead = getLead(clientId, leadId);
  if (!lead) return { status: 404, error: 'Lead not found' };
  if (['to_approve', 'rejected', 'lost', 'bounced', 'unsubscribed'].includes(lead.status)) return { status: 409, error: `This lead is ${lead.status.replace(/_/g, ' ')}` };
  const block = sendBlock(clientId, lead.contact_email, lead.domain);
  if (block) return { status: 409, error: `Not followed up: ${block.stop || block.hold}` };
  const phone = needsPhone(lead, getOutboundSettings(clientId));
  db.transaction(() => {
    if (!lead.follow_up_status || lead.follow_up_status === 'done') {
      const date = istDate(days);
      const agency = isAgency(clientId);
      if (agency) addToLeads(lead, date);
      db.prepare("UPDATE outbound_leads SET follow_up_status = ?, follow_up_date = ?, updated_at = datetime('now') WHERE id = ?").run(agency ? 'in_leads' : 'open', date, lead.id);
    }
    if (phone) queuePhone(clientId, lead.id, by);
  })();
  return { status: 200, lead: getLead(clientId, lead.id), phone_queued: phone };
}

/** Approve, and with followUp also start the follow-up. Refused before approving when the run's phone limit is used up. */
export function approveLead(clientId, leadId, by, { followUp = false } = {}) {
  const lead = followUp ? getLead(clientId, leadId) : null;
  if (lead && needsPhone(lead, getOutboundSettings(clientId)) && lookupsUsed(clientId, lead.run_id) >= PHONES_PER_RUN) {
    return { status: 409, error: `${PHONES_PER_RUN} phone lookups are already used for this batch of leads. Untick the follow-up to approve without one.` };
  }
  const r = decideLead(clientId, leadId, 'approve', by);
  if (r.status !== 200 || !followUp) return r;
  const f = startFollowUp(clientId, leadId, by, { days: FOLLOW_UP_DAYS });
  return f.status === 200 ? f : { ...r, warning: f.error };
}

/** Tick a call off the "To call" list. */
export function finishFollowUp(clientId, leadId) {
  const r = db.prepare("UPDATE outbound_leads SET follow_up_status = 'done', updated_at = datetime('now') WHERE client_id = ? AND id = ? AND follow_up_status = 'open'").run(clientId, leadId);
  return r.changes ? { status: 200, lead: getLead(clientId, leadId) } : { status: 409, error: 'This lead is not on the To call list' };
}

// ------------------------------------------------------------ worker

/** The leads one phone run looks up. They are 'looking' from here on. */
export function phoneJob(clientId) {
  const leads = db.prepare("SELECT id AS lead_id, apollo_id, contact_name, contact_email, company, phone_request_id AS request_id FROM outbound_leads WHERE client_id = ? AND phone_status IN ('queued', 'looking') ORDER BY id LIMIT 25").all(clientId);
  const mark = db.prepare("UPDATE outbound_leads SET phone_status = 'looking' WHERE id = ?");
  for (const l of leads) mark.run(l.lead_id);
  return leads;
}

/** { run_id, lead_id, status: looking | found | none | failed, phone, request_id, note } for one lead, as soon as it is known. */
export function saveOutboundPhone({ run_id, lead_id, status, phone, request_id, note } = {}) {
  const run = db.prepare("SELECT client_id FROM growth_runs WHERE id = ? AND card_key = 'outbound_phones'").get(run_id);
  const lead = run && getLead(run.client_id, lead_id);
  if (!lead) return { success: false, summary: `Phone lookup for lead #${lead_id} not found` };
  if (!['looking', 'found', 'none', 'failed'].includes(status)) return { success: false, summary: 'Unknown phone status' };
  const number = status === 'found' ? cut(phone, 40) : null;
  if (status === 'found' && !number) return { success: false, summary: 'No number given' };
  db.transaction(() => {
    db.prepare(`UPDATE outbound_leads SET phone_status = ?, phone = COALESCE(phone, ?), phone_note = ?, phone_request_id = COALESCE(?, phone_request_id), updated_at = datetime('now') WHERE id = ?`)
      .run(status, number, cut(note, 300), cut(request_id, 40), lead.id);
    if (number) db.prepare("UPDATE leads SET phone = ?, updated_at = datetime('now') WHERE outbound_lead_id = ? AND COALESCE(TRIM(phone), '') = ''").run(number, lead.id);
    if (note) db.prepare("UPDATE leads SET notes = notes || char(10) || ? WHERE outbound_lead_id = ?").run(cut(note, 300), lead.id);
  })();
  return { success: true, summary: `Lead #${lead.id}: ${status}` };
}

/** A phone run ended: anything still being looked up can be tried again. */
export function releasePhones(clientId, reason) {
  db.prepare("UPDATE outbound_leads SET phone_status = 'failed', phone_note = ? WHERE client_id = ? AND phone_status = 'looking'").run(cut(reason, 300), clientId);
}
