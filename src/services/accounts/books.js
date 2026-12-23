/**
 * Accounts — the books: balance sheet, profit and loss, month-end checks.
 *
 * Nothing is stored twice. postings() reads the invoices, payments, bank lines
 * and people we pay, and gives each event as a debit and a credit of the same
 * amount, so the two sides of the balance sheet can only differ by what the
 * typed opening balances differ by. That difference is shown, never hidden.
 *
 * What is not known yet sits on a line of its own: a payment nobody sorted, or
 * an invoice marked paid by hand with no bank payment behind it.
 *
 * Profit is on invoices raised (not money received), before income tax and
 * before depreciation: the CA adds both. INR only.
 */

import { AccountsError, toPaise, todayIST, parseIsoDate, addDays, addMonthsNoOverflow, financialYear, formatDate, money } from './util.js';
import { CATEGORY, CATEGORIES } from './categories.js';
import { statementsDue } from './statementsDue.js';
import { gstReturns } from './gst.js';
import { tdsToReceive } from './summary.js';

const monthOf = (date) => date.slice(0, 7);
const monthEnd = (month) => addDays(addMonthsNoOverflow(`${month}-01`, 1), -1);
export const fyStartOf = (date) => `20${financialYear(date).slice(0, 2)}-04-01`;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// account: [name when we have it (debit), name when we owe it (credit), 'suspense'?]
const ACCOUNTS = {
  cash: ['Cash in hand', 'Cash overspent'],
  receivables: ['Clients owe us', 'Paid ahead by clients'],
  tds_claim: ['TDS and income tax to claim', 'Income tax owed'],
  gst: ['GST credit', 'GST owed'],
  equipment: ['Equipment, at cost', 'Equipment'],
  deposits: ['Deposits we paid', 'Deposits to return'],
  other_assets: ['Other things we own', 'Other things we own'],
  tds_owed: ['TDS paid ahead', 'TDS to pay the government'],
  payables: ['Paid ahead to people', 'Owed to people and vendors'],
  loans: ['Loans given', 'Loans'],
  other_liabilities: ['Other', 'Other amounts owed'],
  hand_receipts: ['Invoices marked paid, not seen in the bank', 'Invoices marked paid, not seen in the bank', true],
  people_clearing: ['Paid from the bank, not marked paid in People we pay', 'Marked paid in People we pay, not seen in the bank', true],
  transfers: ['Between our accounts, other side missing', 'Between our accounts, other side missing', true],
  unsorted_out: ['Money out, not sorted', 'Money out, not sorted', true],
  unsorted_in: ['Money in, not sorted', 'Money in, not sorted', true],
};
const COST_NAMES = {
  staff: 'Staff salaries', people: 'Freelancers (People we pay)', discounts: 'Discounts given on payment',
  ...Object.fromEntries(CATEGORIES.filter(c => c.account.startsWith('cost:')).map(c => [c.key, c.name])),
};
const DIRECT = new Set(['staff', 'people', ...CATEGORIES.filter(c => c.group === 'Cost of the work').map(c => c.key)]);
const INCOME_NAMES = { invoices: 'Invoices, before GST', client_receipt: 'Client payments, invoice not in this portal', other_income: 'Other income' };

