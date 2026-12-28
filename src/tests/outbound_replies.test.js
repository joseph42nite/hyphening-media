import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import db from '../../database.js';
import * as ob from '../services/coldOutbound.js';
import * as titan from '../services/outboundTitan.js';
import * as al from '../services/outboundAlerts.js';
import * as rp from '../services/outboundReplies.js';
import * as growth from '../services/growth.js';
import { buildPrompt } from '../../scripts/lib/growthPrompts.mjs';
import { runJob } from '../../scripts/growth_worker.mjs';

// One transaction rolled back at the end; nothing reaches a mail server.
const saved = { key: process.env.OUTBOUND_MAILBOX_KEY, dry: process.env.OUTBOUND_DRY_RUN };
let mail;
beforeAll(() => {
  process.env.OUTBOUND_MAILBOX_KEY = 'c'.repeat(64);
  delete process.env.OUTBOUND_DRY_RUN;
  db.exec('BEGIN');
  db.prepare('UPDATE outbound_settings SET reply_assist_since = NULL').run();
  db.prepare("INSERT INTO plugin_status (plugin, repo, installed_version) VALUES ('marketing-skills', 'x/y', '1.0') ON CONFLICT(plugin) DO UPDATE SET installed_version = '1.0'").run();
});
afterAll(() => {
  db.exec('ROLLBACK'); al._setSender(null);
  for (const [k, v] of [['OUTBOUND_MAILBOX_KEY', saved.key], ['OUTBOUND_DRY_RUN', saved.dry]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
beforeEach(() => { mail = vi.fn(async () => ({ messageId: `<sent${Math.random()}@x>` })); titan._setFactories({ transport: async () => ({ sendMail: mail }) }); });

const NOW = new Date('2027-01-18T05:30:00Z'); // Monday 11:00 in India
const plus = (days) => new Date(NOW.getTime() + days * 86400000);
const HOURS = { days: [1, 2, 3, 4, 5], from: '11:00', to: '13:00', minutes: 20, notice_hours: 24, how: 'phone', days_off: '2027-01-26' };
const TUE_11 = '2027-01-19T05:30:00.000Z';
const TUE_1130 = '2027-01-19T06:00:00.000Z';
const WED_11 = '2027-01-20T05:30:00.000Z';

let n = 0;
function setup({ on = true, dry = false } = {}) {
  n++;
  const c = Number(db.prepare("INSERT INTO crm_clients (name, client_type, website_url, client_group, outbound_enabled) VALUES (?, 'marketing', 'https://mainco.test', 'b2b_services', 1)").run(`Replies ${n} ${Math.random()}`).lastInsertRowid);
  ob.saveOutboundSettings(c, { sending_domains: 'getmainco.test', sending_tool: 'titan', postal_address: 'Bengaluru' }, 'test');
  titan.setSendSwitches(c, { dry_run: dry, meeting_alert_emails: 'team@agency.test' }, 'test');
  const mb = titan.saveMailbox(c, { email: `j${n}@getmainco.test`, from_name: 'Joe', from_title: 'Partner', password: 'pw' }).mailbox.id;
  expect(rp.saveReplySettings(c, { hours: HOURS, on }, 'test', plus(-1)).status).toBe(200);
  return { c, mb, ...addLead(c, mb) };
}
function addLead(c, mb) {
  const k = `${n}x${Math.floor(Math.random() * 1e9)}`;
  const email = `dr@clinic${k}.test`;
  ob.addLeadsFromRun(c, null, [{ company: `Clinic ${k}`, domain: `clinic${k}.test`, contact_email: email, contact_name: 'Dr Rao', sequence: [{ day: 0, subject: 'your clinic', body: 'Hello' }] }]);
  const lead = db.prepare('SELECT * FROM outbound_leads WHERE contact_email = ?').get(email);
  db.prepare("INSERT INTO outbound_messages (client_id, lead_id, mailbox_id, step, direction, kind, message_id, subject, body) VALUES (?, ?, ?, 1, 'out', 'sent', ?, 'your clinic', 'Hello Dr Rao')").run(c, lead.id, mb, `<out${k}@x>`);
  db.prepare("UPDATE outbound_leads SET status = 'in_sequence' WHERE id = ?").run(lead.id);
  const inbound = (text, o = {}, at = NOW) => titan.applyInbound(c, mb, { messageId: `<in${Math.random()}@x>`, fromAddress: email, subject: 'Re: your clinic', inReplyTo: `<out${k}@x>`, text, ...o }, at);
  return { lead, email, inbound };
}
const latest = (leadId) => db.prepare('SELECT * FROM outbound_replies WHERE lead_id = ? ORDER BY id DESC LIMIT 1').get(leadId);
const status = (leadId) => db.prepare('SELECT status FROM outbound_leads WHERE id = ?').get(leadId).status;
/** Queue, hand to "Claude", and store what it answered. */
function draft(c, leadId, answer, now = NOW) {
  rp.refreshReplies(now);
  const run = { id: ++n + 900000, client_id: c };
  const job = rp.replyJob(c, run.id, { now });
  const row = latest(leadId);
  rp.saveReplyDrafts(run, [{ draft_id: row.id, category: 'meeting', ...answer }], now);
  return { job, row: latest(leadId) };
}

describe('free times', () => {
  it('keeps to the meeting hours, notice, days off and weekdays', () => {
    const { c } = setup();
    const free = rp.freeSlots(c, { now: NOW, offering: true });
    expect(free.slice(0, 5)).toEqual([TUE_11, TUE_1130, '2027-01-19T06:30:00.000Z', '2027-01-19T07:00:00.000Z', WED_11]);
    expect(free.some((s) => s.startsWith('2027-01-26') || s.startsWith('2027-01-23') || s.startsWith('2027-01-24'))).toBe(false);
    expect(rp.slotWords(TUE_11)).toBe('Tuesday 19 January at 11:00 am');
  });
  it('leaves out booked meetings, and gives the time back when the lead is lost', () => {
    const { c, lead } = setup();
    ob.recordEvent(c, { lead_id: lead.id, type: 'meeting_booked', meeting: { date: '2027-01-19', time: '11:10', minutes: 30 }, notify: [] });
    expect(rp.freeSlots(c, { now: NOW })).not.toContain(TUE_11);
    expect(rp.freeSlots(c, { now: NOW })).not.toContain(TUE_1130);
    expect(rp.freeSlots(c, { now: NOW, leadId: lead.id })).toContain(TUE_11); // moving their own meeting
    ob.recordEvent(c, { lead_id: lead.id, type: 'lost' });
    expect(rp.freeSlots(c, { now: NOW })).toContain(TUE_11);
  });
  it('lets them accept a time we offered inside the notice, but not ask for a new one that soon', async () => {
    const { c, lead, inbound } = setup();
    inbound('When?');
    await rp.sendReply(c, draft(c, lead.id, { body: 'Would {{times}} suit you?', offer_times: [WED_11] }).row.id, {}, 'joe', NOW);
    const tue = plus(1); // Wednesday 11:00 is now exactly a day away, 11:30 tomorrow is not free to offer after 11:31
    const later = new Date(tue.getTime() + 45 * 60000);
    inbound('Wed 11 is good', {}, later);
    expect(draft(c, lead.id, { body: '{{meeting}} works.', book_at: WED_11 }, later).row).toMatchObject({ status: 'waiting', book_at: WED_11 });
    const b = addLead(c, db.prepare('SELECT id FROM outbound_mailboxes WHERE client_id = ?').get(c).id);
    b.inbound('Wed 11:30?', {}, later);
    expect(draft(c, b.lead.id, { body: '{{meeting}} works.', book_at: '2027-01-20T06:00:00.000Z' }, later).row.status).toBe('person');
  });
  it('refuses settings that cannot work', () => {
    const { c } = setup({ on: false });
    for (const bad of [{ days: [] }, { to: '11:10' }, { how: 'video', place: 'meet.google.com/x' }, { days_off: '26 Jan' }]) {
      expect(rp.saveReplySettings(c, { hours: { ...HOURS, ...bad } }).status).toBe(400);
    }
  });
});

describe('drafting', () => {
  it('queues one draft per reply, only for clients with it on and only for real replies', () => {
    const { c, lead, inbound } = setup();
    inbound('away', { subject: 'Automatic reply: hi' });
    rp.refreshReplies(NOW);
    expect(latest(lead.id)).toBeUndefined();
    inbound('Tell me more');
    expect(rp.refreshReplies(NOW)).toContain(c);
    rp.refreshReplies(NOW);
    expect(db.prepare('SELECT COUNT(*) n FROM outbound_replies WHERE lead_id = ?').get(lead.id).n).toBe(1);
    const off = setup({ on: false });
    off.inbound('Tell me more');
    rp.refreshReplies(NOW);
    expect(latest(off.lead.id)).toBeUndefined();
  });
  it('does not touch replies from before it was switched on', () => {
    const { lead, inbound } = setup();
    inbound('Old one', {}, plus(-2));
    rp.refreshReplies(NOW);
    expect(latest(lead.id)).toBeUndefined();
  });
  it('gives Claude the conversation and only free times, and fills the times in itself', () => {
    const { c, lead, inbound } = setup();
    inbound('Yes, when can we talk?');
    const { job, row } = draft(c, lead.id, { body: 'Hello Dr Rao,\n\nWould {{times}} suit you?', offer_times: [TUE_11, WED_11, '2027-01-19T20:00:00.000Z'] });
    expect(job.replies[0].conversation.map((m) => m.from)).toEqual(['us', 'them']);
    expect(job.free_times[0]).toEqual({ at: TUE_11, words: 'Tuesday 19 January at 11:00 am' });
    expect(row).toMatchObject({ status: 'waiting', slots: JSON.stringify([TUE_11, WED_11]) });
    expect(row.body).toContain('Would Tuesday 19 January at 11:00 am or Wednesday 20 January at 11:00 am suit you?');
    expect(mail).not.toHaveBeenCalled();
  });
  it('hands over to a person when unsure, or when the time asked for is not free', () => {
    const { c, lead, inbound } = setup();
    inbound('Is this legal?');
    expect(draft(c, lead.id, { needs_person: true, reason: 'Legal question', body: null }).row).toMatchObject({ status: 'person', reason: 'Legal question' });
    const b = addLead(c, db.prepare('SELECT id FROM outbound_mailboxes WHERE client_id = ?').get(c).id);
    b.inbound('Sunday 9 pm?');
    expect(draft(c, b.lead.id, { body: '{{meeting}} works.', book_at: '2027-01-24T15:30:00.000Z' }).row).toMatchObject({ status: 'person', book_at: null });
  });
  it('flags a time Claude wrote itself, and drafts nothing for a no', () => {
    const a = setup(); a.inbound('ok');
    expect(draft(a.c, a.lead.id, { body: 'Shall we say Friday at 4 pm?' }).row.reason).toMatch(/wrote itself/);
    const b = setup(); b.inbound('Not interested');
    expect(draft(b.c, b.lead.id, { category: 'not_interested', body: 'Are you sure?' }).row).toMatchObject({ status: 'no_reply', body: null });
  });
  it('gives up after three tries instead of running for ever', () => {
    const { c, lead, inbound } = setup();
    inbound('Hi');
    for (let i = 0; i < 3; i++) { rp.refreshReplies(NOW); rp.replyJob(c, 800000 + i, { now: NOW }); }
    expect(rp.refreshReplies(NOW)).not.toContain(c);
    expect(latest(lead.id)).toMatchObject({ status: 'failed' });
  });
  it('runs through the Suggest replies card', () => {
    const { c, lead, inbound } = setup();
    db.prepare("UPDATE growth_runs SET status = 'cancelled' WHERE status = 'queued'").run();
    inbound('What does it cost?');
    growth.queueReplyRuns(NOW);
    const job = growth.claimGrowthRuns('test', 5).find((j) => j.client.id === c);
    expect(job).toMatchObject({ card_key: 'outbound_replies' });
    expect(buildPrompt(job)).not.toMatch(/WebSearch/);
    const r = growth.submitGrowthResult({ run_id: job.run_id, result: { drafts: [{ draft_id: job.replies[0].draft_id, category: 'question', body: 'It depends on the ad budget.' }] } });
    expect(r.success).toBe(true);
    expect(latest(lead.id)).toMatchObject({ status: 'waiting', category: 'question' });
    expect(growth.queueReplyRuns(NOW)).toBe(0);
  });
});

describe('approving', () => {
  const offer = { body: 'Would {{times}} suit you?', offer_times: [TUE_11, WED_11] };
  it('sends in the same thread to whoever wrote, and does not use up the cold email cap', async () => {
    const { c, mb, lead, inbound } = setup();
    inbound('Yes', { fromAddress: 'desk@other.test', messageId: '<theirs@x>' });
    const { row } = draft(c, lead.id, offer);
    const before = titan.sentToday(mb, NOW);
    expect(await rp.sendReply(c, row.id, {}, 'joe', NOW)).toMatchObject({ status: 200, booked: null });
    const m = mail.mock.calls[0][0];
    expect(m).toMatchObject({ to: 'desk@other.test', subject: 'Re: your clinic', inReplyTo: '<theirs@x>' });
    expect(m.references).toHaveLength(2);
    expect(m.text).toMatch(/Joe, Partner\n/);
    expect(m.icalEvent).toBeUndefined();
    expect(m.html).not.toContain('<table');
    expect(m.text).not.toContain('One last step');
    expect(titan.sentToday(mb, NOW)).toBe(before);
    expect((await rp.sendReply(c, row.id, {}, 'joe', NOW)).status).toBe(409);
    expect(mail).toHaveBeenCalledTimes(1);
  });
  it('books the meeting, invites them and tells the team when it confirms a time', async () => {
    const { c, lead, email, inbound } = setup();
    inbound('Tuesday 11 works. 98450 12345');
    const { row } = draft(c, lead.id, { body: '{{meeting}} works.', book_at: TUE_11 });
    expect((await rp.sendReply(c, row.id, { body: 'See you soon' }, 'joe', NOW)).status).toBe(400);
    expect(await rp.sendReply(c, row.id, {}, 'joe', NOW)).toMatchObject({ status: 200, booked: 'Tue 19 Jan 2027, 11:00 am' });
    const { icalEvent, text, html } = mail.mock.calls[0][0];
    // The highlighted box: after the answer, before the signature, in both versions.
    for (const part of [text, html]) expect(part).toMatch(/works\.[\s\S]*One last step: please press ("|&quot;)Yes\1 on the calendar invite\.[\s\S]*at the top of this email[\s\S]*Joe, Partner/);
    expect(html).toContain('bgcolor="#fff4cc"');
    expect(icalEvent.method).toBe('REQUEST');
    const ics = icalEvent.content.replace(/\r\n /g, '');
    expect(ics).toContain('DTSTART:20270119T053000Z');
    expect(ics).toContain(`mailto:${email}`);
    expect(ics).toContain('We will call 98450 12345');
    expect(status(lead.id)).toBe('meeting_booked');
    expect(rp.freeSlots(c, { now: NOW })).not.toContain(TUE_11);
    const team = vi.fn(async () => ({}));
    al._setSender(team);
    await al.sendAlerts(NOW);
    const alert = team.mock.calls.map(([x]) => x).find((x) => x.subject.startsWith('Meeting confirmed'));
    expect(alert.text).toContain('They were sent a calendar invite.');
  });
  it('never gives two prospects the same time', async () => {
    const a = setup();
    const b = addLead(a.c, a.mb);
    a.inbound('Tue 11'); b.inbound('Tue 11');
    const one = draft(a.c, a.lead.id, { body: '{{meeting}} works.', book_at: TUE_11 }).row;
    rp.saveReplyDrafts({ id: one.run_id, client_id: a.c }, [{ draft_id: latest(b.lead.id).id, category: 'meeting', body: '{{meeting}} works.', book_at: TUE_11 }], NOW);
    expect(latest(b.lead.id).status).toBe('waiting');
    const r = await Promise.all([rp.sendReply(a.c, one.id, {}, 'joe', NOW), rp.sendReply(a.c, latest(b.lead.id).id, {}, 'joe', NOW)]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(mail).toHaveBeenCalledTimes(1);
  });
  it('does not send when they wrote again, someone took over, or sending is off', async () => {
    const { c, lead, inbound } = setup();
    inbound('Yes');
    const first = draft(c, lead.id, offer).row;
    inbound('Actually, one question');
    expect((await rp.sendReply(c, first.id, {}, 'joe', NOW)).error).toMatch(/wrote again/);
    const second = draft(c, lead.id, offer).row;
    titan.setSendSwitches(c, { paused: true });
    expect((await rp.sendReply(c, second.id, {}, 'joe', NOW)).error).toMatch(/paused/);
    titan.setSendSwitches(c, { paused: false, dry_run: true });
    expect((await rp.sendReply(c, second.id, {}, 'joe', NOW)).error).toMatch(/Dry run/);
    titan.setSendSwitches(c, { dry_run: false });
    rp.takeLead(c, lead.id, true, 'deepanjan');
    expect((await rp.sendReply(c, second.id, {}, 'joe', NOW)).status).toBe(409);
    inbound('Hello?');
    rp.refreshReplies(NOW);
    expect(latest(lead.id).id).toBe(second.id);
    expect(mail).not.toHaveBeenCalled();
  });
  it('does not write to someone who opted out', async () => {
    const { c, lead, inbound } = setup();
    inbound('Yes');
    const { row } = draft(c, lead.id, offer);
    inbound('unsubscribe');
    expect((await rp.sendReply(c, row.id, {}, 'joe', NOW)).error).toMatch(/do-not-contact/);
    expect(mail).not.toHaveBeenCalled();
  });
  it('keeps the draft when the mail server refuses it, and books nothing', async () => {
    const { c, lead, inbound } = setup();
    inbound('Tue 11');
    const { row } = draft(c, lead.id, { body: '{{meeting}} works.', book_at: TUE_11 });
    mail.mockRejectedValueOnce(new Error('smtp down'));
    expect((await rp.sendReply(c, row.id, {}, 'joe', NOW)).status).toBe(502);
    expect(latest(lead.id)).toMatchObject({ status: 'waiting', error: 'Not sent: smtp down' });
    expect(status(lead.id)).toBe('replied');
  });
});

describe('automatic sending', () => {
  const min = (m) => new Date(NOW.getTime() + m * 60000);
  const autoSetup = () => { const s = setup(); expect(rp.saveReplySettings(s.c, { auto: true }).status).toBe(200); return s; };
  const yes = { category: 'meeting', sure: true, body: '{{meeting}} works.', book_at: TUE_11 };
  it('is off until switched on, and needs drafting on', () => {
    const a = setup(); a.inbound('Tue 11');
    expect(draft(a.c, a.lead.id, yes).row.auto_send_at).toBeNull();
    expect(rp.saveReplySettings(setup({ on: false }).c, { auto: true }).status).toBe(400);
  });
  it('waits ten minutes, then answers, books and invites without anyone pressing send', async () => {
    const { c, lead, inbound } = autoSetup();
    inbound('Tuesday 11 works');
    draft(c, lead.id, yes);
    await rp.sendAutoReplies(min(9));
    expect(mail).not.toHaveBeenCalled();
    await Promise.all([rp.sendAutoReplies(min(11)), rp.sendAutoReplies(min(11))]);
    expect(mail).toHaveBeenCalledTimes(1);
    expect(mail.mock.calls[0][0].icalEvent.method).toBe('REQUEST');
    expect(latest(lead.id)).toMatchObject({ status: 'sent', approved_by: 'Claude' });
    expect(status(lead.id)).toBe('meeting_booked');
  });
  it('leaves anything doubtful for approval', () => {
    for (const d of [{ sure: false }, { sure: 'true' }, { category: 'objection' }, { body: 'Friday at 4 pm?', book_at: null }]) {
      const { c, lead, inbound } = autoSetup();
      inbound('Hm');
      expect(draft(c, lead.id, { ...yes, ...d }).row).toMatchObject({ status: 'waiting', auto_send_at: null });
    }
    const { c, lead, inbound } = autoSetup();
    inbound('Yes');
    rp.askForDraft(c, lead.id, 'The check is ready');
    expect(draft(c, lead.id, yes).row.auto_send_at).toBeNull();
  });
  it('stops when held, taken over, paused, switched off, or it is night', async () => {
    const make = () => { const s = autoSetup(); s.inbound('Tue 11'); return { ...s, row: draft(s.c, s.lead.id, yes).row }; };
    const held = make(); rp.holdReply(held.c, held.row.id);
    const taken = make(); rp.takeLead(taken.c, taken.lead.id, true, 'joe');
    const paused = make(); titan.setSendSwitches(paused.c, { paused: true });
    const off = make(); rp.saveReplySettings(off.c, { auto: false });
    await rp.sendAutoReplies(min(20));
    const night = make();
    await rp.sendAutoReplies(new Date('2027-01-18T17:30:00Z')); // 11 pm in India
    expect(mail).not.toHaveBeenCalled();
    rp.holdReply(night.c, night.row.id);
  });
  it('does not answer an old message, and hands a failed send to a person instead of retrying', async () => {
    const a = autoSetup(); a.inbound('Tue 11'); draft(a.c, a.lead.id, yes); a.inbound('Wait, no');
    await rp.sendAutoReplies(min(20));
    expect(mail).not.toHaveBeenCalled();
    const b = autoSetup(); b.inbound('Tue 11'); draft(b.c, b.lead.id, yes);
    mail.mockRejectedValue(new Error('smtp down'));
    await rp.sendAutoReplies(min(20)); await rp.sendAutoReplies(min(21));
    expect(mail).toHaveBeenCalledTimes(1);
    expect(latest(b.lead.id)).toMatchObject({ status: 'waiting', auto_send_at: null, error: 'Not sent: smtp down' });
  });
  it('sends four per lead at most, so two robots cannot talk for ever', async () => {
    const { c, lead, inbound } = autoSetup();
    for (let i = 0; i < 5; i++) {
      inbound(`Question ${i}`);
      const { row } = draft(c, lead.id, { category: 'question', sure: true, body: 'It depends on the budget.' });
      expect(!!row.auto_send_at).toBe(i < 4);
      await rp.sendAutoReplies(min(20));
    }
    expect(mail).toHaveBeenCalledTimes(4);
  });
});

describe('after sending', () => {
  it('drafts one nudge after three quiet days, never a second', async () => {
    const { c, lead, inbound } = setup();
    inbound('Yes');
    await rp.sendReply(c, draft(c, lead.id, { body: 'Would {{times}} suit you?', offer_times: [TUE_11] }).row.id, {}, 'joe', NOW);
    rp.refreshReplies(plus(2));
    expect(latest(lead.id).kind).toBe('answer');
    const { row } = draft(c, lead.id, { body: 'Would {{times}} suit you?', offer_times: ['2027-01-25T05:30:00.000Z'] }, plus(4));
    expect(row).toMatchObject({ kind: 'nudge', status: 'waiting' });
    expect((await rp.sendReply(c, row.id, {}, 'joe', plus(4))).status).toBe(200);
    rp.refreshReplies(plus(8));
    expect(latest(lead.id).id).toBe(row.id);
  });
  it('writes an email a person asks for, with their note', () => {
    const { c, lead, inbound } = setup({ on: false });
    expect(rp.askForDraft(c, lead.id, 'x').status).toBe(409);
    inbound('Yes, send the check');
    expect(rp.askForDraft(c, lead.id, 'The check is ready: https://x.test/check').status).toBe(200);
    expect(rp.replyJob(c, 1, { now: NOW }).replies[0]).toMatchObject({ kind: 'asked', staff_note: 'The check is ready: https://x.test/check' });
  });
  it('ignores an accepted invite but treats a declined one as a reply', () => {
    const { inbound } = setup();
    const raw = 'Content-Type: multipart/alternative\n\nContent-Type: text/calendar; charset=utf-8;\n method=REPLY\n\nBEGIN:VCALENDAR';
    expect(inbound('', { subject: 'Accepted: Clinic and Co', raw }).type).toBe('auto_reply');
    expect(inbound('Declined', { subject: 'Declined: Clinic and Co', raw }).type).toBe('reply');
  });
});

describe('the worker', () => {
  it('reads prospects\' emails without web, writing or connected tools', async () => {
    let seen;
    await runJob({ run_id: 1, card_key: 'outbound_replies', skills: ['cold-email'], client: { name: 'X' }, replies: [] }, {
      hookFn: async () => ({}), pluginOk: () => true, claude: async (o) => { seen = o; return '{"drafts": []}'; },
    });
    expect(seen.allowedTools).toBe('Skill');
    expect(seen.disallowedTools).toMatch(/WebFetch.*Bash.*Write/);
    expect(seen.noMcp).toBe(true);
  });
});
