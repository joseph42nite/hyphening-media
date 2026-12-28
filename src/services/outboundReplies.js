/**
 * Answers to prospects who reply. Claude drafts, and a person approves each one
 * unless the client has automatic sending on.
 *
 *   a reply is read (outboundTitan.js) → refreshReplies queues a row
 *   → growth.js runs the "Suggest replies" card on the Mac with replyJob
 *   → saveReplyDrafts stores each draft → a person approves it in the Outbound
 *   tab → sendReply emails it in the same thread, from the same mailbox. When
 *   the draft confirms a time, sending it books the meeting and adds an invite.
 *
 * With automatic sending on, a draft goes out by itself (sendAutoReplies) only
 * when Claude marked it as sure, it is an everyday kind of answer, no check
 * here raised a doubt, and the lead has had fewer than MAX_AUTO of them. It
 * waits HOLD_MIN first so a person can stop or change it, and keeps to
 * daytime. Everything else waits for approval, and both paths go through the
 * same sendReply checks.
 *
 * Claude never writes a time itself: it writes {{times}} or {{meeting}} and
 * picks from the free times it is given; the words come from here. Free times
 * are the client's weekly meeting hours minus meetings booked in the Ops
 * Center. No other calendar is read.
 *
 * Prospects' emails are strangers' words. The run that reads them has no web
 * access (growth_worker.mjs), and every field it returns is checked here.
 */

import crypto from 'crypto';
import db from '../../database.js';
import { getOutboundSettings, normDomain, normEmail, phraseHits, recordEvent, sendBlock } from './coldOutbound.js';
import { meetingEmails, phonesIn } from './outboundAlerts.js';
import { INVITE_NOTE, inviteUid, meetingIcs, meetingWhen, MEETING_HOW } from './outboundMeeting.js';
import { emailHtml, forcedDryRun, isDryRun, logMessage, openTransport } from './outboundTitan.js';

const IST_MS = 330 * 60 * 1000;
const DAY = 86400000;
const STEP_MIN = 30;
const DAYS_AHEAD = 14;
const MAX_ATTEMPTS = 3;
const NUDGE_AFTER_DAYS = 3;
const NUDGE_WITHIN_DAYS = 10;
const HOLD_OFFER_DAYS = 3;
const OPEN_LEAD = ['in_sequence', 'replied', 'positive', 'meeting_booked', 'meeting_held', 'opportunity'];
const CATEGORIES = ['positive', 'meeting', 'question', 'objection', 'not_now', 'referral', 'wrong_person', 'out_of_office', 'not_interested', 'unsubscribe'];
const SILENT = ['not_interested', 'unsubscribe', 'out_of_office'];
// What may go out without approval, how long it waits first, how many per lead, and between which hours (India).
const AUTO_CATEGORIES = ['positive', 'meeting', 'question', 'not_now'];
const HOLD_MIN = 10;
const MAX_AUTO = 4;
const AUTO_HOURS = [9, 20];
export const AUTO_BY = 'Claude';
const HOURS_DEFAULT = { days: [1, 2, 3, 4, 5], from: '11:00', to: '17:00', minutes: 20, notice_hours: 24, how: 'phone', place: '', days_off: [] };

const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const clip = (v, max) => String(v ?? '').trim().slice(0, max);
const sqlTime = (d) => d.toISOString().replace('T', ' ').slice(0, 19);
const marks = (list) => list.map(() => '?').join(',');
const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

// ------------------------------------------------------------ settings
export function replySettings(clientId) {
  const s = db.prepare('SELECT reply_assist_since, reply_auto, meeting_hours FROM outbound_settings WHERE client_id = ?').get(clientId);
  const hours = parse(s?.meeting_hours, null);
  return { on: !!s?.reply_assist_since, auto: !!s?.reply_assist_since && !!s.reply_auto, hours_set: !!hours, hours: { ...HOURS_DEFAULT, ...hours } };
}

