/**
 * Outbound's "Ops Center (automatic)" sending tool, stored as 'titan' (the
 * first provider it supported). It works with any mailbox that takes a
 * password over SMTP and IMAP: GoDaddy, Titan, Google, Zoho and others. The
 * Ops Center sends approved leads' drafted sequences from the client's own mailboxes and reads
 * those inboxes for replies and bounces. Part of cold outbound
 * (coldOutbound.js), not a separate system: leads, sequences, approval, the
 * do-not-contact list and the footer are Outbound's own, and every sent,
 * reply, bounce and unsubscribe goes through coldOutbound.recordEvent, the
 * same function POST /api/outbound/events calls. So lead statuses, the
 * do-not-contact list, "Suggest replies" and "Weekly review" work unchanged.
 *
 * A send happens only when all of these hold:
 *   the client has outbound on, sending tool "titan", and is not paused;
 *   it is Mon-Fri 10:00-18:00 Asia/Kolkata;
 *   the lead was approved (step 1) or is in sequence with a step due;
 *   the lead's email or domain is not on the do-not-contact list;
 *   the mailbox is under today's warm-up cap and past its random gap.
 * Dry run (per client, ON until an admin turns it off; OUTBOUND_DRY_RUN=1
 * forces it everywhere) writes and logs each email once and sends nothing.
 *
 * Env: OUTBOUND_MAILBOX_KEY (64 hex; falls back to CLIENT_CREDENTIALS_KEY),
 *      OUTBOUND_UNSUBSCRIBE_BASE_URL, OUTBOUND_UNSUBSCRIBE_SECRET (falls back
 *      to JWT_ACCESS_SECRET), OUTBOUND_DRY_RUN, OUTBOUND_GAP_MIN_MINUTES,
 *      OUTBOUND_GAP_MAX_MINUTES.
 * Tables: 142_outbound_titan_send.sql. Replies are also emailed to the team
 * when addresses are set (outboundAlerts.js); inboxes are read while paused.
 */

import crypto from 'crypto';
import db from '../../database.js';
import { encrypt, decrypt } from './encryption.js';
import { alertState, alertEmails, ownWords, plainText, sendAlerts } from './outboundAlerts.js';
import { noteAcceptance } from './outboundMeetingEmails.js';
import { isAcceptance } from './outboundMeeting.js';
import { applyOutreachInbound, sendOutreachAlerts } from './outreachSending.js';
import { getOutboundSettings, recordEvent, sendBlock, emailFooter, normEmail, normDomain, parseEmails } from './coldOutbound.js';

const MAX_FAILURES = 3;
const POLL_LOOKBACK_DAYS = 14;

// ------------------------------------------------------------ time (IST is a fixed +05:30)
const IST_MS = 330 * 60 * 1000;

export function istParts(now = new Date()) {
  const d = new Date(now.getTime() + IST_MS);
  return { date: d.toISOString().slice(0, 10), dow: d.getUTCDay(), hour: d.getUTCHours() };
}
export const istDayStart = (now) => new Date(Date.parse(`${istParts(now).date}T00:00:00Z`) - IST_MS);
const sqlTime = (d) => d.toISOString().replace('T', ' ').slice(0, 19);

/** Mon-Fri, 10:00 to 17:59 IST. */
export function isSendingWindow(now = new Date()) {
  const { dow, hour } = istParts(now);
  return dow >= 1 && dow <= 5 && hour >= 10 && hour < 18;
}

/** Mon-Fri days after `start` up to and including `date` (YYYY-MM-DD). */
export function sendingDaysBetween(start, date) {
  let n = 0;
  const end = Date.parse(`${date}T00:00:00Z`);
  for (let t = Date.parse(`${start}T00:00:00Z`) + 86400000; t <= end; t += 86400000) {
    const dow = new Date(t).getUTCDay();
    if (dow >= 1 && dow <= 5) n++;
  }
  return n;
}

/** Today's cap: cap_start on the start date, + cap_step per weekday since, never above the client's daily cap. 0 before the start. */
export function dailyCap(mailbox, clientCap, now = new Date()) {
  const today = istParts(now).date;
  const start = mailbox.start_date || today;
  if (today < start) return 0;
  return Math.min(clientCap || 25, (mailbox.cap_start ?? 5) + (mailbox.cap_step ?? 2) * sendingDaysBetween(start, today));
}

/** Cold emails and backlink outreach (outreachSending.js). Answers to people who wrote back (outboundReplies.js) have no step and don't use up the cap. */
export function sentToday(mailboxId, now = new Date()) {
  const since = sqlTime(istDayStart(now));
  return db.prepare(`
    SELECT (SELECT COUNT(*) FROM outbound_messages
      WHERE mailbox_id = ? AND direction = 'out' AND kind IN ('sent', 'dry_run') AND step IS NOT NULL AND created_at >= ?)
    + (SELECT COUNT(*) FROM outreach_messages
      WHERE mailbox_id = ? AND direction = 'out' AND kind IN ('sent', 'sending') AND created_at >= ?) n
  `).get(mailboxId, since, mailboxId, since).n;
}

