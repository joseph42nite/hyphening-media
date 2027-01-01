/**
 * Sends approved backlink outreach emails (outreach.js) from the cold outbound
 * mailboxes, and reads the answers.
 *
 *   an admin approves an email → it goes out here → a reply stops the follow-up,
 *   moves the prospect to Replied and emails the team → with no reply, the weekly
 *   run drafts one follow-up, which also waits for approval.
 *
 * Per client: off (default), test (each email is written and logged once,
 * nothing is sent) or live. It is separate from Outbound's own test switch, so
 * turning this on never starts cold emails. A live send needs all of these:
 *   the email was approved after sending was turned on, and nobody chose to send it by hand;
 *   it is Mon-Fri 10:00-18:00 IST, and the mailbox is under its share and its own daily limit;
 *   the mailbox's inbox can be read, so a reply or "unsubscribe" can't be missed;
 *   we have a page to offer (article pitches need none);
 *   the address is on neither client's do-not-contact list, and got nothing from us in 7 days;
 *   a link the email calls dead is still dead, checked just before it goes (deadLink.js);
 *   someone is set to hear about replies (the staff list, outreachCc).
 * Anything that can't be sent stays in To send with the reason, for a person.
 *
 * A client uses its own mailboxes or the agency's, never another client's. The
 * footer names the company whose mailbox it is. Staff are not copied: they get the alert.
 * Journalists' quote requests are always sent by hand.
 */

import crypto from 'crypto';
import db from '../../database.js';
import { addSuppression, emailFooter, getOutboundSettings, isSuppressed, normDomain, normEmail, sendBlock } from './coldOutbound.js';
import { ownWords, sendTeamMail } from './outboundAlerts.js';
import { deadLinkState } from './deadLink.js';
import { classifyInbound, dailyCap, emailHtml, forcedDryRun, isHardBounce, isSendingWindow, istDayStart, mailError, openTransport, randomGapMs, sentToday } from './outboundTitan.js';
import { outreachCc } from './outreach.js';

const MAX_FAILURES = 3;
const SAME_ADDRESS_DAYS = 7;
const RETRY_MIN = 5;
const RETRY_MAX = 360;
export const MODES = ['off', 'test', 'live'];
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const MSGID_RE = /<[^<>\s]+@[^<>\s]+>/g;

/** Whose mailboxes other clients' outreach may use: Hyphening's. */
const agencyId = () => Number(process.env.OUTREACH_AGENCY_CLIENT_ID) || 10;
const sqlTime = (d) => d.toISOString().replace('T', ' ').slice(0, 19);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const ids = (json) => { try { const a = JSON.parse(json || '[]'); return Array.isArray(a) ? a.map(Number).filter(Number.isInteger) : []; } catch { return []; } };

const settingsOf = (clientId) => {
  const s = db.prepare('SELECT * FROM outreach_sending WHERE client_id = ?').get(clientId);
  return { client_id: Number(clientId), mode: s?.mode || 'off', mailbox_ids: ids(s?.mailbox_ids), per_mailbox: s?.per_mailbox ?? 2, since: s?.since || null };
};

/** Mailboxes this client's outreach may use: its own and the agency's. */
const allowedMailboxes = (clientId) => db.prepare(`
  SELECT m.*, c.name AS owner_name, c.outbound_enabled AS owner_on, s.sending_tool AS owner_tool, s.paused AS owner_paused
  FROM outbound_mailboxes m JOIN crm_clients c ON c.id = m.client_id LEFT JOIN outbound_settings s ON s.client_id = m.client_id
  WHERE m.is_active = 1 AND m.purpose = 'cold' AND m.client_id IN (?, ?) ORDER BY (m.client_id = ?) DESC, m.id
`).all(clientId, agencyId(), clientId);

/** Why a mailbox can't send outreach now, or null. Its inbox is only read while its owner's Outbound is on. */
function mailboxProblem(m) {
  if (!m.password_enc) return 'has no password saved';
  if (!m.owner_on || m.owner_tool !== 'titan') return `needs Outbound switched on for ${m.owner_name}`;
  if (m.owner_paused) return `is paused in ${m.owner_name}'s Outbound`;
  if (m.last_poll_error) return 'can\'t read its inbox, so replies would be missed';
  return null;
}

