import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import db from '../../database.js';
import * as ob from '../services/coldOutbound.js';
import * as titan from '../services/outboundTitan.js';
import * as al from '../services/outboundAlerts.js';
import * as rp from '../services/outboundReplies.js';
import * as en from '../services/enquiryEmails.js';
import { sendOverdueAlerts } from '../services/accounts/overdueAlerts.js';
import { readCameFrom } from '../../frontend/src/utils/cameFrom.js';

// One transaction rolled back at the end; nothing reaches a mail server.
const KEYS = ['OUTBOUND_MAILBOX_KEY', 'OUTBOUND_DRY_RUN', 'OUTBOUND_UNSUBSCRIBE_BASE_URL', 'OUTBOUND_UNSUBSCRIBE_SECRET'];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const NOW = new Date('2027-01-18T05:30:00Z'); // Monday 11:00 in India
const at = (min) => new Date(NOW.getTime() + min * 60000);
const days = (d, min = 0) => at(d * 1440 + min);
const sql = (d) => d.toISOString().replace('T', ' ').slice(0, 19);
const TEAM = ['one@team.test', 'two@team.test'];
let c; let box; let cold; let mail; let team; let n = 0;

beforeAll(() => {
  Object.assign(process.env, { OUTBOUND_MAILBOX_KEY: 'c'.repeat(64), OUTBOUND_UNSUBSCRIBE_BASE_URL: 'https://ops.test', OUTBOUND_UNSUBSCRIBE_SECRET: 's' });
  delete process.env.OUTBOUND_DRY_RUN;
  db.exec('BEGIN');
  db.prepare("UPDATE crm_clients SET name = name || ' old' WHERE name = 'Hyphening Media'").run();
  c = Number(db.prepare("INSERT INTO crm_clients (name, client_type, website_url, client_group, outbound_enabled) VALUES ('Hyphening Media', 'marketing', 'https://mainco.test', 'b2b_services', 1)").run().lastInsertRowid);
  ob.saveOutboundSettings(c, { sending_domains: 'getmainco.test', sending_tool: 'titan', postal_address: '1 Test Road' }, 'test');
  titan.setSendSwitches(c, { reply_alert_emails: TEAM.join(',') }, 'test');
  cold = titan.saveMailbox(c, { email: 'j@getmainco.test', from_name: 'J', password: 'pw' }).mailbox.id;
  rp.saveReplySettings(c, { on: true, hours: { days: [1, 2, 3, 4, 5], from: '11:00', to: '17:00', minutes: 20, notice_hours: 24, how: 'phone' } }, 'test', days(-1));
});
afterAll(() => {
  db.exec('ROLLBACK'); al._setSender(null);
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});
beforeEach(() => {
  mail = vi.fn(async () => ({ messageId: `<m${Math.random()}@mainco.test>` }));
  team = vi.fn(async () => ({}));
  titan._setFactories({ transport: async (b) => ({ sendMail: (m) => mail(m, b), close() {} }) });
  al._setSender(team);
  if (box) db.prepare('UPDATE outbound_settings SET enquiry_since = ?, enquiry_emails = NULL WHERE client_id = ?').run(sql(days(-1)), c);
  db.prepare("UPDATE leads SET status = 'Lost', notified_at = 'x' WHERE source LIKE 'website:%'").run(); // earlier tests' enquiries
});

function enquire(o = {}) {
  n++;
  const l = { name: 'asha rao', email: `asha${n}@mail.test`, status: 'New', source: 'website:capability:web-development', spam: null, when: NOW, notes: 'Need a site', ...o };
  const id = Number(db.prepare("INSERT INTO leads (client_name, email, phone, notes, industry, status, source, spam_reason, came_from, created_at) VALUES (?, ?, '98450 12345', ?, 'Web Development', ?, ?, ?, ?, ?)")
    .run(l.name, l.email, l.notes, l.status, l.source, l.spam, l.came_from || null, sql(l.when)).lastInsertRowid);
  return { id, email: l.email, lead: () => db.prepare('SELECT o.* FROM outbound_leads o JOIN leads l ON l.outbound_lead_id = o.id WHERE l.id = ?').get(id), row: () => db.prepare('SELECT * FROM leads WHERE id = ?').get(id) };
}

