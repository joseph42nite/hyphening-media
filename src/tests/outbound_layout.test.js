import { describe, it, expect } from 'vitest';
import { nextStep, growthAdvice, mailboxStatus, brokenMailboxes } from '../../frontend/src/components/dashboard/outboundState.js';

const now = new Date('2026-12-20T10:00:00Z');
const ZERO = { to_approve: 0, approved: 0, rejected: 0, in_sequence: 0, replied: 0, positive: 0 };
const stats = (by = {}, rest = {}) => ({ by_status: { ...ZERO, ...by }, contacted: 0, replied: 0, meetings: 0, reply_rate: null, bounce_rate: null, ...rest });
const find = (o = {}) => ({ key: 'outbound_prospects', ready: true, due: false, missing: [], live_run: null, ...o });
const box = (o = {}) => ({ email: 'a@x.test', has_password: true, is_active: 1, start_date: '2026-12-01', last_test_result: 'SMTP ok; IMAP ok', last_poll_error: null, sent_today: 3, cap_today: 13, ...o });
const sending = (o = {}) => ({ sending_tool: 'titan', dry_run: true, paused: false, missing: [], mailboxes: [box()], ...o });
const step = (by, o = {}) => nextStep({ cards: [find(o.find)], stats: stats(by), sending: sending(o.sending), now });

describe('the one next step', () => {
  it('puts a waiting reply before everything else', () => {
    const s = step({ replied: 1, positive: 1, to_approve: 5 });
    expect(s.title).toBe('Answer 2 replies');
    expect(s.action).toMatchObject({ tab: 'leads', view: 'replied' });
  });
  it('then leads to approve, then a run in progress', () => {
    expect(step({ to_approve: 1 }, { find: { live_run: { status: 'running' } } }).title).toBe('Approve 1 lead');
    const s = step({}, { find: { live_run: { status: 'queued' } } });
    expect(s.title).toBe('Finding prospects');
    expect(s.action).toBeUndefined();
  });
  it('says what stops approved leads from going out', () => {
    expect(step({ approved: 2 }, { sending: { missing: ['Add a mailbox'] } })).toMatchObject({ title: 'Finish the sending setup', missing: ['Add a mailbox'] });
    expect(step({ approved: 2 }, { sending: { paused: true } }).title).toBe('Sending is paused');
    expect(step({ approved: 2 }, { sending: { mailboxes: [box({ start_date: '2027-01-11' })] } }).title).toBe('Sending can start on 11 Jan');
    expect(step({ approved: 2 }).title).toBe('Check the dry run, then turn it off');
    expect(step({ approved: 2 }, { sending: { sending_tool: 'instantly' } }).action.view).toBe('approved');
  });
  it('offers the search only when it can run and is worth running', () => {
    expect(step({}, { find: { ready: false, missing: [{ label: 'Claims', where: 'Brain' }] } }).missing).toEqual(['Claims (Brain)']);
    expect(step({})).toMatchObject({ title: 'Find your first prospects', action: { type: 'run', card: 'outbound_prospects' } });
    expect(step({ in_sequence: 4 }, { find: { due: true } }).title).toBe('Find more prospects');
    expect(step({ in_sequence: 4 })).toMatchObject({ title: 'Nothing needs you right now' });
    expect(nextStep({ cards: [], stats: null })).toBeNull();
  });
});

describe('when to contact more companies', () => {
  const advice = (rest, settings = { weekly_new_prospects: 30 }, events) => growthAdvice({ stats: stats({}, rest), settings, events });
  it('increases, holds or pauses on the numbers', () => {
    expect(advice({ contacted: 99, reply_rate: 9, bounce_rate: 0 })).toBeNull();
    expect(advice({ contacted: 100, reply_rate: 3, bounce_rate: 2 }).text).toMatch(/Time to increase.*from 30 to 50/);
    expect(advice({ contacted: 100, reply_rate: 5, bounce_rate: 0 }, { weekly_new_prospects: 50 }).text).toMatch(/add mailboxes/);
    expect(advice({ contacted: 100, reply_rate: 2.9, bounce_rate: 0 })).toMatchObject({ tone: 'warn' });
    expect(advice({ contacted: 20, reply_rate: 10, bounce_rate: 5 })).toMatchObject({ tone: 'bad' });
    expect(advice({ contacted: 20, reply_rate: 10, bounce_rate: 0 }, {}, [{ type: 'complaint' }]).text).toMatch(/spam/);
  });
});

describe('a mailbox in a few words', () => {
  it('names the problem, even on a mailbox that is switched off', () => {
    const refused = box({ is_active: 0, last_test_result: 'SMTP failed: Invalid login: 535 Authentication Failed; IMAP failed: Authentication failed.' });
    expect(mailboxStatus(refused, now)).toEqual({ text: 'Password refused', tone: 'bad' });
    expect(mailboxStatus(box({ last_poll_error: 'connect ETIMEDOUT' }), now).text).toBe('Can\'t connect');
    expect(mailboxStatus(box({ has_password: false }), now).tone).toBe('bad');
    expect(mailboxStatus(box({ is_active: 0 }), now).text).toBe('Not in use');
    expect(mailboxStatus(box({ last_test_result: null }), now).text).toBe('Not tested');
    expect(mailboxStatus(box({ start_date: '2027-01-11' }), now).text).toBe('Ready, starts 11 Jan');
    expect(mailboxStatus(box(), now).text).toBe('Working, 3 of 13 today');
    expect(brokenMailboxes({ mailboxes: [refused, box()] })).toHaveLength(1);
  });
});

describe('answers drafted by Claude', () => {
  const lead = (status, reply_draft, o = {}) => ({ status, reply_draft: reply_draft && { status: reply_draft }, ...o });
  const title = (...leads) => nextStep({ cards: [], stats: stats({ replied: leads.length }), sending: null, leads }).title;
  it('asks for the approval first, also on a lead with a meeting', () => {
    expect(title(lead('meeting_booked', 'waiting'), lead('replied', null))).toBe('Approve 1 answer');
  });
  it('counts only replies that still need a person', () => {
    expect(title(lead('replied', 'person'), lead('replied', 'dismissed', { reply_taken_by: 'joe' }), lead('replied', 'sent'))).toBe('Answer 2 replies');
    expect(title(lead('replied', 'sent'), lead('replied', 'no_reply'), lead('replied', 'queued'))).toBe('Nothing needs you right now');
  });
});