const outreachToday = (mailboxId, now) => db.prepare(`
  SELECT COUNT(*) n FROM outreach_messages WHERE mailbox_id = ? AND direction = 'out' AND kind IN ('sent', 'sending') AND created_at >= ?
`).get(mailboxId, sqlTime(istDayStart(now))).n;

const logMessage = (row) => db.prepare(`
  INSERT INTO outreach_messages (client_id, prospect_id, mailbox_id, follow_up, direction, kind, message_id, from_email, to_email, subject, body, error, sample, alert_status, created_at)
  VALUES (@client_id, @prospect_id, @mailbox_id, @follow_up, @direction, @kind, @message_id, @from_email, @to_email, @subject, @body, @error, @sample, @alert_status, @created_at)
`).run({ mailbox_id: null, follow_up: 0, message_id: null, from_email: null, to_email: null, subject: null, body: null, error: null, sample: 0, alert_status: null, ...row }).lastInsertRowid;

// ------------------------------------------------------------ what goes out by itself

/** Whether the Ops Center sends this one, as opposed to the person it is assigned to. */
export function isAutomatic(p, s = settingsOf(p.client_id)) {
  if (s.mode === 'off' || p.by_hand || p.kind === 'quote_request' || p.send_error) return false;
  if (!EMAIL_RE.test(p.contact_email || '') || !s.since || !p.approved_at || p.approved_at < s.since) return false;
  // No page of ours to offer yet: a person sends it once the page is published.
  if (!p.our_url && p.kind !== 'article_pitch') return false;
  // A follow-up goes out only where the first email did, so it stays one conversation.
  if (p.status === 'follow_up_to_send') return !!p.mailbox_id;
  return ['to_send', 'client_review'].includes(p.status) && !p.sent_at;
}

const waiting = (clientId, s) => db.prepare(`
  SELECT * FROM outreach_prospects WHERE client_id = ? AND status IN ('to_send', 'follow_up_to_send') ORDER BY (status = 'follow_up_to_send') DESC, approved_at, id
`).all(clientId).filter((p) => isAutomatic(p, s));

/** Why this address must not get it: { stop } hands it to a person, { wait } tries again later. */
function blocked(p, mailbox, now) {
  const email = normEmail(p.contact_email);
  if (isSuppressed(p.client_id, email) || isSuppressed(mailbox.client_id, email)) return { stop: 'They are on the do-not-contact list' };
  const block = sendBlock(p.client_id, email, p.site_domain);
  if (block?.stop) return { stop: `Not sent: ${block.stop}` };
  const recent = db.prepare(`SELECT 1 FROM outreach_messages WHERE to_email = ? AND direction = 'out' AND kind = 'sent' AND sample = 0 AND prospect_id != ? AND created_at >= ?`)
    .get(email, p.id, sqlTime(new Date(now.getTime() - SAME_ADDRESS_DAYS * 86400000)));
  return recent ? { wait: true } : null;
}

function buildEmail(p, mailbox) {
  const followUp = p.status === 'follow_up_to_send';
  const earlier = followUp ? db.prepare("SELECT message_id, subject FROM outreach_messages WHERE prospect_id = ? AND direction = 'out' AND kind = 'sent' AND sample = 0 ORDER BY id").all(p.id) : [];
  const lines = emailFooter(getOutboundSettings(mailbox.client_id), { name: mailbox.from_name, title: mailbox.from_title }).split('\n');
  // From the agency's mailbox for a client: say so.
  if (mailbox.client_id !== p.client_id) lines.splice(1, 0, `Writing for ${oneLine(db.prepare('SELECT name FROM crm_clients WHERE id = ?').get(p.client_id)?.name)}`);
  const footer = lines.join('\n');
  return {
    from: `"${mailbox.from_name.replace(/"/g, '')}" <${mailbox.email}>`,
    to: normEmail(p.contact_email),
    subject: oneLine(earlier.length ? `Re: ${earlier[0].subject.replace(/^(re:\s*)+/i, '')}` : p.email_subject),
    text: `${p.email_body.trim()}\n\n${footer}`,
    html: emailHtml(p.email_body, footer),
    headers: { 'List-Unsubscribe': `<mailto:${mailbox.email}?subject=unsubscribe>` },
    messageId: `<${crypto.randomUUID()}@${normDomain(mailbox.email) || 'localhost'}>`,
    ...(earlier.length ? { inReplyTo: earlier.at(-1).message_id, references: earlier.map((e) => e.message_id) } : {}),
  };
}

