/**
 * Automatic emails to people who send an enquiry on our own website, and the
 * alert that tells the team about each one. Off until an admin turns it on.
 *
 *   a form is sent (routes/publicLeads.js) → the team is emailed
 *   → a few minutes later the enquiry becomes an outbound lead with origin
 *   'enquiry' and gets the first email, then the follow-ups, from the enquiry
 *   mailbox → a reply stops them, and outboundReplies.js answers and books.
 *
 * It stops as soon as they reply or unsubscribe, or a person gives the lead
 * any status but New. Spam, leads with a warning, leads typed in by staff and
 * people who are already clients or outbound prospects get no emails; the
 * team is still told about all but spam.
 *
 * Anyone can type any address into a public form, so an address gets this
 * once, ever; the emails never repeat what was typed except a plain first
 * name; and there is a daily limit.
 */

import db from '../../database.js';
import { getOutboundSettings, normDomain, normEmail, phraseHits, sendBlock } from './coldOutbound.js';
import { alertEmails, sendTeamMail } from './outboundAlerts.js';
import { agencyContacts } from './marketingContext.js';
import { forcedDryRun, isSendingWindow, publicMailbox, saveMailbox, sendStep } from './outboundTitan.js';
import { freeSlots, slotWords } from './outboundReplies.js';
import { PILLARS_BY_SLUG } from '../../frontend/src/data/pillarsData.js';

const FIRST_AFTER_MIN = 3;   // time for the domain check and for a person to spot junk
const MAX_AGE_DAYS = 2;      // an older one (say, taken out of Spam late) is left to a person
const MAX_FIRST_PER_DAY = 40;
const RETRY_MIN = 15;
const PER_PASS = 5;

export const DEFAULT_EMAILS = [
  { day: 0, subject: 'Your enquiry to Hyphening Media', body: `Hi {{first_name}},

Thanks for getting in touch about {{service}}. What is the one thing you would most like it to do for your business?

If a quick call is easier, would {{times}} suit you? Reply with the one you want and we will call you.

If not, just reply here and we will take it from there.` },
  { day: 2, subject: '', body: `Hi {{first_name}},

I wanted to check that my last email reached you. Tell us a little about your business and what you need, and we will tell you what we would do first.

Or pick a time for a short call: {{times}}.` },
  { day: 5, subject: '', body: `Hi {{first_name}},

This is my last email about your enquiry, so I don't fill up your inbox. If you still want help with {{service}}, reply any time and we will pick it up from there.` },
];
const MARKS = ['first_name', 'service', 'times'];
/** For people who wrote before this was turned on. Sent once, only when an admin presses the button. */
export const LATE_EMAIL = { subject: 'Your enquiry to Hyphening Media', body: `Hi {{first_name}},

You wrote to us about {{service}} on {{date}}, and I'm sorry we haven't replied sooner. Do you still need help with it?

If so, would {{times}} suit you for a quick call? Reply with the one you want and we will call you.

If not, no problem, just let me know.` };
const LATE_DAYS = 60; // older than this, an email would only confuse

const parse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
const sqlTime = (d) => d.toISOString().replace('T', ' ').slice(0, 19);
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** Website enquiries are our own, so this belongs to one client: the agency. */
export const enquiryClientId = () => db.prepare("SELECT id FROM crm_clients WHERE name = 'Hyphening Media'").get()?.id ?? null;
const rowOf = (clientId) => db.prepare('SELECT enquiry_since, enquiry_emails FROM outbound_settings WHERE client_id = ?').get(clientId);
const emailsOf = (clientId) => parse(rowOf(clientId)?.enquiry_emails, null) || DEFAULT_EMAILS;
export const mailboxOf = (clientId) => db.prepare("SELECT * FROM outbound_mailboxes WHERE client_id = ? AND purpose = 'enquiry' ORDER BY id LIMIT 1").get(clientId);

