/**
 * Two short emails about a call that was booked by email (outboundReplies.js):
 *   confirmation  when they accept our calendar invite. outboundTitan.js reads
 *                 the acceptance and calls noteAcceptance.
 *   reminder      on the morning of the call, from 9 am India time until an
 *                 hour before it. Not when it was only booked that day.
 *
 * The wording is fixed, so nobody approves them one by one. They go out in the
 * same thread, from the same mailbox and to the same person as the invite, once
 * per meeting time, and only while that booking still stands. Dry run, pause,
 * the do-not-contact list and "I'll take this one" stop them like any answer.
 *
 * If they wrote anything after the booking, the reminder is left out: they may
 * have asked to move the call. The lead shows why.
 *
 * Meetings entered by hand get neither: we did not send that invite.
 */

import crypto from 'crypto';
import db from '../../database.js';
import { getOutboundSettings, normDomain, normEmail, sendBlock } from './coldOutbound.js';
import { acceptedInvite } from './outboundMeeting.js';
import { signature, slotWords } from './outboundReplies.js';
import { emailHtml, forcedDryRun, isDryRun, logMessage, mailError, openTransport } from './outboundTitan.js';

const IST_MS = 330 * 60 * 1000;
const HOUR = 3600000;
const REMIND_FROM_HOUR = 9;
const MAX_ATTEMPTS = 3;
const RETRY_MIN = 5;
const CONFIRM_WITHIN_HOURS = 24;

const sqlTime = (d) => d.toISOString().replace('T', ' ').slice(0, 19);
const istDay = (t) => new Date(t + IST_MS).toISOString().slice(0, 10);
const timeOnly = (at) => slotWords(at).split(' at ')[1];

/** Someone pressed Yes on our invite. Returns whether it was one of this client's. Safe to call again for the same one. */
export function noteAcceptance(clientId, raw, now = new Date()) {
  const a = acceptedInvite(raw);
  if (!a) return false;
  const row = db.prepare("SELECT id, book_at FROM outbound_replies WHERE id = ? AND lead_id = ? AND client_id = ? AND status = 'sent' AND book_at IS NOT NULL").get(a.replyId, a.leadId, clientId);
  if (!row) return false;
  db.prepare("INSERT OR IGNORE INTO outbound_meeting_emails (client_id, lead_id, reply_id, meeting_at, kind, created_at) VALUES (?, ?, ?, ?, 'confirmation', ?)").run(clientId, a.leadId, row.id, row.book_at, sqlTime(now));
  return true;
}

/** Each lead's booking as it stands now, if our email made it: the latest one, not held yet, and the lead still open. */
const standing = (where) => `
  SELECT r.id AS reply_id, r.lead_id, r.client_id, r.book_at, r.sent_at, r.in_message_id, e.meeting
  FROM outbound_events e
  JOIN outbound_leads l ON l.id = e.lead_id AND l.status = 'meeting_booked'
  JOIN outbound_replies r ON r.id = (SELECT MAX(id) FROM outbound_replies WHERE lead_id = e.lead_id AND status = 'sent' AND book_at = json_extract(e.meeting, '$.at'))
  WHERE e.type = 'meeting_booked' AND json_extract(e.meeting, '$.invited') = 1
    AND e.id = (SELECT MAX(id) FROM outbound_events WHERE lead_id = e.lead_id AND type IN ('meeting_booked', 'meeting_held'))
    AND ${where}`;

function queueReminders(now) {
  const ist = new Date(now.getTime() + IST_MS);
  if (ist.getUTCHours() < REMIND_FROM_HOUR) return;
  const today = istDay(now.getTime());
  const due = db.prepare(standing('r.book_at > ? AND r.book_at < ?')).all(new Date(now.getTime() + HOUR).toISOString(), new Date(now.getTime() + 24 * HOUR).toISOString());
  for (const b of due) {
    if (istDay(Date.parse(b.book_at)) !== today || istDay(Date.parse(`${b.sent_at.replace(' ', 'T')}Z`)) === today) continue;
    db.prepare("INSERT OR IGNORE INTO outbound_meeting_emails (client_id, lead_id, reply_id, meeting_at, kind) VALUES (?, ?, ?, ?, 'reminder')").run(b.client_id, b.lead_id, b.reply_id, b.book_at);
  }
}