export function randomGapMs() {
  const min = Math.max(1, parseFloat(process.env.OUTBOUND_GAP_MIN_MINUTES) || 4);
  const max = Math.max(min, parseFloat(process.env.OUTBOUND_GAP_MAX_MINUTES) || 11);
  return Math.round((min + Math.random() * (max - min)) * 60000);
}

// ------------------------------------------------------------ switches
export const forcedDryRun = () => /^(1|true|yes)$/i.test(process.env.OUTBOUND_DRY_RUN || '');

export function isDryRun(clientId) {
  return forcedDryRun() || getOutboundSettings(clientId).dry_run;
}

/** Admin only (the route checks): { dry_run?, paused? }. */
export function setSendSwitches(clientId, { dry_run, paused, reply_alert_emails, meeting_alert_emails } = {}, by = 'admin') {
  if (!db.prepare('SELECT 1 FROM crm_clients WHERE id = ?').get(clientId)) return { status: 404, error: 'Client not found' };
  const lists = {};
  for (const [column, value] of Object.entries({ reply_alert_emails, meeting_alert_emails })) {
    if (value === undefined) continue;
    const r = parseEmails(value);
    if (r.error) return { status: 400, error: r.error };
    lists[column] = r.emails;
  }
  if (!db.prepare('SELECT 1 FROM outbound_settings WHERE client_id = ?').get(clientId)) {
    db.prepare('INSERT INTO outbound_settings (client_id) VALUES (?)').run(clientId);
  }
  if (dry_run !== undefined) db.prepare('UPDATE outbound_settings SET dry_run = ?, updated_by = ?, updated_at = datetime(\'now\') WHERE client_id = ?').run(dry_run ? 1 : 0, String(by).slice(0, 80), clientId);
  if (paused !== undefined) db.prepare('UPDATE outbound_settings SET paused = ?, updated_by = ?, updated_at = datetime(\'now\') WHERE client_id = ?').run(paused ? 1 : 0, String(by).slice(0, 80), clientId);
  for (const [column, emails] of Object.entries(lists)) db.prepare(`UPDATE outbound_settings SET ${column} = ?, updated_by = ?, updated_at = datetime('now') WHERE client_id = ?`).run(JSON.stringify(emails), String(by).slice(0, 80), clientId);
  return { status: 200, state: titanState(clientId) };
}

// ------------------------------------------------------------ unsubscribe link
const tokenSecret = () => process.env.OUTBOUND_UNSUBSCRIBE_SECRET || process.env.JWT_ACCESS_SECRET || '';

export function unsubscribeToken(clientId, leadId) {
  return crypto.createHmac('sha256', tokenSecret()).update(`outbound-unsub:${clientId}:${leadId}`).digest('base64url').slice(0, 32);
}

export function unsubscribeUrl(clientId, leadId) {
  const base = (process.env.OUTBOUND_UNSUBSCRIBE_BASE_URL || '').replace(/\/+$/, '');
  return base ? `${base}/api/outbound/unsubscribe?c=${clientId}&l=${leadId}&t=${unsubscribeToken(clientId, leadId)}` : null;
}

/** The mail app's own Unsubscribe button (List-Unsubscribe one-click) lands here. The email itself asks for a reply instead. */
export function unsubscribeByToken(clientId, leadId, token) {
  if (!tokenSecret() || typeof token !== 'string') return { ok: false };
  const want = Buffer.from(unsubscribeToken(clientId, leadId));
  const got = Buffer.from(token);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return { ok: false };
  const r = recordEvent(clientId, { lead_id: leadId, type: 'unsubscribe', detail: 'Clicked the unsubscribe link', source: 'sending_tool' });
  return { ok: r.status === 200 };
}

// ------------------------------------------------------------ mailboxes
const mailboxKey = () => process.env.OUTBOUND_MAILBOX_KEY || process.env.CLIENT_CREDENTIALS_KEY || '';

/** The saved login, or null for "use the address". An older save could store an empty login as the text "null". */
const loginName = (m) => (m.username && m.username !== 'null' ? m.username : null);

export function publicMailbox(m, clientCap, now = new Date()) {
  const { password_enc, ...rest } = m;
  return { ...rest, username: loginName(m), has_password: !!password_enc, cap_today: dailyCap(m, clientCap, now), sent_today: sentToday(m.id, now) };
}

export function listMailboxes(clientId, now = new Date()) {
  const cap = getOutboundSettings(clientId).daily_cap_per_mailbox;
  return db.prepare("SELECT * FROM outbound_mailboxes WHERE client_id = ? AND purpose = 'cold' ORDER BY id").all(clientId).map(m => publicMailbox(m, cap, now));
}

/**
 * Add or edit. Refuses the client's website domain, as the sending domains do,
 * except for the mailbox that answers website enquiries (enquiryEmails.js).
 * The password is stored encrypted.
 */
