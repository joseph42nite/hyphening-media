import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';

process.env.JWT_ACCESS_SECRET ||= 'statements-test-secret';

const { default: db } = await import('../../database.js');
const { statementsDue, markEmptyMonths, unmarkEmptyMonths } = await import('../services/accounts/statementsDue.js');
const { saveGstPlan, markFiled, markPaidUpTo } = await import('../services/accounts/gst.js');
const { importLines } = await import('../services/accounts/statements.js');
const { todayFor } = await import('../services/today.js');
const { default: accountsRouter } = await import('../routes/accounts.js');

const TODAY = '2026-12-21';
beforeEach(() => db.exec('BEGIN'));
afterEach(() => db.exec('ROLLBACK'));

const account = (added = '2026-12-01 06:00:00', active = 1) => Number(db.prepare(
  "INSERT INTO our_bank_accounts (bank_name, last_four, is_active, created_at) VALUES ('Test Bank', '1234', ?, ?)").run(active, added).lastInsertRowid);
/** Import one line per date, as if on `on` (UTC). */
function statement(id, dates, on) {
  const r = importLines(db, id, dates.map(d => ({ reference: `S-${d}`, value_date: d, amount: '100', direction: 'credit' })));
  db.prepare('UPDATE statement_imports SET created_at = ? WHERE id = ?').run(on, r.import_id);
}
const runs = (id, today = TODAY) => statementsDue(db, { today }).filter(r => r.bank_account_id === id).map(r => [r.from, r.to, r.months]);

describe('bank statements still to upload', () => {
  it('asks a new account for the financial year so far, up to the last finished month', () => {
    expect(runs(account())).toEqual([['2026-04-01', '2026-11-30', 8]]);
    expect(runs(account('2026-12-01 06:00:00', 0))).toEqual([]); // switched off
  });

  it('asks from the month after the last statement, and shows a gap as its own run', () => {
    const id = account();
    statement(id, ['2026-02-10', '2026-03-31'], '2026-12-20 06:00:00');
    expect(runs(id)).toEqual([['2026-04-01', '2026-11-30', 8]]);
    statement(id, ['2026-07-04'], '2026-12-20 06:00:00');
    expect(runs(id)).toEqual([['2026-04-01', '2026-06-30', 3], ['2026-08-01', '2026-11-30', 4]]);
  });

  it('asks for a month only once it is over', () => {
    const id = account('2026-04-02 06:00:00');
    expect(runs(id, '2026-04-30')).toEqual([]);
    expect(runs(id, '2026-05-01')).toEqual([['2026-04-01', '2026-04-30', 1]]);
  });

  it('asks again for a month uploaded before it ended, by the Indian date', () => {
    const id = account('2026-04-02 06:00:00');
    statement(id, ['2026-04-10'], '2026-04-30 18:00:00'); // 11:30 pm on the 30th in India
    expect(runs(id, '2026-05-02')).toEqual([['2026-04-01', '2026-04-30', 1]]);
    statement(id, ['2026-04-10', '2026-04-29'], '2026-04-30 19:00:00'); // 12:30 am on the 1st
    expect(runs(id, '2026-05-02')).toEqual([]);
  });

  it('stops asking for a month with no transactions, and asks again on undo', () => {
    const id = account();
    const may = { bank_account_id: id, from: '2026-05', to: '2026-05' };
    expect(markEmptyMonths(db, may, { today: TODAY })).toEqual(['2026-05']);
    expect(markEmptyMonths(db, may, { today: TODAY })).toEqual([]);
    expect(runs(id)).toEqual([['2026-04-01', '2026-04-30', 1], ['2026-06-01', '2026-11-30', 6]]);
    unmarkEmptyMonths(db, may, { today: TODAY });
    expect(runs(id)).toEqual([['2026-04-01', '2026-11-30', 8]]);
    expect(() => markEmptyMonths(db, { ...may, to: '2026-12' }, { today: TODAY })).toThrow('not over');
    expect(() => markEmptyMonths(db, { ...may, from: 'May' }, { today: TODAY })).toThrow('Choose the months');
    expect(() => markEmptyMonths(db, { ...may, bank_account_id: 999999 }, { today: TODAY })).toThrow('No such bank');
  });
});