function words(kind, meeting, enquiry) {
  const { how, place, phone, at } = meeting;
  if (kind === 'reminder') {
    const where = how === 'video' ? `\n\nThe link is ${place}` : phone ? ` We have your number as ${phone}.` : ' What is the best number to reach you on?';
    return `Hello,\n\nA quick reminder of our call today at ${timeOnly(at)}, India time.${where}\n\nIf you need to change the time, just reply to this email.`;
  }
  const what = how === 'video' ? `We'll speak by video on ${slotWords(at)}, India time.\n\nThe link is ${place}`
    : `${enquiry ? "We'll" : "I'll"} call you on ${slotWords(at)}, India time${phone ? `, on ${phone}.` : '. What is the best number to reach you on?'}`;
  return `Hello,\n\nThank you, that's confirmed. ${what}\n\nIf you need to change the time, just reply to this email.`;
}

/** { email parts } to send now, { skip: reason } for never, or null to look again later. */
function prepare(row, now) {
  const b = db.prepare(standing('e.lead_id = ?')).get(row.lead_id);
  if (!b || b.book_at !== row.meeting_at) return { skip: 'The call was moved or is no longer on' };
  const left = Date.parse(row.meeting_at) - now.getTime();
  if (left <= (row.kind === 'reminder' ? HOUR : 0)) return { skip: 'Too close to the call' };
  if (row.kind === 'confirmation' && now.getTime() - Date.parse(`${row.created_at.replace(' ', 'T')}Z`) > CONFIRM_WITHIN_HOURS * HOUR) return { skip: 'It could not be sent within a day of their Yes' };

  const lead = db.prepare('SELECT * FROM outbound_leads WHERE id = ?').get(row.lead_id);
  if (lead.reply_taken_by) return { skip: `${lead.reply_taken_by} is answering this lead` };
  if (row.kind === 'reminder' && db.prepare("SELECT 1 FROM outbound_messages WHERE lead_id = ? AND direction = 'in' AND kind = 'reply' AND id > ?").get(lead.id, b.in_message_id ?? 0)) {
    return { skip: 'They wrote after the booking. Check whether the time still suits them' };
  }
  const incoming = db.prepare('SELECT * FROM outbound_messages WHERE id = ?').get(b.in_message_id);
  const box = incoming && db.prepare('SELECT * FROM outbound_mailboxes WHERE id = ? AND client_id = ? AND is_active = 1').get(incoming.mailbox_id, row.client_id);
  if (!box?.password_enc) return { skip: 'The mailbox they wrote to is not in use' };
  const enquiry = lead.origin === 'enquiry';
  const to = normEmail(incoming.alert_from) || lead.contact_email;
  const block = sendBlock(row.client_id, to, lead.domain, { enquiry }) || sendBlock(row.client_id, lead.contact_email, lead.domain, { enquiry });
  if (block) return { skip: `They are ${block.stop || block.hold}` };

  const settings = getOutboundSettings(row.client_id);
  if (settings.sending_tool !== 'titan' || settings.paused || (enquiry ? forcedDryRun() : isDryRun(row.client_id))) return null;

  const footer = signature(row.client_id, box);
  const body = words(row.kind, JSON.parse(b.meeting), enquiry);
  const references = db.prepare("SELECT message_id FROM outbound_messages WHERE lead_id = ? AND message_id IS NOT NULL AND kind IN ('sent', 'reply') ORDER BY id").all(lead.id).map((m) => m.message_id);
  return {
    box,
    email: {
      from: `"${box.from_name.replace(/"/g, '')}" <${box.email}>`, to, subject: `Re: ${String(incoming.subject || '').replace(/^(re:\s*)+/i, '') || 'our call'}`,
      text: `${body}\n\n${footer}`, html: emailHtml(body, footer), messageId: `<${crypto.randomUUID()}@${normDomain(box.email) || 'localhost'}>`,
      inReplyTo: references.at(-1), references,
    },
  };
}