export function saveMailbox(clientId, body = {}, mailboxId = null, { purpose = 'cold' } = {}) {
  const client = db.prepare('SELECT id, website_url FROM crm_clients WHERE id = ?').get(clientId);
  if (!client) return { status: 404, error: 'Client not found' };
  const cur = mailboxId ? db.prepare('SELECT * FROM outbound_mailboxes WHERE id = ? AND client_id = ?').get(mailboxId, clientId) : {};
  if (mailboxId && !cur) return { status: 404, error: 'Mailbox not found' };
  const pick = (k, d) => (body[k] != null && body[k] !== '' ? body[k] : (cur[k] ?? d));
  const forEnquiries = (cur.purpose || purpose) === 'enquiry';
  const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? Math.max(0, parseInt(v, 10)) : d);
  const m = {
    email: normEmail(pick('email', '')),
    from_name: String(pick('from_name', '')).trim().slice(0, 120),
    from_title: body.from_title !== undefined ? (String(body.from_title ?? '').trim().slice(0, 120) || null) : (cur.from_title ?? null),
    username: body.username !== undefined ? loginName({ username: String(body.username ?? '').trim() }) : loginName(cur),
    smtp_host: String(pick('smtp_host', forEnquiries ? 'smtp.gmail.com' : 'smtp.titan.email')).trim(),
    smtp_port: int(pick('smtp_port', 465), 465),
    imap_host: String(pick('imap_host', forEnquiries ? 'imap.gmail.com' : 'imap.titan.email')).trim(),
    imap_port: int(pick('imap_port', 993), 993),
    start_date: /^\d{4}-\d{2}-\d{2}$/.test(String(pick('start_date', ''))) ? pick('start_date', '') : (cur.start_date || istParts().date),
    cap_start: int(pick('cap_start', 5), 5),
    cap_step: int(pick('cap_step', 2), 2),
    is_active: pick('is_active', 1) && pick('is_active', 1) !== '0' ? 1 : 0,
  };
  if (!m.email) return { status: 400, error: 'A valid mailbox address is required' };
  if (!m.from_name) return { status: 400, error: 'Who the emails come from (from name) is required' };
  const main = normDomain(client.website_url);
  const domain = normDomain(m.email);
  if (!forEnquiries && main && (domain === main || domain.endsWith(`.${main}`))) {
    return { status: 400, error: `Don't send cold email from ${main}: use a mailbox on a separate sending domain` };
  }
  let passwordEnc = cur.password_enc || null;
  if (body.password) {
    if (!mailboxKey()) return { status: 400, error: 'Set OUTBOUND_MAILBOX_KEY on the server before saving a mailbox password' };
    passwordEnc = encrypt(String(body.password), mailboxKey());
  }
  // A test result only counts for the login it was run with.
  const loginChanged = !!mailboxId && (!!body.password || m.username !== (cur.username ?? null)
    || ['email', 'smtp_host', 'smtp_port', 'imap_host', 'imap_port'].some(k => m[k] !== cur[k]));
  try {
    if (mailboxId) {
      db.prepare(`UPDATE outbound_mailboxes SET email = @email, from_name = @from_name, from_title = @from_title, username = @username, smtp_host = @smtp_host,
        smtp_port = @smtp_port, imap_host = @imap_host, imap_port = @imap_port, start_date = @start_date, cap_start = @cap_start,
        cap_step = @cap_step, is_active = @is_active, password_enc = @password_enc WHERE id = @id`).run({ ...m, password_enc: passwordEnc, id: mailboxId });
      if (loginChanged) db.prepare('UPDATE outbound_mailboxes SET last_test_at = NULL, last_test_result = NULL, last_poll_error = NULL WHERE id = ?').run(mailboxId);
    } else {
      mailboxId = db.prepare(`INSERT INTO outbound_mailboxes (client_id, purpose, email, from_name, from_title, username, smtp_host, smtp_port, imap_host, imap_port,
        start_date, cap_start, cap_step, is_active, password_enc) VALUES (@client_id, @purpose, @email, @from_name, @from_title, @username, @smtp_host, @smtp_port,
        @imap_host, @imap_port, @start_date, @cap_start, @cap_step, @is_active, @password_enc)`).run({ ...m, client_id: clientId, purpose: forEnquiries ? 'enquiry' : 'cold', password_enc: passwordEnc }).lastInsertRowid;
    }
  } catch (err) {
    if (/UNIQUE/.test(err.message)) return { status: 409, error: 'That mailbox is already added' };
    throw err;
  }
  const row = db.prepare('SELECT * FROM outbound_mailboxes WHERE id = ?').get(mailboxId);
  return { status: 200, mailbox: publicMailbox(row, getOutboundSettings(clientId).daily_cap_per_mailbox) };
}

function auth(m) {
  if (!m.password_enc) throw new Error('No password saved for this mailbox');
  if (!mailboxKey()) throw new Error('OUTBOUND_MAILBOX_KEY is not set on the server');
  return { user: loginName(m) || m.email, pass: decrypt(m.password_enc, mailboxKey()) };
}

/** Always encrypted: TLS from the start on the usual ports (465, 993), otherwise STARTTLS is required. */
export function smtpOptions(m) {
  const secure = m.smtp_port === 465;
  return { host: m.smtp_host, port: m.smtp_port, secure, ...(secure ? {} : { requireTLS: true }), auth: auth(m) };
}
export function imapOptions(m) {
  const secure = m.imap_port === 993;
  return { host: m.imap_host, port: m.imap_port, secure, ...(secure ? {} : { doSTARTTLS: true }), auth: auth(m), logger: false };
}