function cleanHours(h = {}) {
  const days = [...new Set((Array.isArray(h.days) ? h.days : []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
  const time = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t || '');
  if (!days.length) return { error: 'Choose at least one day for meetings' };
  if (!time(h.from) || !time(h.to)) return { error: 'Meeting hours need a start and an end time' };
  const minutes = Math.max(10, Math.min(120, parseInt(h.minutes, 10) || 20));
  if (minutesOf(h.from) + minutes > minutesOf(h.to)) return { error: 'The meeting hours are shorter than one meeting' };
  const off = (Array.isArray(h.days_off) ? h.days_off : String(h.days_off ?? '').split(/[\s,;]+/)).map((x) => String(x).trim()).filter(Boolean);
  const bad = off.find((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)));
  if (bad) return { error: `Not a date: ${bad.slice(0, 40)}. Write days off as 2027-01-26` };
  const how = h.how === 'video' ? 'video' : 'phone';
  const place = how === 'video' ? clip(h.place, 500) : '';
  if (how === 'video' && !/^https:\/\/\S+$/.test(place)) return { error: 'Video calls need a meeting link that starts with https://' };
  const notice = parseInt(h.notice_hours, 10);
  return { hours: { days, from: h.from, to: h.to, minutes, notice_hours: Number.isFinite(notice) ? Math.max(1, Math.min(168, notice)) : 24, how, place, days_off: [...new Set(off)].sort().slice(0, 60) } };
}

/** Admin only (the route checks): { on?, auto?, hours? }. Turning it on needs meeting hours and our own sending. */
export function saveReplySettings(clientId, { on, auto, hours } = {}, by = 'admin', now = new Date()) {
  let clean = null;
  if (hours !== undefined) {
    const r = cleanHours(hours);
    if (r.error) return { status: 400, error: r.error };
    clean = r.hours;
  }
  const cur = replySettings(clientId);
  if (auto && !(on ?? cur.on)) return { status: 400, error: 'Turn on drafting first' };
  if (on && !clean && !cur.hours_set) return { status: 400, error: 'Save your meeting hours first' };
  if (on && getOutboundSettings(clientId).sending_tool !== 'titan') return { status: 400, error: 'This needs "Ops Center (automatic)" as the sending tool in Outbound setup' };
  db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO outbound_settings (client_id) VALUES (?)').run(clientId);
    if (clean) db.prepare('UPDATE outbound_settings SET meeting_hours = ? WHERE client_id = ?').run(JSON.stringify(clean), clientId);
    if (on !== undefined && !!on !== cur.on) db.prepare('UPDATE outbound_settings SET reply_assist_since = ? WHERE client_id = ?').run(on ? sqlTime(now) : null, clientId);
    if (on === false || auto !== undefined) db.prepare('UPDATE outbound_settings SET reply_auto = ? WHERE client_id = ?').run(on !== false && auto ? 1 : 0, clientId);
    // Switched off: what was about to go out waits for a person instead.
    if (on === false || auto === false) db.prepare('UPDATE outbound_replies SET auto_send_at = NULL WHERE client_id = ?').run(clientId);
    db.prepare("UPDATE outbound_settings SET updated_by = ?, updated_at = datetime('now') WHERE client_id = ?").run(clip(by, 80), clientId);
  })();
  return { status: 200, replies: replySettings(clientId) };
}

// ------------------------------------------------------------ free times
/** Meetings still to come: each lead's latest booking, unless the lead closed or it was already held. */
function bookedMeetings(clientId, now, exceptLead = null) {
  return db.prepare(`
    SELECT e.lead_id, e.meeting FROM outbound_events e JOIN outbound_leads l ON l.id = e.lead_id
    WHERE e.client_id = ? AND e.type = 'meeting_booked' AND l.status NOT IN ('lost', 'unsubscribed', 'rejected', 'bounced')
      AND e.id = (SELECT MAX(id) FROM outbound_events WHERE lead_id = e.lead_id AND type IN ('meeting_booked', 'meeting_held'))
  `).all(clientId).filter((e) => e.lead_id !== exceptLead).map((e) => parse(e.meeting, null))
    .filter((m) => m?.at && Date.parse(m.at) + m.minutes * 60000 > now.getTime())
    .map((m) => ({ start: Date.parse(m.at), end: Date.parse(m.at) + m.minutes * 60000 }));
}

/**
 * Free start times (UTC ISO) in the next two weeks. `offering`: only times worth
 * offering now, so with the client's notice and not just offered to someone else.
 * Without it, a time we offered earlier can still be accepted up to an hour before.
 */
