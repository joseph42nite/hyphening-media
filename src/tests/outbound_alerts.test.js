import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import db from '../../database.js';
import * as ob from '../services/coldOutbound.js';
import * as titan from '../services/outboundTitan.js';
import * as al from '../services/outboundAlerts.js';
import { meetingFromForm, meetingFromTool, meetingIcs, meetingWhen } from '../services/outboundMeeting.js';
import { normalizeEvent } from '../routes/outboundEvents.js';

// One transaction rolled back at the end; nothing reaches a mail server.
const saved = process.env.OUTBOUND_MAILBOX_KEY;
beforeAll(() => { process.env.OUTBOUND_MAILBOX_KEY = 'c'.repeat(64); db.exec('BEGIN'); for (const t of ['outbound_messages', 'outbound_events']) db.prepare(`UPDATE ${t} SET alert_status = NULL`).run(); });
afterAll(() => { db.exec('ROLLBACK'); al._setSender(null); if (saved === undefined) delete process.env.OUTBOUND_MAILBOX_KEY; else process.env.OUTBOUND_MAILBOX_KEY = saved; });

const NOW = new Date('2026-12-16T05:30:00Z');
const later = (min) => new Date(NOW.getTime() + min * 60000);
const TEAM = ['one@team.test', 'two@team.test'];
let send;
beforeEach(() => { send = vi.fn(async () => ({ rejected: [] })); al._setSender(send); });

let n = 0;
function setup(emails = TEAM) {
  n++;
  const c = Number(db.prepare("INSERT INTO crm_clients (name, client_type, website_url, client_group, outbound_enabled) VALUES (?, 'marketing', 'https://mainco.test', 'b2b_services', 1)").run(`Alert test ${n} ${Math.random()}`).lastInsertRowid);
  ob.saveOutboundSettings(c, { sending_domains: 'getmainco.test', sending_tool: 'titan', postal_address: 'Bengaluru' }, 'test');
  const mb = titan.saveMailbox(c, { email: `j${n}@getmainco.test`, from_name: 'J', password: 'pw' }).mailbox.id;
  if (emails) expect(titan.setSendSwitches(c, { reply_alert_emails: emails.join(', ') }, 'test').status).toBe(200);
  const email = `dr${n}@clinic${n}.test`;
  ob.addLeadsFromRun(c, null, [{ company: `Clinic ${n}`, domain: `clinic${n}.test`, contact_email: email, contact_name: 'Dr Rao', sequence: [{ day: 0, subject: 'your clinic on google', body: 'Hello' }] }]);
  const lead = db.prepare('SELECT * FROM outbound_leads WHERE client_id = ?').get(c);
  db.prepare("INSERT INTO outbound_messages (client_id, lead_id, mailbox_id, step, direction, kind, message_id, subject, body) VALUES (?, ?, ?, 1, 'out', 'sent', ?, 'your clinic on google', 'Hello Dr Rao')").run(c, lead.id, mb, `<out${n}@x>`);
  const inbound = (text, o = {}) => titan.applyInbound(c, mb, { messageId: `<in${n}-${Math.random()}@x>`, fromAddress: email, subject: 'Re: your clinic on google', inReplyTo: `<out${n}@x>`, text, ...o }, NOW);
  return { c, mb, lead, email, inbound };
}