/** The mail server's own words: imapflow's message is only "Command failed" and keeps the reason in responseText. */
export function mailError(err) {
  const reason = err?.responseText || err?.message || String(err);
  return err?.authenticationFailed && !/auth|login|credential|password/i.test(reason) ? `Login rejected: ${reason}` : reason;
}

// Swappable in tests, so nothing reaches a real mail server.
let makeTransport = async (m) => (await import('nodemailer')).default.createTransport(smtpOptions(m));
let makeImap = async (m) => new (await import('imapflow')).ImapFlow(imapOptions(m));
export const openTransport = (mailbox) => makeTransport(mailbox);
export function _setFactories({ transport, imap } = {}) {
  if (transport) makeTransport = transport;
  if (imap) makeImap = imap;
}

/** Logs in to SMTP and IMAP and out again. Sends nothing, reads nothing. */
export async function testMailbox(clientId, mailboxId) {
  const m = db.prepare('SELECT * FROM outbound_mailboxes WHERE id = ? AND client_id = ?').get(mailboxId, clientId);
  if (!m) return { status: 404, error: 'Mailbox not found' };
  const out = { smtp: 'ok', imap: 'ok' };
  try { const t = await makeTransport(m); await t.verify(); t.close?.(); } catch (err) { out.smtp = `failed: ${mailError(err).slice(0, 220)}`; }
  try { const c = await makeImap(m); await c.connect(); await c.logout(); } catch (err) { out.imap = `failed: ${mailError(err).slice(0, 220)}`; }
  db.prepare("UPDATE outbound_mailboxes SET last_test_at = datetime('now'), last_test_result = ? WHERE id = ?").run(`SMTP ${out.smtp}; IMAP ${out.imap}`.slice(0, 500), m.id);
  return { status: 200, ...out };
}

// ------------------------------------------------------------ the email
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const htmlLines = (s) => escapeHtml(s).replace(/https?:\/\/[^\s<]*[^\s<.,;:!?)]/g, (u) => `<a href="${u}" style="color:#1a56db">${u}</a>`).replace(/\n/g, '<br>');

/**
 * The email's words in Arial, kept as plain as a typed one: no images, no tracking. The footer under the sender's name is smaller.
 * `note` is a shaded box above the signature: its first line is bold. A table, because Outlook ignores padding on a div.
 */
export function emailHtml(body, footer, note = '') {
  const [name, ...rest] = footer.split('\n');
  const paras = String(body).replace(/\r\n/g, '\n').trim().split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${htmlLines(p)}</p>`).join('\n');
  const [lead, ...more] = note.split('\n');
  const box = note && `\n<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 14px"><tr><td bgcolor="#fff4cc" style="background:#fff4cc;border-left:4px solid #e0a800;padding:10px 14px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222222"><strong>${htmlLines(lead)}</strong>${more.length ? `<br>${htmlLines(more.join('\n'))}` : ''}</td></tr></table>`;
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222222">
${paras}${box}
<p style="margin:20px 0 0">${htmlLines(name)}</p>
<p style="margin:2px 0 0;font-size:12px;color:#666666">${htmlLines(rest.join('\n'))}</p>
</div>`;
}

const parseSeq = (s) => { try { return JSON.parse(s || '[]'); } catch { return []; } };

/**
 * The email for one step of a lead's drafted sequence: follow-ups thread as
 * replies (In-Reply-To the last one, References all), and a follow-up with no
 * subject of its own, or the same one, becomes "Re: <first subject>". The
 * body ends with Outbound's footer, which asks for an "unsubscribe" reply; the
 * link is only in the List-Unsubscribe headers. Sent as plain text and as the
 * same words in HTML, so the font is ours and not the mail app's plain-text one.
 */
export function buildEmail(clientId, lead, mailbox, step, kinds = ['sent']) {
  const seq = parseSeq(lead.sequence);
  const s = seq[step - 1];
  if (!s) return null;
  const settings = getOutboundSettings(clientId);
  const earlier = db.prepare(`
    SELECT message_id, subject FROM outbound_messages
    WHERE lead_id = ? AND direction = 'out' AND kind IN (${kinds.map(() => '?').join(',')}) AND message_id IS NOT NULL ORDER BY id
  `).all(lead.id, ...kinds);
  const first = (earlier[0]?.subject || seq[0]?.subject || '').replace(/^re:\s*/i, '');
  const own = String(s.subject || '').trim();
  const subject = step === 1 ? own : (!own || own.replace(/^re:\s*/i, '') === first ? `Re: ${first}` : own);
  const unsub = unsubscribeUrl(clientId, lead.id);
  const footer = emailFooter(settings, { name: mailbox.from_name, title: mailbox.from_title }, { enquiry: lead.origin === 'enquiry' });
  const text = `${s.body}\n\n${footer}`;
  const headers = unsub ? { 'List-Unsubscribe': `<${unsub}>, <mailto:${mailbox.email}?subject=unsubscribe>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {};
  const references = earlier.map(e => e.message_id);
  return {
    from: `"${mailbox.from_name.replace(/"/g, '')}" <${mailbox.email}>`, to: lead.contact_email, subject, text, html: emailHtml(s.body, footer), headers,
    messageId: `<${crypto.randomUUID()}@${normDomain(mailbox.email) || 'localhost'}>`,
    inReplyTo: references[references.length - 1] || null, references,
  };
}