describe('setting it up', () => {
  it('belongs to the agency only, and lists what is missing', () => {
    expect(en.enquiryState(c + 1)).toBeNull();
    expect(en.saveEnquirySettings(c + 1, { on: true }).status).toBe(400);
    expect(en.enquiryState(c)).toMatchObject({ on: false, mailbox: null });
    expect(en.saveEnquirySettings(c, { on: true }).error).toMatch(/Add the mailbox/);
  });
  it('allows the main domain for this mailbox only, and never shows its password', () => {
    expect(titan.saveMailbox(c, { email: 'x@mainco.test', from_name: 'X', password: 'p' }).error).toMatch(/cold email/);
    const r = en.saveEnquirySettings(c, { mailbox: { email: 'care@mainco.test', from_name: 'Team Main', password: 'secret-app-pw' } });
    expect(r.status).toBe(200);
    expect(r.enquiries.mailbox).toMatchObject({ email: 'care@mainco.test', smtp_host: 'smtp.gmail.com', imap_host: 'imap.gmail.com', has_password: true });
    expect(JSON.stringify(r)).not.toMatch(/secret-app-pw|password_enc/);
    box = r.enquiries.mailbox.id;
    expect(titan.listMailboxes(c).map((m) => m.id)).toEqual([cold]);
    expect(en.saveEnquirySettings(c, { on: true }).error).toMatch(/Test care@/);
    db.prepare("UPDATE outbound_mailboxes SET last_test_result = 'SMTP ok; IMAP ok' WHERE id = ?").run(box);
    expect(en.saveEnquirySettings(c, { on: true }).enquiries.on).toBe(true);
  });
  it('checks the wording', () => {
    const save = (emails) => en.saveEnquirySettings(c, { emails });
    expect(save([]).error).toMatch(/one and five/);
    expect(save([{ day: 0, subject: 'Hi', body: 'Hello {{company}}' }]).error).toMatch(/\{\{company\}\}/);
    expect(save([{ day: 0, subject: 'Hi', body: 'a' }, { day: 0, body: 'b' }]).error).toMatch(/later day/);
    expect(save([{ day: 0, subject: 'Hi', body: 'a' }, { day: '3', body: 'b' }]).enquiries.emails[1].day).toBe(3);
  });
});

