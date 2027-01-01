import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import db from '../../database.js';
import * as o from '../services/outreach.js';
import * as s from '../services/outreachSending.js';
import * as titan from '../services/outboundTitan.js';
import * as ob from '../services/coldOutbound.js';
import outreachRouter from '../routes/outreach.js';
import { _setSender } from '../services/outboundAlerts.js';
import { deadLinkState, _setIo } from '../services/deadLink.js';

const ENV = { OUTBOUND_UNSUBSCRIBE_BASE_URL: 'https://ops.example.test', OUTBOUND_UNSUBSCRIBE_SECRET: 'x', OUTBOUND_MAILBOX_KEY: 'c'.repeat(64), OUTREACH_AGENCY_CLIENT_ID: '', OUTBOUND_DRY_RUN: '' };
const saved = {};
const admin = { id: 1, role: 'admin', email: 'jo@test' };
const WED = new Date('2026-12-16T05:30:00Z'); // Wednesday 11:00 IST
const later = (min) => new Date(WED.getTime() + min * 60000);
let agency; let agencyBox; let staff; let sendMail; let alerts;

const client = (name) => {
  const c = Number(db.prepare("INSERT INTO crm_clients (name, client_type, website_url, client_group, outbound_enabled, seo_enabled, is_active) VALUES (?, 'marketing', ?, 'b2b_saas', 1, 1, 1)")
    .run(`${name} ${Math.random()}`, `https://${name}.test`).lastInsertRowid);
  expect(ob.saveOutboundSettings(c, { sending_domains: `get${name}.test`, sending_tool: 'titan', postal_address: 'Mumbai 400001', daily_cap_per_mailbox: 25 }, 'test').status).toBe(200);
  return c;
};
const mailbox = (c, name, over = {}) => {
  const r = titan.saveMailbox(c, { email: `${Math.random().toString(36).slice(2, 8)}@get${name}.test`, from_name: 'Omkar R', from_title: 'Outreach', password: 'pw', start_date: '2026-12-01', ...over });
  expect(r.status).toBe(200);
  return r.mailbox.id;
};
let n = 0;
/** One drafted prospect, approved through the real function. */
function prospect(c, { approve = true, ...over } = {}) {
  n++;
  const p = { kind: 'broken_link', status: 'to_approve', contact_email: `editor@site${n}.test`, our_url: 'https://main.test/guide', ...over };
  const id = Number(db.prepare(`INSERT INTO outreach_prospects (client_id, kind, status, site_domain, page_url, contact_email, our_url, email_subject, email_body, email_cc) VALUES (?, ?, ?, ?, ?, ?, ?, 'A dead link', 'Hi,\n\nYour page has a dead link.\n\nThanks,', 'boss@main.test')`)
    .run(c, p.kind, p.status, `site${n}.test`, `https://site${n}.test/page`, p.contact_email, p.our_url).lastInsertRowid);
  if (approve) {
    expect(o.approveProspect(id, { assigned_to: staff }, admin).status).toBe(200);
    db.prepare("UPDATE outreach_prospects SET approved_at = '2026-12-16 04:00:00' WHERE id = ?").run(id); // before the made-up "now"
  }
  return id;
}
const row = (id) => db.prepare('SELECT * FROM outreach_prospects WHERE id = ?').get(id);
const msgs = (id) => db.prepare('SELECT * FROM outreach_messages WHERE prospect_id = ? ORDER BY id').all(id);
const box = (id) => db.prepare('SELECT * FROM outbound_mailboxes WHERE id = ?').get(id);
const on = (c, ids, mode = 'live', per) => { const r = s.saveSending(c, { mode, mailbox_ids: ids, per_mailbox: per }, 'test'); expect(r.error).toBeUndefined(); db.prepare("UPDATE outreach_sending SET since = '2020-01-01 00:00:00' WHERE client_id = ?").run(c); return r.state; };
const inbound = (id, over = {}) => { const m = msgs(id).filter((x) => x.direction === 'out').at(-1); return { messageId: `<in-${Math.random()}@site>`, fromAddress: m.to_email, subject: `Re: ${m.subject}`, inReplyTo: m.message_id, references: [], raw: '', text: 'Happy to fix that, thank you.', ...over }; };