describe('on the Today page', () => {
  const card = (role, key, today = TODAY) => todayFor({ id: 0, role }, { today }).sections.find(s => s.key === key);

  it('shows admins the account and dates, and nobody else', () => {
    db.prepare('UPDATE our_bank_accounts SET is_active = 0').run();
    const id = account();
    expect(card('admin', 'bank_statements')).toMatchObject({ count: 1, page: 'accounts', items: [{
      label: 'Test Bank ••1234', when: '8 months', empty_months: { bank_account_id: id, from: '2026-04', to: '2026-11' } }] });
    expect(card('ops_social_media_manager', 'bank_statements')).toBeUndefined();
  });

  it('shows what is left to pay on a quarterly return after the monthly payments', () => {
    db.prepare('DELETE FROM gst_filings').run();
    db.prepare("UPDATE invoices SET status = 'void'").run();
    saveGstPlan(db, { gst_filing: 'quarterly', gst_remind_days: 7 }, '2026-12-21');
    markPaidUpTo(db, { month: '2026-09' }, '2026-12-21'); // older returns would fill the card's five rows
    const client = Number(db.prepare("INSERT INTO crm_clients (name, client_type, is_active) VALUES ('Due client', 'marketing', 1)").run().lastInsertRowid);
    const ins = db.prepare(`INSERT INTO invoices (client_id, invoice_no, status, period_from, issued_on, description, subtotal_paise, tax_percent_bp, tax_paise, total_paise)
      VALUES (?, ?, 'sent', ?, ?, 'Retainer', 100000, 1800, 18000, 118000)`);
    for (const d of ['2026-10-05', '2026-11-05', '2026-12-05']) ins.run(client, `T-${d}`, d, d);
    for (const m of ['2026-10', '2026-11']) markFiled(db, { return_type: 'pmt06', period_key: m, filed_on: '2026-12-20' }, '2026-12-21');
    const rows = card('admin', 'gst_due', '2027-01-16').items;
    expect(rows.find(r => r.id === 'gstr3b:2026-Q3').detail).toBe('INR 180.00 to pay · INR 540.00 GST on 3 invoices');
    expect(rows.filter(r => r.id.startsWith('gstr1:')).every(r => !r.detail.includes('to pay'))).toBe(true);
  });
});

describe('the No transactions button', () => {
  let server; let base;
  beforeAll(async () => {
    const app = express();
    app.use(cookieParser(), express.json());
    app.use('/api/accounts', accountsRouter);
    server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    base = `http://127.0.0.1:${server.address().port}/api/accounts/statements/empty-months`;
  });
  afterAll(() => new Promise(r => server.close(r)));

  it('saves and undoes for an admin, and refuses anyone else', async () => {
    const id = account();
    const post = (role, path = '') => {
      const userId = Number(db.prepare("INSERT INTO users (email, password_hash, name, role, is_active) VALUES (?, 'x', 'T', ?, 1)").run(`${Math.random()}@test.localhost`, role).lastInsertRowid);
      const token = jwt.sign({ userId }, process.env.JWT_ACCESS_SECRET);
      return fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `access_token=${token}` },
        body: JSON.stringify({ bank_account_id: id, from: '2026-05', to: '2026-05' }) });
    };
    expect((await post('ops_social_media_manager')).status).toBe(403);
    const ok = await post('admin');
    expect([ok.status, await ok.json()]).toEqual([200, { months: ['2026-05'] }]);
    expect(await (await post('admin', '/undo')).json()).toEqual({ months: ['2026-05'] });
  });
});