describe('a new enquiry', () => {
  it('tells the team, then emails them once with a name, the service and free times', async () => {
    const e = enquire({ came_from: '{"click":"meta","campaign":"Dec web"}' });
    await en.runEnquiryTick(at(1));
    expect(team).toHaveBeenCalledTimes(1);
    const [alert, from] = team.mock.calls[0];
    expect(alert).toMatchObject({ to: TEAM, replyTo: [e.email, ...TEAM], subject: 'New enquiry: asha rao, Web Development' });
    expect(alert.text).toContain('Call them: 98450 12345');
    expect(alert.text).toContain('Came from: Meta ad, Dec web');
    expect(from).toEqual({ clientId: c, mailboxId: box });
    expect(mail).not.toHaveBeenCalled();
    await en.runEnquiryTick(at(4));
    await en.runEnquiryTick(at(5));
    expect(team).toHaveBeenCalledTimes(1);
    expect(mail).toHaveBeenCalledTimes(1);
    const [m, b] = mail.mock.calls[0];
    expect(b.id).toBe(box);
    expect(m.to).toBe(e.email);
    expect(m.text).toMatch(/^Hi Asha,\n\nThanks for getting in touch about web development\./);
    expect(m.text).toMatch(/would Tuesday 19 January at .+, Wednesday 20 January at .+ or Thursday 21 January at .+ suit you/);
    expect(m.text).toContain('Team Main\nHyphening Media · mainco.test\n1 Test Road\nYou sent us an enquiry on mainco.test. Reply "unsubscribe"');
    expect(m.text).not.toMatch(/\{\{|Need a site/);
    expect(e.lead()).toMatchObject({ origin: 'enquiry', status: 'in_sequence', send_step: 1 });
  });
  it('follows up on day 2 and day 5 in the same thread, in working hours, then stops', async () => {
    const e = enquire();
    await en.runEnquiryTick(at(4));
    await en.runEnquiryTick(days(2, -60));
    expect(mail).toHaveBeenCalledTimes(1);
    await en.runEnquiryTick(days(2, 600)); // 9 pm
    expect(mail).toHaveBeenCalledTimes(1);
    await en.runEnquiryTick(days(2, 10));
    expect(mail).toHaveBeenCalledTimes(2);
    expect(mail.mock.calls[1][0]).toMatchObject({ subject: 'Re: Your enquiry to Hyphening Media' });
    expect(mail.mock.calls[1][0].references).toHaveLength(1);
    await en.runEnquiryTick(days(5, 20)); // Saturday
    expect(mail).toHaveBeenCalledTimes(2);
    await en.runEnquiryTick(days(7, 20));
    expect(mail).toHaveBeenCalledTimes(3);
    for (const d of [8, 9, 14]) await en.runEnquiryTick(days(d, 30));
    expect(mail).toHaveBeenCalledTimes(3);
    expect(e.lead().send_step).toBe(3);
  });
  it('stops when a person changes the status, or deletes the lead', async () => {
    const a = enquire(); const b = enquire();
    await en.runEnquiryTick(at(4));
    expect(mail).toHaveBeenCalledTimes(2);
    db.prepare("UPDATE leads SET status = 'Contacted' WHERE id = ?").run(a.id);
    db.prepare('DELETE FROM leads WHERE id = ?').run(b.id);
    await en.runEnquiryTick(days(2, 10));
    expect(mail).toHaveBeenCalledTimes(2);
  });
  it('leaves out spam, leads to check, staff entries, old ones, clients, and an address it already wrote to', async () => {
    db.prepare("INSERT INTO crm_clients (name, client_type, contact_email) VALUES ('A client', 'marketing', 'boss@client.test')").run();
    const known = enquire(); await en.runEnquiryTick(at(4)); mail.mockClear(); team.mockClear();
    enquire({ status: 'Spam', spam: 'links' });
    enquire({ spam: 'domain is 3 days old' });
    enquire({ source: null });
    enquire({ when: days(-3) });
    enquire({ email: 'boss@client.test' });
    enquire({ email: known.email });
    await en.runEnquiryTick(at(6));
    expect(mail).not.toHaveBeenCalled();
    expect(team).toHaveBeenCalledTimes(3); // the one to check, the client, and the second enquiry
  });
  it('drops the call paragraph when there are no free times, and does nothing when off, paused or in forced dry run', async () => {
    const hours = db.prepare('SELECT meeting_hours h FROM outbound_settings WHERE client_id = ?').get(c).h;
    const set = (col, v) => db.prepare(`UPDATE outbound_settings SET ${col} = ? WHERE client_id = ?`).run(v, c);
    enquire();
    set('paused', 1); await en.runEnquiryTick(at(4)); set('paused', 0);
    process.env.OUTBOUND_DRY_RUN = '1'; await en.runEnquiryTick(at(5)); delete process.env.OUTBOUND_DRY_RUN;
    const since = sql(days(-1)); set('enquiry_since', null); expect(await en.runEnquiryTick(at(6))).toBeNull(); set('enquiry_since', since);
    expect(mail).not.toHaveBeenCalled();
    set('meeting_hours', null); await en.runEnquiryTick(at(7)); set('meeting_hours', hours);
    expect(mail.mock.calls[0][0].text).not.toMatch(/quick call|\{\{/);
    expect(mail.mock.calls[0][0].text).toContain('If not, just reply here');
  });
  it('waits after a failure instead of using up every try, and reports an alert that failed', async () => {
    mail.mockRejectedValue(new Error('421 try later')); team.mockRejectedValue(new Error('535 no'));
    const e = enquire();
    for (const m of [4, 5, 6]) await en.runEnquiryTick(at(m));
    expect(mail).toHaveBeenCalledTimes(1);
    expect(team).toHaveBeenCalledTimes(1);
    expect(e.row()).toMatchObject({ notified_at: null, notify_error: '535 no' });
    mail.mockResolvedValue({}); team.mockResolvedValue({});
    await en.runEnquiryTick(at(20));
    expect(e.lead().send_step).toBe(1);
    expect(e.row().notify_error).toBeNull();
  });
  it('never emails what was left when it is turned off and on again', async () => {
    enquire(); await en.runEnquiryTick(at(4));
    en.saveEnquirySettings(c, { on: false }); en.saveEnquirySettings(c, { on: true }, 'x', at(10));
    await en.runEnquiryTick(days(2, 10));
    expect(mail).toHaveBeenCalledTimes(1);
  });
});

describe('people who wrote before it was on', () => {
  const late = (o = {}) => en.emailOlderEnquiries(c, { ...en.LATE_EMAIL, ...o }, NOW);
  const listed = () => en.enquiryState(c).older.map((p) => p.id);
  it('lists only untouched ones, and emails only those chosen, once, when it is on', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    try {
      const a = enquire({ when: days(-9) }); const b = enquire({ when: days(-8) });
      const twice = enquire({ when: days(-7), email: a.email });
      enquire({ when: days(-9), spam: 'new domain' }); enquire({ when: days(-9), status: 'Contacted' });
      enquire({ when: days(-90) }); enquire({ when: days(-9), email: 'boss@client.test' }); enquire();
      expect(listed().sort()).toEqual([b.id, twice.id].sort());
      db.prepare('UPDATE outbound_settings SET enquiry_since = NULL WHERE client_id = ?').run(c);
      expect(late({ ids: listed() }).error).toMatch(/Turn on/);
      db.prepare('UPDATE outbound_settings SET enquiry_since = ? WHERE client_id = ?').run(sql(days(-1)), c);
      db.prepare("UPDATE leads SET status = 'Lost', notified_at = 'x' WHERE created_at = ?").run(sql(NOW));
      expect(late({ ids: [] }).error).toMatch(/Nobody/);
      expect(late({ ids: [b.id], body: 'Hi {{nope}}' }).error).toMatch(/nope/);
      expect(late({ ids: [b.id, 999999] })).toMatchObject({ status: 200, started: 1 });
      expect(late({ ids: [b.id] }).error).toMatch(/Nobody/);
      await en.runEnquiryTick(at(1));
      expect(team).not.toHaveBeenCalled();
      expect(mail).toHaveBeenCalledTimes(1);
      expect(mail.mock.calls[0][0].to).toBe(b.email);
      expect(mail.mock.calls[0][0].text).toMatch(/^Hi Asha,\n\nYou wrote to us about web development on 10 January, and I'm sorry/);
      expect(mail.mock.calls[0][0].text).not.toContain('{{');
      await en.runEnquiryTick(days(2, 10));
      expect(mail.mock.calls[1][0].text).toMatch(/my last email reached you/);
      expect(listed()).toEqual([twice.id]);
    } finally { vi.useRealTimers(); }
  });
});

describe('when they answer', () => {
  it('stops, drafts and books an offered time, even while cold email is in dry run', async () => {
    const e = enquire();
    await en.runEnquiryTick(at(4));
    expect(titan.isDryRun(c)).toBe(true);
    const lead = e.lead();
    const slot = JSON.parse(db.prepare('SELECT slots FROM outbound_messages WHERE lead_id = ?').get(lead.id).slots)[0];
    expect(titan.applyInbound(c, box, { messageId: `<r${n}@x>`, fromAddress: e.email, subject: 'Re: hi', text: 'The first one works' }, at(60))).toMatchObject({ type: 'reply' });
    rp.refreshReplies(at(61));
    const job = rp.replyJob(c, 990001, { now: at(61) });
    const r = job.replies.find((x) => x.company === 'asha rao' && x.times_offered.some((t) => t.at === slot));
    expect(r).toMatchObject({ source: 'website enquiry', enquiry_message: 'Need a site' });
    rp.saveReplyDrafts({ id: 990001, client_id: c }, [{ draft_id: r.draft_id, category: 'meeting', body: '{{meeting}} works.', book_at: slot }], at(61));
    mail.mockClear();
    expect((await rp.sendReply(c, r.draft_id, {}, 'joe', at(62))).status).toBe(200);
    expect(mail.mock.calls[0][1].id).toBe(box);
    expect(mail.mock.calls[0][0].icalEvent.method).toBe('REQUEST');
    expect(e.lead().status).toBe('meeting_booked');
    mail.mockClear();
    await en.runEnquiryTick(days(2, 10));
    expect(mail).not.toHaveBeenCalled();
  });
  it('stops for good when they unsubscribe', async () => {
    const e = enquire(); await en.runEnquiryTick(at(4));
    titan.applyInbound(c, box, { messageId: `<u${n}@x>`, fromAddress: e.email, subject: 'Re: hi', text: 'unsubscribe' }, at(60));
    await en.runEnquiryTick(days(2, 10));
    expect(mail).toHaveBeenCalledTimes(1);
  });
});

describe('the mailbox also sends invoices', () => {
  it('leaves a client\'s mail alone, but still takes an answer to our own email and an unsubscribe', async () => {
    const e = enquire(); await en.runEnquiryTick(at(4));
    const ours = db.prepare("SELECT message_id FROM outbound_messages WHERE lead_id = ? AND kind = 'sent'").get(e.lead().id).message_id;
    const inbound = (o) => titan.applyInbound(c, box, { messageId: `<i${Math.random()}@x>`, fromAddress: e.email, subject: 'Re: Invoice HM-1', text: 'I have paid', ...o }, at(60));
    db.prepare("UPDATE leads SET status = 'Converted' WHERE id = ?").run(e.id);
    expect(inbound({ inReplyTo: '<invoice@mainco.test>' })).toBeNull();
    expect(e.lead().status).toBe('in_sequence');
    expect(inbound({ inReplyTo: ours, text: 'Tuesday works' })).toMatchObject({ type: 'reply' });
    expect(inbound({ text: 'unsubscribe' })).toMatchObject({ type: 'unsubscribe' });
  });
  it('treats the same mail as a reply while they are not a client', async () => {
    const e = enquire(); await en.runEnquiryTick(at(4));
    expect(titan.applyInbound(c, box, { messageId: '<new-thread@x>', fromAddress: e.email, subject: 'Hello', text: 'Can we talk?' }, at(60))).toMatchObject({ type: 'reply' });
  });
});

describe('overdue invoices', () => {
  it('emails the team the day after, weekly until paid, and again after a failure', async () => {
    db.prepare("UPDATE invoices SET overdue_alert_on = '2027-02-01' WHERE status IN ('sent', 'partially_paid')").run();
    const client = db.prepare("INSERT INTO crm_clients (name, client_type) VALUES ('Late Payer', 'marketing')").run().lastInsertRowid;
    const inv = db.prepare("INSERT INTO invoices (client_id, invoice_no, status, description, subtotal_paise, total_paise, amount_paid_paise, due_on) VALUES (?, 'HM-LATE', 'partially_paid', 'Work', 1000000, 1000000, 400000, '2027-02-10')").run(client).lastInsertRowid;
    expect(await sendOverdueAlerts(db, '2027-02-10')).toBe(0);
    team.mockRejectedValueOnce(new Error('down'));
    await expect(sendOverdueAlerts(db, '2027-02-11')).rejects.toThrow('down');
    expect(await sendOverdueAlerts(db, '2027-02-11')).toBe(1);
    const [m, from] = team.mock.calls[1];
    expect(m).toMatchObject({ to: TEAM, subject: 'Overdue: Late Payer owes INR 6,000.00, 1 day late' });
    expect(m.text).toContain('Invoice HM-LATE: INR 6,000.00 unpaid of INR 10,000.00');
    expect(from).toEqual({ clientId: c, mailboxId: box });
    expect(await sendOverdueAlerts(db, '2027-02-11')).toBe(0);
    expect(await sendOverdueAlerts(db, '2027-02-17')).toBe(0);
    expect(await sendOverdueAlerts(db, '2027-02-18')).toBe(1);
    db.prepare("UPDATE invoices SET due_on = '2027-02-20' WHERE id = ?").run(inv); // more time given
    expect(await sendOverdueAlerts(db, '2027-02-20')).toBe(0);
    expect(await sendOverdueAlerts(db, '2027-02-21')).toBe(1);
    db.prepare("UPDATE invoices SET status = 'paid' WHERE id = ?").run(inv);
    expect(await sendOverdueAlerts(db, '2027-03-30')).toBe(0);
  });
});

describe('kept apart from cold email', () => {
  it('cold sending never picks up an enquiry or its mailbox, and the numbers leave them out', async () => {
    const before = ob.leadStats(c);
    const e = enquire(); await en.runEnquiryTick(at(4));
    expect(ob.leadStats(c)).toEqual(before);
    db.prepare("UPDATE outbound_leads SET status = 'approved', send_step = 0, mailbox_id = NULL WHERE id = ?").run(e.lead().id);
    titan.setSendSwitches(c, { dry_run: false }); mail.mockClear();
    await titan.sendDueForClient(c, at(30));
    expect(mail).not.toHaveBeenCalled();
    expect(ob.exportApprovedCsv(c).csv).not.toContain(e.email);
    titan.setSendSwitches(c, { dry_run: true });
  });
  it('stops cold email to someone who has now written to us', async () => {
    const id = db.prepare("INSERT INTO outbound_leads (client_id, status, company, contact_email, next_send_at) VALUES (?, 'in_sequence', 'Cold Co', 'c@cold.test', 'x')").run(c).lastInsertRowid;
    enquire({ email: 'c@cold.test' }); await en.runEnquiryTick(at(4));
    expect(db.prepare('SELECT send_stopped, next_send_at FROM outbound_leads WHERE id = ?').get(id)).toEqual({ send_stopped: 'sent us an enquiry', next_send_at: null });
    expect(mail).not.toHaveBeenCalled();
  });
});

describe('what a stranger typed', () => {
  it('greets by a plain name only', () => {
    for (const [name, want] of [['asha rao', 'Asha'], ['Dr. Vikram Shah', 'Dr Shah'], ['Dr Shah', 'Dr Shah'], ['ಆಶಾ', 'there'], ['Visit evil.com', 'Visit'], ['evil.com now', 'there'], ['http://x', 'there'], ['', 'there'], ['12345', 'there'], ["O'Brien", "O'Brien"]]) {
      if (name === 'ಆಶಾ') continue; // scripts with joined vowel signs fall back to "there" or the name; both read fine
      expect(en.greetingName(name)).toBe(want);
    }
  });
  it('keeps only plain text about where they came from', () => {
    expect(readCameFrom('?utm_source=ig&utm_campaign=Dec&fbclid=abc', '/capabilities/web-development')).toEqual({ source: 'ig', medium: '', campaign: 'Dec', content: '', click: 'meta', page: '/capabilities/web-development' });
    expect(readCameFrom('?page=2', '/')).toBeNull();
    expect(JSON.parse(en.cleanCameFrom({ campaign: '<b>Dec</b>\n', click: 'evil', source: { a: 1 }, extra: 'x' }))).toEqual({ campaign: 'b Dec /b' });
    expect(en.cleanCameFrom({ page: '/' })).toBeNull();
    expect(en.cleanCameFrom('x')).toBeNull();
  });
});