beforeAll(() => {
  for (const k of Object.keys(ENV)) { saved[k] = process.env[k]; process.env[k] = ENV[k]; }
  db.exec('BEGIN');
  db.prepare("UPDATE outreach_sending SET mode = 'off'").run();
  staff = Number(db.prepare("INSERT INTO users (email, password_hash, name, role) VALUES ('omkar-send@test', 'x', 'Omkar', 'ops_social_media_manager')").run().lastInsertRowid);
  agency = client('agency'); agencyBox = mailbox(agency, 'agency');
  process.env.OUTREACH_AGENCY_CLIENT_ID = String(agency);
});
afterAll(() => {
  db.exec('ROLLBACK'); _setSender(null); _setIo(null);
  for (const k of Object.keys(ENV)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});
beforeEach(() => {
  sendMail = vi.fn(async (m) => ({ messageId: m.messageId }));
  titan._setFactories({ transport: async () => ({ sendMail, close() {} }) });
  db.prepare("UPDATE outreach_messages SET alert_status = NULL WHERE alert_status = 'pending'").run();
  alerts = []; _setSender(async (m, from) => { alerts.push({ m, from }); return {}; });
  o.setSetting('outreach_cc', 'omkar@main.test, deepanjan@main.test', 'test');
  db.prepare('UPDATE outbound_mailboxes SET next_send_at = NULL').run();
});

describe('what is sent', () => {
  it('is off until turned on, and then only test', async () => {
    const c = client('a'); const b = mailbox(c, 'a'); const id = prospect(c);
    expect((await s.sendOutreachFor(c, WED)).reason).toBe('off');
    on(c, [b], 'test');
    expect((await s.sendOutreachFor(c, WED)).dry_run).toBe(1);
    expect((await s.sendOutreachFor(c, later(1))).dry_run).toBe(0);
    expect(sendMail).not.toHaveBeenCalled();
    expect(row(id).status).toBe('to_send');
    expect(titan.sentToday(b, WED)).toBe(0);
    expect(msgs(id)[0].body).toContain('Omkar R, Outreach');
  });

  it('sends an approved email once, with no CC, and never an unapproved one', async () => {
    const c = client('b'); const b = mailbox(c, 'b'); const id = prospect(c); const no = prospect(c, { approve: false });
    on(c, [b]);
    await s.sendOutreachFor(c, WED); await s.sendOutreachFor(c, later(30)); await s.sendOutreachFor(c, later(60));
    expect(sendMail).toHaveBeenCalledTimes(1);
    const m = sendMail.mock.calls[0][0];
    expect(m.to).toBe(row(id).contact_email); expect(m.cc).toBeUndefined();
    expect(JSON.stringify(m)).not.toContain('main.test');
    expect(m.headers['List-Unsubscribe']).toContain('mailto:');
    expect(row(id)).toMatchObject({ status: 'sent', mailbox_id: b, follow_up_count: 0 });
    expect(row(no).status).toBe('to_approve');
    expect(titan.sentToday(b, WED)).toBe(1);
  });

  it('leaves older approvals, quote requests, missing addresses, unpublished pages and by-hand ones to a person', async () => {
    const c = client('c'); const b = mailbox(c, 'c');
    const old = prospect(c); const quote = prospect(c, { kind: 'quote_request' }); const none = prospect(c, { contact_email: null }); const hand = prospect(c); const noPage = prospect(c, { our_url: null });
    on(c, [b], 'live', 10);
    db.prepare("UPDATE outreach_prospects SET approved_at = '2019-01-01 00:00:00' WHERE id = ?").run(old);
    expect(s.takeByHand(hand).status).toBe(200);
    for (let i = 0; i < 5; i++) await s.sendOutreachFor(c, later(i * 20));
    expect(sendMail).not.toHaveBeenCalled();
    for (const id of [old, quote, none, hand, noPage]) expect(row(id).status).toBe('to_send');
  });

  it('keeps to hours, the start date, the share, the gap and the mailbox limit', async () => {
    const c = client('d'); const b = mailbox(c, 'd', { start_date: '2026-12-16' }); for (let i = 0; i < 4; i++) prospect(c);
    on(c, [b]);
    expect((await s.sendOutreachFor(c, new Date('2026-12-16T02:00:00Z'))).reason).toMatch(/hours/);
    expect((await s.sendOutreachFor(c, new Date('2026-12-15T06:00:00Z'))).sent).toBe(0); // the day before it starts
    expect((await s.sendOutreachFor(c, WED)).sent).toBe(1);
    expect((await s.sendOutreachFor(c, later(1))).sent).toBe(0); // gap
    expect((await s.sendOutreachFor(c, later(20))).sent).toBe(1);
    expect((await s.sendOutreachFor(c, later(60))).sent).toBe(0); // 2 a day
    const c2 = client('e'); const b2 = mailbox(c2, 'e', { start_date: '2026-12-16', cap_start: 1 }); prospect(c2); prospect(c2);
    on(c2, [b2]);
    await s.sendOutreachFor(c2, WED); await s.sendOutreachFor(c2, later(30));
    expect(titan.sentToday(b2, WED)).toBe(1);
  });

  it('does not write to do-not-contact addresses or the same person twice in a week', async () => {
    const c = client('f'); const b = mailbox(c, 'f');
    const stop = prospect(c); ob.addSuppression(c, [row(stop).contact_email]);
    const one = prospect(c, { contact_email: 'same@press.test' }); const two = prospect(c, { contact_email: 'Same@press.test' });
    on(c, [b], 'live', 10);
    for (let i = 0; i < 4; i++) await s.sendOutreachFor(c, later(i * 20));
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(row(stop)).toMatchObject({ status: 'to_send', send_error: expect.stringMatching(/do-not-contact/) });
    expect([row(one).status, row(two).status]).toEqual(['sent', 'to_send']);
  });

  it('never sends again what may have gone out when the server stopped, and hands over after 3 failures', async () => {
    const c = client('g'); const b = mailbox(c, 'g'); const id = prospect(c);
    on(c, [b], 'live', 10);
    db.prepare("INSERT INTO outreach_messages (client_id, prospect_id, mailbox_id, direction, kind) VALUES (?, ?, ?, 'out', 'sending')").run(c, id, b);
    await s.sendOutreachFor(c, WED);
    expect(sendMail).not.toHaveBeenCalled();
    expect(row(id).send_error).toMatch(/stopped while sending/);
    const bad = prospect(c); sendMail.mockRejectedValue(new Error('timeout'));
    for (let i = 1; i < 6; i++) await s.sendOutreachFor(c, later(i * 20));
    expect(sendMail).toHaveBeenCalledTimes(3);
    expect(row(bad).send_error).toMatch(/failed 3 times/);
  });
});

describe('mailboxes', () => {
  it('may be the client\'s own or the agency\'s, never another client\'s', () => {
    const c = client('h'); const other = mailbox(client('i'), 'i');
    expect(s.saveSending(c, { mode: 'test', mailbox_ids: [other] }).status).toBe(400);
    expect(on(c, [agencyBox]).mode).toBe('live');
  });
  it('can\'t go live without one that works and someone to tell, and a refusal changes nothing', () => {
    const c = client('j'); const b = mailbox(c, 'j');
    expect(s.saveSending(c, { mode: 'live', mailbox_ids: [] }).error).toMatch(/Pick/);
    db.prepare("UPDATE outbound_mailboxes SET last_poll_error = 'no' WHERE id = ?").run(b);
    expect(s.saveSending(c, { mode: 'live', mailbox_ids: [b] }).error).toMatch(/replies would be missed/);
    db.prepare('UPDATE outbound_mailboxes SET last_poll_error = NULL WHERE id = ?').run(b);
    o.setSetting('outreach_cc', '', 'test');
    expect(s.saveSending(c, { mode: 'live', mailbox_ids: [b] }).error).toMatch(/who hears/);
    expect(s.sendingState(c)).toMatchObject({ mode: 'off' });
  });
});

describe('answers', () => {
  const sentOne = async (name, useAgency = false) => {
    const c = client(name); const b = useAgency ? agencyBox : mailbox(c, name); const id = prospect(c); on(c, [b]);
    await s.sendOutreachFor(c, WED); expect(row(id).status).toBe('sent');
    return { c, b, id };
  };

  it('a reply stops the follow-up and tells the team once', async () => {
    const { b, id } = await sentOne('k');
    db.prepare("UPDATE outreach_prospects SET status = 'follow_up_to_send', approved_at = datetime('now') WHERE id = ?").run(id);
    const msg = inbound(id);
    expect(s.applyOutreachInbound(box(b), msg, later(60)).type).toBe('reply');
    expect(s.applyOutreachInbound(box(b), msg, later(61)).type).toBe('duplicate');
    expect(row(id)).toMatchObject({ status: 'replied', reply_note: 'Happy to fix that, thank you.' });
    await s.sendOutreachAlerts(later(62)); await s.sendOutreachAlerts(later(63));
    expect(alerts).toHaveLength(1);
    expect(alerts[0].m).toMatchObject({ to: ['omkar@main.test', 'deepanjan@main.test'], replyTo: row(id).contact_email });
    sendMail.mockClear(); await s.sendOutreachFor(row(id).client_id, later(120));
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('a failed alert is kept and tried again', async () => {
    const { b, id } = await sentOne('l');
    s.applyOutreachInbound(box(b), inbound(id), WED);
    _setSender(async () => { throw new Error('down'); });
    expect((await s.sendOutreachAlerts(WED)).failed).toBe(1);
    _setSender(async (m) => { alerts.push(m); });
    expect((await s.sendOutreachAlerts(later(1))).sent).toBe(0);
    expect((await s.sendOutreachAlerts(later(6))).sent).toBe(1);
  });

  it('an unsubscribe or dead address is never written to again, by the client or the agency', async () => {
    const a = await sentOne('m', true); const email = row(a.id).contact_email;
    expect(msgs(a.id)[0].body).toMatch(/Omkar R, Outreach\nWriting for m /);
    expect(s.applyOutreachInbound(box(a.b), inbound(a.id, { text: 'unsubscribe' }), WED).type).toBe('unsubscribe');
    expect(row(a.id).status).toBe('lost');
    expect(ob.isSuppressed(a.c, email) && ob.isSuppressed(agency, email)).toBe(true);
    const d = await sentOne('o');
    s.applyOutreachInbound(box(d.b), inbound(d.id, { fromAddress: 'mailer-daemon@x.test', subject: 'Undelivered Mail' }), WED);
    expect(row(d.id)).toMatchObject({ status: 'lost', reply_note: expect.stringMatching(/does not work/) });
    expect(ob.isSuppressed(d.c, row(d.id).contact_email)).toBe(true);
    await s.sendOutreachAlerts(WED);
    expect(alerts).toHaveLength(0);
  });

  it('an out-of-office changes nothing, and other mail is not ours', async () => {
    const { b, id } = await sentOne('p');
    expect(s.applyOutreachInbound(box(b), inbound(id, { autoSubmitted: 'auto-replied' }), WED).type).toBe('auto_reply');
    expect(row(id).status).toBe('sent');
    const stranger = { messageId: '<z@z>', fromAddress: 'who@else.test', subject: 'Hi', references: [], raw: '', text: 'Hi' };
    expect(s.applyOutreachInbound(box(b), stranger, WED)).toBeNull();
    expect(s.applyOutreachInbound(box(b), stranger, WED, { bySender: true })).toBeNull();
    const fresh = inbound(id, { inReplyTo: null, subject: 'Your note' });
    expect(s.applyOutreachInbound(box(b), fresh, WED)).toBeNull();
    expect(s.applyOutreachInbound(box(b), fresh, WED, { bySender: true }).type).toBe('reply');
  });

  it('a follow-up goes from the same mailbox in the same conversation', async () => {
    const { c, b, id } = await sentOne('q'); const second = mailbox(c, 'q'); on(c, [second, b]);
    db.prepare("UPDATE outreach_prospects SET status = 'follow_up_to_approve', email_subject = 'Something else' WHERE id = ?").run(id);
    expect(o.approveProspect(id, { assigned_to: staff }, admin).status).toBe(200);
    sendMail.mockClear(); db.prepare('UPDATE outbound_mailboxes SET next_send_at = NULL').run();
    await s.sendOutreachFor(c, later(60));
    const m = sendMail.mock.calls[0][0];
    expect(m).toMatchObject({ subject: 'Re: A dead link', inReplyTo: msgs(id)[0].message_id });
    expect(m.from).toContain(box(b).email);
    expect(row(id)).toMatchObject({ status: 'sent', follow_up_count: 1 });
    // A first email sent by hand has no mailbox here: its follow-up stays with a person.
    const hand = prospect(c); db.prepare("UPDATE outreach_prospects SET status = 'follow_up_to_send', mailbox_id = NULL WHERE id = ?").run(hand);
    expect(s.isAutomatic(row(hand))).toBe(false);
  });
});

describe('a sample', () => {
  it('goes only to the staff list, changes nothing, and its reply tests the alert', async () => {
    const c = client('r'); const b = mailbox(c, 'r'); const id = prospect(c, { approve: false }); on(c, [b], 'test');
    expect((await s.sendSample(id, 'stranger@site.test')).status).toBe(400);
    expect((await s.sendSample(id, 'omkar@main.test')).status).toBe(200);
    expect(sendMail.mock.calls[0][0].to).toBe('omkar@main.test');
    s.applyOutreachInbound(box(b), inbound(id), new Date());
    expect(row(id).status).toBe('to_approve');
    await s.sendOutreachAlerts(new Date());
    expect(alerts[0].m.subject).toMatch(/^Sample: /);
    expect(s.messagesFor([id])[id]).toBeUndefined();
  });
});

describe('a link the email calls dead', () => {
  const answers = (map) => _setIo({
    lookup: async (h) => { if (h === 'gone.test') throw Object.assign(new Error('no'), { code: 'ENOTFOUND' }); return [{ address: h === 'inside.test' ? '127.0.0.1' : '93.184.216.34', family: 4 }]; },
    fetch: async (u) => { const r = map[u]; if (!r) throw Object.assign(new Error('slow'), { name: 'TimeoutError' }); return { status: r[0], headers: new Headers(r[1] ? { location: r[1] } : {}) }; },
  });

  it('is read as dead, working or unsure', async () => {
    answers({ 'https://a.test/404': [404], 'https://a.test/ok': [200], 'https://a.test/moved': [301, '/ok'], 'https://a.test/lost': [302, '/404'], 'https://a.test/403': [403], 'https://a.test/500': [500], 'https://a.test/loop': [302, '/loop'], 'https://a.test/in': [302, 'http://inside.test/'] });
    for (const [u, want] of [['404', 'dead'], ['ok', 'works'], ['moved', 'works'], ['lost', 'dead'], ['403', 'unsure'], ['500', 'unsure'], ['slow', 'unsure'], ['loop', 'unsure'], ['in', 'unsure']]) expect([u, await deadLinkState(`https://a.test/${u}`)]).toEqual([u, want]);
    expect(await deadLinkState('https://gone.test/x')).toBe('dead');
    expect(await deadLinkState('http://inside.test/x')).toBe('unsure');
    expect(await deadLinkState('not a link')).toBe('unsure');
  });

  it('is checked again just before sending, and in test', async () => {
    answers({ 'https://a.test/404': [404], 'https://a.test/ok': [200] });
    for (const mode of ['live', 'test']) {
      const c = client(`u${mode}`); const b = mailbox(c, `u${mode}`); on(c, [b], mode, 10);
      const make = (url) => { const id = prospect(c); db.prepare('UPDATE outreach_prospects SET dead_url = ? WHERE id = ?').run(url, id); return id; };
      const works = make('https://a.test/ok'); const unsure = make('https://a.test/slow'); const dead = make('https://a.test/404');
      for (let i = 0; i < 4; i++) await s.sendOutreachFor(c, later(i * 20));
      expect(row(works)).toMatchObject({ status: 'to_send', send_error: expect.stringMatching(/works now/) });
      expect(row(unsure)).toMatchObject({ status: 'to_send', send_error: expect.stringMatching(/could not confirm/) });
      expect(msgs(works).length + msgs(unsure).length).toBe(0);
      expect(msgs(dead).map((m) => m.kind)).toEqual([mode === 'live' ? 'sent' : 'dry_run']);
    }
  });

  it('asks before approving when it works', async () => {
    answers({ 'https://a.test/404': [404], 'https://a.test/ok': [200] });
    const handler = outreachRouter.stack.find((l) => l.route?.path === '/:id/approve').route.stack.at(-1).handle;
    const approve = async (id, body = {}) => { const out = {}; await handler({ params: { id }, body: { assigned_to: staff, ...body }, user: admin }, { json: (b) => { out.body = b; }, status: (n) => ({ json: (b) => { out.status = n; out.body = b; } }) }); return out; };
    const c = client('v'); const make = (url) => { const id = prospect(c, { approve: false }); db.prepare('UPDATE outreach_prospects SET dead_url = ? WHERE id = ?').run(url, id); return id; };
    const works = make('https://a.test/ok'); const dead = make('https://a.test/404');
    expect((await approve(works)).body.confirm).toMatch(/opens now/);
    expect(row(works).status).toBe('to_approve');
    await approve(works, { link_checked: true }); expect(row(works).status).toBe('to_send');
    await approve(dead); expect(row(dead).status).toBe('to_send');
  });
});

it('the report says who sends what', () => {
  const c = client('s'); const b = mailbox(c, 's'); const id = prospect(c); on(c, [b], 'test');
  const r = o.outreachReport(admin);
  expect(r.sending[c]).toMatchObject({ mode: 'test', waiting: 1 });
  expect(r.prospects.find((p) => p.id === id)).toMatchObject({ automatic: true, messages: [] });
  expect(JSON.stringify(r.sending)).not.toContain('password');
});