/** Every event dated from..to (both included) as { date, account, paise }: a debit is positive, a credit negative. */
export function postings(db, from, to) {
  const out = [];
  const post = (date, debit, credit, paise) => {
    if (!paise) return;
    out.push({ date, account: debit, paise }, { date, account: credit, paise: -paise });
  };

  for (const i of db.prepare(`SELECT issued_on, subtotal_paise, tax_paise FROM invoices
    WHERE status NOT IN ('draft', 'void') AND currency = 'INR' AND issued_on >= ? AND issued_on <= ?`).all(from, to)) {
    post(i.issued_on, 'receivables', 'income:invoices', i.subtotal_paise);
    post(i.issued_on, 'receivables', 'gst', i.tax_paise);
  }

  // Money that settled invoices. A bank payment's own money is posted with the bank lines below.
  const ADJUST = { tds: 'tds_claim', bank_charges: 'cost:bank_charges', discount: 'cost:discounts' };
  for (const p of db.prepare(`SELECT p.* FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id
    WHERE i.status <> 'void' AND i.currency = 'INR' AND p.paid_on >= ? AND p.paid_on <= ?`).all(from, to)) {
    if (!p.bank_line_id) post(p.paid_on, 'hand_receipts', 'receivables', p.received_paise);
    if (p.adjustment_kind) post(p.paid_on, ADJUST[p.adjustment_kind], 'receivables', p.adjustment_paise);
  }

  for (const l of db.prepare("SELECT * FROM bank_lines WHERE currency = 'INR' AND value_date >= ? AND value_date <= ?").all(from, to)) {
    const bank = `bank:${l.bank_account_id}`;
    const money_in = l.direction === 'credit';
    const c = l.status === 'matched' ? null : CATEGORY[l.category];
    const account = l.status === 'matched' ? 'receivables' : c ? c.account : money_in ? 'unsorted_in' : 'unsorted_out';
    const gst = c?.taxed ? l.category_gst_paise : 0;
    const tds = c?.taxed ? l.category_tds_paise : 0;
    // amount = net + GST − TDS
    const net = l.amount_paise + tds - gst;
    if (!money_in) {
      post(l.value_date, account, bank, net);
      post(l.value_date, 'gst', bank, gst);       // input credit
      post(l.value_date, bank, 'tds_owed', tds);  // kept back, ours to hand over
    } else {
      post(l.value_date, bank, account, net);
      post(l.value_date, bank, 'gst', gst);
      // A refund of a cost gives back TDS we had kept; on income the client kept it.
      post(l.value_date, account.startsWith('cost:') ? 'tds_owed' : 'tds_claim', bank, tds);
    }
  }

  // People: the cost counts in the month it is for; TDS we keep is owed to the government.
  for (const x of db.prepare(`SELECT x.*, p.kind AS payee_kind FROM payee_payments x JOIN payees p ON p.id = x.payee_id`).all()) {
    const date = `${x.month}-01`;
    if (date >= from && date <= to) {
      const cost = x.payee_kind === 'staff' ? 'cost:staff' : 'cost:people';
      post(date, cost, 'payables', x.amount_paise - x.tds_paise);
      post(date, cost, 'tds_owed', x.tds_paise);
    }
    if (x.status === 'paid' && x.paid_on >= from && x.paid_on <= to) post(x.paid_on, 'payables', 'people_clearing', x.amount_paise - x.tds_paise);
  }
  return out;
}

const totals = (rows) => {
  const m = new Map();
  for (const r of rows) m.set(r.account, (m.get(r.account) || 0) + r.paise);
  return m;
};

// ---------------------------------------------------------------- profit and loss