export const logMessage = (row) => db.prepare(`
  INSERT INTO outbound_messages (client_id, lead_id, mailbox_id, step, direction, kind, message_id, subject, body, error, created_at, alert_status, alert_from, alert_text, slots)
  VALUES (@client_id, @lead_id, @mailbox_id, @step, @direction, @kind, @message_id, @subject, @body, @error, @created_at, @alert_status, @alert_from, @alert_text, @slots)
`).run({ slots: null, alert_status: null, alert_from: null, alert_text: null, lead_id: null, mailbox_id: null, step: null, message_id: null, subject: null, body: null, error: null, ...row }).lastInsertRowid;

// ------------------------------------------------------------ sending
/** The next lead this mailbox may write to: its own follow-ups first, else someone approved and not yet written to. */
function nextLead(clientId, mailbox, now, dryRun) {
  const rows = db.prepare(`
    SELECT * FROM outbound_leads
    WHERE client_id = ? AND origin = 'outbound' AND send_stopped IS NULL AND email_status != 'invalid'
      AND ((status = 'approved' AND send_step = 0 AND mailbox_id IS NULL)
        OR (status = 'in_sequence' AND send_step >= 1 AND mailbox_id = ? AND next_send_at IS NOT NULL AND next_send_at <= ?))
    ORDER BY send_step DESC, COALESCE(next_send_at, approved_at), id
    LIMIT 50
  `).all(clientId, mailbox.id, now.toISOString());
  for (const l of rows) {
    if (l.send_step >= parseSeq(l.sequence).length) {
      db.prepare('UPDATE outbound_leads SET next_send_at = NULL WHERE id = ?').run(l.id);
      continue;
    }
    const block = sendBlock(clientId, l.contact_email, l.domain);
    if (block?.stop) db.prepare('UPDATE outbound_leads SET send_stopped = ?, next_send_at = NULL WHERE id = ?').run(block.stop, l.id);
    if (block) continue;
    if (dryRun && db.prepare("SELECT 1 FROM outbound_messages WHERE lead_id = ? AND kind = 'dry_run' AND step = ?").get(l.id, l.send_step + 1)) continue;
    return l;
  }
  return null;
}

export const isHardBounce = (err) => (err?.responseCode >= 550 && err?.responseCode < 560)
  || /user unknown|no such user|mailbox (unavailable|not found)|does not exist|recipient address rejected/i.test(err?.message || '');

/** Send one step. `slots`: the call times it offers (enquiryEmails.js). Returns 'sent', 'dry_run' or 'failed'. */
export async function sendStep(clientId, mailbox, lead, now, dryRun, { slots = [] } = {}) {
  const step = lead.send_step + 1;
  const email = buildEmail(clientId, lead, mailbox, step, dryRun ? ['dry_run'] : ['sent']);
  const base = { client_id: clientId, lead_id: lead.id, mailbox_id: mailbox.id, step, direction: 'out', message_id: email.messageId, subject: email.subject, body: email.text, created_at: sqlTime(now) };
  if (dryRun) { logMessage({ ...base, kind: 'dry_run' }); return 'dry_run'; }
  if (!unsubscribeUrl(clientId, lead.id)) {
    logMessage({ ...base, kind: 'failed', error: 'OUTBOUND_UNSUBSCRIBE_BASE_URL is not set; nothing goes out without an unsubscribe link' });
    return 'failed';
  }
  try {
    const t = await makeTransport(mailbox);
    const info = await t.sendMail({
      from: email.from, to: email.to, subject: email.subject, text: email.text, html: email.html, messageId: email.messageId, headers: email.headers,
      inReplyTo: email.inReplyTo || undefined, references: email.references.length ? email.references : undefined,
    });
    t.close?.();
    logMessage({ ...base, kind: 'sent', message_id: info?.messageId || email.messageId, slots: slots.length ? JSON.stringify(slots) : null });
    recordEvent(clientId, { lead_id: lead.id, type: 'sent', detail: `Step ${step} from ${mailbox.email}`, source: 'sending_tool' });
    const seq = parseSeq(lead.sequence);
    const next = seq[step];
    const due = next ? new Date(now.getTime() + Math.max(1, (next.day ?? 0) - (seq[step - 1].day ?? 0)) * 86400000).toISOString() : null;
    db.prepare('UPDATE outbound_leads SET send_step = ?, mailbox_id = ?, next_send_at = ?, send_failures = 0 WHERE id = ?').run(step, mailbox.id, due, lead.id);
    return 'sent';
  } catch (err) {
    logMessage({ ...base, kind: 'failed', error: String(err.message || err).slice(0, 500) });
    if (isHardBounce(err)) {
      recordEvent(clientId, { lead_id: lead.id, type: 'bounce', detail: String(err.message).slice(0, 300), source: 'sending_tool' });
    } else {
      db.prepare(`UPDATE outbound_leads SET send_failures = send_failures + 1,
        send_stopped = CASE WHEN send_failures + 1 >= ? THEN 'sending failed ${MAX_FAILURES} times' ELSE send_stopped END WHERE id = ?`).run(MAX_FAILURES, lead.id);
    }
    return 'failed';
  }
}

