/**
 * What the Outbound tab says at a glance, worked out from what it has loaded:
 * the one next step, each mailbox's state in a few words, and whether it is
 * time to contact more companies. No React, so it can be tested on its own
 * (src/tests/outbound_layout.test.js).
 */
export const todayIst = (now = new Date()) => new Date(now.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
export const shortDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const AUTH_ERROR = /\b535\b|auth|login|credential|password/i;

/** "SMTP ok; IMAP failed: why" as the server stores it, split per server. */
export function testParts(result) {
  const m = /^SMTP ([\s\S]*?)(?:; IMAP ([\s\S]*))?$/.exec(result || '');
  const part = (t) => (!t ? null : t === 'ok' ? { ok: true } : { ok: false, why: t.replace(/^failed: /, '') });
  return { smtp: part(m?.[1]), imap: part(m?.[2]) };
}

/** One mailbox as { text, tone }: tone is bad (needs fixing), warn, ok or off. */
export function mailboxStatus(m, now = new Date()) {
  const t = testParts(m.last_test_result);
  const why = [t.smtp?.why, t.imap?.why, m.last_poll_error].filter(Boolean).join(' ');
  if (!m.has_password) return { text: 'Password missing', tone: 'bad' };
  if (why) return { text: AUTH_ERROR.test(why) ? 'Password refused' : 'Can\'t connect', tone: 'bad' };
  if (!m.is_active) return { text: 'Not in use', tone: 'off' };
  if (!t.smtp || !t.imap) return { text: 'Not tested', tone: 'warn' };
  if (m.start_date > todayIst(now)) return { text: `Ready, starts ${shortDay(m.start_date)}`, tone: 'ok' };
  return { text: `Working, ${m.sent_today} of ${m.cap_today} today`, tone: 'ok' };
}
export const brokenMailboxes = (sending) => (sending?.mailboxes || []).filter(m => mailboxStatus(m).tone === 'bad');

/** { tone, text } once there is enough to judge (100 contacted), or bounces or spam complaints at any time. */
export function growthAdvice({ stats, settings, events = [] }) {
  if (!stats) return null;
  if (events.some(e => e.type === 'complaint')) return { tone: 'bad', text: 'Someone marked an email as spam. Pause sending and check the list and the emails.' };
  if (stats.bounce_rate > 2) return { tone: 'bad', text: `Bounces are ${stats.bounce_rate}%, over the 2% limit. Pause sending and check the list and the domains.` };
  if (stats.contacted < 100) return null;
  const now = settings?.weekly_new_prospects ?? 30;
  if (stats.reply_rate >= 3) {
    return now < 50
      ? { tone: 'ok', text: `Time to increase: ${stats.reply_rate}% reply and bounces are low. Go from ${now} to 50 new companies a week in Outbound setup, if you can keep up with the replies.` }
      : { tone: 'ok', text: `${stats.reply_rate}% reply and you are at 50 new companies a week. To send more, add mailboxes.` };
  }
  return { tone: 'warn', text: `Hold at ${now} new companies a week: ${stats.reply_rate}% reply. Improve the emails before contacting more.` };
}

/** A draft someone has to approve, or a reply Claude left to a person. */
export const draftWaiting = (l) => !l.reply_taken_by && ['waiting', 'person', 'failed'].includes(l.reply_draft?.status) && !l.reply_draft.auto_send_at;
/** Replied and still without an answer: not one we answered, one that needs none, or one Claude is writing now. */
const unanswered = (l) => draftWaiting(l) || (['replied', 'positive'].includes(l.status) && !['sent', 'no_reply', 'queued', 'sending'].includes(l.reply_draft?.status) && !l.reply_draft?.auto_send_at);

/**
 * The one thing to do next: { title, detail, missing?, action? }. An action
 * opens a tab (with a lead view) or runs a card. Replies come first, because a
 * person is waiting; finding more companies comes last.
 */
export function nextStep({ cards = [], stats, sending, leads = null, now = new Date() }) {
  if (!stats) return null;
  const by = stats.by_status;
  const find = cards.find(c => c.key === 'outbound_prospects');
  const open = (label, tab, view) => ({ type: 'open', label, tab, view });
  const drafts = (leads || []).filter(l => draftWaiting(l) && l.reply_draft.status === 'waiting').length;
  if (drafts) return { title: `Approve ${plural(drafts, 'answer')}`, detail: 'Claude drafted them. Read each one, then send it.', action: open('See answers', 'leads', 'replied') };
  const waiting = leads ? leads.filter(unanswered).length : by.replied + by.positive;
  if (waiting) return { title: `Answer ${plural(waiting, 'reply', 'replies')}`, detail: `They are waiting for a person.${sending?.reply_alerts?.problems?.length ? ' An alert email failed: see Mailboxes.' : ''}`, action: open('See replies', 'leads', 'replied') };
  if (by.to_approve) return { title: `Approve ${plural(by.to_approve, 'lead')}`, detail: 'Read each one, then approve or reject it.', action: open('Review leads', 'leads', 'to_approve') };
  if (find?.live_run) {
    return { title: 'Finding prospects', detail: find.live_run.status === 'queued' ? 'Waiting for the Mac to start. You can leave this page.' : 'This can take up to 35 minutes. You can leave this page.' };
  }
  if (by.approved) {
    const ready = plural(by.approved, 'approved lead');
    if (sending && sending.sending_tool !== 'titan') return { title: `Send ${ready}`, detail: 'Download them for your sending tool.', action: open('See approved leads', 'leads', 'approved') };
    if (sending?.missing.length) return { title: 'Finish the sending setup', detail: `${ready} waiting.`, missing: sending.missing, action: open('Open mailboxes', 'mailboxes') };
    if (sending?.paused) return { title: 'Sending is paused', detail: `${ready} waiting.`, action: open('Open mailboxes', 'mailboxes') };
    if (sending?.dry_run) {
      const starts = sending.mailboxes.filter(m => m.is_active).map(m => m.start_date).sort()[0];
      const later = starts && starts > todayIst(now);
      return { title: later ? `Sending can start on ${shortDay(starts)}` : 'Check the dry run, then turn it off', detail: `${ready} waiting. Nothing is sent while dry run is on.`, action: open('Open mailboxes', 'mailboxes') };
    }
  }
  if (find?.missing.length) return { title: 'Finish the setup', detail: 'Needed before finding prospects:', missing: find.missing.map(m => (m.where ? `${m.label} (${m.where})` : m.label)) };
  const none = !Object.values(by).some(Boolean);
  if (find?.ready && (none || find.due)) {
    return { title: none ? 'Find your first prospects' : 'Find more prospects', detail: 'Finds companies and drafts their emails. Nothing is sent.', action: { type: 'run', label: 'Find prospects', card: find.key } };
  }
  return { title: 'Nothing needs you right now', detail: by.in_sequence ? `${plural(by.in_sequence, 'company', 'companies')} in sequence. Replies will show here.` : 'New leads and replies will show here.' };
}