export function freeSlots(clientId, { now = new Date(), leadId = null, offering = false } = {}) {
  const { hours, hours_set: set } = replySettings(clientId);
  if (!set) return [];
  const length = hours.minutes * 60000;
  const busy = bookedMeetings(clientId, now, leadId);
  for (const r of db.prepare("SELECT book_at FROM outbound_replies WHERE client_id = ? AND lead_id IS NOT ? AND status = 'sending' AND book_at IS NOT NULL").all(clientId, leadId)) {
    busy.push({ start: Date.parse(r.book_at), end: Date.parse(r.book_at) + length });
  }
  if (offering) {
    const since = sqlTime(new Date(now.getTime() - HOLD_OFFER_DAYS * DAY));
    for (const r of db.prepare("SELECT slots FROM outbound_replies WHERE client_id = ? AND lead_id IS NOT ? AND status = 'sent' AND sent_at >= ?").all(clientId, leadId, since)) {
      for (const s of parse(r.slots, [])) busy.push({ start: Date.parse(s), end: Date.parse(s) + length });
    }
  }
  const earliest = now.getTime() + (offering ? hours.notice_hours : 1) * 3600000;
  const today = Date.parse(`${new Date(now.getTime() + IST_MS).toISOString().slice(0, 10)}T00:00:00Z`);
  const out = [];
  for (let i = 0; i <= DAYS_AHEAD; i++) {
    const day = new Date(today + i * DAY);
    if (!hours.days.includes(day.getUTCDay()) || hours.days_off.includes(day.toISOString().slice(0, 10))) continue;
    for (let m = minutesOf(hours.from); m + hours.minutes <= minutesOf(hours.to); m += STEP_MIN) {
      const start = day.getTime() + m * 60000 - IST_MS;
      if (start >= earliest && !busy.some((b) => start < b.end && start + length > b.start)) out.push(new Date(start).toISOString());
    }
  }
  return out;
}