/** One pass for one client: at most one email per mailbox, least-used mailbox first. */
export async function sendDueForClient(clientId, now = new Date()) {
  const out = { client_id: clientId, sent: 0, dry_run: 0, failed: 0, reason: null };
  const client = db.prepare('SELECT outbound_enabled FROM crm_clients WHERE id = ?').get(clientId);
  const settings = getOutboundSettings(clientId);
  if (!client?.outbound_enabled) { out.reason = 'outbound is off'; return out; }
  if (settings.sending_tool !== 'titan') { out.reason = 'sending tool is not the Ops Center'; return out; }
  if (settings.paused) { out.reason = 'paused'; return out; }
  if (!isSendingWindow(now)) { out.reason = 'outside sending hours'; return out; }
  const dryRun = isDryRun(clientId);
  const boxes = db.prepare("SELECT * FROM outbound_mailboxes WHERE client_id = ? AND is_active = 1 AND purpose = 'cold'").all(clientId)
    .filter(m => dryRun || m.password_enc)
    .map(m => ({ m, used: sentToday(m.id, now), cap: dailyCap(m, settings.daily_cap_per_mailbox, now) }))
    .filter(x => x.used < x.cap && (!x.m.next_send_at || x.m.next_send_at <= now.toISOString()))
    .sort((a, b) => a.used - b.used);
  for (const { m } of boxes) {
    const lead = nextLead(clientId, m, now, dryRun);
    if (!lead) continue;
    out[await sendStep(clientId, m, lead, now, dryRun)]++;
    db.prepare('UPDATE outbound_mailboxes SET next_send_at = ? WHERE id = ?').run(new Date(now.getTime() + randomGapMs()).toISOString(), m.id);
  }
  return out;
}

const titanClients = ({ paused = false } = {}) => db.prepare(`
  SELECT c.id FROM crm_clients c JOIN outbound_settings s ON s.client_id = c.id
  WHERE c.outbound_enabled = 1 AND s.sending_tool = 'titan' AND (s.paused = 0 OR ? = 1)
`).all(paused ? 1 : 0).map(r => r.id);

let ticking = false;
/** Scheduler: every minute. */
export async function runOutboundSendTick(now = new Date()) {
  if (ticking || !isSendingWindow(now)) return [];
  ticking = true;
  try {
    const results = [];
    for (const id of titanClients()) {
      try { results.push(await sendDueForClient(id, now)); } catch (err) { console.error(`[OUTBOUND-TITAN] Client #${id} send pass failed:`, err.message); }
    }
    return results;
  } finally { ticking = false; }
}

// ------------------------------------------------------------ replies and bounces
const MSGID_RE = /<[^<>\s]+@[^<>\s]+>/g;
/** Asked to stop in the first words, with or without a greeting line or a "please": the email's footer asks for exactly this reply. */
const UNSUB_RE = /^\W*((hi|hello|hey|dear)\b[^\n]{0,60}\n\W*)?(please remove|((please|pls|plz|kindly)\W+)?(unsubscribe|remove me|take me off|stop emailing))\b/i;

