/**
 * Tells the team when a prospect replies to outbound email or books a meeting,
 * so a person takes over. For replies, outboundTitan.js reads the inboxes and marks each real reply (not
 * bounces, out-of-office or unsubscribes) as pending; this sends the alert to
 * the client's "Send alerts to" addresses from the client's own outbound
 * mailboxes, or through mailer.js if it has none. It never writes to the
 * prospect. A failed alert stays pending, is retried, and shows on the Outbound
 * tab. Alerts go out in dry run and while paused too, and don't use up a
 * mailbox's daily limit.
 *
 * Bookings (coldOutbound.recordEvent, from the booking tool or by hand) are
 * marked pending the same way. They go to the people named for that meeting,
 * else the client's meeting list, else its reply list. When the time is known
 * the email is a calendar invite to them, so it lands in their calendars.
 *
 * In a reply alert, Reply-To holds the prospect and the team, so pressing Reply answers the
 * prospect with colleagues copied. The subject and body may therefore end up
 * quoted to the prospect: keep internal notes out of them.
 */

import db from '../../database.js';
import { meetingIcs, meetingWhen, MEETING_HOW } from './outboundMeeting.js';
import { sendMail as realSendMail, mailMode } from './mailer.js';

const RETRY_MIN = 5;
const RETRY_MAX = 360;