describe('who is told', () => {
  it('emails both people once, with Reply going to the prospect and both of them', async () => {
    const { inbound, email, c } = setup();
    inbound('Yes, can we meet Tuesday? Call me on 98450 12345\n\nOn Wed, 16 Dec 2026 at 11:00, J <j@getmainco.test> wrote:\n> Hello 97409 00000');
    expect(await al.sendAlerts(NOW)).toEqual({ sent: 1, failed: 0 });
    const m = send.mock.calls[0][0];
    expect(m.to).toEqual(TEAM);
    expect(m.replyTo).toEqual([email, ...TEAM]);
    expect(m.subject).toMatch(/^Clinic \d+ wants to meet: Re: your clinic on google$/);
    expect(m.text).toContain('Phone: 98450 12345\n');
    expect(m.text).toContain('Hello Dr Rao');
    expect(m.text).not.toContain('97409 00000');
    await al.sendAlerts(later(60));
    expect(send).toHaveBeenCalledTimes(1);
    expect(al.alertState(c).problems).toEqual([]);
  });
  it('forwards a plain reply too, and says when there is no number', async () => {
    setup().inbound('What does it cost?');
    await al.sendAlerts(NOW);
    expect(send.mock.calls[0][0].subject).toMatch(/replied: /);
    expect(send.mock.calls[0][0].text).toContain('Phone: No number given');
  });
  it('replies to whoever wrote, when a colleague answers', async () => {
    const { inbound } = setup();
    inbound('Please call us', { fromAddress: 'Desk@Clinic.test' });
    await al.sendAlerts(NOW);
    expect(send.mock.calls[0][0].replyTo[0]).toBe('desk@clinic.test');
  });
  it('says nothing about unsubscribes, bounces and out-of-office', async () => {
    const { inbound } = setup();
    inbound('away', { subject: 'Automatic reply: hi' });
    inbound('unsubscribe');
    inbound('', { fromAddress: 'mailer-daemon@x.test', subject: 'Undelivered Mail Returned to Sender' });
    await al.sendAlerts(NOW);
    expect(send).not.toHaveBeenCalled();
  });
  it('emails nobody for a client with no addresses set', async () => {
    setup(null).inbound('Yes please');
    await al.sendAlerts(NOW);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('when an alert fails', () => {
  it('keeps it, shows it, and tries again later', async () => {
    const { c, inbound } = setup();
    inbound('Yes');
    send.mockRejectedValueOnce(new Error('smtp down'));
    expect((await al.sendAlerts(NOW)).failed).toBe(1);
    expect(titan.titanState(c).reply_alerts.problems[0]).toMatchObject({ status: 'pending', error: 'smtp down' });
    await al.sendAlerts(later(2));
    expect(send).toHaveBeenCalledTimes(1);
    expect((await al.sendAlerts(later(6))).sent).toBe(1);
    expect(al.alertState(c).problems).toEqual([]);
  });
  it('shows an address the server refused', async () => {
    const { c, inbound } = setup();
    inbound('Yes');
    send.mockResolvedValueOnce({ rejected: ['two@team.test'] });
    await al.sendAlerts(NOW);
    db.prepare("UPDATE outbound_messages SET created_at = datetime('now') WHERE client_id = ?").run(c);
    expect(al.alertState(c).problems[0]).toMatchObject({ status: 'sent', error: 'Not accepted for two@team.test' });
  });
});

describe('when a meeting is booked', () => {
  const book = (c, email, detail, o = {}) => ob.recordEvent(c, { email, type: 'meeting_booked', detail, source: 'booking', ...o });
  it('emails the team the details, the number and their last message', async () => {
    const { c, email, inbound } = setup();
    inbound('Yes, my number is 98450 12345');
    await al.sendAlerts(NOW);
    expect(book(c, email, 'Tue 22 Dec, 1 pm, Google Meet').status).toBe(200);
    expect(await al.sendAlerts(NOW)).toEqual({ sent: 1, failed: 0 });
    const m = send.mock.calls[1][0];
    expect(m).toMatchObject({ to: TEAM, replyTo: TEAM });
    expect(m.subject).toMatch(/^Meeting confirmed: Clinic \d+$/);
    for (const t of ['Tue 22 Dec, 1 pm, Google Meet', 'Phone: 98450 12345', 'Yes, my number is', email]) expect(m.text).toContain(t);
  });
  it('sends once per booking, again only when the tool moves it or after a meeting was held', async () => {
    const { c, email, lead } = setup();
    const count = async () => { await al.sendAlerts(NOW); return send.mock.calls.length; };
    book(c, email, 'Tue 1 pm');
    book(c, email, 'Tue  1 pm');
    ob.recordEvent(c, { lead_id: lead.id, type: 'meeting_booked', detail: 'booked, see calendar', source: 'staff' });
    expect(await count()).toBe(1);
    book(c, email, 'Wed 4 pm');
    expect(await count()).toBe(2);
    ob.recordEvent(c, { lead_id: lead.id, type: 'meeting_held', source: 'staff' });
    ob.recordEvent(c, { lead_id: lead.id, type: 'meeting_booked', source: 'staff' });
    expect(await count()).toBe(3);
    expect(send.mock.calls[2][0].text).toContain('None given');
  });
  it('says nothing for other events, old bookings, unknown people or a client with no addresses', async () => {
    const { c, email } = setup();
    ob.recordEvent(c, { email, type: 'positive_reply', source: 'sending_tool' });
    book(c, email, 'long ago', { occurred_at: '2020-01-01' });
    book(c, 'stranger@else.test', 'Tue');
    const quiet = setup(null);
    book(quiet.c, quiet.email, 'Tue');
    await al.sendAlerts(NOW);
    expect(send).not.toHaveBeenCalled();
  });
  it('a failed one is shown and tried again', async () => {
    const { c, email } = setup();
    book(c, email, 'Tue');
    send.mockRejectedValueOnce(new Error('smtp down'));
    await al.sendAlerts(NOW);
    expect(al.alertState(c).problems[0]).toMatchObject({ status: 'pending', error: 'smtp down' });
    expect((await al.sendAlerts(later(6))).sent).toBe(1);
    expect(al.alertState(c).problems).toEqual([]);
  });
});

describe('the meeting form', () => {
  const FORM = { date: '2026-12-22', time: '13:00', minutes: '20', how: 'visit', place: 'Clinic, 7th Block; Jayanagar', phone: '98450 12345' };
  const mark = (c, id, o) => ob.recordEvent(c, { lead_id: id, type: 'meeting_booked', source: 'staff', detail: 'Wants implants ads', meeting: FORM, ...o });
  it('emails the people named for this meeting, with a calendar file', async () => {
    const { c, lead } = setup();
    expect(mark(c, lead.id, { notify: 'sales@team.test, one@team.test' }).status).toBe(200);
    await al.sendAlerts(NOW);
    const m = send.mock.calls[0][0];
    expect(m.to).toEqual(['sales@team.test', 'one@team.test']);
    expect(m.subject).toMatch(/^Meeting confirmed: Clinic \d+, Tue 22 Dec 2026, 1:00 pm$/);
    for (const t of ['When: Tue 22 Dec 2026, 1:00 pm India time, 20 minutes', 'How: Visit', 'Phone: 98450 12345', 'Wants implants ads']) expect(m.text).toContain(t);
    expect(m.attachments[0].filename).toBe('meeting.ics');
    expect(m.attachments[0].content).toContain('DTSTART:20261222T073000Z\r\nDTEND:20261222T075000Z');
    expect(ob.listLeads(c)[0].meeting).toMatchObject({ at: '2026-12-22T07:30:00.000Z', how: 'visit' });
  });
  it('nobody is emailed when the box is emptied; a changed meeting is sent again and updates the same entry', async () => {
    const { c, lead } = setup();
    mark(c, lead.id, { notify: '' });
    await al.sendAlerts(NOW);
    expect(send).not.toHaveBeenCalled();
    mark(c, lead.id, { notify: TEAM });
    mark(c, lead.id, { notify: TEAM, meeting: { ...FORM, time: '16:00' } });
    await al.sendAlerts(NOW);
    const [a, b] = send.mock.calls.map(x => x[0].attachments[0].content);
    const get = (s, k) => new RegExp(`${k}:(.*)\\r`).exec(s)[1];
    expect(get(a, 'UID')).toBe(get(b, 'UID'));
    expect(Number(get(b, 'SEQUENCE'))).toBeGreaterThan(Number(get(a, 'SEQUENCE')));
  });
  it('refuses a missing time, an impossible date and a bad address, and saves nothing', () => {
    const { c, lead } = setup();
    expect(mark(c, lead.id, { meeting: { ...FORM, time: '' } }).status).toBe(400);
    expect(mark(c, lead.id, { meeting: { ...FORM, date: '2026-02-31' } }).status).toBe(400);
    expect(mark(c, lead.id, { notify: 'nope' }).status).toBe(400);
    expect(ob.getLead(c, lead.id).status).not.toBe('meeting_booked');
  });
  it('a booking tool uses the client\'s meeting list, and cannot choose who is emailed', async () => {
    const { c, email } = setup();
    expect(titan.setSendSwitches(c, { meeting_alert_emails: 'sales@team.test' }).status).toBe(200);
    const e = normalizeEvent({ email, type: 'booked', start_time: '2026-12-22T13:00:00+05:30' });
    const book = (at) => ob.recordEvent(c, { email, type: e.type, source: 'booking', meeting: { at }, notify: 'x@evil.test' });
    book(e.meeting_at); book(e.meeting_at);
    await al.sendAlerts(NOW);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].to).toEqual(['sales@team.test']);
    expect(send.mock.calls[0][0].attachments).toHaveLength(1);
    expect(book('2026-12-23T13:00:00+05:30').status).toBe(200);
    expect(book('next Tuesday').status).toBe(200);
    await al.sendAlerts(NOW);
    expect(send).toHaveBeenCalledTimes(2);
    expect(al.alertEmails(c)).toEqual(TEAM);
  });
  it('uses a tool\'s time only when it names the time zone', () => {
    expect(meetingFromTool({ at: '2026-12-22T13:00:00' })).toBeNull();
    expect(meetingFromTool({ at: '2026-12-22T13:00:00Z' }).at).toBe('2026-12-22T13:00:00.000Z');
    expect(meetingWhen('2026-12-21T18:30:00Z')).toBe('Tue 22 Dec 2026, 12:00 am');
  });
  it('writes a calendar file that cannot be broken by what people type', () => {
    const { meeting } = meetingFromForm({ ...FORM, place: 'A, B;\r\nATTENDEE:x' });
    const ics = meetingIcs({ uid: 'u', title: `Meeting: ${'क्लिनिक '.repeat(20)}`, description: 'a\nEND:VEVENT', meeting });
    expect(ics).toContain('LOCATION:A\\, B\\;\\nATTENDEE:x');
    expect(ics.match(/^END:VEVENT/gm)).toHaveLength(1);
    for (const l of ics.split('\r\n')) expect(Buffer.byteLength(l)).toBeLessThanOrEqual(75);
    expect(ics.replace(/\r\n /g, '')).toContain('क्लिनिक '.repeat(20).trim());
  });
});

describe('the setting', () => {
  it('refuses a bad address, and the client\'s own setup form cannot change it', () => {
    const { c } = setup();
    expect(titan.setSendSwitches(c, { reply_alert_emails: 'nope' }).status).toBe(400);
    ob.saveOutboundSettings(c, { reply_alert_emails: ['x@evil.test'] }, 'client portal');
    expect(al.alertEmails(c)).toEqual(TEAM);
    expect(ob.getOutboundSettings(c)).not.toHaveProperty('reply_alert_emails');
    titan.setSendSwitches(c, { paused: true });
    expect(al.alertEmails(c)).toEqual(TEAM);
    titan.setSendSwitches(c, { reply_alert_emails: '' });
    expect(al.alertEmails(c)).toEqual([]);
  });
});

describe('while paused', () => {
  it('still reads replies and alerts the team', async () => {
    const { c } = setup();
    db.prepare("UPDATE outbound_settings SET sending_tool = 'manual' WHERE client_id != ?").run(c);
    titan.setSendSwitches(c, { paused: true });
    const raw = `Content-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: base64\n\n${Buffer.from('Let’s meet, call me').toString('base64')}\n`;
    titan._setFactories({ imap: async () => ({
      connect: async () => {}, logout: async () => {}, mailboxOpen: async () => ({ uidValidity: 1n }), search: async () => [1],
      fetch: async function* () { yield { uid: 1, envelope: { messageId: '<pz@x>', from: [{ address: 'a@x.test' }], subject: 'Re', inReplyTo: `<out${n}@x>` }, headers: Buffer.from(''), source: Buffer.from(raw) }; },
    }) });
    await titan.pollOutboundMailboxes(NOW);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].text).toContain('Let’s meet, call me');
  });
});