/** bounce (mailer-daemon / delivery report), auto_reply (out of office) or reply. Pure. */
export function classifyInbound(msg) {
  const from = String(msg.fromAddress || '').toLowerCase();
  const subject = String(msg.subject || '');
  const raw = String(msg.raw || '');
  if (/^(mailer-daemon|postmaster)@/.test(from) || /report-type=delivery-status/i.test(msg.contentType || '')
    || /content-type:\s*message\/delivery-status/i.test(raw)
    || /^(undeliverable|undelivered mail|delivery status notification \(failure\)|mail delivery failed|returned mail|failure notice)/i.test(subject)) {
    const to = (raw.match(/^Final-Recipient:\s*rfc822;\s*<?([^>\s]+@[^>\s]+)>?/im) || raw.match(/^X-Failed-Recipients:\s*([^\s,]+@[^\s,]+)/im) || [])[1];
    return { type: 'bounce', email: to ? to.toLowerCase() : null, ids: [...raw.matchAll(/^Message-ID:\s*(<[^>]+>)/gim)].map(m => m[1]) };
  }
  const auto = String(msg.autoSubmitted || '').toLowerCase();
  if ((auto && auto !== 'no') || /^(automatic reply|auto(matic)?[- ]?reply|out of (the )?office)/i.test(subject)) return { type: 'auto_reply' };
  // Accepting our calendar invite is not a message. Declining one is, so that goes on as a reply.
  if (isAcceptance(raw) || (/content-type:\s*text\/calendar[^\n]*(\n[ \t][^\n]*)*method="?reply/i.test(raw) && /^accepted\b/i.test(subject))) return { type: 'auto_reply' };
  return { type: UNSUB_RE.test(ownWords(msg.text)) || /^\s*unsubscribe\s*$/i.test(subject) ? 'unsubscribe' : 'reply' };
}

/** Mail to the enquiry mailbox from a lead who is now a client. */
function isClientMail(mailboxId, lead) {
  if (db.prepare('SELECT purpose FROM outbound_mailboxes WHERE id = ?').get(mailboxId)?.purpose !== 'enquiry') return false;
  return lead.status === 'won'
    || !!db.prepare("SELECT 1 FROM leads WHERE outbound_lead_id = ? AND status = 'Converted'").get(lead.id)
    || !!db.prepare('SELECT 1 FROM crm_clients WHERE id != ? AND LOWER(TRIM(contact_email)) = ?').get(lead.client_id, normEmail(lead.contact_email));
}

/**
 * Record one inbound email. Matched to a lead by In-Reply-To/References (our
 * Message-IDs), else by the sender's address; then recorded with recordEvent
 * like any sending tool's event. Out-of-office is logged only. Returns null
 * for mail about no lead.
 */
export function applyInbound(clientId, mailboxId, msg, now = new Date()) {
  if (msg.messageId && db.prepare("SELECT 1 FROM outbound_messages WHERE client_id = ? AND direction = 'in' AND message_id = ?").get(clientId, msg.messageId)) return { type: 'duplicate' };
  const kind = classifyInbound(msg);
  // They said yes to our calendar invite: a confirmation goes out (outboundMeetingEmails.js).
  if (kind.type === 'auto_reply') noteAcceptance(clientId, msg.raw, now);
  const byIds = (ids) => {
    for (const id of ids) {
      const r = db.prepare("SELECT lead_id FROM outbound_messages WHERE client_id = ? AND direction = 'out' AND message_id = ? AND lead_id IS NOT NULL").get(clientId, id);
      if (r) return db.prepare('SELECT * FROM outbound_leads WHERE id = ?').get(r.lead_id);
    }
    return null;
  };
  const byEmail = (e) => (normEmail(e) ? db.prepare('SELECT * FROM outbound_leads WHERE client_id = ? AND contact_email = ?').get(clientId, normEmail(e)) : null);
  const thread = [msg.inReplyTo, ...(msg.references || [])].filter(Boolean).flatMap(v => String(v).match(MSGID_RE) || []);
  const lead = kind.type === 'bounce' ? (byIds([...kind.ids, ...thread]) || byEmail(kind.email)) : (byIds(thread) || byEmail(msg.fromAddress));
  if (!lead) return null;
  // Invoices go out from the enquiry mailbox too. Once they are a client, mail that doesn't answer one of
  // our emails here is about that work, not their old enquiry. An unsubscribe always counts.
  if (kind.type !== 'unsubscribe' && !byIds([...(kind.ids || []), ...thread]) && isClientMail(mailboxId, lead)) return null;

  // Their own words only: without the "On ... wrote:" line and the email they answered.
  const snippet = (ownWords(msg.text) || String(msg.text || '')).replace(/\s+/g, ' ').trim().slice(0, 500);
  logMessage({ client_id: clientId, lead_id: lead.id, mailbox_id: mailboxId, direction: 'in', kind: kind.type, message_id: msg.messageId || null, subject: String(msg.subject || '').slice(0, 300), body: snippet, created_at: sqlTime(now),
    // A real reply is emailed to the team, if anyone is set to get it (outboundAlerts.js). Who wrote and their
    // full words are kept either way: outboundReplies.js answers from them.
    ...(kind.type === 'reply' && normEmail(msg.fromAddress)
      ? { alert_status: alertEmails(clientId).length ? 'pending' : null, alert_from: normEmail(msg.fromAddress), alert_text: ownWords(msg.text).slice(0, 5000) } : {}) });
  if (kind.type !== 'auto_reply') {
    recordEvent(clientId, { lead_id: lead.id, type: kind.type, detail: kind.type === 'bounce' ? `Bounced: ${msg.subject || ''}`.slice(0, 300) : snippet, source: 'sending_tool' });
    db.prepare('UPDATE outbound_leads SET next_send_at = NULL WHERE id = ?').run(lead.id);
  }
  return { type: kind.type, lead_id: lead.id };
}

function header(buf, name) {
  const t = (Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf || '')).replace(/\r?\n[ \t]+/g, ' ');
  const m = t.match(new RegExp(`^${name}:\\s*(.*)$`, 'im'));
  return m ? m[1].trim() : '';
}
const roughText = (raw) => raw.split(/\r?\n\r?\n/).slice(1).join('\n').split(/\r?\n/)
  .filter(l => !l.startsWith('>') && !/^--/.test(l) && !/^content-/i.test(l)).join('\n').replace(/<[^>]+>/g, ' ').replace(/=\r?\n/g, '').slice(0, 2000);

/**
 * New INBOX mail for one mailbox. Opened read-only (EXAMINE) and fetched with
 * PEEK: nothing is marked read, moved or deleted.
 */
export async function pollMailbox(mailbox, now = new Date()) {
  const c = await makeImap(mailbox);
  await c.connect();
  let handled = 0;
  try {
    const box = await c.mailboxOpen('INBOX', { readOnly: true });
    const validity = String(box.uidValidity ?? '');
    let last = mailbox.imap_uidvalidity === validity ? (mailbox.imap_last_uid || 0) : null;
    let range = `${(last || 0) + 1}:*`;
    if (last === null) {
      const uids = await c.search({ since: new Date(now.getTime() - POLL_LOOKBACK_DAYS * 86400000) }, { uid: true });
      range = uids?.length ? uids.join(',') : null;
      last = 0;
    }
    let max = last;
    if (range) {
      for await (const m of c.fetch(range, { uid: true, envelope: true, headers: true, source: { maxLength: 65536 } }, { uid: true })) {
        if (m.uid <= last) continue;
        max = Math.max(max, m.uid);
        const raw = m.source ? m.source.toString('utf8') : '';
        const msg = {
          messageId: m.envelope?.messageId || header(m.headers, 'Message-ID'),
          fromAddress: m.envelope?.from?.[0]?.address || '',
          subject: m.envelope?.subject || '',
          inReplyTo: m.envelope?.inReplyTo || header(m.headers, 'In-Reply-To'),
          references: [header(m.headers, 'References')],
          autoSubmitted: header(m.headers, 'Auto-Submitted'),
          contentType: header(m.headers, 'Content-Type'),
          raw, text: plainText(raw) || roughText(raw),
        };
        // An answer to a backlink email, else one of Outbound's leads, else someone outreach wrote to.
        if (applyOutreachInbound(mailbox, msg, now) || applyInbound(mailbox.client_id, mailbox.id, msg, now)
          || applyOutreachInbound(mailbox, msg, now, { bySender: true })) handled++;
      }
    }
    db.prepare('UPDATE outbound_mailboxes SET imap_uidvalidity = ?, imap_last_uid = ?, last_polled_at = ?, last_poll_error = NULL WHERE id = ?').run(validity, max, sqlTime(now), mailbox.id);
  } finally {
    await c.logout().catch(() => {});
  }
  return handled;
}

let polling = false;
/** Scheduler: every 5 minutes, each active mailbox with a password, paused or not (pause stops sending; people still reply), then the team's alerts. */
export async function pollOutboundMailboxes(now = new Date()) {
  if (polling) return;
  polling = true;
  try {
    const ids = titanClients({ paused: true });
    const boxes = !ids.length ? [] : db.prepare(`SELECT * FROM outbound_mailboxes WHERE is_active = 1 AND password_enc IS NOT NULL AND client_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    for (const m of boxes) {
      try { await pollMailbox(m, now); } catch (err) {
        db.prepare('UPDATE outbound_mailboxes SET last_poll_error = ?, last_polled_at = ? WHERE id = ?').run(mailError(err).slice(0, 300), sqlTime(now), m.id);
        console.warn(`[OUTBOUND-TITAN] Inbox check failed for mailbox #${m.id}:`, mailError(err));
      }
    }
    await sendAlerts(now);
    await sendOutreachAlerts(now);
  } finally { polling = false; }
}