/** Just before it goes: why the email is no longer true, or null. */
async function linkProblem(p) {
  if (!p.dead_url) return null;
  const state = await deadLinkState(p.dead_url);
  if (state === 'works') return 'Not sent: the link this email calls dead works now';
  return state === 'unsure' ? 'Not sent: we could not confirm the link is still dead. Open it and check' : null;
}

const handToPerson = (p, why) => db.prepare("UPDATE outreach_prospects SET send_error = ?, updated_at = datetime('now') WHERE id = ?").run(String(why).slice(0, 300), p.id);
const asMessage = (p, mailbox, email, now) => ({
  client_id: p.client_id, prospect_id: p.id, mailbox_id: mailbox.id, follow_up: p.status === 'follow_up_to_send' ? 1 : 0, direction: 'out',
  message_id: email.messageId, from_email: mailbox.email, to_email: email.to, subject: email.subject, body: email.text, created_at: sqlTime(now),
});

async function transmit(mailbox, email) {
  const t = await openTransport(mailbox);
  try { return await t.sendMail(email); } finally { t.close?.(); }
}

async function sendOne(p, mailbox, now) {
  const email = buildEmail(p, mailbox);
  // Logged before it goes: if the server stops halfway, it is never sent twice.
  const id = logMessage({ ...asMessage(p, mailbox, email, now), kind: 'sending' });
  try {
    const info = await transmit(mailbox, email);
    db.transaction(() => {
      db.prepare("UPDATE outreach_messages SET kind = 'sent', message_id = ? WHERE id = ?").run(info?.messageId || email.messageId, id);
      db.prepare(`
        UPDATE outreach_prospects SET status = 'sent', sent_at = ?, mailbox_id = ?, send_failures = 0,
          follow_up_count = follow_up_count + ?, updated_at = datetime('now') WHERE id = ? AND status = ?
      `).run(sqlTime(now), mailbox.id, p.status === 'follow_up_to_send' ? 1 : 0, p.id, p.status);
    })();
    return 'sent';
  } catch (err) {
    const why = mailError(err).slice(0, 300);
    db.prepare("UPDATE outreach_messages SET kind = 'failed', error = ? WHERE id = ?").run(why, id);
    if (isHardBounce(err)) addressFailed(p, mailbox, why);
    else {
      db.prepare('UPDATE outreach_prospects SET send_failures = send_failures + 1 WHERE id = ?').run(p.id);
      if (p.send_failures + 1 >= MAX_FAILURES) handToPerson(p, `Sending failed ${MAX_FAILURES} times: ${why}`);
    }
    return 'failed';
  }
}