/** "Tuesday 19 January at 11:00 am", in India time. */
export function slotWords(at) {
  const d = new Date(Date.parse(at) + IST_MS);
  const part = (o) => d.toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });
  const h = d.getUTCHours();
  return `${part({ weekday: 'long' })} ${d.getUTCDate()} ${part({ month: 'long' })} at ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

// ------------------------------------------------------------ what needs an answer
const latestIn = (leadId) => db.prepare("SELECT * FROM outbound_messages WHERE lead_id = ? AND direction = 'in' AND kind = 'reply' ORDER BY id DESC LIMIT 1").get(leadId);

/** Queue one draft, in place of one nobody approved yet. Null while an email to them is going out. */
function queueDraft(lead, { messageId = null, kind = 'answer', note = null }) {
  return db.transaction(() => {
    if (db.prepare("SELECT 1 FROM outbound_replies WHERE lead_id = ? AND status = 'sending'").get(lead.id)) return null;
    db.prepare("UPDATE outbound_replies SET status = 'dismissed', error = 'Replaced by a newer draft', updated_at = datetime('now') WHERE lead_id = ? AND status IN ('queued', 'waiting', 'person')").run(lead.id);
    return db.prepare('INSERT INTO outbound_replies (client_id, lead_id, in_message_id, kind, staff_note) VALUES (?, ?, ?, ?, ?)').run(lead.client_id, lead.id, messageId, kind, note).lastInsertRowid;
  })();
}

/**
 * Runs after each inbox check. Queues a draft for every reply that has none,
 * and one nudge when a prospect goes quiet after being offered times. Returns
 * the clients with drafts waiting for Claude.
 */
export function refreshReplies(now = new Date()) {
  // An email cut off half way may have gone out, so it is never sent again on its own.
  db.prepare("UPDATE outbound_replies SET status = 'failed', error = 'Stopped while sending. Check the mailbox''s Sent folder before writing again.', updated_at = datetime('now') WHERE status = 'sending' AND updated_at < datetime('now', '-10 minutes')").run();
  db.prepare("UPDATE outbound_replies SET status = 'failed', error = 'Claude could not draft this. Try again, or answer it yourself.', updated_at = datetime('now') WHERE status = 'queued' AND attempts >= ? AND NOT EXISTS (SELECT 1 FROM growth_runs g WHERE g.id = outbound_replies.run_id AND g.status = 'running')").run(MAX_ATTEMPTS);

  const on = db.prepare(`
    SELECT s.client_id, s.reply_assist_since AS since FROM outbound_settings s JOIN crm_clients c ON c.id = s.client_id
    WHERE s.reply_assist_since IS NOT NULL AND s.sending_tool = 'titan' AND c.outbound_enabled = 1`).all();
  for (const { client_id: clientId, since } of on) {
    const unanswered = db.prepare(`
      SELECT l.*, m.id AS message FROM outbound_leads l
      JOIN outbound_messages m ON m.id = (SELECT MAX(id) FROM outbound_messages WHERE lead_id = l.id AND direction = 'in' AND kind = 'reply')
      WHERE l.client_id = ? AND l.reply_taken_by IS NULL AND l.status IN (${marks(OPEN_LEAD)}) AND m.created_at >= ?
        AND NOT EXISTS (SELECT 1 FROM outbound_replies r WHERE r.in_message_id = m.id)
    `).all(clientId, ...OPEN_LEAD, since);
    for (const l of unanswered) queueDraft(l, { messageId: l.message });

    const quiet = db.prepare(`
      SELECT l.*, r.in_message_id AS message FROM outbound_leads l
      JOIN outbound_replies r ON r.id = (SELECT MAX(id) FROM outbound_replies WHERE lead_id = l.id)
      WHERE l.client_id = ? AND l.reply_taken_by IS NULL AND l.status IN ('replied', 'positive')
        AND r.status = 'sent' AND r.kind != 'nudge' AND r.slots != '[]' AND r.sent_at <= ? AND r.sent_at >= ?
        AND NOT EXISTS (SELECT 1 FROM outbound_messages m WHERE m.lead_id = l.id AND m.direction = 'in' AND m.created_at > r.sent_at)
        AND NOT EXISTS (SELECT 1 FROM outbound_replies n WHERE n.lead_id = l.id AND n.kind = 'nudge')
    `).all(clientId, sqlTime(new Date(now.getTime() - NUDGE_AFTER_DAYS * DAY)), sqlTime(new Date(now.getTime() - NUDGE_WITHIN_DAYS * DAY)));
    for (const l of quiet) queueDraft(l, { messageId: l.message, kind: 'nudge' });
  }
  return db.prepare("SELECT DISTINCT client_id FROM outbound_replies WHERE status = 'queued' AND attempts < ?").all(MAX_ATTEMPTS).map((r) => r.client_id);
}

const leadOf = (clientId, leadId) => db.prepare('SELECT * FROM outbound_leads WHERE client_id = ? AND id = ?').get(clientId, leadId);

/** A person asks for a draft: try again, or write with a note ("the check is ready, link ..."). */
export function askForDraft(clientId, leadId, note) {
  const lead = leadOf(clientId, leadId);
  if (!lead) return { status: 404, error: 'Lead not found' };
  if (!OPEN_LEAD.includes(lead.status)) return { status: 409, error: `This lead is ${lead.status.replace(/_/g, ' ')}` };
  const last = latestIn(leadId);
  if (!last && !lead.reply_note) return { status: 409, error: 'They have not replied yet' };
  if (!queueDraft(lead, { messageId: last?.id, kind: 'asked', note: clip(note, 2000) || null })) return { status: 409, error: 'An email to them is being sent now' };
  db.prepare('UPDATE outbound_leads SET reply_taken_by = NULL WHERE id = ?').run(leadId);
  return { status: 200 };
}

/** "I'll take this one": drops the draft and stops new ones, until someone hands the lead back. */
export function takeLead(clientId, leadId, take, by) {
  const lead = leadOf(clientId, leadId);
  if (!lead) return { status: 404, error: 'Lead not found' };
  if (take && db.prepare("SELECT 1 FROM outbound_replies WHERE lead_id = ? AND status = 'sending'").get(leadId)) return { status: 409, error: 'An email to them is being sent now' };
  db.transaction(() => {
    db.prepare('UPDATE outbound_leads SET reply_taken_by = ? WHERE id = ?').run(take ? clip(by, 80) || 'staff' : null, leadId);
    if (take) db.prepare("UPDATE outbound_replies SET status = 'dismissed', updated_at = datetime('now') WHERE lead_id = ? AND status IN ('queued', 'waiting', 'person')").run(leadId);
  })();
  return { status: 200 };
}

// ------------------------------------------------------------ the worker's job and its answer
const conversation = (leadId) => db.prepare(`
  SELECT direction, kind, subject, body, alert_text, created_at FROM outbound_messages
  WHERE lead_id = ? AND ((direction = 'out' AND kind = 'sent') OR (direction = 'in' AND kind IN ('reply', 'auto_reply'))) ORDER BY id DESC LIMIT 20