// ------------------------------------------------------------ settings
function missingFor(clientId) {
  const m = mailboxOf(clientId);
  const s = getOutboundSettings(clientId);
  return [
    !m && 'Add the mailbox these emails come from',
    m && !m.password_enc && `Add the app password for ${m.email}`,
    m?.password_enc && !/SMTP ok; IMAP ok/.test(m.last_test_result || '') && `Test ${m.email}`,
    !alertEmails(clientId).length && 'Set who gets reply alerts, in Mailboxes',
    !s.postal_address && 'Add the postal address, in Outbound setup',
    s.sending_tool !== 'titan' && 'Choose "Ops Center (automatic)" as the sending tool, in Outbound setup',
    !(process.env.OUTBOUND_UNSUBSCRIBE_BASE_URL) && 'Server: set OUTBOUND_UNSUBSCRIBE_BASE_URL',
  ].filter(Boolean);
}

/** For the Settings tab. Null for every client but the agency. */
export function enquiryState(clientId) {
  if (clientId !== enquiryClientId()) return null;
  const m = mailboxOf(clientId);
  const count = (where) => db.prepare(`SELECT COUNT(*) n FROM outbound_leads WHERE client_id = ? AND origin = 'enquiry' AND ${where}`).get(clientId).n;
  return {
    on: !!rowOf(clientId)?.enquiry_since,
    paused: getOutboundSettings(clientId).paused,
    mailbox: m ? publicMailbox(m, 0) : null,
    emails: emailsOf(clientId),
    missing: missingFor(clientId),
    alerts_to: alertEmails(clientId),
    // Wrote before it was turned on and nobody has touched them since.
    older: olderEnquiries(clientId).map((l) => ({ id: l.id, name: l.client_name, email: l.email, phone: l.phone, date: dateWords(l.created_at) })),
    late_email: LATE_EMAIL,
    emailed: count('sent_at IS NOT NULL'),
    replied: count("status IN ('replied', 'positive', 'meeting_booked', 'meeting_held', 'opportunity', 'won')"),
    problems: db.prepare(`SELECT id, client_name AS name, notify_error AS error FROM leads WHERE notify_error IS NOT NULL AND notified_at IS NULL AND created_at >= datetime('now', '-7 days') ORDER BY id DESC LIMIT 5`).all()
      .map((p) => ({ id: `alert-${p.id}`, text: `The team was not told about ${p.name}: ${p.error}` }))
      .concat(db.prepare("SELECT id, contact_email, send_stopped FROM outbound_leads WHERE client_id = ? AND origin = 'enquiry' AND send_stopped LIKE 'sending failed%' ORDER BY id DESC LIMIT 5").all(clientId)
        .map((l) => ({ id: `lead-${l.id}`, text: `Emails to ${l.contact_email} stopped: ${l.send_stopped}` }))),
  };
}