describe('reading a reply', () => {
  it('spots a meeting request but not a refusal', () => {
    for (const t of ['Can we meet on Friday?', 'Pls call me', 'Tuesday at 1 works', 'Tomorrow is fine', 'When are you free? We are free after 4', 'Send a Google Meet', 'Can we do a demo Tuesday 3 pm?', 'Yes, a demo works for us']) expect(al.wantsMeeting(t), t).toBe(true);
    for (const t of ['Not interested, please don’t call me', 'No thanks, no meeting needed', 'What does it cost?', 'Yes, send the check', 'We don’t need a demo', 'No demo please']) expect(al.wantsMeeting(t), t).toBe(false);
  });
  it('finds phone numbers, not dates or pin codes', () => {
    expect(al.phonesIn('Dr Rao +91 98450-12345, desk 080 2677 0119')).toEqual(['+91 98450-12345', '080 2677 0119']);
    expect(al.phonesIn('21-12-2026 10:30, Bengaluru 560064, 16/12/2026')).toEqual([]);
  });
  it('decodes multipart, quoted-printable and HTML-only mail', () => {
    const mp = 'Content-Type: multipart/alternative; boundary="b1"\r\n\r\n--b1\r\nContent-Type: text/html\r\n\r\n<p>html</p>\r\n--b1\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nCaf=C3=A9 at =\r\n4\r\n--b1--\r\n';
    expect(al.plainText(mp)).toBe('Café at 4');
    expect(al.plainText('Content-Type: text/html\n\n<div>Yes &amp; call</div><div class="gmail_quote">old</div>')).toBe('Yes & call');
    expect(al.plainText('Subject: Re\n\nInterested')).toBe('Interested');
    expect(al.plainText('no headers or body')).toBe('');
  });
});