/** One pass for one client: in test, writes every waiting email once; live, at most one email per mailbox. */
export async function sendOutreachFor(clientId, now = new Date()) {
  const s = settingsOf(clientId);
  const out = { client_id: Number(clientId), sent: 0, dry_run: 0, failed: 0, reason: null };
  if (s.mode === 'off') { out.reason = 'off'; return out; }
  const boxes = allowedMailboxes(clientId).filter((m) => s.mailbox_ids.includes(m.id));
  const queue = waiting(clientId, s);

  if (s.mode === 'test' || forcedDryRun()) {
    for (const [i, p] of queue.entries()) {
      const box = boxes.find((m) => m.id === p.mailbox_id) || boxes[i % boxes.length];
      if (!box || db.prepare("SELECT 1 FROM outreach_messages WHERE prospect_id = ? AND kind = 'dry_run' AND follow_up = ? AND created_at >= ?").get(p.id, p.status === 'follow_up_to_send' ? 1 : 0, p.approved_at)) continue;
      const problem = await linkProblem(p);
      if (problem) { handToPerson(p, problem); continue; }
      logMessage({ ...asMessage(p, box, buildEmail(p, box), now), kind: 'dry_run' });
      out.dry_run++;
    }
    return out;
  }

  if (!isSendingWindow(now)) { out.reason = 'outside sending hours'; return out; }
  if (!outreachCc().length) { out.reason = 'nobody is set to hear about replies'; return out; }
  const ready = boxes.filter((m) => !mailboxProblem(m))
    .map((m) => ({ m, used: outreachToday(m.id, now), total: sentToday(m.id, now), cap: dailyCap(m, getOutboundSettings(m.client_id).daily_cap_per_mailbox, now) }))
    .filter((x) => x.used < s.per_mailbox && x.total < x.cap && (!x.m.next_send_at || x.m.next_send_at <= now.toISOString()))
    .sort((a, b) => a.used - b.used);
  const taken = new Set();
  for (const { m } of ready) {
    for (const p of queue) {
      if (taken.has(p.id) || (p.status === 'follow_up_to_send' && p.mailbox_id !== m.id)) continue;
      const problem = await linkProblem(p);
      // Read again: someone may have taken it over, or a reply may have come in, during the last send or the link check.
      const fresh = db.prepare('SELECT * FROM outreach_prospects WHERE id = ?').get(p.id);
      if (!fresh || fresh.status !== p.status || !isAutomatic(fresh, s)) { taken.add(p.id); continue; }
      if (db.prepare("SELECT 1 FROM outreach_messages WHERE prospect_id = ? AND kind = 'sending'").get(p.id)) {
        handToPerson(p, 'The server stopped while sending this. Check the mailbox\'s Sent folder before sending it again');
        taken.add(p.id);
        continue;
      }
      if (problem) { handToPerson(p, problem); taken.add(p.id); continue; }
      const block = blocked(fresh, m, now);
      if (block) { if (block.stop) handToPerson(p, block.stop); taken.add(p.id); continue; }
      taken.add(p.id);
      // Before sending, so nothing else uses this mailbox meanwhile. Outbound keeps to the same gap.
      db.prepare('UPDATE outbound_mailboxes SET next_send_at = ? WHERE id = ?').run(new Date(now.getTime() + randomGapMs()).toISOString(), m.id);
      out[await sendOne(fresh, m, now)]++;
      break;
    }
  }
  return out;
}

let ticking = false;
/** Scheduler: every minute, before Outbound's own pass. */
export async function runOutreachSendTick(now = new Date()) {
  if (ticking) return [];
  ticking = true;
  try {
    const results = [];
    for (const { client_id: id } of db.prepare("SELECT s.client_id FROM outreach_sending s JOIN crm_clients c ON c.id = s.client_id WHERE s.mode != 'off' AND c.is_active = 1").all()) {
      try { results.push(await sendOutreachFor(id, now)); } catch (err) { console.error(`[OUTREACH-SEND] Client #${id} failed:`, err.message); }
    }
    return results;
  } finally { ticking = false; }
}

// ------------------------------------------------------------ answers

/** Never write to this address again, from either client. */
function suppress(p, mailboxClientId, email, reason) {
  for (const id of new Set([p.client_id, mailboxClientId])) addSuppression(id, [email], { reason, source: 'outreach' });
}
function addressFailed(p, mailbox, why) {
  suppress(p, mailbox.client_id, p.contact_email, 'bounced');
  db.prepare("UPDATE outreach_prospects SET status = 'lost', reply_note = ?, updated_at = datetime('now') WHERE id = ?").run(`The address does not work: ${why}`.slice(0, 500), p.id);
}

const OPEN = ['sent', 'follow_up_to_approve', 'follow_up_to_send'];