function cleanEmails(clientId, list, marks = MARKS) {
  if (!Array.isArray(list) || !list.length || list.length > 5) return { error: 'Write between one and five emails' };
  const out = [];
  for (const [i, e] of list.entries()) {
    const day = i === 0 ? 0 : parseInt(e?.day, 10);
    const mail = { day, subject: oneLine(e?.subject).slice(0, 150), body: String(e?.body || '').replace(/\r\n/g, '\n').trim().slice(0, 3000) };
    if (!mail.body) return { error: `Email ${i + 1} is empty` };
    if (i === 0 && !mail.subject) return { error: 'The first email needs a subject' };
    if (i > 0 && !(day > out[i - 1].day && day <= 60)) return { error: `Email ${i + 1} has to go out on a later day than the one before it` };
    const bad = [...`${mail.subject} ${mail.body}`.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1]).find((k) => !marks.includes(k));
    if (bad !== undefined) return { error: `{{${bad}}} is not something we can fill in. Use ${marks.map((k) => `{{${k}}}`).join(', ')}` };
    if (/\{\{/.test(mail.subject)) return { error: 'Keep {{ }} out of the subject' };
    out.push(mail);
  }
  const hits = phraseHits(clientId, out);
  return hits.length ? { error: `We never say ${hits.map((h) => `"${h}"`).join(', ')}` } : { emails: out };
}

/** Admin only (the route checks): { on?, emails?, mailbox? }. `mailbox` is { email, from_name, password? }. */
export function saveEnquirySettings(clientId, { on, emails, mailbox } = {}, by = 'admin', now = new Date()) {
  if (clientId !== enquiryClientId()) return { status: 400, error: 'Website enquiries only come in for Hyphening Media' };
  let clean = null;
  if (emails !== undefined) {
    const r = cleanEmails(clientId, emails);
    if (r.error) return { status: 400, error: r.error };
    clean = r.emails;
  }
  if (mailbox) {
    const r = saveMailbox(clientId, mailbox, mailboxOf(clientId)?.id ?? null, { purpose: 'enquiry' });
    if (r.status !== 200) return r;
  }
  if (on === true) {
    const missing = missingFor(clientId);
    if (missing.length) return { status: 400, error: `First: ${missing.join('. ')}`, missing };
  }
  db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO outbound_settings (client_id) VALUES (?)').run(clientId);
    if (clean) db.prepare('UPDATE outbound_settings SET enquiry_emails = ? WHERE client_id = ?').run(JSON.stringify(clean), clientId);
    if (on !== undefined && !!on !== !!rowOf(clientId).enquiry_since) db.prepare('UPDATE outbound_settings SET enquiry_since = ? WHERE client_id = ?').run(on ? sqlTime(now) : null, clientId);
    // Turned off: what was still to come never goes out, even if it is turned on again later.
    if (on === false) db.prepare("UPDATE outbound_leads SET send_stopped = 'enquiry emails were turned off', next_send_at = NULL WHERE client_id = ? AND origin = 'enquiry' AND status IN ('approved', 'in_sequence') AND send_stopped IS NULL").run(clientId);
    db.prepare("UPDATE outbound_settings SET updated_by = ?, updated_at = datetime('now') WHERE client_id = ?").run(String(by).slice(0, 80), clientId);
  })();
  return { status: 200, enquiries: enquiryState(clientId) };
}