describe('which mailbox alerts come from', () => {
  let from; let broken;
  beforeEach(() => {
    from = []; broken = new Set();
    al._setSender(null);
    titan._setFactories({ transport: async (box) => ({
      sendMail: async (m) => { if (broken.has(box.id)) throw new Error('535 login failed'); from.push({ id: box.id, m }); return { rejected: [] }; },
      close: () => {},
    }) });
  });
  const second = (c) => titan.saveMailbox(c, { email: `second${n}@getmainco.test`, from_name: 'S', password: 'pw' }).mailbox.id;

  it('uses the one the prospect wrote to, in dry run too, without touching its daily limit', async () => {
    const { c, mb, email, inbound } = setup();
    second(c);
    expect(titan.isDryRun(c)).toBe(true);
    const before = titan.sentToday(mb, NOW);
    inbound('Yes please');
    expect(await al.sendAlerts(NOW)).toEqual({ sent: 1, failed: 0 });
    expect(from).toHaveLength(1);
    expect(from[0].id).toBe(mb);
    expect(from[0].m).toMatchObject({ to: TEAM, replyTo: [email, ...TEAM], from: { address: `j${n}@getmainco.test` } });
    expect(from[0].m.from.name).toMatch(/^Alert test .* alerts$/);
    expect(titan.sentToday(mb, NOW)).toBe(before);
    expect(al.alertState(c).mail).toBe('mailbox');
  });
  it('sends a booking alert the same way, with the calendar file', async () => {
    const { c, lead, mb } = setup();
    second(c);
    db.prepare('UPDATE outbound_leads SET mailbox_id = ? WHERE id = ?').run(mb, lead.id);
    ob.recordEvent(c, { lead_id: lead.id, type: 'meeting_booked', source: 'booking', detail: 'Tuesday 11 am' });
    await al.sendAlerts(new Date());
    expect(from.map((x) => x.id)).toEqual([mb]);
    expect(from[0].m.subject).toMatch(/^Meeting confirmed/);
  });
  it('tries the next mailbox when one fails, and keeps the alert if all do', async () => {
    const { c, mb, inbound } = setup();
    const other = second(c);
    broken.add(mb);
    inbound('Yes please');
    expect(await al.sendAlerts(NOW)).toEqual({ sent: 1, failed: 0 });
    expect(from.map((x) => x.id)).toEqual([other]);
    broken.add(other);
    inbound('One more question');
    expect(await al.sendAlerts(NOW)).toEqual({ sent: 0, failed: 1 });
    expect(al.alertState(c).problems[0]).toMatchObject({ status: 'pending', error: expect.stringContaining('535 login failed') });
    broken.clear();
    expect(await al.sendAlerts(later(6))).toEqual({ sent: 1, failed: 0 });
  });
  it('never uses another client\'s mailbox, or one that is switched off', async () => {
    const a = setup(); const b = setup();
    db.prepare('UPDATE outbound_mailboxes SET is_active = 0 WHERE id = ?').run(a.mb);
    expect(al.alertState(a.c).mail).not.toBe('mailbox');
    b.inbound('Yes please');
    await al.sendAlerts(NOW);
    expect(from.map((x) => x.id)).toEqual([b.mb]);
  });
});