/** Income, costs and profit for from..to, with each month's figures. */
export function profitLoss(db, from, to, today = todayIST()) {
  const f = parseIsoDate(from);
  const t = parseIsoDate(to);
  if (!f || !t || f > t) throw new AccountsError('Choose the dates for the profit and loss.');
  if (!f.endsWith('-01')) throw new AccountsError('A profit and loss starts on the first of a month.');
  const months = [];
  for (let m = monthOf(f); m <= monthOf(t); m = monthOf(addMonthsNoOverflow(`${m}-01`, 1))) {
    months.push(m);
    if (months.length > 24) throw new AccountsError('That is too long a period.');
  }
  const rows = new Map();
  for (const p of postings(db, f, t)) {
    if (!/^(cost|income):/.test(p.account)) continue;
    const paise = p.account.startsWith('income:') ? -p.paise : p.paise;
    const row = rows.get(p.account) || { total_paise: 0, months: Object.fromEntries(months.map(m => [m, 0])) };
    row.total_paise += paise;
    row.months[monthOf(p.date)] += paise;
    rows.set(p.account, row);
  }
  const section = (prefix, names, keep = () => true) => Object.keys(names).filter(k => keep(k) && rows.has(`${prefix}:${k}`))
    .map(k => ({ key: k, name: names[k], ...rows.get(`${prefix}:${k}`) }));
  const add = (list) => ({
    total_paise: list.reduce((s, r) => s + r.total_paise, 0),
    months: Object.fromEntries(months.map(m => [m, list.reduce((s, r) => s + r.months[m], 0)])),
  });
  const minus = (a, b) => ({ total_paise: a.total_paise - b.total_paise, months: Object.fromEntries(months.map(m => [m, a.months[m] - b.months[m]])) });
  const income = section('income', INCOME_NAMES);
  const direct = section('cost', COST_NAMES, k => DIRECT.has(k));
  const running = section('cost', COST_NAMES, k => !DIRECT.has(k));
  const incomeTotal = add(income);
  const directTotal = add(direct);
  const runningTotal = add(running);
  const gross = minus(incomeTotal, directTotal);
  const unsorted = db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(amount_paise), 0) AS paise,
      COALESCE(SUM(direction = 'credit'), 0) AS in_count, COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount_paise ELSE 0 END), 0) AS in_paise
    FROM bank_lines WHERE category IS NULL AND status <> 'matched' AND value_date >= ? AND value_date <= ?`).get(f, t);
  const checks = [
    ...statementGaps(db, f, t, today),
    ...unsortedChecks(unsorted),
  ];
  if (!direct.length && !running.length) checks.push({ kind: 'costs', go: 'sort', text: 'No costs are recorded in this period, so profit is only revenue.' });
  return {
    from: f, to: t, months,
    income, income_total: incomeTotal, direct, direct_total: directTotal, gross, running, running_total: runningTotal,
    costs_paise: directTotal.total_paise + runningTotal.total_paise,
    profit: minus(gross, runningTotal), unsorted, checks,
  };
}

function unsortedChecks(u) {
  const out = [];
  const n = u.count - u.in_count;
  if (n) out.push({ kind: 'unsorted_out', go: 'sort', text: `${plural(n, 'payment')} out (${money(u.paise - u.in_paise)}) not sorted, so not in the costs yet.` });
  if (u.in_count) out.push({ kind: 'unsorted_in', go: 'sort', text: `${plural(u.in_count, 'payment')} in (${money(u.in_paise)}) not matched to an invoice or sorted.` });
  return out;
}

/** Months in from..to whose bank statement is not in; a month still running never has all of its own. */
function statementGaps(db, from, to, today = todayIST()) {
  const running = monthOf(to) >= monthOf(today)
    ? [{ kind: 'running', go: null, text: 'This month is not over, so its bank payments are not all in yet.' }] : [];
  return [...running, ...statementsDue(db, { today }).filter(r => r.from <= to && r.to >= from).map(r => {
    const a = r.from > from ? r.from : from;
    const b = r.to < to ? r.to : to;
    return { kind: 'statement', go: 'money-in', text: `${r.bank_name} ••${r.last_four}: no statement from ${formatDate(a)} to ${formatDate(b)}.` };
  })];
}

// ---------------------------------------------------------------- opening balances

const booksStart = (db) => db.prepare('SELECT books_start_on FROM billing_settings WHERE id = 1').get()?.books_start_on || '2026-04-01';

/** What the opening form asks for: what we had (own) and what we owed (owe) the day before the books start. */
function openingFields(db) {
  return [
    ...db.prepare('SELECT id, bank_name, last_four FROM our_bank_accounts ORDER BY id').all()
      .map(a => ({ account: `bank:${a.id}`, name: `${a.bank_name} ••${a.last_four}, balance`, side: 'own', needed: true })),
    { account: 'cash', name: 'Cash in hand', side: 'own' },
    { account: 'receivables', name: 'Clients owed us', side: 'own' },
    { account: 'tds_claim', name: 'TDS and income tax to claim', side: 'own' },
    { account: 'equipment', name: 'Equipment (after depreciation)', side: 'own' },
    { account: 'deposits', name: 'Deposits we paid', side: 'own' },
    { account: 'other_assets', name: 'Anything else we owned', side: 'own' },
    { account: 'gst', name: 'GST owed (minus if in credit)', side: 'owe' },
    { account: 'tds_owed', name: 'TDS owed to the government', side: 'owe' },
    { account: 'payables', name: 'Owed to people and vendors', side: 'owe' },
    { account: 'loans', name: 'Loans', side: 'owe' },
    { account: 'other_liabilities', name: 'Anything else we owed', side: 'owe' },
    { account: 'capital', name: 'Partners’ capital, all partners (with past profits)', side: 'owe', needed: true },
  ];
}

export function openings(db) {
  const start = booksStart(db);
  const typed = new Map(db.prepare('SELECT account, amount_paise FROM book_openings').all().map(r => [r.account, r.amount_paise]));
  const fields = openingFields(db).map(f => ({ ...f, amount_paise: typed.has(f.account) ? typed.get(f.account) : null }));
  const sum = (side) => fields.filter(f => f.side === side).reduce((s, f) => s + (f.amount_paise || 0), 0);
  return { books_start_on: start, as_of: addDays(start, -1), fields, own_paise: sum('own'), owe_paise: sum('owe'), difference_paise: sum('own') - sum('owe') };
}

/** Save the start date and the amounts sent. An empty amount removes the figure. */
export function saveOpenings(db, { books_start_on = null, amounts = {} } = {}, { userId = null, today = todayIST() } = {}) {
  const known = new Set(openingFields(db).map(f => f.account));
  const set = db.prepare(`INSERT INTO book_openings (account, amount_paise, updated_by) VALUES (?, ?, ?)
    ON CONFLICT(account) DO UPDATE SET amount_paise = excluded.amount_paise, updated_by = excluded.updated_by, updated_at = datetime('now')`);
  db.transaction(() => {
    if (books_start_on) {
      const d = parseIsoDate(books_start_on);
      if (!d || !d.endsWith('-04-01') || d > today) throw new AccountsError('The books start on 1 April of a year that has begun.');
      db.prepare("UPDATE billing_settings SET books_start_on = ?, updated_at = datetime('now') WHERE id = 1").run(d);
    }
    for (const [account, value] of Object.entries(amounts || {})) {
      if (!known.has(account)) throw new AccountsError('Unknown opening balance.');
      if (String(value ?? '').trim() === '') { db.prepare('DELETE FROM book_openings WHERE account = ?').run(account); continue; }
      const paise = toPaise(value);
      if (paise === null) throw new AccountsError('An opening balance is an amount like 25000 or 861.85, or empty.');
      set.run(account, paise, userId);
    }
  }).immediate();
  return openings(db);
}

// ---------------------------------------------------------------- balance sheet

export function balanceSheet(db, date = null, today = todayIST()) {
  const at = date ? parseIsoDate(date) : today;
  if (!at) throw new AccountsError('Choose the date for the balance sheet.');
  if (at > today) throw new AccountsError('That date is in the future.');
  const open = openings(db);
  const start = open.books_start_on;
  if (at < open.as_of) throw new AccountsError(`The books start on ${formatDate(start)}. Choose a later date, or change the start in Opening balances.`);

  const rows = at >= start ? postings(db, start, at) : [];
  const bal = totals(rows);
  let openingCapital = 0;
  for (const f of open.fields) {
    if (f.account === 'capital') { openingCapital = f.amount_paise || 0; continue; }
    if (f.amount_paise) bal.set(f.account, (bal.get(f.account) || 0) + (f.side === 'own' ? f.amount_paise : -f.amount_paise));
  }

  const bankName = new Map(db.prepare('SELECT id, bank_name, last_four FROM our_bank_accounts').all().map(a => [`bank:${a.id}`, `${a.bank_name} ••${a.last_four}`]));
  const assets = [];
  const liabilities = [];
  const place = (key, own, owe, suspense) => {
    const paise = bal.get(key) || 0;
    if (!paise) return;
    if (paise > 0) assets.push({ key, name: own, paise, suspense: Boolean(suspense) });
    else liabilities.push({ key, name: owe, paise: -paise, suspense: Boolean(suspense) });
  };
  for (const [key, name] of bankName) place(key, name, `${name}, overdrawn`);
  for (const [key, [own, owe, suspense]] of Object.entries(ACCOUNTS)) place(key, own, owe, suspense);

  // Profit since the books start, this financial year's apart from the years before it.
  const fy = fyStartOf(at);
  const profitIn = (keep) => 0 - rows.filter(r => /^(cost|income):/.test(r.account) && keep(r.date)).reduce((s, r) => s + r.paise, 0);
  const capital = [{ key: 'capital', name: `Partners’ capital on ${formatDate(open.as_of)}`, paise: openingCapital }];
  if (bal.get('capital_in')) capital.push({ key: 'capital_in', name: 'Put in by partners since', paise: -bal.get('capital_in') });
  if (bal.get('drawings')) capital.push({ key: 'drawings', name: 'Partner drawings', paise: -bal.get('drawings') });
  const past = profitIn(d => d < fy);
  if (past) capital.push({ key: 'past_profit', name: `Profit, ${formatDate(start)} to ${formatDate(addDays(fy, -1))}`, paise: past });
  if (at >= start) capital.push({ key: 'profit', name: `Profit, ${formatDate(fy > start ? fy : start)} to ${formatDate(at)}`, paise: profitIn(d => d >= fy) });

  const sum = (list) => list.reduce((s, r) => s + r.paise, 0);
  const t = { assets_paise: sum(assets), liabilities_paise: sum(liabilities), capital_paise: sum(capital) };
  const checks = sheetChecks(db, { open, start, at, today, bal });
  return {
    as_of: at, books_start_on: start, assets, liabilities, capital, ...t,
    difference_paise: t.assets_paise - t.liabilities_paise - t.capital_paise,
    complete: checks.every(c => c.note), checks,
  };
}

/** What is missing or doubtful. `note` is for the CA and does not make the sheet incomplete. */
function sheetChecks(db, { open, start, at, today, bal }) {
  const checks = [];
  const add = (kind, go, text, note = false) => checks.push({ kind, go, text, note });
  const missing = open.fields.filter(f => f.needed && f.amount_paise === null).map(f => f.name);
  if (missing.length) add('opening', 'opening', `Opening balances not typed: ${missing.join('; ')}.`);
  if (open.difference_paise && !missing.length) add('opening_gap', 'opening', `The opening balances are ${money(Math.abs(open.difference_paise))} apart: what we had must equal what we owed plus capital.`);
  if (at >= start) {
    checks.push(...statementGaps(db, start, at, today));
    checks.push(...unsortedChecks(db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(amount_paise), 0) AS paise,
        COALESCE(SUM(direction = 'credit'), 0) AS in_count, COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount_paise ELSE 0 END), 0) AS in_paise
      FROM bank_lines WHERE category IS NULL AND status <> 'matched' AND value_date >= ? AND value_date <= ?`).get(start, at)));
    if (bal.get('hand_receipts')) add('hand_receipts', 'money-in', `${money(bal.get('hand_receipts'))} of invoices are marked paid with no bank payment behind them. Import the statement and match them.`);
    if (bal.get('people_clearing')) add('people', 'people', `Payments to people: the bank and "People we pay" are ${money(Math.abs(bal.get('people_clearing')))} apart.`);
    if (bal.get('transfers')) add('transfers', 'sort', `Transfers between our accounts are ${money(Math.abs(bal.get('transfers')))} apart: one side is missing.`);
    const tds = tdsToReceive(db, start, addDays(at, 1));
    if (tds.expected_paise) add('tds', 'money-in', `About ${money(tds.expected_paise)} of TDS is expected but not confirmed, so it is not on this sheet.`);
    const settings = db.prepare('SELECT * FROM billing_settings WHERE id = 1').get();
    const marked = gstReturns(db, settings, { today, window: 'panel' }).returns
      .filter(r => r.pays && r.filed_on && r.with_gstr3b !== 'paid' && r.filed_on <= at && r.from >= start).reduce((s, r) => s + r.to_pay_paise, 0);
    const inBank = db.prepare(`SELECT COALESCE(SUM(CASE WHEN direction = 'debit' THEN amount_paise ELSE -amount_paise END), 0) AS p FROM bank_lines
      WHERE category = 'gst_payment' AND status <> 'matched' AND value_date >= ? AND value_date <= ?`).get(start, at).p;
    if (marked > inBank) add('gst', 'sort', `GST marked paid is ${money(marked)} but the bank shows ${money(inBank)}. GST owed here goes by the bank.`);
    const foreign = db.prepare(`SELECT (SELECT COUNT(*) FROM invoices WHERE currency <> 'INR' AND status NOT IN ('draft', 'void') AND issued_on BETWEEN ? AND ?)
      + (SELECT COUNT(*) FROM bank_lines WHERE currency <> 'INR' AND value_date BETWEEN ? AND ?) AS n`).get(start, at, start, at).n;
    if (foreign) add('currency', null, `${plural(foreign, 'item')} not in rupees left out.`);
  }
  if (bal.get('equipment') > 0) add('depreciation', null, 'Equipment is before this year’s depreciation. Your CA works that out.', true);
  add('tax', null, 'Profit is before income tax. Capital is all partners together; your CA splits it by partner.', true);
  return checks;
}