/**
 * One inbound email, if it is about outreach: matched by the email it answers,
 * or with `bySender` by who wrote it. Returns null when it is not ours.
 */
export function applyOutreachInbound(mailbox, msg, now = new Date(), { bySender = false } = {}) {
  const kind = classifyInbound(msg);
  const thread = [...(kind.ids || []), ...[msg.inReplyTo, ...(msg.references || [])].filter(Boolean).flatMap((v) => String(v).match(MSGID_RE) || [])];
  const from = normEmail(msg.fromAddress);
  let sent = null;
  if (!bySender) {
    for (const id of thread) {
      sent = db.prepare("SELECT * FROM outreach_messages WHERE mailbox_id = ? AND direction = 'out' AND message_id = ? AND kind IN ('sent', 'sample', 'sending')").get(mailbox.id, id);
      if (sent) break;
    }
  } else {
    const email = kind.type === 'bounce' ? normEmail(kind.email) : from;
    sent = email && db.prepare("SELECT * FROM outreach_messages WHERE mailbox_id = ? AND direction = 'out' AND kind = 'sent' AND to_email = ? ORDER BY id DESC").get(mailbox.id, email);
  }
  if (!sent) return null;
  if (msg.messageId && db.prepare("SELECT 1 FROM outreach_messages WHERE mailbox_id = ? AND direction = 'in' AND message_id = ?").get(mailbox.id, msg.messageId)) return { type: 'duplicate' };
  const p = db.prepare('SELECT * FROM outreach_prospects WHERE id = ?').get(sent.prospect_id);
  const words = (ownWords(msg.text) || String(msg.text || '')).trim();
  db.transaction(() => {
    logMessage({
      client_id: p.client_id, prospect_id: p.id, mailbox_id: mailbox.id, direction: 'in', kind: kind.type, message_id: msg.messageId || null, from_email: from || null,
      subject: String(msg.subject || '').slice(0, 300), body: words.slice(0, 5000), sample: sent.sample, alert_status: kind.type === 'reply' && from ? 'pending' : null, created_at: sqlTime(now),
    });
    if (sent.sample || kind.type === 'auto_reply') return;
    if (kind.type === 'bounce') { if (OPEN.includes(p.status)) addressFailed(p, mailbox, oneLine(msg.subject)); return; }
    if (kind.type === 'unsubscribe') {
      for (const e of new Set([from, normEmail(sent.to_email)].filter(Boolean))) suppress(p, mailbox.client_id, e, 'unsubscribed');
      db.prepare("UPDATE outreach_prospects SET status = CASE WHEN status = 'won' THEN 'won' ELSE 'lost' END, reply_note = 'Asked us not to email again', updated_at = datetime('now') WHERE id = ?").run(p.id);
      return;
    }
    db.prepare(`UPDATE outreach_prospects SET status = CASE WHEN status IN (${OPEN.map(() => '?').join(',')}) THEN 'replied' ELSE status END, reply_note = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(...OPEN, oneLine(words).slice(0, 500), p.id);
  })();
  return { type: kind.type, prospect_id: p.id };
}

/** The email to the team. Only the website is in Reply-To, so a colleague's address is not shown to it by accident. */
export function buildReplyAlert(m, to) {
  const answered = db.prepare("SELECT subject, body FROM outreach_messages WHERE prospect_id = ? AND direction = 'out' AND kind IN ('sent', 'sample') AND sample = ? AND id < ? ORDER BY id DESC LIMIT 1").get(m.prospect_id, m.sample, m.id);
  const text = [
    m.sample ? 'This is the answer to a sample email. No website was contacted.' : `Pressing Reply writes to ${m.from_email} from your own address. To answer as the sender, open ${m.mailbox}.`,
    '',
    `Website: ${m.site_domain}`,
    `For: ${m.client_name}`,
    `Their page: ${m.page_url}`,
    '', 'Their message:', '', m.body || '(No readable text. Open the mailbox to see it.)',
    ...(answered ? ['', '----', 'The email they answered:', '', `Subject: ${answered.subject}`, '', answered.body] : []),
    '', '----', m.sample ? '' : 'The follow-up is stopped. When their link is live, mark it in Manual tasks, Outreach.',
  ].join('\n');
  return { to, replyTo: m.from_email, subject: oneLine(`${m.sample ? 'Sample: ' : ''}${m.site_domain} replied: ${m.subject || ''}`).slice(0, 200), text };
}

let alerting = false;
/** Scheduler, after the inboxes are read. A failed alert is tried again, later each time. */
export async function sendOutreachAlerts(now = new Date()) {
  const out = { sent: 0, failed: 0 };
  const to = outreachCc();
  if (alerting || !to.length) return out;
  alerting = true;
  try {
    const due = db.prepare(`
      SELECT m.*, p.site_domain, p.page_url, c.name AS client_name, b.email AS mailbox, b.client_id AS owner_id
      FROM outreach_messages m JOIN outreach_prospects p ON p.id = m.prospect_id JOIN crm_clients c ON c.id = m.client_id LEFT JOIN outbound_mailboxes b ON b.id = m.mailbox_id
      WHERE m.alert_status = 'pending' AND (m.alert_next_at IS NULL OR m.alert_next_at <= ?) ORDER BY m.id LIMIT 20
    `).all(now.toISOString());
    for (const m of due) {
      try {
        await sendTeamMail(buildReplyAlert(m, to), { clientId: m.owner_id ?? m.client_id, mailboxId: m.mailbox_id });
        db.prepare("UPDATE outreach_messages SET alert_status = 'sent', alert_attempts = alert_attempts + 1, alert_error = NULL WHERE id = ?").run(m.id);
        out.sent++;
      } catch (err) {
        const wait = Math.min(RETRY_MAX, RETRY_MIN * 2 ** Math.min(m.alert_attempts, 10));
        db.prepare('UPDATE outreach_messages SET alert_attempts = alert_attempts + 1, alert_next_at = ?, alert_error = ? WHERE id = ?').run(new Date(now.getTime() + wait * 60000).toISOString(), String(err.message).slice(0, 300), m.id);
        console.warn(`[OUTREACH-SEND] Reply alert #${m.id} failed:`, err.message);
        out.failed++;
      }
    }
  } finally { alerting = false; }
  return out;
}