let running = false;
/** Scheduler: every minute. After a failure: 5 minutes, then 10, then it is left and shown on the lead. */
export async function sendMeetingEmails(now = new Date()) {
  const out = { sent: 0, skipped: 0, failed: 0 };
  if (running) return out;
  running = true;
  try {
    const set = db.prepare("UPDATE outbound_meeting_emails SET status = ?, reason = ?, next_at = ?, updated_at = ? WHERE id = ?");
    // Cut off half way: it may have gone out, so it is never sent again.
    db.prepare("UPDATE outbound_meeting_emails SET status = 'failed', reason = 'Stopped while sending. Check the mailbox''s Sent folder.' WHERE status = 'sending' AND updated_at < ?").run(sqlTime(new Date(now.getTime() - 10 * 60000)));
    queueReminders(now);
    const due = db.prepare("SELECT * FROM outbound_meeting_emails WHERE status = 'pending' AND (next_at IS NULL OR next_at <= ?) ORDER BY id LIMIT 20").all(now.toISOString());
    for (const row of due) {
      const p = prepare(row, now);
      if (!p) continue;
      if (p.skip) { set.run('skipped', p.skip, null, sqlTime(now), row.id); out.skipped++; continue; }
      if (!db.prepare("UPDATE outbound_meeting_emails SET status = 'sending', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'pending'").run(sqlTime(now), row.id).changes) continue;
      const log = { client_id: row.client_id, lead_id: row.lead_id, mailbox_id: p.box.id, direction: 'out', subject: p.email.subject, body: p.email.text, created_at: sqlTime(now) };
      let info;
      try {
        const t = await openTransport(p.box);
        info = await t.sendMail(p.email);
        t.close?.();
      } catch (err) {
        const why = String(mailError(err)).slice(0, 300);
        const last = row.attempts + 1 >= MAX_ATTEMPTS;
        logMessage({ ...log, kind: 'failed', message_id: p.email.messageId, error: why });
        set.run(last ? 'failed' : 'pending', why, last ? null : new Date(now.getTime() + RETRY_MIN * 2 ** row.attempts * 60000).toISOString(), sqlTime(now), row.id);
        console.warn(`[OUTBOUND-MEETING] ${row.kind} #${row.id} not sent: ${why}`);
        out.failed++;
        continue;
      }
      db.transaction(() => {
        logMessage({ ...log, kind: 'sent', message_id: info?.messageId || p.email.messageId });
        set.run('sent', null, null, sqlTime(now), row.id);
      })();
      out.sent++;
    }
  } finally { running = false; }
  return out;
}

/** For the lead: whether they accepted the invite for the time that stands, and what happened to each email. */
export function withMeetingEmails(clientId, leads) {
  const rows = db.prepare('SELECT lead_id, meeting_at, kind, status, reason, updated_at FROM outbound_meeting_emails WHERE client_id = ?').all(clientId);
  return leads.map((l) => {
    const own = l.meeting?.at ? rows.filter((r) => r.lead_id === l.id && r.meeting_at === l.meeting.at) : [];
    if (!own.length) return l;
    const of = (kind) => { const r = own.find((x) => x.kind === kind); return r ? { status: r.status, reason: r.reason, at: r.updated_at } : null; };
    return { ...l, meeting_emails: { accepted: !!of('confirmation'), confirmation: of('confirmation'), reminder: of('reminder') } };
  });
}
