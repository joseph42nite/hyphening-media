import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import db from '../../database.js';
import * as ob from '../services/coldOutbound.js';
import * as titan from '../services/outboundTitan.js';
import * as al from '../services/outboundAlerts.js';
import * as rp from '../services/outboundReplies.js';
import * as me from '../services/outboundMeetingEmails.js';
import { acceptedInvite } from '../services/outboundMeeting.js';

// One transaction rolled back at the end; nothing reaches a mail server.
const saved = { key: process.env.OUTBOUND_MAILBOX_KEY, dry: process.env.OUTBOUND_DRY_RUN };
let mail;
beforeAll(() => {
  process.env.OUTBOUND_MAILBOX_KEY = 'c'.repeat(64);
  delete process.env.OUTBOUND_DRY_RUN;
  db.exec('BEGIN');
  for (const t of ['outbound_messages', 'outbound_events']) db.prepare(`UPDATE ${t} SET alert_status = NULL`).run();
});
afterAll(() => {
  db.exec('ROLLBACK');
  for (const [k, v] of [['OUTBOUND_MAILBOX_KEY', saved.key], ['OUTBOUND_DRY_RUN', saved.dry]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
beforeEach(() => {
  db.prepare("UPDATE outbound_meeting_emails SET status = 'skipped' WHERE status = 'pending'").run();
  db.prepare("UPDATE outbound_leads SET status = 'lost' WHERE status = 'meeting_booked'").run(); // earlier tests' calls
  db.prepare("UPDATE outbound_events SET alert_status = NULL WHERE alert_status = 'pending'").run();
  al._setSender(null);
  mail = vi.fn(async () => ({ messageId: `<sent${Math.random()}@x>` }));
  titan._setFactories({ transport: async () => ({ sendMail: mail }) });
});

const NOW = new Date('2027-01-18T05:30:00Z'); // Monday 11:00 in India
const TUE_3PM = '2027-01-19T09:30:00.000Z';
const WED_3PM = '2027-01-20T09:30:00.000Z';
const ist = (s) => new Date(`${s}:00+05:30`);
const min = (m) => new Date(NOW.getTime() + m * 60000);

let n = 0;
/** A lead whose call is booked by email for `at`. */
async function booked({ at = TUE_3PM, hours = {}, phone = ' 98450 12345' } = {}) {
  n++;
  const c = Number(db.prepare("INSERT INTO crm_clients (name, client_type, website_url, client_group, outbound_enabled) VALUES (?, 'marketing', 'https://mainco.test', 'b2b_services', 1)").run(`Meeting emails ${n} ${Math.random()}`).lastInsertRowid);
  ob.saveOutboundSettings(c, { sending_domains: 'getmainco.test', sending_tool: 'titan', postal_address: 'Bengaluru' }, 'test');
  titan.setSendSwitches(c, { dry_run: false, meeting_alert_emails: 'joe@mainco.test, dee@mainco.test' }, 'test');
  const mb = titan.saveMailbox(c, { email: `j${n}@getmainco.test`, from_name: 'Joe', from_title: 'Partner', password: 'pw' }).mailbox.id;
  rp.saveReplySettings(c, { hours: { days: [1, 2, 3, 4, 5], from: '11:00', to: '17:00', minutes: 20, notice_hours: 24, how: 'phone', ...hours }, on: true }, 'test', min(-1440));
  const email = `dr@clinicme${n}.test`;
  ob.addLeadsFromRun(c, null, [{ company: `Clinic ${n}`, domain: `clinicme${n}.test`, contact_email: email, contact_name: 'Dr Rao', sequence: [{ day: 0, subject: 'your clinic', body: 'Hello' }] }]);
  const lead = db.prepare('SELECT * FROM outbound_leads WHERE contact_email = ?').get(email);
  const inbound = (text, o = {}, when = NOW) => titan.applyInbound(c, mb, { messageId: `<in${Math.random()}@x>`, fromAddress: email, subject: 'Re: your clinic', text, ...o }, when);
  const book = async (slot, when = NOW) => {
    inbound(`That time is good.${phone}`, {}, when);
    rp.refreshReplies(when);
    const run = { id: 700000 + n * 10 + Math.floor(Math.random() * 9), client_id: c };
    rp.replyJob(c, run.id, { now: when });
    const id = db.prepare('SELECT MAX(id) id FROM outbound_replies WHERE lead_id = ?').get(lead.id).id;
    rp.saveReplyDrafts(run, [{ draft_id: id, category: 'meeting', body: '{{meeting}} works.', book_at: slot }], when);
    expect((await rp.sendReply(c, id, {}, 'joe', when)).status).toBe(200);
    return mail.mock.calls.at(-1)[0].icalEvent.content;
  };
  const invite = await book(at);
  mail.mockClear();
  return { c, mb, lead, email, inbound, book, invite };
}
/** What Google sends back when they press Yes (or No): our own invite, answered. */
function answer(invite, { partstat = 'ACCEPTED', encoding = '7bit' } = {}) {
  const ics = invite.replace(/\r\n[ \t]/g, '').replace('METHOD:REQUEST', 'METHOD:REPLY').replace('PARTSTAT=NEEDS-ACTION', `PARTSTAT=${partstat}`);
  const body = encoding === 'base64' ? Buffer.from(ics).toString('base64').replace(/(.{76})/g, '$1\r\n')
    : encoding === 'quoted-printable' ? ics.replace(/=/g, '=3D') : ics;
  return ['Content-Type: multipart/mixed; boundary="b1"', '', '--b1', 'Content-Type: multipart/alternative; boundary="b2"', '', '--b2', 'Content-Type: text/plain; charset="UTF-8"', '', 'Dr Rao has accepted this invitation.',
    '--b2', 'Content-Type: text/calendar; charset="UTF-8"; method=REPLY', `Content-Transfer-Encoding: ${encoding}`, '', body, '--b2--', '--b1--'].join('\r\n');
}
const yes = (s, o, when = min(5)) => s.inbound('', { subject: 'Accepted: Clinic and Co', raw: answer(s.invite, o) }, when);
const rows = (leadId) => db.prepare('SELECT kind, meeting_at, status, reason FROM outbound_meeting_emails WHERE lead_id = ? ORDER BY id').all(leadId);

describe('reading the answer to an invite', () => {
  it('knows a Yes in every encoding, and nothing else', async () => {
    const s = await booked();
    for (const encoding of ['7bit', 'base64', 'quoted-printable']) expect(acceptedInvite(answer(s.invite, { encoding }))).toMatchObject({ leadId: s.lead.id });
    for (const partstat of ['DECLINED', 'TENTATIVE', 'NEEDS-ACTION']) expect(acceptedInvite(answer(s.invite, { partstat }))).toBeNull();
    expect(acceptedInvite(answer(s.invite).replace('UID:outbound-meeting', 'UID:outbound-lead'))).toBeNull();
    for (const junk of ['', null, 'Content-Type: text/calendar', 'Hello']) expect(acceptedInvite(junk)).toBeNull();
  });
  it('does not take another lead or client\'s invite', async () => {
    const a = await booked(); const b = await booked();
    expect(me.noteAcceptance(b.c, answer(a.invite))).toBe(false);
    expect(me.noteAcceptance(a.c, answer(a.invite.replace(`outbound-meeting-${a.lead.id}-`, `outbound-meeting-${b.lead.id}-`)))).toBe(false);
  });
});

describe('the confirmation', () => {
  it('goes out once in the same thread, however often they press Yes', async () => {
    const s = await booked();
    expect(yes(s).type).toBe('auto_reply');
    yes(s);
    await Promise.all([me.sendMeetingEmails(min(6)), me.sendMeetingEmails(min(6))]);
    yes(s, {}, min(20));
    await me.sendMeetingEmails(min(21));
    expect(mail).toHaveBeenCalledTimes(1);
    const m = mail.mock.calls[0][0];
    expect(m).toMatchObject({ to: s.email, subject: 'Re: your clinic' });
    expect(m.text).toContain("Thank you, that's confirmed. I'll call you on Tuesday 19 January at 3:00 pm, India time, on 98450 12345.");
    expect(m.text).toMatch(/Joe, Partner\n/);
    expect(m.references.length).toBeGreaterThan(1);
    expect(titan.sentToday(s.mb, min(6))).toBe(0);
    const [shown] = me.withMeetingEmails(s.c, ob.listLeads(s.c));
    expect(shown.meeting_emails).toMatchObject({ accepted: true, confirmation: { status: 'sent' }, reminder: null });
  });
  it('waits while in dry run or paused, and is dropped after a day', async () => {
    const s = await booked();
    yes(s);
    titan.setSendSwitches(s.c, { dry_run: true });
    await me.sendMeetingEmails(min(6));
    titan.setSendSwitches(s.c, { dry_run: false, paused: true });
    await me.sendMeetingEmails(min(7));
    expect(mail).not.toHaveBeenCalled();
    expect(rows(s.lead.id)[0].status).toBe('pending');
    await me.sendMeetingEmails(min(24 * 60 + 10));
    expect(rows(s.lead.id)[0]).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/within a day/) });
  });
  it('is not sent for a time that was moved, after an opt-out, or when a person took over', async () => {
    const moved = await booked();
    yes(moved);
    await moved.book(WED_3PM, min(6));
    const out = await booked(); yes(out); out.inbound('unsubscribe', {}, min(6));
    const taken = await booked(); yes(taken); rp.takeLead(taken.c, taken.lead.id, true, 'dee');
    mail.mockClear();
    await me.sendMeetingEmails(min(7));
    expect(mail).not.toHaveBeenCalled();
    for (const s of [moved, out, taken]) expect(rows(s.lead.id)[0].status).toBe('skipped');
  });
  it('tries three times, then shows why on the lead', async () => {
    const s = await booked();
    yes(s);
    mail.mockRejectedValue(new Error('smtp down'));
    for (const m of [6, 8, 12, 14, 23, 60]) await me.sendMeetingEmails(min(m));
    expect(mail).toHaveBeenCalledTimes(3);
    expect(rows(s.lead.id)[0]).toMatchObject({ status: 'failed', reason: 'smtp down' });
  });
  it('asks for a number when there is none, and gives the link for a video call', async () => {
    const a = await booked({ phone: '' }); yes(a);
    const b = await booked({ hours: { how: 'video', place: 'https://meet.test/x' } }); yes(b);
    await me.sendMeetingEmails(min(6));
    const text = (to) => mail.mock.calls.map(([m]) => m).find((m) => m.to === to).text;
    expect(text(a.email)).toContain('What is the best number to reach you on?');
    expect(text(b.email)).toContain('The link is https://meet.test/x');
  });
});

describe('the reminder', () => {
  it('goes out once from 9 am on the day, whether or not they accepted', async () => {
    const s = await booked();
    for (const t of ['2027-01-18T15:00', '2027-01-19T08:59']) await me.sendMeetingEmails(ist(t));
    expect(mail).not.toHaveBeenCalled();
    for (const t of ['2027-01-19T09:00', '2027-01-19T09:01', '2027-01-19T12:00']) await me.sendMeetingEmails(ist(t));
    expect(mail).toHaveBeenCalledTimes(1);
    expect(mail.mock.calls[0][0].text).toContain('A quick reminder of our call today at 3:00 pm, India time. We have your number as 98450 12345.');
    expect(mail.mock.calls[0][0].to).toBe(s.email);
  });
  it('is left out in the last hour, when booked that day, or when it was lost or held', async () => {
    await booked();
    await me.sendMeetingEmails(ist('2027-01-19T14:05'));
    const same = await booked();
    db.prepare("UPDATE outbound_replies SET sent_at = '2027-01-19 03:00:00' WHERE lead_id = ?").run(same.lead.id);
    const lost = await booked(); ob.recordEvent(lost.c, { lead_id: lost.lead.id, type: 'lost' });
    const held = await booked(); ob.recordEvent(held.c, { lead_id: held.lead.id, type: 'meeting_held' });
    db.prepare("UPDATE outbound_leads SET status = 'lost' WHERE id NOT IN (?, ?, ?)").run(same.lead.id, lost.lead.id, held.lead.id);
    await me.sendMeetingEmails(ist('2027-01-19T10:00'));
    expect(mail).not.toHaveBeenCalled();
  });
  it('is left out when they wrote or declined after booking, and says so', async () => {
    const wrote = await booked(); wrote.inbound('Can we do Thursday instead?', {}, min(60));
    const no = await booked(); no.inbound('Declined', { subject: 'Declined: Clinic and Co', raw: answer(no.invite, { partstat: 'DECLINED' }) }, min(60));
    await me.sendMeetingEmails(ist('2027-01-19T09:00'));
    expect(mail).not.toHaveBeenCalled();
    for (const s of [wrote, no]) expect(rows(s.lead.id)).toEqual([expect.objectContaining({ kind: 'reminder', status: 'skipped', reason: expect.stringMatching(/wrote after the booking/) })]);
  });
  it('follows a moved call to its new day', async () => {
    const s = await booked();
    await s.book(WED_3PM, min(30));
    mail.mockClear();
    await me.sendMeetingEmails(ist('2027-01-19T09:00'));
    expect(mail).not.toHaveBeenCalled();
    await me.sendMeetingEmails(ist('2027-01-20T09:00'));
    expect(mail).toHaveBeenCalledTimes(1);
  });
  it('is not sent for a meeting entered by hand', async () => {
    const s = await booked();
    ob.recordEvent(s.c, { lead_id: s.lead.id, type: 'meeting_booked', meeting: { date: '2027-01-19', time: '16:00', minutes: 20, how: 'visit' }, notify: [] });
    await me.sendMeetingEmails(ist('2027-01-19T09:00'));
    expect(mail).not.toHaveBeenCalled();
  });
});

describe('the team\'s invite', () => {
  it('invites both people from the mailbox that sends it', async () => {
    const s = await booked();
    await al.sendAlerts(NOW);
    const m = mail.mock.calls.map(([x]) => x).find((x) => x.subject.startsWith('Meeting confirmed'));
    expect(m.icalEvent.method).toBe('REQUEST');
    expect(m.attachments).toEqual([]);
    expect(m.invite).toBeUndefined();
    const ics = m.icalEvent.content.replace(/\r\n /g, '');
    expect(ics).toContain(`:mailto:j${n}@getmainco.test`);
    expect(ics.match(/^ATTENDEE.*mailto:(joe|dee)@mainco\.test/gm)).toHaveLength(2);
    // Their own Yes is not the prospect's.
    expect(me.noteAcceptance(s.c, answer(m.icalEvent.content))).toBe(false);
  });
  it('uses a mailbox on the team\'s own domain first, else the next that works', async () => {
    const s = await booked();
    db.prepare("INSERT INTO outbound_mailboxes (client_id, email, from_name, password_enc, purpose) SELECT client_id, ?, 'Desk', password_enc, 'enquiry' FROM outbound_mailboxes WHERE id = ?").run(`desk${n}@mainco.test`, s.mb);
    mail.mockRejectedValueOnce(new Error('bad login'));
    await al.sendAlerts(NOW);
    const tries = mail.mock.calls.map(([x]) => x).filter((x) => x.subject.startsWith('Meeting confirmed'));
    expect(tries.map((x) => x.from.address)).toEqual([`desk${n}@mainco.test`, `j${n}@getmainco.test`]);
    expect(tries[1].icalEvent.content.replace(/\r\n /g, '')).toContain(`ORGANIZER;CN="${tries[1].from.name}":mailto:j${n}@getmainco.test`);
  });
});