// ------------------------------------------------------------ the page

/** What the Outreach section shows for one client. */
export function sendingState(clientId, now = new Date()) {
  const s = settingsOf(clientId);
  const mailboxes = allowedMailboxes(clientId).map((m) => ({
    id: m.id, email: m.email, from_name: m.from_name, owner: m.owner_name, picked: s.mailbox_ids.includes(m.id), starts: m.start_date, problem: mailboxProblem(m), sent_today: outreachToday(m.id, now),
  }));
  const picked = mailboxes.filter((m) => m.picked);
  const missing = [];
  if (!picked.length) missing.push('Pick at least one mailbox');
  for (const m of picked) if (m.problem) missing.push(`${m.email} ${m.problem}`);
  if (!outreachCc().length) missing.push('Add who hears about replies');
  return { mode: s.mode, forced_test: s.mode === 'live' && forcedDryRun(), per_mailbox: s.per_mailbox, mailboxes, missing, waiting: waiting(clientId, s).length };
}

/** Admin only (the route checks): { mode?, mailbox_ids?, per_mailbox? }. */
export function saveSending(clientId, body = {}, by = 'admin') {
  if (!db.prepare('SELECT 1 FROM crm_clients WHERE id = ?').get(clientId)) return { status: 404, error: 'Client not found' };
  const s = settingsOf(clientId);
  const mode = body.mode ?? s.mode;
  if (!MODES.includes(mode)) return { status: 400, error: 'Sending is off, test or live' };
  const allowed = new Set(allowedMailboxes(clientId).map((m) => m.id));
  const picked = body.mailbox_ids === undefined ? s.mailbox_ids.filter((id) => allowed.has(id)) : [...new Set((Array.isArray(body.mailbox_ids) ? body.mailbox_ids : []).map(Number))];
  if (picked.some((id) => !allowed.has(id))) return { status: 400, error: 'That mailbox can\'t be used for this client' };
  const per = body.per_mailbox === undefined ? s.per_mailbox : Number(body.per_mailbox);
  if (!Number.isInteger(per) || per < 1 || per > 10) return { status: 400, error: 'Emails a day per mailbox must be 1 to 10' };
  return db.transaction(() => {
    db.prepare(`
      INSERT INTO outreach_sending (client_id, mode, mailbox_ids, per_mailbox, since, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(client_id) DO UPDATE SET mode = excluded.mode, mailbox_ids = excluded.mailbox_ids, per_mailbox = excluded.per_mailbox, since = excluded.since, updated_by = excluded.updated_by, updated_at = excluded.updated_at
    `).run(clientId, mode, JSON.stringify(picked), per, mode === 'off' ? null : s.since || sqlTime(new Date()), String(by).slice(0, 80));
    const state = sendingState(clientId);
    if (mode !== 'off' && (mode === 'live' ? state.missing.length : !picked.length)) {
      // Undo: what was there before stays.
      db.prepare('UPDATE outreach_sending SET mode = ?, mailbox_ids = ?, per_mailbox = ?, since = ? WHERE client_id = ?').run(s.mode, JSON.stringify(s.mailbox_ids), s.per_mailbox, s.since, clientId);
      return { status: 400, error: state.missing.join('. ') };
    }
    return { status: 200, state };
  })();
}