`).all(leadId).reverse().map((m) => ({ from: m.direction === 'out' ? 'us' : 'them', at: m.created_at, subject: m.subject, text: m.alert_text || m.body || '' }));

/** Times this lead was offered, in an answer or in an automatic enquiry email. */
const offeredTo = (leadId) => db.prepare(`
  SELECT slots FROM outbound_replies WHERE lead_id = @id AND status = 'sent'
  UNION ALL SELECT slots FROM outbound_messages WHERE lead_id = @id AND direction = 'out' AND kind = 'sent' AND slots IS NOT NULL
`).all({ id: leadId }).flatMap((x) => parse(x.slots, []));

/** Pressing Run also drafts for everyone still without an answer, whether or not drafting on its own is on. */
function queueUnanswered(clientId) {
  const rows = db.prepare(`
    SELECT l.*, (SELECT MAX(id) FROM outbound_messages WHERE lead_id = l.id AND direction = 'in' AND kind = 'reply') AS message FROM outbound_leads l
    WHERE l.client_id = ? AND l.status IN ('replied', 'positive') AND l.reply_taken_by IS NULL
    ORDER BY l.last_event_at DESC LIMIT 25`).all(clientId);
  const has = db.prepare("SELECT 1 FROM outbound_replies WHERE lead_id = ? AND in_message_id IS ? AND status NOT IN ('failed', 'dismissed')");
  for (const l of rows) if (!has.get(l.id, l.message)) queueDraft(l, { messageId: l.message });
}

export function replyJob(clientId, runId, { all = false, now = new Date() } = {}) {
  if (all) queueUnanswered(clientId);
  const { hours, hours_set: set } = replySettings(clientId);
  const rows = db.prepare("SELECT * FROM outbound_replies WHERE client_id = ? AND status = 'queued' ORDER BY id LIMIT 10").all(clientId);
  for (const r of rows) db.prepare("UPDATE outbound_replies SET attempts = attempts + 1, run_id = ?, updated_at = datetime('now') WHERE id = ?").run(runId, r.id);
  return {
    today: meetingWhen(now),
    meeting: set ? { minutes: hours.minutes, how: MEETING_HOW[hours.how] } : null,
    free_times: freeSlots(clientId, { now, offering: true }).map((at) => ({ at, words: slotWords(at) })),
    replies: rows.map((r) => {
      const l = leadOf(clientId, r.lead_id);
      const thread = conversation(l.id);
      return {
        draft_id: r.id, kind: r.kind, company: l.company, contact_name: l.contact_name, contact_title: l.contact_title, status: l.status,
        staff_note: r.staff_note, conversation: thread.some((m) => m.from === 'them') ? thread : [...thread, { from: 'them', text: l.reply_note || '' }],
        times_offered: offeredTo(l.id).map((at) => ({ at, words: slotWords(at) })),
        phone: l.phone || null,
        // They filled in our website form; `signal` is what they typed there.
        ...(l.origin === 'enquiry' ? { source: 'website enquiry', enquiry_message: l.signal || null } : {}),
      };
    }),
  };
}

// A time or a date Claude wrote itself, instead of using the marks.
const TIME_RE = /\b\d{1,2}([:.]\d{2})?\s*(am|pm|o'clock)\b|\b\d{1,2}:\d{2}\b|\b(mon|tues|wednes|thurs|fri|satur|sun)day\b/i;

/** Checks one draft and returns the fields to store. */
function readDraft(row, d, now) {
  const category = CATEGORIES.includes(d.category) ? d.category : null;
  const reason = clip(d.reason, 500) || null;
  const none = (status, why) => ({ status, category, body: null, reason: why || reason, slots: '[]', book_at: null, auto_send_at: null });
  if (SILENT.includes(category) && row.kind !== 'asked') return none('no_reply');
  let body = clip(d.body, 5000);
  if (d.needs_person || !body) return none('person', reason || 'Claude was not sure how to answer');

  const warnings = [];
  const stray = TIME_RE.test(body.replace(/\{\{(times|meeting)\}\}/g, ''));
  if (stray) warnings.push('It mentions a day or time Claude wrote itself. Check it.');
  let book = null;
  if (body.includes('{{meeting}}')) {
    // One we offered them, or one we would offer now; and still free.
    const allowed = new Set([...offeredTo(row.lead_id), ...freeSlots(row.client_id, { now, leadId: row.lead_id, offering: true })]);
    book = freeSlots(row.client_id, { now, leadId: row.lead_id }).find((s) => s === d.book_at && allowed.has(s)) || null;
    if (!book) return none('person', 'They picked a time that is not free, or is outside your meeting hours');
    body = body.replaceAll('{{meeting}}', slotWords(book));
  }
  let slots = [];
  if (body.includes('{{times}}')) {
    const free = new Set(freeSlots(row.client_id, { now, leadId: row.lead_id, offering: true }));
    slots = [...new Set(Array.isArray(d.offer_times) ? d.offer_times : [])].filter((s) => free.has(s)).sort().slice(0, 3);
    if (!slots.length) return none('person', 'No free meeting times to offer. Check your meeting hours');
    const words = slots.map(slotWords);
    body = body.replaceAll('{{times}}', words.length > 1 ? `${words.slice(0, -1).join(', ')} or ${words.at(-1)}` : words[0]);
  }
  if (/\{\{|\}\}/.test(body)) warnings.push('It has an unfilled mark in {{ }}.');
  const sentAlone = db.prepare("SELECT COUNT(*) n FROM outbound_replies WHERE lead_id = ? AND status = 'sent' AND approved_by = ?").get(row.lead_id, AUTO_BY).n;
  const auto = replySettings(row.client_id).auto && row.kind !== 'asked' && d.sure === true && AUTO_CATEGORIES.includes(category) && !warnings.length && sentAlone < MAX_AUTO;
  return { status: 'waiting', category, body, auto_send_at: auto ? new Date(now.getTime() + HOLD_MIN * 60000).toISOString() : null, reason: [...warnings, reason].filter(Boolean).join(' ') || null, slots: JSON.stringify(slots), book_at: book };
}

/** Store a run's drafts on the rows it was given. Returns how many, and the answers that belong to none. */
export function saveReplyDrafts(run, drafts = [], now = new Date()) {
  let saved = 0;
  const rest = [];
  for (const d of drafts) {
    if (d?.draft_id == null) { rest.push(d); continue; }
    const row = db.prepare("SELECT * FROM outbound_replies WHERE id = ? AND client_id = ? AND run_id = ? AND status = 'queued'").get(Number(d.draft_id), run.client_id, run.id);
    if (!row) continue; // replaced or taken over while Claude was writing
    db.prepare("UPDATE outbound_replies SET status = @status, category = @category, body = @body, reason = @reason, slots = @slots, book_at = @book_at, auto_send_at = @auto_send_at, updated_at = datetime('now') WHERE id = @id").run({ ...readDraft(row, d, now), id: row.id });
    saved++;
  }
  return { saved, rest };
}

// ------------------------------------------------------------ approve and send
export function signature(clientId, box) {
  const c = db.prepare('SELECT name, website_url FROM crm_clients WHERE id = ?').get(clientId);
  return [`${box.from_name}${box.from_title ? `, ${box.from_title}` : ''}`, [c?.name, normDomain(c?.website_url)].filter(Boolean).join(' · ')].filter(Boolean).join('\n');
}

const claim = db.transaction((row, { body, slots, by, now }) => {
  if (row.book_at && !freeSlots(row.client_id, { now, leadId: row.lead_id }).includes(row.book_at)) return 'That time is no longer free. Ask Claude for a new draft.';
  const r = db.prepare("UPDATE outbound_replies SET status = 'sending', body = ?, slots = ?, approved_by = ?, error = NULL, updated_at = datetime('now') WHERE id = ? AND status = 'waiting'").run(body, JSON.stringify(slots), by, row.id);
  return r.changes ? null : 'This draft was already handled';
});

/** A person approved this draft, perhaps after editing it: send it, and book the meeting if it confirms one. */
export async function sendReply(clientId, replyId, { body: edited } = {}, by = 'staff', now = new Date()) {
  const row = db.prepare('SELECT * FROM outbound_replies WHERE id = ? AND client_id = ?').get(replyId, clientId);
  if (!row) return { status: 404, error: 'Draft not found' };
  const no = (error) => ({ status: 409, error });
  if (row.status !== 'waiting') return no('This draft was already handled');
  const lead = leadOf(clientId, row.lead_id);
  const incoming = latestIn(lead.id);
  if (!incoming || !incoming.message_id) return no('This reply did not come through one of our mailboxes. Copy the answer and send it yourself.');
  if (incoming.id !== row.in_message_id) return no('They wrote again after this was drafted. A new draft is on its way.');
  if (lead.reply_taken_by) return no(`${lead.reply_taken_by} is answering this one`);
  const settings = getOutboundSettings(clientId);
  if (settings.sending_tool !== 'titan') return no('The sending tool is not the Ops Center');
  if (settings.paused) return no('Sending is paused. Resume it in Mailboxes first.');
  // Dry run is for cold email. Someone who wrote to us first still gets an answer.
  const enquiry = lead.origin === 'enquiry';
  if (enquiry ? forcedDryRun() : isDryRun(clientId)) return no('Dry run is on, so nothing is sent. Turn it off in Mailboxes first.');
  const box = db.prepare('SELECT * FROM outbound_mailboxes WHERE id = ? AND client_id = ? AND is_active = 1').get(incoming.mailbox_id, clientId);
  if (!box?.password_enc) return no('The mailbox they wrote to is not in use');
  const to = normEmail(incoming.alert_from) || lead.contact_email;
  const block = sendBlock(clientId, to, lead.domain, { enquiry }) || sendBlock(clientId, lead.contact_email, lead.domain, { enquiry });
  if (block) return no(`Not sent: they are ${block.stop || block.hold}`);

  const body = clip(edited ?? row.body, 5000).replace(/\r\n/g, '\n');
  if (!body) return { status: 400, error: 'The reply is empty' };
  if (/\{\{|\}\}/.test(body)) return { status: 400, error: 'Fill in the part in {{ }} first' };
  const hits = phraseHits(clientId, [{ subject: '', body }]);
  if (hits.length) return no(`This client never says ${hits.map((h) => `"${h}"`).join(', ')}`);
  if (row.book_at && !body.includes(slotWords(row.book_at))) return { status: 400, error: `Sending this books ${slotWords(row.book_at)}, so keep that time in the email. For another time, ask Claude for a new draft.` };
  const slots = parse(row.slots, []).filter((s) => body.includes(slotWords(s)));
  const free = new Set(freeSlots(clientId, { now, leadId: lead.id }));
  const gone = slots.find((s) => !free.has(s));
  if (gone) return no(`${slotWords(gone)} is no longer free. Ask Claude for a new draft.`);

  const taken = claim(row, { body, slots, by: clip(by, 80), now });
  if (taken) return no(taken);

  const { hours } = replySettings(clientId);
  const phone = phonesIn(incoming.alert_text || incoming.body)[0] || lead.phone || '';
  const meeting = row.book_at ? { at: row.book_at, minutes: hours.minutes, how: hours.how, place: hours.place || null, phone } : null;
  const company = db.prepare('SELECT name FROM crm_clients WHERE id = ?').get(clientId).name;
  const footer = signature(clientId, box);
  const note = meeting ? INVITE_NOTE : '';
  const text = [body, note, footer].filter(Boolean).join('\n\n');
  const subject = `Re: ${String(incoming.subject || '').replace(/^(re:\s*)+/i, '') || company}`;
  const references = db.prepare("SELECT message_id FROM outbound_messages WHERE lead_id = ? AND message_id IS NOT NULL AND kind IN ('sent', 'reply') ORDER BY id").all(lead.id).map((m) => m.message_id);
  const log = { client_id: clientId, lead_id: lead.id, mailbox_id: box.id, direction: 'out', subject, body: text, created_at: sqlTime(now) };
  const held = db.prepare("SELECT COUNT(*) n FROM outbound_events WHERE lead_id = ? AND type = 'meeting_held'").get(lead.id).n;
  let messageId = `<${crypto.randomUUID()}@${normDomain(box.email) || 'localhost'}>`;
  try {
    const t = await openTransport(box);
    const info = await t.sendMail({
      from: `"${box.from_name.replace(/"/g, '')}" <${box.email}>`, to, subject, text, html: emailHtml(body, footer, note), messageId, inReplyTo: incoming.message_id, references,
      ...(meeting ? { icalEvent: { method: 'REQUEST', filename: 'invite.ics', content: meetingIcs({
        uid: inviteUid(lead.id, held, normDomain(box.email)), sequence: row.id, title: `${lead.company} and ${company}`, meeting,
        description: [MEETING_HOW[meeting.how], phone && meeting.how === 'phone' ? `We will call ${phone}` : meeting.place].filter(Boolean).join('\n'),
        organizer: { name: box.from_name, email: box.email }, attendees: [{ name: lead.contact_name, email: to }],
      }) } } : {}),
    });
    t.close?.();
    messageId = info?.messageId || messageId;
  } catch (err) {
    const why = String(err.message || err).slice(0, 300);
    logMessage({ ...log, kind: 'failed', message_id: messageId, error: why });
    db.prepare("UPDATE outbound_replies SET status = 'waiting', error = ?, updated_at = datetime('now') WHERE id = ?").run(`Not sent: ${why}`, row.id);
    return { status: 502, error: `Not sent: ${why}` };
  }
  db.transaction(() => {
    logMessage({ ...log, kind: 'sent', message_id: messageId });
    db.prepare("UPDATE outbound_replies SET status = 'sent', sent_at = ?, updated_at = datetime('now') WHERE id = ?").run(sqlTime(now), row.id);
  })();
  if (meeting) {
    const ist = new Date(Date.parse(meeting.at) + IST_MS).toISOString();
    const r = recordEvent(clientId, {
      lead_id: lead.id, type: 'meeting_booked', source: 'staff', detail: 'Confirmed by email. They were sent a calendar invite.',
      meeting: { ...meeting, date: ist.slice(0, 10), time: ist.slice(11, 16), invited: true }, notify: meetingEmails(clientId),
    });
    if (r.status !== 200) return { status: 500, error: `The email was sent, but the meeting was not saved: ${r.error}. Add it with "Meeting booked".` };
  }
  return { status: 200, booked: meeting ? meetingWhen(meeting.at) : null };
}