// ------------------------------------------------------------ what the tab shows
/** Switches, mailboxes with today's sends and cap, what to add before going live, and the latest emails. */
export function titanState(clientId, now = new Date()) {
  const settings = getOutboundSettings(clientId);
  const client = db.prepare('SELECT outbound_enabled FROM crm_clients WHERE id = ?').get(clientId) || {};
  const mailboxes = listMailboxes(clientId, now);
  const missing = [];
  if (settings.sending_tool !== 'titan') missing.push('Choose "Ops Center (automatic)" as the sending tool in Outbound setup');
  if (!client.outbound_enabled) missing.push('Switch outbound on for this client');
  if (!mailboxKey()) missing.push('Server: set OUTBOUND_MAILBOX_KEY (64 hex characters) so mailbox passwords can be stored');
  if (!process.env.OUTBOUND_UNSUBSCRIBE_BASE_URL) missing.push('Server: set OUTBOUND_UNSUBSCRIBE_BASE_URL for the one-click unsubscribe link');
  if (!process.env.OUTBOUND_UNSUBSCRIBE_SECRET) missing.push('Server: set OUTBOUND_UNSUBSCRIBE_SECRET (signs unsubscribe links)');
  if (!settings.postal_address) missing.push('Outbound setup: postal address for the footer');
  if (!mailboxes.length) missing.push('Add a mailbox on a sending domain');
  for (const m of mailboxes.filter(x => x.is_active)) {
    if (!m.has_password) missing.push(`${m.email}: add the password`);
    else if (!/SMTP ok; IMAP ok/.test(m.last_test_result || '')) missing.push(`${m.email}: run Test connection until SMTP and IMAP both say ok`);
  }
  const recent = db.prepare(`
    SELECT m.id, m.lead_id, m.step, m.direction, m.kind, m.subject, m.body, m.error, m.created_at, l.company, l.contact_email, b.email AS mailbox
    FROM outbound_messages m LEFT JOIN outbound_leads l ON l.id = m.lead_id LEFT JOIN outbound_mailboxes b ON b.id = m.mailbox_id
    WHERE m.client_id = ? ORDER BY m.id DESC LIMIT 25
  `).all(clientId);
  return {
    sending_tool: settings.sending_tool, dry_run: isDryRun(clientId), dry_run_forced: forcedDryRun(), paused: settings.paused,
    in_hours: isSendingWindow(now), mailboxes, missing, recent, reply_alerts: alertState(clientId),
  };
}