/** A person sends this one: the Ops Center leaves it alone. */
export function takeByHand(id) {
  const r = db.prepare("UPDATE outreach_prospects SET by_hand = 1, updated_at = datetime('now') WHERE id = ? AND status IN ('to_send', 'follow_up_to_send') AND NOT EXISTS (SELECT 1 FROM outreach_messages WHERE prospect_id = outreach_prospects.id AND kind = 'sending')").run(id);
  return r.changes ? { status: 200 } : { status: 409, error: 'It is being sent, or is no longer waiting to be sent' };
}

/** Send one real email with this prospect's words to a colleague on the staff list. Nothing about the prospect changes. */
export async function sendSample(id, to, now = new Date()) {
  const p = db.prepare('SELECT * FROM outreach_prospects WHERE id = ?').get(id);
  if (!p) return { status: 404, error: 'Prospect not found' };
  if (!p.email_subject || !p.email_body) return { status: 400, error: 'The email needs a subject and a body' };
  const address = outreachCc().find((e) => normEmail(e) === normEmail(to));
  if (!address) return { status: 400, error: 'A sample only goes to someone on the staff list' };
  const s = settingsOf(p.client_id);
  const box = allowedMailboxes(p.client_id).find((m) => s.mailbox_ids.includes(m.id) && !mailboxProblem(m));
  if (!box) return { status: 400, error: 'Pick a working mailbox first' };
  if (forcedDryRun()) return { status: 409, error: 'This server never sends real email' };
  const email = buildEmail({ ...p, status: 'to_send', contact_email: address }, box);
  try {
    const info = await transmit(box, email);
    logMessage({ ...asMessage({ ...p, status: 'to_send' }, box, email, now), kind: 'sample', sample: 1, message_id: info?.messageId || email.messageId });
    return { status: 200, from: box.email };
  } catch (err) { return { status: 502, error: `Not sent: ${mailError(err).slice(0, 200)}` }; }
}

/** Every outreach email kept for these prospects, by prospect. */
export function messagesFor(prospectIds) {
  const out = {};
  if (!prospectIds.length) return out;
  const rows = db.prepare(`
    SELECT id, prospect_id, direction, kind, follow_up, from_email, to_email, subject, body, error, created_at FROM outreach_messages
    WHERE sample = 0 AND prospect_id IN (SELECT value FROM json_each(?)) ORDER BY id
  `).all(JSON.stringify(prospectIds));
  for (const { prospect_id: p, ...m } of rows) (out[p] ??= []).push(m);
  return out;
}