/** "Hold it": a draft about to go out on its own waits for approval instead. */
export function holdReply(clientId, replyId) {
  const r = db.prepare("UPDATE outbound_replies SET auto_send_at = NULL, updated_at = datetime('now') WHERE id = ? AND client_id = ? AND status = 'waiting'").run(replyId, clientId);
  return r.changes ? { status: 200 } : { status: 409, error: 'This answer was already sent or replaced' };
}

let autoSending = false;
/** Scheduler: every minute. One that can't be sent waits for a person, with the reason, and is not tried again. */
export async function sendAutoReplies(now = new Date()) {
  const out = { sent: 0, held: 0 };
  const hour = new Date(now.getTime() + IST_MS).getUTCHours();
  if (autoSending || hour < AUTO_HOURS[0] || hour >= AUTO_HOURS[1]) return out;
  autoSending = true;
  try {
    const due = db.prepare(`
      SELECT r.id, r.client_id FROM outbound_replies r JOIN outbound_settings s ON s.client_id = r.client_id
      WHERE r.status = 'waiting' AND r.auto_send_at <= ? AND s.reply_auto = 1 AND s.reply_assist_since IS NOT NULL AND s.paused = 0
      ORDER BY r.id LIMIT 20`).all(now.toISOString());
    for (const d of due) {
      // Held, taken over or switched off while an earlier one was being sent.
      if (!db.prepare("SELECT 1 FROM outbound_replies WHERE id = ? AND status = 'waiting' AND auto_send_at IS NOT NULL").get(d.id)) continue;
      let r;
      try { r = await sendReply(d.client_id, d.id, {}, AUTO_BY, now); } catch (err) { r = { status: 500, error: String(err.message || err).slice(0, 300) }; }
      if (r.status === 200) { out.sent++; continue; }
      out.held++;
      db.prepare("UPDATE outbound_replies SET auto_send_at = NULL, error = ?, updated_at = datetime('now') WHERE id = ? AND status IN ('waiting', 'sent')").run(r.error, d.id);
      console.warn(`[OUTBOUND-REPLIES] Automatic answer #${d.id} not sent: ${r.error}`);
    }
  } finally { autoSending = false; }
  return out;
}

// ------------------------------------------------------------ what the tab shows
/** Each lead with its latest draft and, once they have written, the conversation. */
export function withReplies(clientId, leads) {
  const latest = new Map(db.prepare('SELECT * FROM outbound_replies WHERE id IN (SELECT MAX(id) FROM outbound_replies WHERE client_id = ? GROUP BY lead_id)').all(clientId).map((r) => [r.lead_id, r]));
  const wrote = new Set(db.prepare("SELECT DISTINCT lead_id FROM outbound_messages WHERE client_id = ? AND direction = 'in' AND kind = 'reply'").all(clientId).map((r) => r.lead_id));
  return leads.map((l) => {
    const r = latest.get(l.id);
    return {
      ...l,
      reply_draft: r ? { id: r.id, kind: r.kind, status: r.status, category: r.category, body: r.body, reason: r.reason, error: r.error, sent_at: r.sent_at, approved_by: r.approved_by, auto_send_at: r.auto_send_at, book: r.book_at ? slotWords(r.book_at) : null } : null,
      ...(wrote.has(l.id) ? { conversation: conversation(l.id) } : {}),
    };
  });
}