// ------------------------------------------------------------ reading the reply
const decodeQp = (s) => Buffer.from(s.replace(/=[ \t]*\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const htmlToText = (h) => h.replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, '')
  .replace(/<(blockquote|div class="gmail_quote)[\s\S]*$/i, '')
  .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&#(\d+);/g, (m, n) => (Number(n) <= 0x10ffff ? String.fromCodePoint(Number(n)) : m))
  .replace(/&([a-z]+);/gi, (m, n) => ENTITY[n.toLowerCase()] ?? m);

/** The readable text of a raw email: its text/plain part, else its HTML one, decoded. '' if there is none. */
export function plainText(raw, depth = 0) {
  const src = String(raw || '');
  const cut = /\r?\n\r?\n/.exec(src);
  if (!cut) return '';
  const head = src.slice(0, cut.index).replace(/\r?\n[ \t]+/g, ' ');
  const body = src.slice(cut.index + cut[0].length);
  const h = (n) => (new RegExp(`^${n}:\\s*(.*)$`, 'im').exec(head) || [])[1] || '';
  const type = h('Content-Type') || 'text/plain';
  if (/attachment/i.test(h('Content-Disposition'))) return '';
  if (/^multipart\//i.test(type)) {
    const b = /boundary="?([^";]+)"?/i.exec(type)?.[1]?.trim();
    if (!b || depth > 5) return '';
    const parts = body.split(new RegExp(`(?:^|\\r?\\n)--${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?[ \\t]*(?:\\r?\\n|$)`)).slice(1);
    const isHtml = (p) => /^content-type:\s*text\/html/im.test(p.split(/\r?\n\r?\n/)[0]);
    // A part may have no headers at all: then it starts with the blank line the split consumed.
    for (const p of [...parts.filter(x => !isHtml(x)), ...parts.filter(isHtml)]) {
      const t = plainText(/^[\w-]+:/.test(p) ? p : `\n\n${p}`, depth + 1);
      if (t) return t;
    }
    return '';
  }
  if (!/^text\/(plain|html)/i.test(type)) return '';
  const enc = h('Content-Transfer-Encoding').trim().toLowerCase();
  const latin = /charset="?(iso-8859-1|windows-1252|us-ascii)/i.test(type);
  let text = body;
  if (enc === 'base64') text = Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64').toString(latin ? 'latin1' : 'utf8');
  else if (enc === 'quoted-printable') text = decodeQp(Buffer.from(body, 'utf8').toString('latin1')).toString(latin ? 'latin1' : 'utf8');
  return (/^text\/html/i.test(type) ? htmlToText(text) : text).replace(/\r\n/g, '\n').trim();
}

/** Only what they wrote: cut at the quoted thread ("On ... wrote:", "From: ..."), drop ">" lines. */
export function ownWords(text) {
  const s = String(text || '').replace(/\r\n/g, '\n');
  const at = [/^On [^\n]{5,200}(\n[^\n]{0,200})?wrote:\s*$/im, /^-{2,}\s*Original Message\s*-{2,}/im, /^_{10,}\s*$/m, /^\*?From:\*? .+\n\*?(Sent|Date|To):/im]
    .map(re => re.exec(s)?.index).filter(i => i !== undefined);
  return s.slice(0, at.length ? Math.min(...at) : undefined).split('\n').filter(l => !/^\s*>/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const NO_RE = /\b(not interested|no,? thank(s| you)|(don'?t|do not|please stop|stop) (call|contact|email|messag)\w*|no need|(no|(don'?t|do not) (need|want)) (a |any |the )?demo)\b/i;
const MEET_RE = /\b(meet(ing)?|demo(s|nstration)?|call (me|us|back)|(a|quick|phone|video) call|give (me|us) a (call|ring)|(let'?s|can we|could we|happy to) (talk|speak|discuss|chat|connect)|schedule|appointment|calendar|zoom|google meet|book (a|the|it)|(come|drop|stop) (by|over)|visit (us|the clinic|our)|(what|which) time|(i'?m|we'?re|am|are) (free|available)|(monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow)\b[^.\n]{0,30}\b(works?|suits?|fine|ok(ay)?|at \d))/i;

/** A hint for the subject line only: every real reply is forwarded either way. */
export const wantsMeeting = (text) => {
  const t = String(text || '').replace(/’/g, "'");
  return MEET_RE.test(t) && !NO_RE.test(t);
};

/** Phone numbers in their own words (10 to 13 digits), dates left out. */
export function phonesIn(text) {
  const found = String(text || '').replace(/\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}/g, ' ').match(/(?<![\w@+])\+?\(?\d[\d ().-]{8,17}\d(?!\w)/g) || [];
  return [...new Set(found.map(p => p.trim()).filter(p => { const n = p.replace(/\D/g, '').length; return n >= 10 && n <= 13; }))].slice(0, 3);
}

// ------------------------------------------------------------ the alert
const domainOf = (email) => String(email).split('@')[1]?.toLowerCase();
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** The alert for one reply row joined to its lead. Plain text only: the message is someone else's words. */
export function buildAlert(m, to) {
  const who = oneLine(m.company) || m.contact_email || m.alert_from;
  const meet = wantsMeeting(m.alert_text);
  const phones = phonesIn(m.alert_text);
  const answered = db.prepare(`SELECT subject, body FROM outbound_messages WHERE lead_id = ? AND direction = 'out' AND kind = 'sent' AND id < ? ORDER BY id DESC LIMIT 1`).get(m.lead_id, m.id);
  const text = [
    `Pressing Reply writes to ${m.alert_from}, with ${to.join(' and ')} copied.`,
    '',
    `Company: ${who}`,
    m.domain && `Website: ${m.domain}`,
    `Contact: ${[oneLine(m.contact_name), m.contact_email].filter(Boolean).join(', ')}`,
    m.alert_from !== m.contact_email && `Replied from: ${m.alert_from}`,
    `Phone: ${phones.length ? phones.join(', ') : 'No number given'}`,
    '',
    'Their message:',
    '',
    m.alert_text || '(No readable text. Open the mailbox to see it.)',
    ...(answered ? ['', '----', 'The email they answered:', '', `Subject: ${answered.subject || ''}`, '', answered.body || ''] : []),
    '', '----',
    `Received in ${m.mailbox || 'the sending mailbox'}. No more automatic emails go to them.`,
  ].filter(l => l !== false && l != null).join('\n');
  return { to, replyTo: [m.alert_from, ...to], subject: oneLine(`${who} ${meet ? 'wants to meet' : 'replied'}: ${m.subject || ''}`).replace(/:$/, '').slice(0, 200), text };
}

/** The client's mailboxes that can send, the one the prospect wrote to first. */
const alertMailboxes = (clientId, preferId = null) => db.prepare(`
  SELECT * FROM outbound_mailboxes WHERE client_id = ? AND is_active = 1 AND password_enc IS NOT NULL ORDER BY (id IS ?) DESC, id
`).all(clientId, preferId);

/**
 * Send one alert from the first of the client's mailboxes that works. A meeting
 * is an invite from that mailbox. One on the team's own domain goes first:
 * Google adds invites from colleagues without asking.
 */
async function deliver({ invite, ...message }, { clientId, mailboxId }) {
  const team = new Set(message.to.map(domainOf));
  const boxes = alertMailboxes(clientId, mailboxId);
  if (invite) boxes.sort((a, b) => team.has(domainOf(b.email)) - team.has(domainOf(a.email)));
  if (!boxes.length) return realSendMail(message);
  // Loaded here because outboundTitan.js imports this file.
  const { openTransport, mailError } = await import('./outboundTitan.js');
  const name = oneLine(db.prepare('SELECT name FROM crm_clients WHERE id = ?').get(clientId)?.name);
  const errors = [];
  for (const box of boxes) {
    try {
      const t = await openTransport(box);
      try { return await t.sendMail({ ...message, ...(invite ? { attachments: [], icalEvent: invite({ name: `${name} alerts`, email: box.email }) } : {}), from: { name: `${name} alerts`, address: box.email } }); } finally { t.close?.(); }
    } catch (err) { errors.push(`${box.email}: ${mailError(err)}`); }
  }
  throw new Error(errors.join('; '));
}

// Swappable in tests, so nothing reaches a real mail server.
let sendMail = deliver;
export function _setSender(fn) { sendMail = fn || deliver; }
/** Any other email to the team (enquiryEmails.js), sent the same way. */
export const sendTeamMail = (message, from) => sendMail(message, from);

const list = (json) => { try { return JSON.parse(json || '[]') || []; } catch { return []; } };
const settingsOf = (clientId) => db.prepare('SELECT reply_alert_emails, meeting_alert_emails FROM outbound_settings WHERE client_id = ?').get(clientId);
export const alertEmails = (clientId) => list(settingsOf(clientId)?.reply_alert_emails);
/** Who hears about confirmed meetings: the client's own list, else whoever gets its replies. */
export function meetingEmails(clientId) {
  const s = settingsOf(clientId);
  const own = list(s?.meeting_alert_emails);
  return own.length ? own : list(s?.reply_alert_emails);
}

/**
 * Whether a new booking should be emailed: the lead's first since the last
 * meeting held, or the booking tool sending different details (moved to a new
 * time). Not a repeat of the same booking, someone marking by hand what the
 * tool already reported, or a tool loading its old bookings. When someone
 * names the people to email (the form), it is always sent to them.
 */
export function bookingAlertDue(clientId, leadId, { detail, source, at, meetingAt = null, to = null }) {
  if (to) return to.length > 0;
  if (!meetingEmails(clientId).length || Date.now() - Date.parse(at) > 7 * 86400000) return false;
  const earlier = db.prepare(`
    SELECT detail, meeting FROM outbound_events WHERE lead_id = ? AND type = 'meeting_booked'
      AND id > COALESCE((SELECT MAX(id) FROM outbound_events WHERE lead_id = ? AND type = 'meeting_held'), 0)
  `).all(leadId, leadId);
  if (!earlier.length) return true;
  if (source !== 'booking' || (!detail && !meetingAt)) return false;
  const timeOf = (e) => { try { return JSON.parse(e.meeting)?.at || null; } catch { return null; } };
  return !earlier.some(e => oneLine(e.detail) === oneLine(detail) && timeOf(e) === meetingAt);
}

/**
 * The alert for one booking event joined to its lead. Unlike a reply alert,
 * Reply goes to the team: the details may be a colleague's own note.
 */
export function buildMeetingAlert(e, to) {
  const who = oneLine(e.company) || e.contact_email || e.email;
  const last = db.prepare("SELECT body, alert_text, created_at FROM outbound_messages WHERE lead_id = ? AND direction = 'in' AND kind = 'reply' ORDER BY id DESC LIMIT 1").get(e.lead_id);
  const said = last?.alert_text || last?.body || '';
  const m = e.meeting ? JSON.parse(e.meeting) : null;
  const phones = [...new Set([oneLine(m?.phone), ...phonesIn(e.detail), ...phonesIn(said), oneLine(e.phone)].filter(Boolean))];
  const text = [
    `A meeting is booked with ${who}.${m ? ' If it is not in your calendar yet, press Yes on the invite or open the attached file.' : ''}`,
    `Pressing Reply writes to ${to.join(' and ')}, not to them. ${m?.invited ? 'They were sent a calendar invite.' : 'They have not been sent an invite by the Ops Center.'}`,
    '',
    m && `When: ${meetingWhen(m.at)} India time, ${m.minutes} minutes`,
    m?.how && `How: ${MEETING_HOW[m.how]}`,
    m?.place && `Where: ${m.place}`,
    `Company: ${who}`,
    e.domain && `Website: ${e.domain}`,
    `Contact: ${[oneLine(e.contact_name), e.contact_email || e.email].filter(Boolean).join(', ')}`,
    `Phone: ${phones.length ? phones.join(', ') : 'No number given'}`,
    '',
    ...(e.detail || !m ? [`${m ? 'Note' : 'Meeting details'}, from ${e.source === 'staff' ? 'whoever marked it in the Ops Center' : 'the booking tool'}:`, '',
      e.detail || 'None given. Check the booking itself for the date and time.'] : []),
    ...(said ? ['', '----', 'Their last message:', '', said] : []),
  ].filter(l => l !== false && l != null).join('\n');
  // One calendar entry per meeting: a moved booking updates it, one after a meeting was held is new.
  const held = db.prepare("SELECT COUNT(*) n FROM outbound_events WHERE lead_id = ? AND type = 'meeting_held' AND id < ?").get(e.lead_id, e.id).n;
  const ics = (people = {}) => meetingIcs({
    uid: `outbound-lead-${e.lead_id}-${held}@ops.hypheningmedia.com`, sequence: e.id, title: `Meeting: ${who}`, meeting: m, ...people,
    description: [oneLine(e.contact_name), e.contact_email || e.email, phones.join(', '), m.how && MEETING_HOW[m.how], e.detail].filter(Boolean).join('\n'),
  });
  // The plain file is for mailer.js, when the client has no mailbox of its own to invite from.
  const attachments = m ? [{ filename: 'meeting.ics', contentType: 'text/calendar; charset=utf-8; method=PUBLISH', content: ics() }] : [];
  const invite = m ? (organizer) => ({ method: 'REQUEST', filename: 'meeting.ics', content: ics({ organizer, attendees: to.map((email) => ({ email })) }) }) : undefined;
  return { to, replyTo: to, subject: `Meeting confirmed: ${who}${m ? `, ${meetingWhen(m.at)}` : ''}`.slice(0, 200), text, attachments, invite };
}

/** What can be pending: replies (outbound_messages) and bookings (outbound_events). */
const KINDS = [
  { table: 'outbound_messages', build: buildAlert, toWhom: (m) => alertEmails(m.client_id), rows: `
    SELECT m.*, l.company, l.domain, l.contact_name, l.contact_email, b.email AS mailbox
    FROM outbound_messages m LEFT JOIN outbound_leads l ON l.id = m.lead_id LEFT JOIN outbound_mailboxes b ON b.id = m.mailbox_id` },
  { table: 'outbound_events', build: buildMeetingAlert, toWhom: (m) => (m.alert_to ? list(m.alert_to) : meetingEmails(m.client_id)), rows: `
    SELECT m.*, l.company, l.domain, l.contact_name, l.contact_email, l.phone, l.mailbox_id
    FROM outbound_events m LEFT JOIN outbound_leads l ON l.id = m.lead_id` },
];

let sending = false;
/** Send every pending alert that is due. After a failure: 5 minutes, then twice as long each time, up to 6 hours. */
export async function sendAlerts(now = new Date()) {
  const out = { sent: 0, failed: 0 };
  if (sending) return out;
  sending = true;
  try {
    for (const { table, build, toWhom, rows } of KINDS) {
      const due = db.prepare(`${rows} WHERE m.alert_status = 'pending' AND (m.alert_next_at IS NULL OR m.alert_next_at <= ?) ORDER BY m.id LIMIT 20`).all(now.toISOString());
      for (const m of due) {
        const to = toWhom(m);
        // The addresses were removed since: nobody to tell.
        if (!to.length) { db.prepare(`UPDATE ${table} SET alert_status = NULL, alert_error = NULL WHERE id = ?`).run(m.id); continue; }
        try {
          const info = await sendMail(build(m, to), { clientId: m.client_id, mailboxId: m.mailbox_id });
          const missed = info?.rejected?.length ? `Not accepted for ${info.rejected.join(', ')}` : null;
          db.prepare(`UPDATE ${table} SET alert_status = 'sent', alert_attempts = alert_attempts + 1, alert_error = ? WHERE id = ?`).run(missed, m.id);
          out.sent++;
        } catch (err) {
          const wait = Math.min(RETRY_MAX, RETRY_MIN * 2 ** Math.min(m.alert_attempts, 10));
          db.prepare(`UPDATE ${table} SET alert_attempts = alert_attempts + 1, alert_next_at = ?, alert_error = ? WHERE id = ?`)
            .run(new Date(now.getTime() + wait * 60000).toISOString(), String(err.message || err).slice(0, 300), m.id);
          console.warn(`[OUTBOUND-ALERTS] Alert for ${table} #${m.id} failed:`, err.message);
          out.failed++;
        }
      }
    }
  } finally { sending = false; }
  return out;
}

/** For the Outbound tab: who gets alerts, whether mail works here, and recent alerts that did not get through. */
export function alertState(clientId) {
  return {
    emails: alertEmails(clientId),
    meeting_emails: list(settingsOf(clientId)?.meeting_alert_emails),
    mail: alertMailboxes(clientId).length ? 'mailbox' : mailMode(),
    problems: KINDS.flatMap(({ table }) => db.prepare(`
      SELECT '${table}-' || m.id AS id, l.company, m.alert_status AS status, m.alert_error AS error, m.alert_next_at AS next_at
      FROM ${table} m LEFT JOIN outbound_leads l ON l.id = m.lead_id
      WHERE m.client_id = ? AND m.alert_error IS NOT NULL AND (m.alert_status = 'pending' OR m.created_at >= datetime('now', '-7 days'))
      ORDER BY m.id DESC LIMIT 5
    `).all(clientId)),
  };
}