// ------------------------------------------------------------ the words
/** "Asha", "Dr Shah", or "there" when what they typed isn't plainly a name. */
export function greetingName(name) {
  const word = (w) => (/^\p{L}[\p{L}'’-]{1,24}$/u.test(w || '') ? w[0].toUpperCase() + w.slice(1) : null);
  const parts = oneLine(name).split(' ');
  const title = /^(dr|mr|mrs|ms|prof)\.?$/i.exec(parts[0] || '');
  if (!title) return word(parts[0]) || 'there';
  const rest = word(parts.length > 2 ? parts.at(-1) : parts[1]);
  return rest ? `${title[1][0].toUpperCase()}${title[1].slice(1).toLowerCase()} ${rest}` : 'there';
}

/** What they asked about, from which form it was: never from what was typed. */
const serviceOf = (source) => {
  const title = PILLARS_BY_SLUG[/^website:capability:(.+)$/.exec(source || '')?.[1]]?.title;
  return title ? title.replace(/\b[A-Z][a-z]+/g, (w) => w.toLowerCase()) : 'your project';
};

/** Up to three free times on different days, spread out so that several people aren't offered the same one. */
function pickTimes(clientId, now) {
  const days = new Map();
  for (const at of freeSlots(clientId, { now, offering: true })) {
    const day = slotWords(at).replace(/ at .*/, '');
    days.set(day, [...(days.get(day) || []), at]);
  }
  return [...days.values()].slice(0, 3).map((list) => list[Math.floor(Math.random() * list.length)]);
}

/** Put the times in, or drop the paragraph that offers them when there are none. */
function withTimes(body, slots) {
  const words = slots.map(slotWords);
  const list = words.length > 1 ? `${words.slice(0, -1).join(', ')} or ${words.at(-1)}` : words[0];
  return body.split(/\n{2,}/).filter((p) => slots.length || !p.includes('{{times}}')).join('\n\n').replaceAll('{{times}}', list || '');
}

// ------------------------------------------------------------ telling the team
const cameFrom = (json) => {
  const c = parse(json, null);
  if (!c) return null;
  return [c.click === 'meta' ? 'Meta ad' : c.click === 'google' ? 'Google ad' : c.source, c.campaign, c.content].filter(Boolean).join(', ') || null;
};

export function buildEnquiryAlert(lead, to) {
  const text = [
    lead.phone ? `Call them: ${lead.phone}` : null,
    `Pressing Reply writes to ${lead.email}, with ${to.join(' and ')} copied.`,
    '',
    `Name: ${oneLine(lead.client_name)}`,
    lead.company_name && `Company: ${oneLine(lead.company_name)}`,
    `Email: ${lead.email}`,
    `Asked about: ${oneLine(lead.industry) || 'not said'}`,
    cameFrom(lead.came_from) && `Came from: ${cameFrom(lead.came_from)}`,
    '',
    'Their message:', '', lead.notes || '(They left it blank.)',
    '', '----',
    lead.spam_reason
      ? `Check this one first: ${lead.spam_reason}. They get no automatic emails.`
      : 'They get our automatic emails unless they reply or you change the lead\'s status in the Leads tab. If you call them, set it to Contacted.',
  ].filter((l) => l !== false && l != null).join('\n');
  return { to, replyTo: [lead.email, ...to], subject: oneLine(`New enquiry: ${lead.client_name}${lead.industry ? `, ${lead.industry}` : ''}`).slice(0, 200), text };
}

async function alertTeam(clientId, since, now) {
  const to = alertEmails(clientId);
  if (!to.length) return 0;
  const due = db.prepare(`
    SELECT * FROM leads WHERE source LIKE 'website:%' AND status != 'Spam' AND notified_at IS NULL AND created_at >= ? AND created_at <= ?
      AND (notify_next_at IS NULL OR notify_next_at <= ?) ORDER BY id LIMIT 20
  `).all(since, sqlTime(new Date(now.getTime() - 60000)), sqlTime(now)); // a minute for the domain check
  let sent = 0;
  for (const lead of due) {
    try {
      await sendTeamMail(buildEnquiryAlert(lead, to), { clientId, mailboxId: mailboxOf(clientId)?.id ?? null });
      db.prepare('UPDATE leads SET notified_at = ?, notify_error = NULL WHERE id = ?').run(sqlTime(now), lead.id);
      sent++;
    } catch (err) {
      db.prepare('UPDATE leads SET notify_error = ?, notify_next_at = ? WHERE id = ?').run(String(err.message || err).slice(0, 300), sqlTime(new Date(now.getTime() + RETRY_MIN * 60000)), lead.id);
      console.warn(`[ENQUIRY-EMAILS] Alert for lead #${lead.id} failed:`, err.message);
    }
  }
  return sent;
}

// ------------------------------------------------------------ new enquiries → leads
function takeIn(clientId, since, now) {
  const rows = db.prepare(`
    SELECT * FROM leads WHERE source LIKE 'website:%' AND status = 'New' AND spam_reason IS NULL AND outbound_lead_id IS NULL AND email IS NOT NULL
      AND created_at >= ? AND created_at >= ? AND created_at <= ? ORDER BY id LIMIT 100
  `).all(since, sqlTime(new Date(now.getTime() - MAX_AGE_DAYS * 86400000)), sqlTime(new Date(now.getTime() - FIRST_AFTER_MIN * 60000)));
  if (!rows.length) return;
  for (const lead of rows) startEmails(clientId, lead, emailsOf(clientId));
}

const isClient = (clientId, email, clients = agencyContacts(clientId).client) => clients.emails.includes(email) || clients.domains.includes(normDomain(email));
const dateWords = (createdAt) => new Date(`${createdAt.replace(' ', 'T')}Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' });

/** Make the enquiry an outbound lead whose first email is due now. False when they must not get one. */
function startEmails(clientId, lead, emails) {
  const email = normEmail(lead.email);
  if (!email || isClient(clientId, email)) return false;
  const known = db.prepare('SELECT id, origin FROM outbound_leads WHERE client_id = ? AND contact_email = ?').get(clientId, email);
  if (known) {
    // Someone we were writing to cold has now written to us: stop that, and leave them to a person.
    if (known.origin === 'outbound') db.prepare("UPDATE outbound_leads SET send_stopped = COALESCE(send_stopped, 'sent us an enquiry'), next_send_at = NULL WHERE id = ?").run(known.id);
    return false;
  }
  const fill = (s) => s.replaceAll('{{first_name}}', greetingName(lead.client_name)).replaceAll('{{service}}', serviceOf(lead.source)).replaceAll('{{date}}', dateWords(lead.created_at));
  const sequence = emails.map((e, i) => ({ step: i + 1, day: e.day, subject: e.subject, body: fill(e.body) }));
  db.transaction(() => {
    const id = db.prepare(`
      INSERT INTO outbound_leads (client_id, origin, status, company, contact_name, contact_email, email_status, phone, signal, sequence, approved_by, approved_at)
      VALUES (?, 'enquiry', 'approved', ?, ?, ?, 'unverified', ?, ?, ?, 'Website enquiry', datetime('now'))
    `).run(clientId, (oneLine(lead.company_name) || oneLine(lead.client_name) || email).slice(0, 200), oneLine(lead.client_name).slice(0, 120) || null, email, lead.phone,
      String(lead.notes || '').slice(0, 1000) || null, JSON.stringify(sequence)).lastInsertRowid;
    db.prepare('UPDATE leads SET outbound_lead_id = ? WHERE id = ?').run(id, lead.id);
  })();
  return true;
}

// ------------------------------------------------------------ people who wrote before it was turned on
/** Website enquiries still New that no email will reach by itself: one per address, clients and known prospects left out. */
function olderEnquiries(clientId, now = new Date()) {
  const recent = sqlTime(new Date(now.getTime() - MAX_AGE_DAYS * 86400000));
  const since = rowOf(clientId)?.enquiry_since;
  const clients = agencyContacts(clientId).client;
  const seen = new Set();
  return db.prepare(`
    SELECT * FROM leads WHERE source LIKE 'website:%' AND status = 'New' AND spam_reason IS NULL AND outbound_lead_id IS NULL AND email IS NOT NULL
      AND created_at >= ? AND created_at < ? ORDER BY id DESC LIMIT 100
  `).all(sqlTime(new Date(now.getTime() - LATE_DAYS * 86400000)), since && since > recent ? since : recent).filter((l) => {
    const email = normEmail(l.email);
    if (!email || seen.has(email) || isClient(clientId, email, clients)) return false;
    seen.add(email);
    return !db.prepare('SELECT 1 FROM outbound_leads WHERE client_id = ? AND contact_email = ?').get(clientId, email);
  });
}

/** Admin only (the route checks): { ids, subject, body }. The late email to these people, then the usual follow-ups. */
export function emailOlderEnquiries(clientId, { ids, subject, body } = {}, now = new Date()) {
  if (clientId !== enquiryClientId()) return { status: 400, error: 'Website enquiries only come in for Hyphening Media' };
  if (!rowOf(clientId)?.enquiry_since) return { status: 400, error: 'Turn on the enquiry emails first' };
  if (getOutboundSettings(clientId).paused) return { status: 400, error: 'Sending is paused' };
  const r = cleanEmails(clientId, [{ day: 0, subject, body }], [...MARKS, 'date']);
  if (r.error) return { status: 400, error: r.error };
  const wanted = new Set((Array.isArray(ids) ? ids : []).map(Number));
  const people = olderEnquiries(clientId, now).filter((l) => wanted.has(l.id));
  if (!people.length) return { status: 400, error: 'Nobody left to email' };
  const emails = [r.emails[0], ...emailsOf(clientId).slice(1)];
  const started = people.filter((l) => startEmails(clientId, l, emails)).length;
  return { status: 200, started, enquiries: enquiryState(clientId) };
}

// ------------------------------------------------------------ sending
async function sendDue(clientId, now) {
  const box = mailboxOf(clientId);
  if (!box?.password_enc || !box.is_active || forcedDryRun() || getOutboundSettings(clientId).paused) return 0;
  // The thank-you goes out at any hour; follow-ups keep to working hours.
  const firstLeft = MAX_FIRST_PER_DAY - db.prepare("SELECT COUNT(*) n FROM outbound_messages WHERE mailbox_id = ? AND step = 1 AND kind = 'sent' AND created_at >= ?").get(box.id, sqlTime(new Date(now.getTime() - 86400000))).n;
  const due = db.prepare(`
    SELECT o.* FROM outbound_leads o JOIN leads l ON l.outbound_lead_id = o.id
    WHERE o.client_id = ? AND o.origin = 'enquiry' AND l.status = 'New' AND l.spam_reason IS NULL AND o.send_stopped IS NULL
      AND ((o.status = 'approved' AND o.send_step = 0) OR (o.status = 'in_sequence' AND o.send_step >= 1 AND o.next_send_at IS NOT NULL AND ? = 1))
      AND (o.next_send_at IS NULL OR o.next_send_at <= ?)
    ORDER BY o.send_step, o.id LIMIT 50
  `).all(clientId, isSendingWindow(now) ? 1 : 0, now.toISOString());
  let sent = 0;
  let first = 0;
  for (const lead of due) {
    if (sent >= PER_PASS) break;
    if (lead.send_step === 0 && first >= firstLeft) continue;
    const sequence = parse(lead.sequence, []);
    const block = sendBlock(clientId, lead.contact_email, null, { enquiry: true });
    if (block || !sequence[lead.send_step]) {
      db.prepare('UPDATE outbound_leads SET next_send_at = NULL, send_stopped = ? WHERE id = ?').run(block?.stop || null, lead.id);
      continue;
    }
    const slots = sequence[lead.send_step].body.includes('{{times}}') ? pickTimes(clientId, now) : [];
    sequence[lead.send_step].body = withTimes(sequence[lead.send_step].body, slots);
    const r = await sendStep(clientId, box, { ...lead, sequence: JSON.stringify(sequence) }, now, false, { slots });
    if (r === 'sent') { sent++; if (lead.send_step === 0) first++; }
    // One bad moment at the mail server must not use up all the tries at once.
    else db.prepare('UPDATE outbound_leads SET next_send_at = ? WHERE id = ?').run(new Date(now.getTime() + RETRY_MIN * 60000).toISOString(), lead.id);
  }
  return sent;
}

let running = false;
/** Scheduler: every minute. */
export async function runEnquiryTick(now = new Date()) {
  if (running) return null;
  running = true;
  try {
    const clientId = enquiryClientId();
    const since = clientId && rowOf(clientId)?.enquiry_since;
    if (!since) return null;
    const alerts = await alertTeam(clientId, since, now);
    takeIn(clientId, since, now);
    return { alerts, sent: await sendDue(clientId, now) };
  } finally { running = false; }
}

/** What the visitor's browser says brought them, cut down to plain short text. Null when there is nothing. */
export function cleanCameFrom(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const s = (v, n = 120) => (typeof v === 'string' ? v.replace(/[^\p{L}\p{N} _.|:/&+-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, n) : '');
  const out = { source: s(raw.source), medium: s(raw.medium), campaign: s(raw.campaign), content: s(raw.content), page: s(raw.page), click: ['meta', 'google'].includes(raw.click) ? raw.click : '' };
  const kept = Object.fromEntries(Object.entries(out).filter(([, v]) => v));
  return Object.keys(kept).some((k) => k !== 'page') ? JSON.stringify(kept) : null;
}