// ---------------------------------------------------------------- month end

/** The bank's balance at the end of a day, from the opening balance and every line since. Null without an opening. */
function bankBalance(db, accountId, at) {
  const open = db.prepare('SELECT amount_paise FROM book_openings WHERE account = ?').get(`bank:${accountId}`);
  if (!open) return null;
  const start = booksStart(db);
  return open.amount_paise + db.prepare(`SELECT COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount_paise ELSE -amount_paise END), 0) AS p
    FROM bank_lines WHERE bank_account_id = ? AND value_date >= ? AND value_date <= ?`).get(accountId, start, at).p;
}

export function saveMonthBalance(db, { bank_account_id, month, balance }, { userId = null, today = todayIST() } = {}) {
  if (!MONTH_RE.test(String(month || '')) || month >= monthOf(today)) throw new AccountsError('Choose a month that is over.');
  if (!db.prepare('SELECT 1 FROM our_bank_accounts WHERE id = ?').get(Number(bank_account_id) || 0)) throw new AccountsError('No such bank account.', 404);
  if (String(balance ?? '').trim() === '') {
    db.prepare('DELETE FROM bank_month_balances WHERE bank_account_id = ? AND month = ?').run(Number(bank_account_id), month);
    return;
  }
  const paise = toPaise(balance);
  if (paise === null) throw new AccountsError('The closing balance is an amount like 861.85.');
  db.prepare(`INSERT INTO bank_month_balances (bank_account_id, month, balance_paise, updated_by) VALUES (?, ?, ?, ?)
    ON CONFLICT(bank_account_id, month) DO UPDATE SET balance_paise = excluded.balance_paise, updated_by = excluded.updated_by, updated_at = datetime('now')`)
    .run(Number(bank_account_id), month, paise, userId);
}

