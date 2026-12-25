import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import db from '../../database.js';
import * as ob from '../services/coldOutbound.js';
import * as titan from '../services/outboundTitan.js';
import growthRouter from '../routes/growth.js';

// One transaction rolled back at the end, so the local database is left as it was.
const ENV = ['OUTBOUND_UNSUBSCRIBE_BASE_URL', 'OUTBOUND_UNSUBSCRIBE_SECRET', 'OUTBOUND_MAILBOX_KEY', 'OUTBOUND_DRY_RUN'];
const saved = {};
beforeAll(() => {
  for (const k of ENV) saved[k] = process.env[k];
  process.env.OUTBOUND_UNSUBSCRIBE_BASE_URL = 'https://ops.example.test';
  process.env.OUTBOUND_UNSUBSCRIBE_SECRET = 'test-secret';
  process.env.OUTBOUND_MAILBOX_KEY = 'c'.repeat(64);
  delete process.env.OUTBOUND_DRY_RUN;
  db.exec('BEGIN');
});
afterAll(() => {
  db.exec('ROLLBACK');
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

const WED_11 = new Date('2026-12-16T05:30:00Z'); // Wednesday 11:00 IST
const MON_11 = new Date('2026-12-21T05:30:00Z'); // the Monday after: step 2 (day 3) is due

let sendMail;
beforeEach(() => {
  sendMail = vi.fn(async (o) => ({ messageId: o.messageId }));
  titan._setFactories({ transport: async () => ({ sendMail, verify: async () => true, close() {} }) });
});

function setup({ live = true, tool = 'titan', cap = 25 } = {}) {
  const c = Number(db.prepare("INSERT INTO crm_clients (name, client_type, website_url, client_group, outbound_enabled) VALUES (?, 'marketing', 'https://www.mainco.test', 'b2b_saas', 1)")
    .run(`Titan test ${Math.random()}`).lastInsertRowid);
  expect(ob.saveOutboundSettings(c, { sender_name: 'Joseph', sending_domains: 'getmainco.test', sending_tool: tool, postal_address: 'Mumbai 400001', daily_cap_per_mailbox: cap }, 'test').status).toBe(200);
  const mb = titan.saveMailbox(c, { email: `joseph${Math.random().toString(36).slice(2, 6)}@getmainco.test`, from_name: 'Joseph George', password: 'pw', start_date: '2026-12-01' });
  expect(mb.status).toBe(200);
  if (live) titan.setSendSwitches(c, { dry_run: false }, 'test');
  return { c, mb: mb.mailbox.id };
}
function lead(c, { approve = true, email } = {}) {
  const addr = email || `ravi${Math.random().toString(36).slice(2, 8)}@acme${Math.random().toString(36).slice(2, 5)}.test`;
  const r = ob.addLeadsFromRun(c, null, [{
    company: 'Acme Cargo', contact_email: addr, contact_name: 'Ravi K',
    sequence: [{ day: 0, subject: 'e-awb at acme', body: 'Hi Ravi, one question.' }, { day: 3, subject: '', body: 'Bumping this.' }, { day: 8, subject: 'e-awb at acme', body: 'Last one.' }],
  }]);
  expect(r.added).toBe(1);
  const l = db.prepare('SELECT * FROM outbound_leads WHERE client_id = ? AND contact_email = ?').get(c, addr);
  if (approve) expect(ob.decideLead(c, l.id, 'approve', 'test').status).toBe(200);
  return l.id;
}
const row = (id) => db.prepare('SELECT * FROM outbound_leads WHERE id = ?').get(id);
const resetGaps = (c) => db.prepare('UPDATE outbound_mailboxes SET next_send_at = NULL WHERE client_id = ?').run(c);

describe('routes', () => {
  it('sit behind the same auth as the rest of Outbound', () => {
    expect(growthRouter.stack.map(l => l.name)).toContain('authenticate');
  });
});

describe('warm-up ramp', () => {
  const box = { start_date: '2026-12-14', cap_start: 5, cap_step: 2 }; // a Monday
  const at = (d) => new Date(`${d}T06:00:00Z`);
  it('starts at 5 and adds 2 per weekday, not at weekends', () => {
    expect(titan.dailyCap(box, 25, at('2026-12-14'))).toBe(5);
    expect(titan.dailyCap(box, 25, at('2026-12-15'))).toBe(7);
    expect(titan.dailyCap(box, 25, at('2026-12-18'))).toBe(13);
    expect(titan.dailyCap(box, 25, at('2026-12-20'))).toBe(13);
    expect(titan.dailyCap(box, 25, at('2026-12-21'))).toBe(15);
  });
  it('stops at the client\'s daily cap and is 0 before the start date', () => {
    expect(titan.dailyCap(box, 25, at('2027-03-01'))).toBe(25);
    expect(titan.dailyCap(box, 25, at('2026-12-13'))).toBe(0);
  });
  it('holds a mailbox at its cap for the day', async () => {
    const { c, mb } = setup();
    db.prepare("UPDATE outbound_mailboxes SET start_date = '2026-12-16', cap_start = 1 WHERE id = ?").run(mb);
    lead(c); lead(c);
    expect((await titan.sendDueForClient(c, WED_11)).sent).toBe(1);
    resetGaps(c);
    expect((await titan.sendDueForClient(c, WED_11)).sent).toBe(0);
  });
});

describe('sending window', () => {
  it('is Mon-Fri 10:00 to 18:00 IST', () => {
    expect(titan.isSendingWindow(new Date('2026-12-16T04:29:00Z'))).toBe(false);
    expect(titan.isSendingWindow(new Date('2026-12-16T04:30:00Z'))).toBe(true);
    expect(titan.isSendingWindow(new Date('2026-12-16T12:29:00Z'))).toBe(true);
    expect(titan.isSendingWindow(new Date('2026-12-16T12:30:00Z'))).toBe(false);
    expect(titan.isSendingWindow(new Date('2026-12-19T05:30:00Z'))).toBe(false);
  });
  it('sends nothing outside it', async () => {
    const { c } = setup();
    lead(c);
    expect((await titan.sendDueForClient(c, new Date('2026-12-19T05:30:00Z'))).reason).toBe('outside sending hours');
    expect(sendMail).not.toHaveBeenCalled();
  });
});

describe('approval, tool and pause', () => {
  it('sends only approved leads', async () => {
    const { c } = setup();
    const id = lead(c, { approve: false });
    expect((await titan.sendDueForClient(c, WED_11)).sent).toBe(0);
    expect(row(id).status).toBe('to_approve');
    expect(sendMail).not.toHaveBeenCalled();
  });
  it('sends nothing unless the sending tool is Titan, or when paused', async () => {
    const other = setup({ tool: 'instantly' });
    lead(other.c);
    expect((await titan.sendDueForClient(other.c, WED_11)).reason).toBe('sending tool is not the Ops Center');
    const p = setup();
    lead(p.c);
    titan.setSendSwitches(p.c, { paused: true }, 'test');
    expect((await titan.sendDueForClient(p.c, WED_11)).reason).toBe('paused');
    expect(sendMail).not.toHaveBeenCalled();
  });
  it('never starts a lead that was exported and marked sent by CSV', async () => {
    const { c } = setup();
    const id = lead(c);
    ob.exportApprovedCsv(c, { markInSequence: true, by: 'test' });
    expect(row(id).status).toBe('in_sequence');
    expect((await titan.sendDueForClient(c, WED_11)).sent).toBe(0);
  });
});

describe('dry run', () => {
  it('is on by default: writes and logs each email once, sends nothing, moves no lead', async () => {
    const { c } = setup({ live: false });
    const id = lead(c);
    expect(ob.getOutboundSettings(c).dry_run).toBe(true);
    expect((await titan.sendDueForClient(c, WED_11)).dry_run).toBe(1);
    expect(sendMail).not.toHaveBeenCalled();
    const logged = db.prepare("SELECT * FROM outbound_messages WHERE lead_id = ? AND kind = 'dry_run'").get(id);
    expect(logged.body).toContain('Hi Ravi, one question.');
    expect(logged.body).toContain('Mumbai 400001');
    expect(logged.body).toMatch(/Reply "unsubscribe" and I won't email again\.$/);
    expect(logged.body).not.toContain('/api/outbound/unsubscribe');
    expect(row(id)).toMatchObject({ status: 'approved', send_step: 0 });
    resetGaps(c);
    expect((await titan.sendDueForClient(c, WED_11)).dry_run).toBe(0);
  });
  it('OUTBOUND_DRY_RUN=1 keeps every client in dry run', () => {
    const { c } = setup();
    process.env.OUTBOUND_DRY_RUN = '1';
    try { expect(titan.isDryRun(c)).toBe(true); } finally { delete process.env.OUTBOUND_DRY_RUN; }
    expect(titan.isDryRun(c)).toBe(false);
  });
});

describe('the HTML part', () => {
  it('keeps paragraphs and lines, links addresses, and escapes the rest', () => {
    const html = titan.emailHtml('Hi <b>Ravi</b> & co,\n\nBook here:\nhttps://x.test/book?a=1&b=2.', 'Asha, Sales\nX Ltd');
    expect(html).toContain('<p style="margin:0 0 14px">Hi &lt;b&gt;Ravi&lt;/b&gt; &amp; co,</p>');
    expect(html).toContain('Book here:<br><a href="https://x.test/book?a=1&amp;b=2" style="color:#1a56db">https://x.test/book?a=1&amp;b=2</a>.</p>');
    expect(html).toMatch(/font-size:12px[^>]*>X Ltd<\/p>/);
  });
});

describe('sending', () => {
  it('sends step 1 through the events path, then threads step 2 as a reply on the same mailbox', async () => {
    const { c, mb } = setup();
    const id = lead(c);
    expect((await titan.sendDueForClient(c, WED_11)).sent).toBe(1);
    const first = sendMail.mock.calls[0][0];
    expect(first.subject).toBe('e-awb at acme');
    expect(first.html).toMatch(/^<div style="font-family:Arial,/);
    expect(first.html).toContain('Hi Ravi, one question.');
    expect(first.text + first.html).not.toContain('/api/outbound/unsubscribe'); // only in the headers
    expect(first.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(first.headers['List-Unsubscribe']).toMatch(/^<https:\/\/ops\.example\.test\/api\/outbound\/unsubscribe\?c=\d+&l=\d+&t=[\w-]+>/);
    expect(row(id)).toMatchObject({ status: 'in_sequence', send_step: 1, mailbox_id: mb });
    expect(db.prepare("SELECT source FROM outbound_events WHERE lead_id = ? AND type = 'sent'").get(id).source).toBe('sending_tool');

    resetGaps(c);
    expect((await titan.sendDueForClient(c, MON_11)).sent).toBe(1);
    const second = sendMail.mock.calls[1][0];
    expect(second.subject).toBe('Re: e-awb at acme');
    expect(second.inReplyTo).toBe(first.messageId);
    expect(second.references).toEqual([first.messageId]);
  });
  it('checks the do-not-contact list before every send', async () => {
    const { c } = setup();
    const id = lead(c);
    await titan.sendDueForClient(c, WED_11);
    ob.addSuppression(c, [row(id).domain], { reason: 'customer' });
    resetGaps(c);
    expect((await titan.sendDueForClient(c, MON_11)).sent).toBe(0);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(row(id).send_stopped).toBe('on the do-not-contact list');
  });
  it('holds a company suggested as a competitor, and stops once a person confirms it', async () => {
    const { c } = setup();
    const id = lead(c);
    db.prepare("INSERT INTO client_competitors (client_id, domain, url, status, suggested_at) VALUES (?, ?, 'https://x.test', 'discovered', datetime('now'))").run(c, row(id).domain);
    expect((await titan.sendDueForClient(c, WED_11)).sent).toBe(0);
    expect(row(id).send_stopped).toBe(null);
    db.prepare("UPDATE client_competitors SET status = 'approved' WHERE client_id = ?").run(c);
    expect((await titan.sendDueForClient(c, WED_11)).sent).toBe(0);
    expect(row(id).send_stopped).toBe('a competitor');
    expect(sendMail).not.toHaveBeenCalled();
  });
  it('a hard SMTP rejection is a bounce event', async () => {
    const { c } = setup();
    const id = lead(c);
    sendMail.mockRejectedValueOnce(Object.assign(new Error('550 5.1.1 User unknown'), { responseCode: 550 }));
    expect((await titan.sendDueForClient(c, WED_11)).failed).toBe(1);
    expect(row(id).status).toBe('bounced');
    expect(ob.isSuppressed(c, row(id).contact_email)).toBe(true);
  });
});

describe('replies, bounces and unsubscribes go through the events path', () => {
  async function sent() {
    const { c, mb } = setup();
    const id = lead(c);
    await titan.sendDueForClient(c, WED_11);
    return { c, mb, id, msgId: sendMail.mock.calls[0][0].messageId };
  }
  it('a reply in the thread stops the sequence', async () => {
    const { c, mb, id, msgId } = await sent();
    expect(titan.applyInbound(c, mb, { messageId: '<r1@acme.test>', fromAddress: 'other@acme.test', subject: 'Re: e-awb', inReplyTo: msgId, text: 'Sure, call me Tuesday' }, WED_11).type).toBe('reply');
    expect(row(id).status).toBe('replied');
    expect(row(id).reply_note).toContain('call me Tuesday');
    resetGaps(c);
    expect((await titan.sendDueForClient(c, MON_11)).sent).toBe(0);
    expect(titan.applyInbound(c, mb, { messageId: '<r1@acme.test>', fromAddress: 'other@acme.test', inReplyTo: msgId }, WED_11).type).toBe('duplicate');
  });
  it('matches by sender when the headers are lost', async () => {
    const { c, mb, id } = await sent();
    titan.applyInbound(c, mb, { messageId: '<r2@acme.test>', fromAddress: row(id).contact_email.toUpperCase(), subject: 'question', text: 'Price?' }, WED_11);
    expect(row(id).status).toBe('replied');
  });
  it('shows only their own words, not the email they answered', async () => {
    const { c, mb, id, msgId } = await sent();
    titan.applyInbound(c, mb, { messageId: '<own@acme.test>', fromAddress: row(id).contact_email, inReplyTo: msgId, text: "I'm interested\n\nOn Dec 24 2026, at 8:19 pm, Asha <a@x.test> wrote:\n> Hi Ravi" }, WED_11);
    expect(row(id).reply_note).toBe("I'm interested");
  });
  it('an "unsubscribe" reply unsubscribes', async () => {
    const { c, mb, id, msgId } = await sent();
    titan.applyInbound(c, mb, { messageId: '<r3@acme.test>', fromAddress: row(id).contact_email, inReplyTo: msgId, text: 'Unsubscribe please' }, WED_11);
    expect(row(id).status).toBe('unsubscribed');
    expect(ob.isSuppressed(c, row(id).contact_email)).toBe(true);
  });
  it.each(['Please unsubscribe', 'Hi Asha,\n\nPlease unsubscribe me.', '"unsubscribe"', 'Pls take me off your list', 'Please remove us'])('%j unsubscribes', (text) => {
    expect(titan.classifyInbound({ fromAddress: 'a@b.test', subject: 'Re: hi', text }).type).toBe('unsubscribe');
  });
  it("a mail app's unsubscribe email counts, and our own quoted footer does not", () => {
    expect(titan.classifyInbound({ fromAddress: 'a@b.test', subject: 'unsubscribe', text: '' }).type).toBe('unsubscribe');
    const quoted = 'Yes, tell me more.\n\nOn Mon, Asha <asha@x.test> wrote:\n> Not relevant? Reply "unsubscribe" and I won\'t email again.';
    expect(titan.classifyInbound({ fromAddress: 'a@b.test', subject: 'Re: hi', text: quoted }).type).toBe('reply');
  });
  it('out-of-office is ignored', async () => {
    const { c, mb, id, msgId } = await sent();
    expect(titan.applyInbound(c, mb, { messageId: '<ooo@acme.test>', fromAddress: row(id).contact_email, subject: 'Automatic reply: e-awb', inReplyTo: msgId, autoSubmitted: 'auto-replied' }, WED_11).type).toBe('auto_reply');
    expect(row(id).status).toBe('in_sequence');
  });
  it('a mailer-daemon report is a bounce', async () => {
    const { c, mb, id, msgId } = await sent();
    const raw = `Content-Type: message/delivery-status\n\nFinal-Recipient: rfc822; ${row(id).contact_email}\nAction: failed\n\nMessage-ID: ${msgId}\n`;
    titan.applyInbound(c, mb, { messageId: '<dsn@titan>', fromAddress: 'MAILER-DAEMON@titan.email', subject: 'Undelivered Mail Returned to Sender', raw }, WED_11);
    expect(row(id).status).toBe('bounced');
    expect(ob.isSuppressed(c, row(id).contact_email)).toBe(true);
  });
  it('the signed unsubscribe link works; a forged one does not', async () => {
    const { c, id } = await sent();
    expect(titan.unsubscribeByToken(c, id, 'forged-forged-forged-forged-forg').ok).toBe(false);
    expect(titan.unsubscribeByToken(c, id, titan.unsubscribeToken(c, id)).ok).toBe(true);
    expect(row(id).status).toBe('unsubscribed');
  });
  it('reads INBOX read-only', async () => {
    const { c, mb, id, msgId } = await sent();
    const opened = [];
    titan._setFactories({ imap: async () => ({
      connect: async () => {}, logout: async () => {},
      mailboxOpen: async (n, o) => { opened.push(o); return { uidValidity: 9n }; },
      search: async () => [4],
      fetch: async function* () { yield { uid: 4, envelope: { messageId: '<p@acme.test>', from: [{ address: 'x@acme.test' }], subject: 'Re', inReplyTo: msgId }, headers: Buffer.from(''), source: Buffer.from('Subject: Re\n\nInterested') }; },
    }) });
    await titan.pollMailbox(db.prepare('SELECT * FROM outbound_mailboxes WHERE id = ?').get(mb), WED_11);
    expect(opened[0]).toEqual({ readOnly: true });
    expect(row(id).status).toBe('replied');
  });
});

describe('mailboxes', () => {
  it('refuses the website domain and never returns the password', () => {
    const { c } = setup();
    expect(titan.saveMailbox(c, { email: 'j@mainco.test', from_name: 'J', password: 'x' }).status).toBe(400);
    const r = titan.saveMailbox(c, { email: 'k@getmainco.test', from_name: 'K', password: 'secret-pw' });
    expect(r.mailbox.password_enc).toBeUndefined();
    expect(r.mailbox).toMatchObject({ has_password: true, smtp_host: 'smtp.titan.email', smtp_port: 465, imap_host: 'imap.titan.email', imap_port: 993 });
    expect(db.prepare('SELECT password_enc FROM outbound_mailboxes WHERE id = ?').get(r.mailbox.id).password_enc).not.toContain('secret-pw');
  });
  it('editing with a blank login keeps using the address, and repairs one saved as "null"', () => {
    const { c, mb } = setup();
    const get = () => db.prepare('SELECT * FROM outbound_mailboxes WHERE id = ?').get(mb);
    const listed = titan.listMailboxes(c)[0];
    expect(titan.saveMailbox(c, { ...listed, username: null, password: '' }, mb).status).toBe(200);
    expect(get().username).toBeNull();
    expect(titan.smtpOptions(get()).auth).toEqual({ user: listed.email, pass: 'pw' });
    db.prepare("UPDATE outbound_mailboxes SET username = 'null' WHERE id = ?").run(mb);
    expect(titan.imapOptions(get()).auth.user).toBe(listed.email);
    expect(titan.listMailboxes(c)[0].username).toBeNull();
    titan.saveMailbox(c, { username: 'null' }, mb);
    expect(get().username).toBeNull();
  });
  it('signs each email with the name and role of the mailbox that sends it', () => {
    const { c, mb } = setup();
    ob.saveOutboundSettings(c, { sender_name: 'Shared Name', sender_title: 'Shared Role' }, 'test');
    titan.saveMailbox(c, { from_name: 'Omkar R', from_title: 'Sales lead' }, mb);
    const second = titan.saveMailbox(c, { email: 'eugene@getmainco.test', from_name: 'Eugene F', password: 'x' }).mailbox;
    const l = row(lead(c));
    const box = (i) => db.prepare('SELECT * FROM outbound_mailboxes WHERE id = ?').get(i);
    const a = titan.buildEmail(c, l, box(mb), 1);
    expect(a.from).toContain('Omkar R');
    expect(a.text).toMatch(/\n\nOmkar R, Sales lead\n[^\n]+\nMumbai 400001/);
    expect(a.text).not.toContain('Shared');
    expect(titan.buildEmail(c, l, box(second.id), 1).text).toContain(`\n\nEugene F\n${db.prepare('SELECT name FROM crm_clients WHERE id = ?').get(c).name} · mainco.test\nMumbai`);
    titan.saveMailbox(c, { is_active: 0 }, mb);
    expect(box(mb).from_title).toBe('Sales lead');
    titan.saveMailbox(c, { from_title: '' }, mb);
    expect(box(mb).from_title).toBeNull();
    expect(ob.emailFooter(ob.getOutboundSettings(c))).toContain('Shared Name, Shared Role');
  });
  it('shows the website next to the company as plain words, and leaves it out when none is saved', () => {
    const { c } = setup();
    db.prepare("UPDATE crm_clients SET name = 'X Ltd', website_url = 'https://www.xltd.test/' WHERE id = ?").run(c);
    const footer = ob.emailFooter(ob.getOutboundSettings(c), { name: 'Asha' });
    expect(footer).toContain('Asha\nX Ltd · xltd.test\nMumbai 400001');
    expect(titan.emailHtml('Hi', footer)).not.toContain('<a ');
    db.prepare('UPDATE crm_clients SET website_url = NULL WHERE id = ?').run(c);
    expect(ob.emailFooter(ob.getOutboundSettings(c), { name: 'Asha' })).toContain('Asha\nX Ltd\nMumbai');
  });
  it('works with any provider and never connects without TLS', () => {
    const { c, mb } = setup();
    const get = () => db.prepare('SELECT * FROM outbound_mailboxes WHERE id = ?').get(mb);
    titan.saveMailbox(c, { smtp_host: 'smtpout.secureserver.net', imap_host: 'imap.secureserver.net' }, mb);
    expect(titan.smtpOptions(get())).toMatchObject({ host: 'smtpout.secureserver.net', port: 465, secure: true });
    expect(titan.imapOptions(get())).toMatchObject({ host: 'imap.secureserver.net', port: 993, secure: true });
    titan.saveMailbox(c, { smtp_port: 587, imap_port: 143 }, mb);
    expect(titan.smtpOptions(get())).toMatchObject({ secure: false, requireTLS: true });
    expect(titan.imapOptions(get())).toMatchObject({ secure: false, doSTARTTLS: true });
  });
  it('shows the mail server\'s reason, and forgets a test once the login changes', async () => {
    const { c, mb } = setup();
    const result = () => titan.listMailboxes(c)[0].last_test_result;
    titan._setFactories({ imap: async () => ({ connect: async () => { throw Object.assign(new Error('Command failed'), { responseText: 'Invalid credentials', authenticationFailed: true }); } }) });
    await titan.testMailbox(c, mb);
    expect(result()).toBe('SMTP ok; IMAP failed: Invalid credentials');
    titan.saveMailbox(c, { from_name: 'New Name' }, mb);
    expect(result()).toContain('Invalid credentials');
    titan.saveMailbox(c, { password: 'new' }, mb);
    expect(result()).toBeNull();
  });
  it('a client cannot turn dry run off by saving the setup form', () => {
    const { c } = setup({ live: false });
    ob.saveOutboundSettings(c, { dry_run: false, paused: true }, 'portal');
    expect(ob.getOutboundSettings(c)).toMatchObject({ dry_run: true, paused: false });
  });
});
