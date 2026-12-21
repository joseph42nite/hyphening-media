import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import db from '../../database.js';
import * as ob from '../services/coldOutbound.js';
import * as titan from '../services/outboundTitan.js';
import * as al from '../services/outboundAlerts.js';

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
    for (const t of ['Can we meet on Friday?', 'Pls call me', 'Tuesday at 1 works', 'Tomorrow is fine', 'When are you free? We are free after 4', 'Send a Google Meet']) expect(al.wantsMeeting(t), t).toBe(true);
    for (const t of ['Not interested, please don’t call me', 'No thanks, no meeting needed', 'What does it cost?', 'Yes, send the check']) expect(al.wantsMeeting(t), t).toBe(false);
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