/** What to do to close a month, each worked out from the books: { month, items: [{ key, title, done, text, go }] , banks }. */
export function monthEndChecks(db, month = null, today = todayIST()) {
  const last = monthOf(addMonthsNoOverflow(`${monthOf(today)}-01`, -1));
  const m = month || last;
  if (!MONTH_RE.test(m) || m > last) throw new AccountsError('Choose a month that is over.');
  const from = `${m}-01`;
  const to = monthEnd(m);
  const items = [];
  const add = (key, title, done, text, go) => items.push({ key, title, done, text, go });

  const gaps = statementsDue(db, { today }).filter(r => r.from <= to && r.to >= from);
  const hasBank = Boolean(db.prepare('SELECT 1 FROM our_bank_accounts WHERE is_active = 1').get());
  add('statement', 'Bank statement imported', hasBank && !gaps.length, !hasBank ? 'Add our bank account in Setup' : gaps.length ? gaps.map(g => `${g.bank_name} ••${g.last_four} is missing`).join(', ') : 'In', 'money-in');

  const start = booksStart(db);
  const banks = db.prepare(`SELECT a.id, a.bank_name, a.last_four, b.balance_paise FROM our_bank_accounts a
    LEFT JOIN bank_month_balances b ON b.bank_account_id = a.id AND b.month = ? WHERE a.is_active = 1 ORDER BY a.id`).all(m).map(a => {
    const ours = to >= start ? bankBalance(db, a.id, to) : null;
    return { id: a.id, name: `${a.bank_name} ••${a.last_four}`, statement_paise: a.balance_paise, books_paise: ours, agrees: a.balance_paise !== null && ours !== null && a.balance_paise === ours };
  });
  add('balance', 'Bank balance agrees with the books', banks.length > 0 && banks.every(b => b.agrees), banks.map(b => {
    if (to < start) return `${b.name}: before the books start`;
    if (b.books_paise === null) return `${b.name}: type its opening balance first`;
    if (b.statement_paise === null) return `${b.name}: the books say ${money(b.books_paise)}. Type what the statement says`;
    return b.agrees ? `${b.name}: ${money(b.books_paise)}` : `${b.name}: ${money(Math.abs(b.statement_paise - b.books_paise))} apart`;
  }).join(', ') || 'No bank account', 'opening');

  const un = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_paise), 0) AS p FROM bank_lines
    WHERE category IS NULL AND status <> 'matched' AND value_date >= ? AND value_date <= ?`).get(from, to);
  // Nothing to sort only counts once the statement is in.
  add('sorted', 'Every payment sorted or matched', !un.n && !gaps.length && hasBank, un.n ? `${plural(un.n, 'payment')} to sort (${money(un.p)})` : gaps.length ? 'Needs the statement' : 'All sorted', 'sort');

  const hand = db.prepare(`SELECT COUNT(DISTINCT p.invoice_id) AS n, COALESCE(SUM(p.received_paise), 0) AS p FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id
    WHERE p.bank_line_id IS NULL AND p.received_paise > 0 AND i.status <> 'void' AND p.paid_on >= ? AND p.paid_on <= ?`).get(from, to);
  add('proof', 'Paid invoices found in the bank', !hand.n, hand.n ? `${plural(hand.n, 'invoice')} (${money(hand.p)}) marked paid by hand` : 'All matched', 'money-in');

  const owed = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(total_paise - amount_paid_paise - adjusted_paise), 0) AS p FROM invoices
    WHERE status IN ('sent', 'partially_paid') AND due_on <= ?`).get(to);
  add('unpaid', 'No invoice left unpaid', !owed.n, owed.n ? `${plural(owed.n, 'invoice')} past due (${money(owed.p)})` : 'None past due', 'invoices');

  const tds = tdsToReceive(db, from, addDays(to, 1));
  add('tds', 'TDS confirmed', !tds.expected_paise, tds.expected_paise ? `About ${money(tds.expected_paise)} expected on ${plural(tds.expected_count, 'invoice')}` : tds.confirmed_paise ? money(tds.confirmed_paise) : 'None', 'money-in');

  const settings = db.prepare('SELECT * FROM billing_settings WHERE id = 1').get();
  const gst = gstReturns(db, settings, { today, window: 'panel' });
  const mine = gst.returns.filter(r => r.to >= from && r.to <= to);
  const left = mine.filter(r => !r.filed_on);
  add('gst', 'GST filed and paid', Boolean(gst.plan.filing) && mine.length > 0 && !left.length,
    !gst.plan.filing ? 'Set how you file GST in Setup' : left.length ? left.map(r => `${r.name}${r.with_gstr3b === 'due' ? ' goes with GSTR-3B' : ` ${r.overdue ? 'was due' : 'due'} ${formatDate(r.due_on)}`}`).join(', ') : mine.length ? 'Marked done' : 'Not tracked for this month', 'gst');

  const people = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount_paise - tds_paise), 0) AS p FROM payee_payments WHERE status = 'due' AND month <= ?").get(m);
  add('people', 'Staff and freelancers paid', !people.n, people.n ? `${plural(people.n, 'payment')} due (${money(people.p)})` : 'Nothing due', 'people');

  return { month: m, items, done: items.filter(i => i.done).length, banks };
}
